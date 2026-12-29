// src/controllers/mobile/notificationController.js
const { sendPushToSubscriptions } = require("../../utils/oneSignal");
const { poolPromise, sql } = require("../../config/db");

async function ensureSpecificAskTable(pool) {
  await pool.request().query(`
    IF OBJECT_ID('dbo.tbl_SpecificAsk', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.tbl_SpecificAsk (
        AskID INT IDENTITY(1,1) PRIMARY KEY,
        FromMemberID INT NOT NULL,
        AskText NVARCHAR(MAX) NOT NULL,
        Category NVARCHAR(250) NULL,
        Status VARCHAR(30) NOT NULL DEFAULT 'OPEN',
        CreatedDate DATETIME NOT NULL DEFAULT GETDATE(),
        FulfilledByMemberID INT NULL,
        FulfilledDate DATETIME NULL
      )
    END
  `);
}

async function getActiveMembers(pool, excludeMemberId = null) {
  const request = pool.request();
  let excludeSql = "";
  if (excludeMemberId) {
    request.input("ExcludeMemberId", sql.Int, Number(excludeMemberId));
    excludeSql = "AND m.MemberID <> @ExcludeMemberId";
  }
  const result = await request.query(`
    SELECT
      m.MemberID AS memberId,
      ISNULL(m.MemberName, '') AS memberName,
      ISNULL(p.PlayerID, '') AS playerId
    FROM dbo.tbl_MemberMaster m
    LEFT JOIN dbo.tbl_OneSignalPlayers p ON p.MemberID = m.MemberID
      AND NOT EXISTS (SELECT 1 FROM dbo.tbl_OneSignalPlayers other
        WHERE other.PlayerID = p.PlayerID AND other.MemberID <> p.MemberID)
    WHERE UPPER(LTRIM(RTRIM(ISNULL(m.IsActive, '')))) IN ('YES', '1', 'TRUE')
      ${excludeSql}
  `);
  return result.recordset || [];
}

async function createNotificationForMembers(pool, title, message, targetMembers) {
  if (!Array.isArray(targetMembers) || targetMembers.length === 0) {
    return { notificationId: null, insertedCount: 0, playerIds: [] };
  }
  const notificationResult = await pool
    .request()
    .input("NotificationType", sql.NVarChar(200), title)
    .input("NotificationMsg", sql.NVarChar(sql.MAX), message)
    .query(`
      INSERT INTO dbo.tbl_Notification (NotificationType, NotificationMsg)
      OUTPUT INSERTED.NotificationID AS notificationId
      VALUES (@NotificationType, @NotificationMsg)
    `);

  const notificationId = notificationResult.recordset[0].notificationId;
  const playerIds = targetMembers.map(member => member.playerId);
  const memberIds = [...new Set(targetMembers.map(member => Number(member.memberId)))];
  const chunkSize = 800;

  for (let i = 0; i < memberIds.length; i += chunkSize) {
    const chunk = memberIds.slice(i, i + chunkSize);
    const request = pool.request();
    request.input("NotificationID", sql.Int, notificationId);
    const values = [];

    chunk.forEach((memberId, index) => {
      const key = `MemberID${index}`;
      request.input(key, sql.Int, memberId);
      values.push(`(@NotificationID, @${key}, GETDATE(), 0)`);
    });

    if (values.length > 0) {
      await request.query(`
        INSERT INTO dbo.tbl_NotificationDetail
          (NotificationID, MemberID, NotificationDate, IsRead)
        VALUES ${values.join(",")}
      `);
    }
  }
  return { notificationId, insertedCount: memberIds.length, playerIds };
}

async function createNotificationForOneMember(pool, memberId, title, message) {
  return createNotificationForMembers(pool, title, message, [{ memberId, playerId: "" }]);
}

