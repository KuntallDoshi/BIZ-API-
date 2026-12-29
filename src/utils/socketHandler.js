// src/socketHandler.js
const { poolPromise, sql } = require("../config/db");
const { sendPushToMember } = require(".//oneSignal");

// Global memory map to track online status across connections
const activeUsers = new Map();

module.exports = (io) => {
  io.on("connection", (socket) => {
    let connectedMemberId = null;

    // 1. User declares presence as Online
    socket.on("user_online", (data) => {
      const { memberId } = data;
      if (!memberId) return;
      
      connectedMemberId = String(memberId);
      activeUsers.set(connectedMemberId, socket.id);
      io.emit("user_status_change", { memberId: connectedMemberId, status: "ONLINE" });
    });

    // 2. Join a private negotiation room & update read receipts
    socket.on("join_o2o_room", async (data) => {
      const { o2oId, memberId, otherMemberId } = data;
      if (!o2oId || !memberId) return;

      const roomName = `o2o_${o2oId}`;
      socket.join(roomName);

      const isOtherOnline = activeUsers.has(String(otherMemberId));
      socket.emit("initial_presence_check", { isOnline: isOtherOnline });

      try {
        const pool = await poolPromise;
        await pool.request()
          .input("O2OID", sql.Numeric(18, 0), o2oId)
          .input("MyID", sql.Numeric(18, 0), memberId)
          .query(`UPDATE dbo.tbl_O2OChat SET Status = 'READ' WHERE O2OID = @O2OID AND SenderID <> @MyID AND Status <> 'READ'`);

        socket.to(roomName).emit("messages_read", { readerId: memberId });
      } catch (err) {
        console.error("Error updating read receipts:", err.message);
      }
    });

    // 3. Live Typing States
    socket.on("typing", (data) => {
      socket.to(`o2o_${data.o2oId}`).emit("is_typing", { senderId: data.senderId });
    });

    socket.on("stop_typing", (data) => {
      socket.to(`o2o_${data.o2oId}`).emit("stopped_typing", { senderId: data.senderId });
    });

    // 4. Send Messaging Flow
    socket.on("send_message", async (data) => {
      const { o2oId, senderId, receiverId, messageText, messageType = "TEXT", rawDate } = data;
      if (!o2oId || !senderId || !messageText) return;

      try {
        const pool = await poolPromise;
        const isRecipientOnline = activeUsers.has(String(receiverId));
        const initialStatus = isRecipientOnline ? "DELIVERED" : "SENT";

        // Save Chat Message
        const result = await pool.request()
          .input("O2OID", sql.Numeric(18, 0), Number(o2oId))
          .input("SenderID", sql.Numeric(18, 0), Number(senderId))
          .input("MessageText", sql.NVarChar(sql.MAX), messageText)
          .input("MessageType", sql.VarChar(20), messageType)
          .input("InitialStatus", sql.VarChar(20), initialStatus)
          .query(`
            INSERT INTO dbo.tbl_O2OChat (O2OID, SenderID, MessageText, SentAt, Status, MessageType)
            OUTPUT INSERTED.SentAt, INSERTED.ChatID
            VALUES (@O2OID, @SenderID, @MessageText, GETDATE(), @InitialStatus, @MessageType)
          `);

        // 🚀 THE FIX: AUTOMATICALLY UPDATE O2O DATE IN MASTER TABLE
        if (messageType === 'FINALIZE' && rawDate) {
            await pool.request()
              .input("O2OID", sql.Numeric(18, 0), Number(o2oId))
              .input("NewDate", sql.DateTime, new Date(rawDate))
              .query(`UPDATE dbo.tbl_O2OMaster SET O2ODate = @NewDate WHERE O2OID = @O2OID`);
        }

        const msgPayload = {
          chatId: result.recordset[0].ChatID,
          o2oId,
          senderId,
          messageText,
          messageType,
          sentAt: result.recordset[0].SentAt,
          status: initialStatus
        };

        io.to(`o2o_${o2oId}`).emit("receive_message", msgPayload);

        const senderInfo = await pool.request()
          .input("SenderID", sql.Numeric(18, 0), Number(senderId))
          .query("SELECT MemberName FROM dbo.tbl_MemberMaster WHERE MemberID = @SenderID");
          
        const senderName = senderInfo.recordset[0]?.MemberName || "A member";
        const pushText = messageType === 'FINALIZE' ? `📅 Proposed a final meeting time: ${messageText}` : messageText;

        await sendPushToMember(Number(receiverId), senderName, pushText, {
          o2oId: String(o2oId),
          senderId: String(senderId),
          otherMemberName: String(senderName),
          type: "O2O_CHAT_REPLY"
        });

      } catch (err) {
        console.error("Error processing socket message:", err.message);
      }
    });

    socket.on("disconnect", () => {
      if (connectedMemberId) {
        activeUsers.delete(connectedMemberId);
        io.emit("user_status_change", { memberId: connectedMemberId, status: "OFFLINE" });
      }
    });
  });
};