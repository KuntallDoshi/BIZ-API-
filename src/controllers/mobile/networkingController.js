// src/controllers/mobile/networkingController.js

const { poolPromise, sql } = require("../../config/db");
const { notifyActivityApproval } = require('../../features/notifications/memberNotification');
const { getLeagueAward, getRules, isLeagueOpen } = require('../../features/league/leagueService');
const { sendPushToMember } = require("../../utils/oneSignal");
const { dailyEntryLimitMessage, hasEntryToday } = require('../../features/league/dailyEntryLimit');

const createHttpError = (message, statusCode = 500) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const isValidId = (value) => {
  const id = Number(value);
  return Number.isFinite(id) && id > 0;
};

const safeAmount = (value) => {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return amount;
};

const getLocalDateOnlyString = (dateValue = new Date()) => {
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

const getIndiaToday = () => getLocalDateOnlyString(new Date());

const parseO2ODate = (value) => {
  if (!value) return null;
  const stringValue = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(stringValue)) {
    const date = new Date(`${stringValue}T00:00:00`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatDateDDMMYYYY = (value) => {
  if (!value) return "Unknown Date";
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()}`;
  } catch (e) {
    return String(value);
  }
};

const isApprovedStatus = (value) => {
  const status = String(value || "").trim().toUpperCase();
  return status === "YES" || status === "1" || status === "TRUE";
};

const rollbackSafely = async (transaction) => {
  try {
    if (transaction) await transaction.rollback();
  } catch (error) {
    console.error("O2O rollback failed:", error.message);
  }
};

const sendPushSafely = async (memberId, title, message) => {
  try {
    await Promise.resolve(sendPushToMember(memberId, title, message));
    return true;
  } catch (error) {
    console.error(`Push notification failed for member ${memberId}:`, error.message);
    return false;
  }
};

const getMemberName = async (pool, memberId) => {
  const result = await pool
    .request()
    .input("MemberID", sql.Numeric(18, 0), Number(memberId))
    .query("SELECT TOP 1 MemberName FROM dbo.tbl_MemberMaster WHERE MemberID = @MemberID");
  return result.recordset[0]?.MemberName || "A member";
};

exports.getChapterMembers = async (req, res) => {
  try {
    const chapter = req.query.chapter || "All";
    const rawType = req.query.memberType || req.query.MemberType || "Offline";
    const exactMemberType = String(rawType).trim().toLowerCase();

    const pool = await poolPromise;
    let query = "SELECT MemberID AS memberId, ISNULL(LTRIM(RTRIM(MemberName)), '') AS memberName, ISNULL(LTRIM(RTRIM(BusinessName)), '') AS company, ISNULL(LTRIM(RTRIM(Category)), '') AS category, UPPER(LTRIM(RTRIM(ISNULL(Chapter, '')))) AS chapter, ISNULL(LTRIM(RTRIM(Email)), '') AS email, ISNULL(LTRIM(RTRIM(PhoneNo)), '') AS phone, ISNULL(LTRIM(RTRIM(Address)), '') AS officeAddress, ISNULL(LTRIM(RTRIM(UploadPath)), '') AS uploadPath, ISNULL(LTRIM(RTRIM(CompanyLogo)), '') AS companyLogo, 'Yes' AS isActive FROM dbo.tbl_MemberMaster WHERE UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(IsActive, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) = 'YES'";

    if (exactMemberType === "offline") {
      query += " AND LOWER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(MemberType, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) = 'offline'";
    } else if (exactMemberType === "online") {
      query += " AND LOWER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(MemberType, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) = 'online'";
    }

    if (chapter && String(chapter).toLowerCase() !== "all") {
      query += " AND UPPER(LTRIM(RTRIM(ISNULL(Chapter, '')))) = UPPER(LTRIM(RTRIM(@chapter)))";
    }

    query += " ORDER BY MemberName ASC";
    const request = pool.request();
    if (chapter && String(chapter).toLowerCase() !== "all") {
      request.input("chapter", sql.VarChar(150), chapter);
    }

    const result = await request.query(query);

    return res.status(200).json({
      success: true,
      isSuccess: true,
      message: "Get Member Successfully",
      totalRecords: result.recordset.length,
      data: {
        table: result.recordset,
      },
    });
  } catch (err) {
    console.error("Fetch Members Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: err.message,
    });
  }
};

exports.getChapters = async (req, res) => {
  try {
    const rawType = req.query.memberType || req.query.MemberType || "Offline";
    const exactMemberType = String(rawType).trim().toLowerCase();
    const pool = await poolPromise;
    let query = "SELECT DISTINCT UPPER(LTRIM(RTRIM(Chapter))) AS Chapter FROM dbo.tbl_MemberMaster WHERE UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(IsActive, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) = 'YES' AND Chapter IS NOT NULL AND LTRIM(RTRIM(Chapter)) <> ''";
    
    if (exactMemberType === "offline") {
      query += " AND LOWER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(MemberType, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) = 'offline'";
    } else if (exactMemberType === "online") {
      query += " AND LOWER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(MemberType, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')))) = 'online'";
    }
    
    query += " ORDER BY Chapter ASC";
    const result = await pool.request().query(query);
    
    const formattedTable = result.recordset.map((row) => ({
      chapterName: row.Chapter,
      ChapterName: row.Chapter,
      chapter: row.Chapter,
      Chapter: row.Chapter,
    }));
    
    return res.status(200).json({
      success: true,
      isSuccess: true,
      data: {
        table: formattedTable,
      },
    });
  } catch (err) {
    console.error("Fetch Chapters Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: err.message,
    });
  }
};

exports.submitO2O = async (req, res) => {
  let transaction;
  let transactionStarted = false;
  try {
    const pool = await poolPromise;
    const fromMemberId = Number(req.user?.memberId);
    const toMemberId = Number(req.body?.toMemberId ?? req.body?.ToMemberID ?? req.body?.memberId);
    const o2oDate = parseO2ODate(req.body?.o2oDate ?? req.body?.O2ODate ?? req.body?.date);
    const photoValue = req.body?.photo ?? req.body?.Photo ?? null;
    const photo = photoValue ? String(photoValue).trim() : null;

    if (!isValidId(fromMemberId)) {
      return res.status(401).json({ success: false, isSuccess: false, message: "Invalid authenticated member." });
    }
    if (!isValidId(toMemberId)) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Valid toMemberId is required." });
    }
    if (!o2oDate) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Valid O2O date is required." });
    }
    if (getLocalDateOnlyString(o2oDate) !== getIndiaToday()) {
      return res.status(400).json({ success: false, isSuccess: false,
        message: "Only today's date is allowed. Please select today's date." });
    }
    if (fromMemberId === toMemberId) {
      return res.status(400).json({ success: false, isSuccess: false, message: "You cannot add an O2O entry with yourself." });
    }

    const leagueRules = await getRules(pool);

    transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    transactionStarted = true;

    const membersResult = await new sql.Request(transaction)
      .input("FromMemberID", sql.Numeric(18, 0), fromMemberId)
      .input("ToMemberID", sql.Numeric(18, 0), toMemberId)
      .query(`
        SELECT
          SUM(CASE WHEN MemberID = @FromMemberID THEN 1 ELSE 0 END) AS SenderExists,
          SUM(CASE WHEN MemberID = @ToMemberID THEN 1 ELSE 0 END) AS ReceiverExists
        FROM dbo.tbl_MemberMaster WITH (UPDLOCK, HOLDLOCK)
        WHERE MemberID IN (@FromMemberID, @ToMemberID)
          AND UPPER(LTRIM(RTRIM(
            REPLACE(REPLACE(REPLACE(ISNULL(IsActive, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')
          ))) = 'YES'
      `);

    const senderExists = Number(membersResult.recordset?.[0]?.SenderExists || 0);
    const receiverExists = Number(membersResult.recordset?.[0]?.ReceiverExists || 0);

    if (senderExists !== 1 || receiverExists !== 1) {
      await rollbackSafely(transaction);
      transactionStarted = false;
      return res.status(404).json({ success: false, isSuccess: false, message: "Sender or selected member was not found or is inactive." });
    }

    if (isLeagueOpen(leagueRules)) {
      // Lock the sender-to-receiver lookup through commit to prevent duplicate outgoing entries.
      const existing = await new sql.Request(transaction)
        .input("FromMemberID", sql.Numeric(18, 0), fromMemberId)
        .input("ToMemberID", sql.Numeric(18, 0), toMemberId)
        .input("LeagueStart", sql.Date, leagueRules.startDate)
        .input("LeagueEnd", sql.Date, leagueRules.endDate)
        .query(`
          SELECT MAX(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(IsApproved, ''))))
            IN ('YES', '1', 'TRUE') THEN 1 ELSE 0 END) AS Approved
          FROM dbo.tbl_O2OMaster WITH (UPDLOCK, HOLDLOCK)
          WHERE FromMemberID = @FromMemberID AND ToMemberID = @ToMemberID
            AND COALESCE(CreatedDate, O2ODate) >= @LeagueStart
            AND COALESCE(CreatedDate, O2ODate) < DATEADD(day, 1, @LeagueEnd);
        `);
      const approved = existing.recordset[0]?.Approved;
      if (approved != null) {
        await rollbackSafely(transaction);
        transactionStarted = false;
        const message = approved === 1
          ? "Your O2O request to this member was already approved during this league."
          : "Your O2O request to this member is already pending during this league.";
        return res.status(409).json({ success: false, isSuccess: false, message });
      }
    }

    const todayOnlyDate = getLocalDateOnlyString(o2oDate);
    const insertResult = await new sql.Request(transaction)
      .input("FromMemberID", sql.Numeric(18, 0), fromMemberId)
      .input("ToMemberID", sql.Numeric(18, 0), toMemberId)
      .input("O2ODate", sql.Date, todayOnlyDate)
      .input("Photo", sql.VarChar(500), photo)
      .input("Points", sql.Numeric(18, 0), 0)
      .input("IsApproved", sql.VarChar(20), "No")
      .query(`
        INSERT INTO dbo.tbl_O2OMaster
        (FromMemberID, ToMemberID, O2ODate, Photo, Points, CreatedDate, IsApproved)
        OUTPUT
          INSERTED.O2OID, INSERTED.FromMemberID, INSERTED.ToMemberID,
          INSERTED.O2ODate, INSERTED.Points, INSERTED.IsApproved
        VALUES
        (@FromMemberID, @ToMemberID, CAST(@O2ODate AS DATE), @Photo, @Points,
         DATEADD(MINUTE, 330, SYSUTCDATETIME()), @IsApproved)
      `);

    const insertedRecord = insertResult.recordset?.[0];
    if (!insertedRecord) {
      await rollbackSafely(transaction);
      transactionStarted = false;
      return res.status(500).json({ success: false, isSuccess: false, message: "O2O insert failed. Please try again." });
    }

    await transaction.commit();
    transactionStarted = false;

    const senderName = await getMemberName(pool, fromMemberId);
    const notificationSent = await sendPushSafely(
      toMemberId,
      "🤝 New O2O Request",
      `${senderName} has sent you an O2O request. Please review and approve it.`
    );

    return res.status(201).json({
      success: true,
      isSuccess: true,
      message: "O2O request added successfully.",
      data: {
        o2oId: Number(insertedRecord.O2OID),
        fromMemberId: Number(insertedRecord.FromMemberID),
        toMemberId: Number(insertedRecord.ToMemberID),
        o2oDate: insertedRecord.O2ODate,
        points: Number(insertedRecord.Points || 0),
        isApproved: insertedRecord.IsApproved,
        isInLeague: false,
        notificationSent,
      },
    });
  } catch (error) {
    if (transactionStarted && transaction) await rollbackSafely(transaction);
    console.error("submitO2O error:", error);
    return res.status(500).json({ success: false, isSuccess: false, message: "Unable to add O2O request." });
  }
};

exports.getO2OList = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    if (!isValidId(memberId)) {
      return res.status(401).json({ success: false, isSuccess: false, message: "Invalid authenticated member." });
    }
    const pool = await poolPromise;
    const fromDate = req.body.fromDate || req.query.fromDate || null;
    const toDate = req.body.toDate || req.query.toDate || null;
    
    // 🚀 THE FIX: Added `otherMemberId` to exactly match the specific profile viewed
    const result = await pool
      .request()
      .input("memberId", sql.Numeric(18, 0), memberId)
      .input("fromDate", sql.Date, fromDate || null)
      .input("toDate", sql.Date, toDate || null)
      .query(`
        SELECT
          o.O2OID AS o2oId,
          o.O2ODate AS rawDate,
          ISNULL(o.Points, 0) AS points,
          CAST(ISNULL(o.IsApproved, 'No') AS VARCHAR(50)) AS isApprovedRaw,
          CASE
            WHEN o.FromMemberID = @memberId THEN ISNULL(ToMem.MemberName, 'Unknown')
            ELSE ISNULL(FromMem.MemberName, 'Unknown')
          END AS memberName,
          CASE
            WHEN o.FromMemberID = @memberId THEN ISNULL(ToMem.Chapter, 'Unknown')
            ELSE ISNULL(FromMem.Chapter, 'Unknown')
          END AS chapter,
          CASE
            WHEN o.FromMemberID = @memberId THEN 'Given'
            ELSE 'Received'
          END AS direction,
          CASE
            WHEN o.FromMemberID = @memberId THEN o.ToMemberID
            ELSE o.FromMemberID
          END AS otherMemberId
        FROM dbo.tbl_O2OMaster o
        LEFT JOIN dbo.tbl_MemberMaster FromMem ON o.FromMemberID = FromMem.MemberID
        LEFT JOIN dbo.tbl_MemberMaster ToMem ON o.ToMemberID = ToMem.MemberID
        WHERE
          (o.FromMemberID = @memberId OR o.ToMemberID = @memberId)
          AND (@fromDate IS NULL OR CAST(o.O2ODate AS DATE) >= @fromDate)
          AND (@toDate IS NULL OR CAST(o.O2ODate AS DATE) <= @toDate)
        ORDER BY o.O2ODate DESC, o.O2OID DESC
      `);
      
    const approved = [];
    const pending = [];
    
    result.recordset.forEach((o) => {
      const status = String(o.isApprovedRaw || "").trim().toUpperCase();
      const isApproved = status === "YES" || status === "1" || status === "TRUE";
      
      const item = {
        o2oId: o.o2oId,
        otherMemberId: Number(o.otherMemberId || 0), // 🚀 Returned back to flutter
        memberName: o.memberName,
        o2oDate: formatDateDDMMYYYY(o.rawDate),
        isApproved: isApproved ? "Yes" : "No",
        chapter: o.chapter,
        direction: o.direction,
        points: Number(o.points || 0),
      };
      
      if (isApproved) approved.push(item);
      else pending.push(item);
    });
    
    return res.status(200).json({
      success: true,
      isSuccess: true,
      message: "Data fetched Successfully",
      data: {
        count: result.recordset.length,
        approved,
        pending,
      },
    });
  } catch (err) {
    console.error("Get O2O Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.approveO2O = async (req, res) => {
  let transaction;
  try {
    const pool = await poolPromise;
    const loggedInToMemberId = Number(req.user?.memberId);
    const o2oId = Number(req.body?.o2oId ?? req.body?.o2oID ?? req.body?.O2OID ?? req.body?.O2OId);
    
    if (!isValidId(loggedInToMemberId)) {
      return res.status(401).json({ success: false, isSuccess: false, message: "Invalid authenticated member." });
    }
    if (!isValidId(o2oId)) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Valid o2oId is required." });
    }

    transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    const o2oResult = await new sql.Request(transaction)
      .input("O2OID", sql.Numeric(18, 0), o2oId)
      .input("ToMemberID", sql.Numeric(18, 0), loggedInToMemberId)
      .query(`
        SELECT O2OID, FromMemberID, ToMemberID, O2ODate,
          CONVERT(VARCHAR(10), CreatedDate, 23) AS CreatedDate,
          ISNULL(IsApproved, 'No') AS IsApproved, ISNULL(Points, 0) AS Points
        FROM dbo.tbl_O2OMaster WITH (UPDLOCK, HOLDLOCK)
        WHERE O2OID = @O2OID AND ToMemberID = @ToMemberID
      `);

    if (o2oResult.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, isSuccess: false, message: "O2O record not found or you are not allowed to approve it." });
    }

    const record = o2oResult.recordset[0];
    const currentStatus = String(record.IsApproved || "").trim().toUpperCase();

    if (currentStatus === "YES" || currentStatus === "1" || currentStatus === "TRUE") {
      await transaction.rollback();
      return res.status(409).json({ success: false, isSuccess: false, message: "This O2O is already approved." });
    }

    const fromMemberId = Number(record.FromMemberID);
    const toMemberId = Number(record.ToMemberID);

    if (fromMemberId === toMemberId) {
      await transaction.rollback();
      return res.status(400).json({ success: false, isSuccess: false, message: "Self O2O approval is not allowed." });
    }

    const award = await getLeagueAward(pool, fromMemberId, {
      type: 'o2o', date: record.CreatedDate || getLocalDateOnlyString(record.O2ODate),
      recipientMemberId: toMemberId,
    });
    const updateResult = await new sql.Request(transaction)
      .input("O2OID", sql.Numeric(18, 0), o2oId)
      .input("ToMemberID", sql.Numeric(18, 0), loggedInToMemberId)
      .input("Points", sql.Numeric(18, 0), award.score)
      .query(`
        UPDATE dbo.tbl_O2OMaster
        SET IsApproved = 'Yes', Points = @Points
        OUTPUT INSERTED.O2OID, INSERTED.FromMemberID, INSERTED.ToMemberID, INSERTED.O2ODate, INSERTED.IsApproved, INSERTED.Points
        WHERE O2OID = @O2OID AND ToMemberID = @ToMemberID AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES';
      `);

    const updatedRecord = updateResult.recordset?.[0];
    if (!updatedRecord) {
      await transaction.rollback();
      return res.status(409).json({ success: false, isSuccess: false, message: "O2O approval update failed. Please try again." });
    }

    await transaction.commit();

    const receiverName = await getMemberName(pool, toMemberId);
    transaction = null;
    const notificationSent = await notifyActivityApproval(pool, fromMemberId,
      "🤝 O2O Approved", `Your O2O with ${receiverName} was approved successfully.`, award);

    return res.status(200).json({
      success: true,
      isSuccess: true,
      message: "O2O approved successfully.",
      data: {
        o2oId: Number(updatedRecord.O2OID),
        fromMemberId: Number(updatedRecord.FromMemberID),
        toMemberId: Number(updatedRecord.ToMemberID),
        o2oDate: updatedRecord.O2ODate,
        isApproved: updatedRecord.IsApproved,
        earnedScore: award.score,
        points: award.score,
        isInLeague: award.isInLeague,
        notificationSent,
      },
    });
  } catch (error) {
    if (transaction) await transaction.rollback();
    console.error("approveO2O error:", error);
    return res.status(500).json({ success: false, isSuccess: false, message: "Unable to approve O2O request." });
  }
};

exports.rejectO2O = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const o2oId = Number(req.body.o2oId ?? req.body.O2OID);

    if (!isValidId(memberId)) {
      return res.status(401).json({ success: false, isSuccess: false, message: "Invalid authenticated member." });
    }
    if (!isValidId(o2oId)) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Valid o2oId is required." });
    }

    const pool = await poolPromise;
    const getSender = await pool
      .request()
      .input("o2oId", sql.Numeric(18, 0), o2oId)
      .input("memberId", sql.Numeric(18, 0), memberId)
      .query(`
        SELECT FromMemberID
        FROM dbo.tbl_O2OMaster
        WHERE O2OID = @o2oId AND ToMemberID = @memberId AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES'
      `);

    if (getSender.recordset.length === 0) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Could not reject. Ensure you are the receiver and record is pending." });
    }

    const fromMemberId = Number(getSender.recordset[0].FromMemberID);
    await pool
      .request()
      .input("o2oId", sql.Numeric(18, 0), o2oId)
      .input("memberId", sql.Numeric(18, 0), memberId)
      .query(`
        DELETE FROM dbo.tbl_O2OMaster
        WHERE O2OID = @o2oId AND ToMemberID = @memberId AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES'
      `);

    res.status(200).json({ success: true, isSuccess: true, message: "O2O deleted successfully!" });

    try {
      const receiverName = req.user.name || "A member";
      sendPushToMember(fromMemberId, "O2O Declined", `${receiverName} has declined your O2O meeting request. The record has been removed.`);
    } catch (pushErr) {
      console.log(`Reject Push skipped: ${pushErr.message}`);
    }
  } catch (err) {
    console.error("O2O Reject Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.remindO2O = async (req, res) => {
  try {
    const o2oId = Number(req.body.o2oId ?? req.body.O2OID);
    const fromMemberId = Number(req.user.memberId);
    const senderName = req.user.name || "A member";

    if (!isValidId(fromMemberId)) {
      return res.status(401).json({ success: false, isSuccess: false, message: "Invalid authenticated member." });
    }
    if (!isValidId(o2oId)) {
      return res.status(400).json({ success: false, isSuccess: false, message: "Valid o2oId is required." });
    }

    const pool = await poolPromise;
    const result = await pool
      .request()
      .input("o2oId", sql.Numeric(18, 0), o2oId)
      .input("fromMemberId", sql.Numeric(18, 0), fromMemberId)
      .query(`
        SELECT ToMemberID
        FROM dbo.tbl_O2OMaster
        WHERE O2OID = @o2oId AND FromMemberID = @fromMemberId AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES'
      `);

    if (result.recordset.length === 0) {
      return res.status(404).json({ success: false, isSuccess: false, message: "Record not found or already approved." });
    }

    const record = result.recordset[0];
    res.status(200).json({ success: true, isSuccess: true, message: "Reminder sent successfully!" });

    try {
      sendPushToMember(Number(record.ToMemberID), "O2O Approval Reminder! 🔔", `${senderName} is waiting for you to approve your recent O2O meeting. Tap here to verify it!`);
    } catch (pushErr) {
      console.log(`Reminder Push skipped: ${pushErr.message}`);
    }
  } catch (err) {
    console.error("O2O Reminder Error:", err);
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.submitBusinessOrReferral = async (req, res) => {
  let transaction;
  try {
    const fromMemberId = Number(req.user.memberId);
    const { toMemberId, businessType, amount, transactionDate, referralName, referralMobile } = req.body;

    if (!isValidId(fromMemberId)) return res.status(401).json({ success: false, isSuccess: false, message: "Invalid authenticated member." });
    if (!isValidId(toMemberId)) return res.status(400).json({ success: false, isSuccess: false, message: "Valid toMemberId is required." });

    const transactionDay = transactionDate
      ? (typeof transactionDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(transactionDate)
          ? transactionDate
          : getLocalDateOnlyString(transactionDate))
      : getIndiaToday();
    if (!transactionDay || transactionDay !== getIndiaToday()) {
      return res.status(400).json({ success: false, isSuccess: false,
        message: "Only today's date is allowed. Please select today's date." });
    }

    const pool = await poolPromise;
    const entryType = String(businessType).trim().toUpperCase() === 'BUSINESS' ? 'BUSINESS' : 'REFERENCE';
    if (isLeagueOpen(await getRules(pool))) {
      transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      const duplicate = await hasEntryToday(transaction, sql, {
        type: entryType, fromMemberId, toMemberId: Number(toMemberId),
      });
      if (duplicate) {
        await transaction.rollback(); transaction = null;
        return res.status(409).json({ success: false, isSuccess: false,
          message: dailyEntryLimitMessage(entryType) });
      }
    }

    await (transaction ? new sql.Request(transaction) : pool.request())
      .input("fromMemberId", sql.Numeric(18, 0), fromMemberId)
      .input("toMemberId", sql.Numeric(18, 0), Number(toMemberId))
      .input("businessType", sql.VarChar(50), businessType || "")
      .input("amount", sql.Decimal(18, 2), Number(amount || 0))
      .input("transactionDate", sql.Date, transactionDay)
      .input("referralName", sql.VarChar(150), referralName || "")
      .input("referralMobile", sql.VarChar(30), referralMobile || "")
      .query(`
        INSERT INTO dbo.tbl_SeedBusinessMaster
        (FromMemberID, ToMemberID, BusinessType, Amount, SeedBusinessDate, ReferalName, ReferalMobile, CreatedDate, IsApproved)
        VALUES
        (@fromMemberId, @toMemberId, @businessType, @amount, @transactionDate, @referralName, @referralMobile, DATEADD(MINUTE, 330, SYSUTCDATETIME()), 'Yes')
      `);
    if (transaction) { await transaction.commit(); transaction = null; }
    return res.status(201).json({ success: true, isSuccess: true, message: `${businessType} logged successfully!` });
  } catch (err) {
    if (transaction) { try { await transaction.rollback(); } catch (_) {} }
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.getMyTransactions = async (req, res) => {
  try {
    const myMemberId = Number(req.user.memberId);
    if (!isValidId(myMemberId)) {
      return res.status(401).json({ success: false, isSuccess: false, message: "Invalid authenticated member." });
    }

    const pool = await poolPromise;
    const result = await pool
      .request()
      .input("myMemberId", sql.Numeric(18, 0), myMemberId)
      .query(`
        SELECT
          b.SeedBusinessID,
          b.BusinessType,
          b.Amount,
          b.SeedBusinessDate,
          ISNULL(b.ReferalName, '') AS ReferalName,
          ISNULL(b.ReferalMobile, '') AS ReferalMobile,
          b.FromMemberID,
          b.ToMemberID,
          CASE
            WHEN b.FromMemberID = @myMemberId THEN ISNULL(Receiver.MemberName, 'Unknown')
            ELSE ISNULL(Giver.MemberName, 'Unknown')
          END AS OtherPartyName,
          CASE
            WHEN b.FromMemberID = @myMemberId THEN ISNULL(Receiver.CompanyLogo, '')
            ELSE ISNULL(Giver.CompanyLogo, '')
          END AS OtherPartyLogo,
          CASE
            WHEN b.FromMemberID = @myMemberId THEN 'Given'
            ELSE 'Received'
          END AS Direction
        FROM dbo.tbl_SeedBusinessMaster b
        LEFT JOIN dbo.tbl_MemberMaster Giver ON b.FromMemberID = Giver.MemberID
        LEFT JOIN dbo.tbl_MemberMaster Receiver ON b.ToMemberID = Receiver.MemberID
        WHERE (b.FromMemberID = @myMemberId OR b.ToMemberID = @myMemberId)
          AND UPPER(LTRIM(RTRIM(ISNULL(b.IsApproved, '')))) = 'YES'
        ORDER BY b.SeedBusinessDate DESC
      `);

    const history = result.recordset || [];
    const businessGiven = history.filter((item) => item.Direction === "Given" && String(item.BusinessType || "").trim().toUpperCase() === "BUSINESS GIVEN");
    const businessReceived = history.filter((item) => item.Direction === "Received" && ["BUSINESS GIVEN", "BUSINESS", "TYFCB"].includes(String(item.BusinessType || "").trim().toUpperCase()));
    const referralsGiven = history.filter((item) => item.Direction === "Given" && String(item.BusinessType || "").trim().toUpperCase() === "SEED PASS");
    const referralsReceived = history.filter((item) => item.Direction === "Received" && String(item.BusinessType || "").trim().toUpperCase() === "SEED PASS");

    return res.status(200).json({
      success: true,
      isSuccess: true,
      data: { businessGiven, businessReceived, referralsGiven, referralsReceived },
    });
  } catch (err) {
    return res.status(500).json({ success: false, isSuccess: false, message: "Server Error", error: err.message });
  }
};

exports.getAllTables = async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query(`
      SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME ASC
    `);
    const tables = result.recordset.map((row) => row.TABLE_NAME);
    return res.status(200).json({ success: true, isSuccess: true, tables });
  } catch (err) {
    return res.status(500).json({ success: false, isSuccess: false, error: err.message });
  }
};