async function columnExists(pool, tableName, columnNames) {
  const result = await pool.request().query(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = '${tableName}'
  `);
  const columns = new Set((result.recordset || []).map((row) => String(row.COLUMN_NAME || "").toLowerCase()));
  for (const col of columnNames) {
    if (columns.has(String(col).toLowerCase())) { return col; }
  }
  return null;
}

exports.getNotifications = async (req, res) => {
  try {
    const memberId = req.user.memberId;
    const pool = await poolPromise;
    const result = await pool
      .request()
      .input("memberId", sql.Int, memberId)
      .query(`
        SELECT
          d.NotificationDetID AS id,
          ISNULL(m.NotificationType, 'Notification') AS title,
          m.NotificationMsg AS message,
          d.NotificationDate AS date,
          ISNULL(d.IsRead, 0) AS isRead
        FROM dbo.tbl_NotificationDetail d
        INNER JOIN dbo.tbl_Notification m ON d.NotificationID = m.NotificationID
        WHERE d.MemberID = @memberId
        ORDER BY d.NotificationDate DESC
      `);
    return res.status(200).json({ success: true, isSuccess: true, data: result.recordset || [] });
  } catch (err) {
    console.error("🔥 Get Notifications Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.markAsRead = async (req, res) => {
  try {
    const memberId = req.user.memberId;
    const pool = await poolPromise;
    await pool
      .request()
      .input("memberId", sql.Int, memberId)
      .query(`
        UPDATE dbo.tbl_NotificationDetail SET IsRead = 1
        WHERE MemberID = @memberId AND (IsRead = 0 OR IsRead IS NULL)
      `);
    return res.status(200).json({ success: true, isSuccess: true, message: "Marked as read" });
  } catch (err) {
    console.error("🔥 Mark Read Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

// CREATE SPECIFIC ASK WITH DUPLICATE PROTECTION FLOW
exports.createSpecificAsk = async (req, res) => {
  try {
    const fromMemberId = Number(req.user.memberId);
    const askText = String(req.body.askText || "").trim();
    const category = String(req.body.category || "").trim();
    const isConfirmedSecond = req.body.isConfirmedSecond === true;

    if (!askText) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Specific ask is required." });
    }

    const pool = await poolPromise;
    await ensureSpecificAskTable(pool);

    // 🚀 DUPLICATE PROTECTION SAFETY CHECK
    if (!isConfirmedSecond) {
      const liveAskCheck = await pool.request()
        .input("FromMemberID", sql.Int, fromMemberId)
        .query(`
          SELECT TOP 1 AskID FROM dbo.tbl_SpecificAsk 
          WHERE FromMemberID = @FromMemberID AND UPPER(LTRIM(RTRIM(Status))) = 'OPEN'
        `);

      if (liveAskCheck.recordset && liveAskCheck.recordset.length > 0) {
        return res.status(200).json({
          success: true,
          isSuccess: true,
          hasExistingOpenAsk: true,
          message: "Already your ask is live. Do you want to submit a second specific ask?"
        });
      }
    }

    const senderResult = await pool
      .request()
      .input("MemberID", sql.Int, fromMemberId)
      .query(`SELECT TOP 1 ISNULL(MemberName, '') AS memberName, ISNULL(Category, '') AS category FROM dbo.tbl_MemberMaster WHERE MemberID = @MemberID`);

    const sender = senderResult.recordset[0] || {};
    const senderName = sender.memberName || "A member";
    const finalCategory = category || sender.category || "";

    const askResult = await pool
      .request()
      .input("FromMemberID", sql.Int, fromMemberId)
      .input("AskText", sql.NVarChar(sql.MAX), askText)
      .input("Category", sql.NVarChar(250), finalCategory)
      .query(`
        INSERT INTO dbo.tbl_SpecificAsk (FromMemberID, AskText, Category, Status, CreatedDate)
        OUTPUT INSERTED.AskID AS askId
        VALUES (@FromMemberID, @AskText, @Category, 'OPEN', GETDATE())
      `);

    const askId = askResult.recordset[0].askId;
    const targetMembers = await getActiveMembers(pool, fromMemberId);
    const title = "Specific Ask";
    const message = `${senderName} asked: ${askText}`;

    const notification = await createNotificationForMembers(pool, title, message, targetMembers);
    await sendPushToSubscriptions(notification.playerIds, title, message);

    return res.status(200).json({
      success: true,
      isSuccess: true,
      hasExistingOpenAsk: false,
      message: "Specific ask sent to all members.",
      data: { askId, notifiedMembers: notification.insertedCount }
    });
  } catch (err) {
    console.error("🔥 Create Specific Ask Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.getOpenSpecificAsks = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const pool = await poolPromise;
    await ensureSpecificAskTable(pool);
    const result = await pool
      .request()
      .input("MemberID", sql.Int, memberId)
      .query(`
        SELECT TOP 100
          a.AskID AS askId, a.FromMemberID AS fromMemberId,
          ISNULL(m.MemberName, CONCAT('Member #', a.FromMemberID)) AS memberName,
          ISNULL(m.BusinessName, '') AS company, ISNULL(m.Category, ISNULL(a.Category, '')) AS memberCategory,
          ISNULL(m.Chapter, '') AS chapter, ISNULL(m.PhoneNo, '') AS phone, ISNULL(m.Email, '') AS email,
          ISNULL(a.Category, ISNULL(m.Category, '')) AS askCategory, ISNULL(a.AskText, '') AS askText,
          ISNULL(a.Status, 'OPEN') AS status, a.CreatedDate AS createdDate,
          a.FulfilledByMemberID AS fulfilledByMemberId, a.FulfilledDate AS fulfilledDate
        FROM dbo.tbl_SpecificAsk a
        LEFT JOIN dbo.tbl_MemberMaster m ON CONVERT(VARCHAR(50), m.MemberID) = CONVERT(VARCHAR(50), a.FromMemberID)
        WHERE CONVERT(VARCHAR(50), a.FromMemberID) <> CONVERT(VARCHAR(50), @MemberID) AND UPPER(LTRIM(RTRIM(ISNULL(a.Status, 'OPEN')))) = 'OPEN'
        ORDER BY a.CreatedDate DESC
      `);
    return res.status(200).json({ success: true, isSuccess: true, data: result.recordset || [] });
  } catch (err) {
    console.error("🔥 Get Open Specific Asks Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.getMySpecificAsks = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const pool = await poolPromise;
    await ensureSpecificAskTable(pool);
    const result = await pool
      .request()
      .input("MemberID", sql.Int, memberId)
      .query(`
        SELECT TOP 100
          a.AskID AS askId, a.FromMemberID AS fromMemberId,
          ISNULL(owner.MemberName, CONCAT('Member #', a.FromMemberID)) AS memberName,
          ISNULL(owner.BusinessName, '') AS company, ISNULL(owner.Category, ISNULL(a.Category, '')) AS memberCategory,
          ISNULL(owner.Chapter, '') AS chapter, ISNULL(owner.PhoneNo, '') AS phone, ISNULL(owner.Email, '') AS email,
          ISNULL(a.Category, ISNULL(owner.Category, '')) AS askCategory, ISNULL(a.AskText, '') AS askText,
          ISNULL(a.Status, 'OPEN') AS status, a.CreatedDate AS createdDate, a.FulfilledByMemberID AS fulfilledByMemberId,
          ISNULL(doneBy.MemberName, '') AS fulfilledByMemberName, ISNULL(doneBy.BusinessName, '') AS fulfilledByCompany, a.FulfilledDate AS fulfilledDate
        FROM dbo.tbl_SpecificAsk a
        LEFT JOIN dbo.tbl_MemberMaster owner ON CONVERT(VARCHAR(50), owner.MemberID) = CONVERT(VARCHAR(50), a.FromMemberID)
        LEFT JOIN dbo.tbl_MemberMaster doneBy ON CONVERT(VARCHAR(50), doneBy.MemberID) = CONVERT(VARCHAR(50), a.FulfilledByMemberID)
        WHERE CONVERT(VARCHAR(50), a.FromMemberID) = CONVERT(VARCHAR(50), @MemberID) AND UPPER(LTRIM(RTRIM(ISNULL(a.Status, 'OPEN')))) <> 'DELETED'
        ORDER BY a.CreatedDate DESC
      `);
    return res.status(200).json({ success: true, isSuccess: true, data: result.recordset || [] });
  } catch (err) {
    console.error("🔥 Get My Specific Asks Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.editSpecificAsk = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const askId = Number(req.body.askId);
    const askText = String(req.body.askText || "").trim();
    const category = String(req.body.category || "").trim();
    if (!askId || !askText) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Ask ID and text are required." });
    }
    const pool = await poolPromise;
    await ensureSpecificAskTable(pool);
    const updateResult = await pool
      .request()
      .input("AskID", sql.Int, askId)
      .input("MemberID", sql.Int, memberId)
      .input("AskText", sql.NVarChar(sql.MAX), askText)
      .input("Category", sql.NVarChar(250), category)
      .query(`
        UPDATE dbo.tbl_SpecificAsk SET AskText = @AskText, Category = CASE WHEN @Category = '' THEN Category ELSE @Category END
        WHERE AskID = @AskID AND FromMemberID = @MemberID AND UPPER(LTRIM(RTRIM(ISNULL(Status, 'OPEN')))) = 'OPEN'
      `);
    if (!updateResult.rowsAffected || updateResult.rowsAffected[0] === 0) {
      return res.status(404).json({ success: false, isSuccess: false, message: "Open ask not found or you cannot edit it." });
    }
    return res.status(200).json({ success: true, isSuccess: true, message: "Ask updated successfully." });
  } catch (err) {
    console.error("🔥 Edit Specific Ask Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.fulfillSpecificAsk = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const askId = Number(req.body.askId);
    if (!askId) { return res.status(400).json({ success: false, isSuccess: false, message: "Ask ID is required." }); }
    const pool = await poolPromise;
    await ensureSpecificAskTable(pool);
    const updateResult = await pool
      .request()
      .input("AskID", sql.Int, askId)
      .input("MemberID", sql.Int, memberId)
      .query(`
        UPDATE dbo.tbl_SpecificAsk SET Status = 'FULFILLED', FulfilledByMemberID = @MemberID, FulfilledDate = GETDATE()
        WHERE AskID = @AskID AND FromMemberID = @MemberID AND UPPER(LTRIM(RTRIM(ISNULL(Status, 'OPEN')))) = 'OPEN'
      `);
    if (!updateResult.rowsAffected || updateResult.rowsAffected[0] === 0) {
      return res.status(404).json({ success: false, isSuccess: false, message: "Open ask not found or you cannot fulfill it." });
    }
    return res.status(200).json({ success: true, isSuccess: true, message: "Ask marked as fulfilled." });
  } catch (err) {
    console.error("🔥 Fulfill Specific Ask Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};
exports.deleteSpecificAsk = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const askId = Number(req.body.askId);
    if (!askId) { return res.status(400).json({ success: false, isSuccess: false, message: "Ask ID is required." }); }
    
    const pool = await poolPromise;
    await ensureSpecificAskTable(pool);
    
    // 🚀 FIXED: Hard delete from the database instead of just changing the status
    const deleteResult = await pool.request()
      .input("AskID", sql.Int, askId)
      .input("MemberID", sql.Int, memberId)
      .query(`DELETE FROM dbo.tbl_SpecificAsk WHERE AskID = @AskID AND FromMemberID = @MemberID`);
      
    if (deleteResult.rowsAffected[0] === 0) {
      return res.status(404).json({ success: false, isSuccess: false, message: "Ask not found or already deleted." });
    }
    
    return res.status(200).json({ success: true, isSuccess: true, message: "Ask permanently deleted from database." });
  } catch (err) {
    console.error("🚨 Delete Specific Ask Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.remindSpecificAsk = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const askId = Number(req.body.askId);
    if (!askId) { return res.status(400).json({ success: false, isSuccess: false, message: "Ask ID is required." }); }
    const pool = await poolPromise;
    await ensureSpecificAskTable(pool);
    const askResult = await pool
      .request()
      .input("AskID", sql.Int, askId)
      .input("MemberID", sql.Int, memberId)
      .query(`
        SELECT TOP 1 a.AskID AS askId, a.AskText AS askText, ISNULL(m.MemberName, '') AS memberName
        FROM dbo.tbl_SpecificAsk a
        LEFT JOIN dbo.tbl_MemberMaster m ON CONVERT(VARCHAR(50), m.MemberID) = CONVERT(VARCHAR(50), a.FromMemberID)
        WHERE a.AskID = @AskID AND CONVERT(VARCHAR(50), a.FromMemberID) = CONVERT(VARCHAR(50), @MemberID) AND UPPER(LTRIM(RTRIM(ISNULL(a.Status, 'OPEN')))) = 'OPEN'
      `);
    if (askResult.recordset.length === 0) {
      return res.status(404).json({ success: false, isSuccess: false, message: "Open ask not found or already fulfilled." });
    }
    const ask = askResult.recordset[0];
    const targetMembers = await getActiveMembers(pool, memberId);
    const title = "Specific Ask Reminder";
    const message = `${ask.memberName || "A member"} still needs help: ${ask.askText}`;
    const notification = await createNotificationForMembers(pool, title, message, targetMembers);
    await sendPushToSubscriptions(notification.playerIds, title, message);
    return res.status(200).json({ success: true, isSuccess: true, message: "Reminder sent to all members.", data: { askId, notifiedMembers: notification.insertedCount } });
  } catch (err) {
    console.error("🔥 Remind Specific Ask Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.runBirthdayNotifications = async (req, res) => {
  try {
    const pool = await poolPromise;
    const dobColumn = await columnExists(pool, "tbl_MemberMaster", ["DOB", "DateOfBirth", "BirthDate", "Birthday"]);
    if (!dobColumn) {
      return res.status(200).json({ success: true, isSuccess: true, message: "No DOB column found. Birthday automation skipped.", data: [] });
    }
    const birthdayMembers = await pool.request().query(`
      SELECT MemberID AS memberId, ISNULL(MemberName, '') AS memberName FROM dbo.tbl_MemberMaster
      WHERE UPPER(LTRIM(RTRIM(ISNULL(IsActive, '')))) IN ('YES', '1', 'TRUE') AND [${dobColumn}] IS NOT NULL AND MONTH([${dobColumn}]) = MONTH(GETDATE()) AND DAY([${dobColumn}]) = DAY(GETDATE())
    `);
    const birthdays = birthdayMembers.recordset || [];
    if (birthdays.length === 0) { return res.status(200).json({ success: true, isSuccess: true, message: "No birthdays today.", data: [] }); }
    const targetMembers = await getActiveMembers(pool);
    const sent = [];
    for (const birthdayMember of birthdays) {
      const message = `🎂 Today is ${birthdayMember.memberName}'s birthday. Wish them a happy birthday!`;
      const duplicateCheck = await pool.request().input("Message", sql.NVarChar(sql.MAX), message)
        .query(`SELECT TOP 1 n.NotificationID FROM dbo.tbl_Notification n INNER JOIN dbo.tbl_NotificationDetail d ON d.NotificationID = n.NotificationID WHERE n.NotificationType = 'Birthday Reminder' AND n.NotificationMsg = @Message AND CAST(d.NotificationDate AS DATE) = CAST(GETDATE() AS DATE)`);
      if (duplicateCheck.recordset.length > 0) { continue; }
      const notification = await createNotificationForMembers(pool, "Birthday Reminder", message, targetMembers);
      await sendPushToSubscriptions(notification.playerIds, "Birthday Reminder", message);
      sent.push({ memberId: birthdayMember.memberId, memberName: birthdayMember.memberName, notifiedMembers: notification.insertedCount });
    }
    return res.status(200).json({ success: true, isSuccess: true, message: "Birthday notifications processed.", data: sent });
  } catch (err) {
    console.error("🔥 Birthday Notification Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};