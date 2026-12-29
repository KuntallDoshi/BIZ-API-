// src/controllers/mobile/o2oChatController.js
const { poolPromise, sql } = require("../../config/db");

exports.getChatHistory = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const o2oId = Number(req.params.o2oId);

    if (!o2oId) return res.status(400).json({ success: false, message: "O2O ID required" });

    const pool = await poolPromise;

    // 1. Mark unread messages as READ since the user just opened the chat
    await pool.request()
      .input("O2OID", sql.Numeric(18, 0), o2oId)
      .input("MemberID", sql.Numeric(18, 0), memberId)
      .query(`
        UPDATE dbo.tbl_O2OChat 
        SET Status = 'READ' 
        WHERE O2OID = @O2OID AND SenderID <> @MemberID AND Status <> 'READ'
      `);

    // 2. Fetch Chat History & Profile Image
    const chatResult = await pool.request()
      .input("O2OID", sql.Numeric(18, 0), o2oId)
      .input("MyMemberID", sql.Numeric(18, 0), memberId)
      .query(`
        SELECT 
          c.ChatID AS chatId,
          c.SenderID AS senderId,
          c.MessageText AS messageText,
          c.SentAt AS sentAt,
          ISNULL(c.Status, 'SENT') AS status,
          ISNULL(c.MessageType, 'TEXT') AS messageType,
          ISNULL(m.UploadPath, '') AS profileImage,
          ISNULL(m.MemberName, '') AS memberName
        FROM dbo.tbl_O2OChat c
        -- Join to get the OTHER person's profile image
        LEFT JOIN dbo.tbl_MemberMaster m ON m.MemberID = CASE 
            WHEN c.SenderID = @MyMemberID THEN (SELECT CASE WHEN FromMemberID = @MyMemberID THEN ToMemberID ELSE FromMemberID END FROM dbo.tbl_O2OMaster WHERE O2OID = @O2OID)
            ELSE c.SenderID 
        END
        WHERE c.O2OID = @O2OID
        ORDER BY c.SentAt ASC
      `);

    return res.status(200).json({
      success: true,
      data: chatResult.recordset || []
    });

  } catch (err) {
    console.error("🔥 Chat History Error:", err);
    return res.status(500).json({ success: false, message: "Server Error" });
  }
};
// Add this function directly into src/controllers/mobile/o2oChatController.js

exports.replyFromNotification = async (req, res) => {
  try {
    const senderId = Number(req.user.memberId);
    const { o2oId, messageText, receiverId } = req.body;

    if (!o2oId || !messageText || !receiverId) {
      return res.status(400).json({ success: false, message: "Missing required reply payload parameters." });
    }

    const pool = await poolPromise;
    
    // Save background payload straight to the text logs table
    const result = await pool.request()
      .input("O2OID", sql.Numeric(18, 0), Number(o2oId))
      .input("SenderID", sql.Numeric(18, 0), senderId)
      .input("MessageText", sql.NVarChar(sql.MAX), String(messageText).trim())
      .query(`
        INSERT INTO dbo.tbl_O2OChat (O2OID, SenderID, MessageText, SentAt, Status, MessageType)
        OUTPUT INSERTED.SentAt, INSERTED.ChatID
        VALUES (@O2OID, @SenderID, @MessageText, GETDATE(), 'SENT', 'TEXT')
      `);

    const inserted = result.recordset[0];

    return res.status(200).json({
      success: true,
      message: "Notification reply processed successfully.",
      data: {
        chatId: inserted.ChatID,
        sentAt: inserted.SentAt
      }
    });
  } catch (err) {
    console.error("🚨 Background Notification Reply Router Error:", err);
    return res.status(500).json({ success: false, message: "Internal background parsing engine failure." });
  }
};