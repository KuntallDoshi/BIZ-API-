const { poolPromise, sql } = require("../../config/db");
const { notifyActivityApproval } = require('../../features/notifications/memberNotification');
const { getLeagueAward, getRules, isLeagueOpen } = require('../../features/league/leagueService');
const { dailyEntryLimitMessage, hasEntryToday } = require('../../features/league/dailyEntryLimit');
const { sendPushToMember } = require("../../utils/oneSignal");

const isValidId = (value) => {
  const id = Number(value);
  return Number.isFinite(id) && id > 0;
};

const safeAmount = (value) => {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return amount;
};

const toDateOnlyString = (value = new Date()) => {
  if (!value) return null;
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const isValidDateOnly = (value) => {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
};

const getIndiaToday = () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

const formatDateDDMMYYYY = (value) => {
  if (!value) return "Unknown Date";
  const dateOnly = toDateOnlyString(value);
  if (!dateOnly) return String(value);
  const [year, month, day] = dateOnly.split("-");
  return `${day}-${month}-${year}`;
};

const isApprovedStatus = (value) => {
  const status = String(value || "").trim().toUpperCase();
  return status === "YES" || status === "1" || status === "TRUE";
};

const rollbackSafely = async (transaction) => {
  try {
    if (transaction) {
      await transaction.rollback();
    }
  } catch (error) {
    console.error("Reference rollback failed:", error.message);
  }
};

exports.submitReference = async (req, res) => {
  let transaction;
  try {
    const fromMemberId = Number(req.user.memberId);
    const { toMemberId, date, amount, referalName, referalMobile } = req.body;
    if (!isValidId(fromMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidId(toMemberId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Receiver member is required.",
      });
    }
    if (Number(fromMemberId) === Number(toMemberId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "You cannot give reference to yourself.",
      });
    }
    const referenceAmount = safeAmount(amount);
    if (referenceAmount <= 0) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Reference amount must be greater than 0.",
      });
    }
    const referenceDate = toDateOnlyString(date || new Date());
    if (!referenceDate || !isValidDateOnly(referenceDate)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Valid reference date is required in YYYY-MM-DD format.",
      });
    }
    if (referenceDate !== getIndiaToday()) {
      return res.status(400).json({ success: false, isSuccess: false,
        message: "Only today's date is allowed. Please select today's date." });
    }
    const pool = await poolPromise;
    const memberCheck = await pool
      .request()
      .input("fromMemberId", sql.Decimal(18, 0), fromMemberId)
      .input("toMemberId", sql.Decimal(18, 0), Number(toMemberId))
      .query(`
        SELECT
          FromMem.MemberID AS FromMemberID,
          FromMem.MemberName AS FromMemberName,
          ToMem.MemberID AS ToMemberID,
          ToMem.MemberName AS ToMemberName
        FROM dbo.tbl_MemberMaster FromMem
        CROSS JOIN dbo.tbl_MemberMaster ToMem
        WHERE FromMem.MemberID = @fromMemberId
          AND ToMem.MemberID = @toMemberId
          AND UPPER(LTRIM(RTRIM(
            REPLACE(REPLACE(REPLACE(ISNULL(FromMem.IsActive, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')
          ))) = 'YES'
          AND UPPER(LTRIM(RTRIM(
            REPLACE(REPLACE(REPLACE(ISNULL(ToMem.IsActive, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), '')
          ))) = 'YES'
      `);
    if (memberCheck.recordset.length === 0) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Sender or receiver member is inactive or not found.",
      });
    }
    const leagueOpen = isLeagueOpen(await getRules(pool));
    if (leagueOpen) {
      transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      const duplicate = await hasEntryToday(transaction, sql, {
        type: 'REFERENCE', fromMemberId, toMemberId: Number(toMemberId),
      });
      if (duplicate) {
        await rollbackSafely(transaction); transaction = null;
        return res.status(409).json({ success: false, isSuccess: false,
          message: dailyEntryLimitMessage('REFERENCE') });
      }
    }
    const insertResult = await (transaction ? new sql.Request(transaction) : pool.request())
      .input("fromMemberId", sql.Decimal(18, 0), fromMemberId)
      .input("toMemberId", sql.Decimal(18, 0), Number(toMemberId))
      .input("businessType", sql.VarChar(50), "Seed Pass")
      .input("amount", sql.Decimal(18, 2), referenceAmount)
      .input("seedBusinessDate", sql.Date, referenceDate)
      .input("referalName", sql.VarChar(150), referalName || "")
      .input("referalMobile", sql.VarChar(30), referalMobile || "")
      .query(`
        INSERT INTO dbo.tbl_SeedBusinessMaster
        (
          FromMemberID,
          ToMemberID,
          BusinessType,
          Amount,
          SeedBusinessDate,
          ReferalName,
          ReferalMobile,
          CreatedDate,
          IsApproved,
          Points,
          MultiplyBy,
          Score
        )
        OUTPUT
          INSERTED.SeedBusinessID,
          CONVERT(VARCHAR(10), INSERTED.SeedBusinessDate, 23) AS SeedBusinessDate
        VALUES
        (
          @fromMemberId,
          @toMemberId,
          @businessType,
          @amount,
          @seedBusinessDate,
          @referalName,
          @referalMobile,
          DATEADD(MINUTE, 330, SYSUTCDATETIME()),
          'No',
          0,
          1,
          0
        )
      `);
    const inserted = insertResult.recordset?.[0];
    if (transaction) { await transaction.commit(); transaction = null; }
    res.status(201).json({
      success: true,
      isSuccess: true,
      message: "Reference submitted successfully!",
      data: {
        seedBusinessID: inserted?.SeedBusinessID ? Number(inserted.SeedBusinessID) : null,
        seedBusinessDate: inserted?.SeedBusinessDate || referenceDate,
      },
    });
    try {
      const senderName = req.user.name || "A member";
      sendPushToMember(
        Number(toMemberId),
        "New Reference Received! 🤝",
        `${senderName} just gave you a reference worth ₹${referenceAmount}. Tap to approve it!`
      );
    } catch (pushErr) {
      console.log(`Reference submit push skipped: ${pushErr.message}`);
    }
  } catch (err) {
    await rollbackSafely(transaction);
    console.error("Reference Submit Error:", err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        isSuccess: false,
        message: "Server Error",
        error: err.message,
      });
    }
  }
};

exports.getReferenceList = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    if (!isValidId(memberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    const pool = await poolPromise;
    const fromDateRaw = req.body.fromDate || req.query.fromDate || null;
    const toDateRaw = req.body.toDate || req.query.toDate || null;
    const fromDate = fromDateRaw ? toDateOnlyString(fromDateRaw) : null;
    const toDate = toDateRaw ? toDateOnlyString(toDateRaw) : null;
    const result = await pool
      .request()
      .input("memberId", sql.Decimal(18, 0), memberId)
      .input("fromDate", sql.Date, fromDate)
      .input("toDate", sql.Date, toDate)
      .query(`
        SELECT
          b.SeedBusinessID AS seedBusinessID,
          ISNULL(b.Amount, 0) AS amount,
          CONVERT(VARCHAR(10), b.SeedBusinessDate, 23) AS rawDate,
          ISNULL(b.ReferalName, '') AS referalName,
          ISNULL(b.ReferalMobile, '') AS referalMobile,
          ISNULL(b.Points, 0) AS points,
          ISNULL(b.MultiplyBy, 1) AS multiplyBy,
          ISNULL(b.Score, 0) AS score,
          CAST(ISNULL(b.IsApproved, 'No') AS VARCHAR(50)) AS isApprovedRaw,
          CASE
            WHEN b.FromMemberID = @memberId THEN ISNULL(ToMem.MemberName, 'Unknown')
            ELSE ISNULL(FromMem.MemberName, 'Unknown')
          END AS memberName,
          CASE
            WHEN b.FromMemberID = @memberId THEN ISNULL(ToMem.Chapter, 'Unknown')
            ELSE ISNULL(FromMem.Chapter, 'Unknown')
          END AS chapter,
          CASE
            WHEN b.FromMemberID = @memberId THEN 'Given'
            ELSE 'Received'
          END AS direction
        FROM dbo.tbl_SeedBusinessMaster b
        LEFT JOIN dbo.tbl_MemberMaster FromMem ON b.FromMemberID = FromMem.MemberID
        LEFT JOIN dbo.tbl_MemberMaster ToMem ON b.ToMemberID = ToMem.MemberID
        WHERE
          (b.FromMemberID = @memberId OR b.ToMemberID = @memberId)
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND (
            @fromDate IS NULL
            OR CAST(b.SeedBusinessDate AS DATE) >= @fromDate
          )
          AND (
            @toDate IS NULL
            OR CAST(b.SeedBusinessDate AS DATE) <= @toDate
          )
        ORDER BY b.SeedBusinessDate DESC, b.SeedBusinessID DESC
      `);
    const allRefs = result.recordset || [];
    const approved = [];
    const pending = [];
    allRefs.forEach((b) => {
      const isApproved = isApprovedStatus(b.isApprovedRaw);
      const item = {
        seedBusinessID: Number(b.seedBusinessID || 0),
        memberName: b.memberName,
        referalName: b.referalName,
        referalMobile: b.referalMobile,
        seedBusinessDate: b.rawDate,
        seedBusinessDateDisplay: formatDateDDMMYYYY(b.rawDate),
        amount: Number(b.amount || 0),
        isApproved: isApproved ? "Yes" : "No",
        chapter: b.chapter,
        direction: b.direction,
        points: Number(b.points || 0),
        multiplyBy: Number(b.multiplyBy || 1),
        score: Number(b.score || 0),
      };
      if (isApproved) approved.push(item);
      else pending.push(item);
    });
    approved.forEach((item, index) => {
      item.srNo = index + 1;
    });
    pending.forEach((item, index) => {
      item.srNo = index + 1;
    });
    return res.status(200).json({
      isSuccess: true,
      success: true,
      message: "Data fetched Successfully",
      data: {
        count: allRefs.length,
        approved,
        pending,
      },
    });
  } catch (err) {
    console.error("Reference List Error:", err);
    return res.status(500).json({
      isSuccess: false,
      success: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.approveReference = async (req, res) => {
  let transaction;
  try {
    const pool = await poolPromise;
    const toMemberId = Number(req.user?.memberId);
    const referenceId = Number(
      req.body?.referenceId ??
        req.body?.referenceID ??
        req.body?.ReferenceID ??
        req.body?.seedBusinessID ??
        req.body?.SeedBusinessID
    );
    if (!isValidId(toMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidId(referenceId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Reference ID is required.",
      });
    }
    transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const getRef = await new sql.Request(transaction)
      .input("referenceId", sql.Decimal(18, 0), referenceId)
      .input("toMemberId", sql.Decimal(18, 0), toMemberId)
      .query(`
        SELECT
          b.SeedBusinessID,
          b.FromMemberID,
          b.ToMemberID,
          CAST(ISNULL(b.Amount, 0) AS DECIMAL(18, 2)) AS Amount,
          CONVERT(VARCHAR(10), b.SeedBusinessDate, 23) AS SeedBusinessDate,
          CONVERT(VARCHAR(10), b.CreatedDate, 23) AS CreatedDate,
          ISNULL(b.IsApproved, 'No') AS IsApproved
        FROM dbo.tbl_SeedBusinessMaster b WITH (UPDLOCK, HOLDLOCK)
        WHERE b.SeedBusinessID = @referenceId
          AND b.ToMemberID = @toMemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', '')) = 'SEEDPASS'
      `);
    if (getRef.recordset.length === 0) {
      await rollbackSafely(transaction);
      return res.status(404).json({
        success: false,
        isSuccess: false,
        message: "Record not found or you are not the receiver.",
      });
    }
    const record = getRef.recordset[0];
    if (isApprovedStatus(record.IsApproved)) {
      await rollbackSafely(transaction);
      return res.status(409).json({
        success: false,
        isSuccess: false,
        message: "This reference is already approved.",
      });
    }
    const fromMemberId = Number(record.FromMemberID);
    const amount = safeAmount(record.Amount);
    const leagueOpen = isLeagueOpen(await getRules(pool));
    if (leagueOpen) {
      const duplicate = await hasEntryToday(transaction, sql, {
        type: 'REFERENCE', fromMemberId, toMemberId, excludeEntryId: referenceId,
      });
      if (duplicate) {
        await rollbackSafely(transaction); transaction = null;
        return res.status(409).json({ success: false, isSuccess: false,
          message: dailyEntryLimitMessage('REFERENCE') });
      }
    }

    const award = await getLeagueAward(pool, fromMemberId, {
      type: 'referral', date: record.CreatedDate || record.SeedBusinessDate,
      boostDate: record.CreatedDate, recipientMemberId: toMemberId, amount,
    });
    const updateResult = await new sql.Request(transaction)
      .input("referenceId", sql.Decimal(18, 0), referenceId)
      .input("toMemberId", sql.Decimal(18, 0), toMemberId)
      .input("points", sql.Int, award.points)
      .input("multiplyBy", sql.Decimal(18, 2), award.multiplyBy)
      .input("score", sql.Int, award.score)
      .query(`
        UPDATE dbo.tbl_SeedBusinessMaster
        SET
          IsApproved = 'Yes',
          Points = @points,
          MultiplyBy = @multiplyBy,
          Score = @score
        OUTPUT
          INSERTED.SeedBusinessID,
          CONVERT(VARCHAR(10), INSERTED.SeedBusinessDate, 23) AS SeedBusinessDate,
          INSERTED.Points,
          INSERTED.MultiplyBy,
          INSERTED.Score,
          INSERTED.IsApproved
        WHERE SeedBusinessID = @referenceId
          AND ToMemberID = @toMemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES';
      `);
    const updatedRecord = updateResult.recordset?.[0];
    if (!updatedRecord) {
      await rollbackSafely(transaction);
      return res.status(409).json({
        success: false,
        isSuccess: false,
        message: "Reference approval update failed. Please refresh and try again.",
      });
    }
    await transaction.commit();
    res.status(200).json({
      success: true,
      isSuccess: true,
      message: "Reference Approved!",
      earnedScore: award.score,
      data: {
        seedBusinessID: Number(updatedRecord.SeedBusinessID),
        seedBusinessDate: updatedRecord.SeedBusinessDate,
        amount,
        points: award.points,
        multiplyBy: award.multiplyBy,
        score: award.score,
        isInCampaign: award.isInLeague,
      },
    });
    try {
      await notifyActivityApproval(pool, fromMemberId,
        "✅ Reference Approved", "Your reference entry was approved.", award);
    } catch (pushErr) {
      console.log(`Reference approve push skipped: ${pushErr.message}`);
    }
  } catch (err) {
    await rollbackSafely(transaction);
    console.error("Reference Approve Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.remindReference = async (req, res) => {
  try {
    const referenceId = Number(req.body.referenceId || req.body.seedBusinessID);
    const fromMemberId = Number(req.user.memberId);
    const senderName = req.user.name || "A member";
    if (!isValidId(fromMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidId(referenceId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Reference ID is required.",
      });
    }
    const pool = await poolPromise;
    const result = await pool
      .request()
      .input("referenceId", sql.Decimal(18, 0), referenceId)
      .input("fromMemberId", sql.Decimal(18, 0), fromMemberId)
      .query(`
        SELECT
          ToMemberID,
          Amount,
          CONVERT(VARCHAR(10), SeedBusinessDate, 23) AS SeedBusinessDate
        FROM dbo.tbl_SeedBusinessMaster
        WHERE SeedBusinessID = @referenceId
          AND FromMemberID = @fromMemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES'
      `);
    if (result.recordset.length === 0) {
      return res.status(404).json({
        success: false,
        isSuccess: false,
        message: "Record not found or already approved.",
      });
    }
    const record = result.recordset[0];
    try {
      sendPushToMember(
        Number(record.ToMemberID),
        "Reference Approval Reminder! ⏰",
        `${senderName} is waiting for you to approve their reference. Tap here to approve it now!`
      );
    } catch (pushErr) {
      console.log(`Reference reminder push skipped: ${pushErr.message}`);
    }
    return res.status(200).json({
      success: true,
      isSuccess: true,
      message: "Reminder sent successfully!",
    });
  } catch (err) {
    console.error("Reference Reminder Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.rejectReference = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const referenceId = Number(req.body.referenceId || req.body.seedBusinessID);
    if (!isValidId(memberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidId(referenceId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Reference ID is required.",
      });
    }
    const pool = await poolPromise;
    const getSender = await pool
      .request()
      .input("referenceId", sql.Decimal(18, 0), referenceId)
      .input("memberId", sql.Decimal(18, 0), memberId)
      .query(`
        SELECT FromMemberID
        FROM dbo.tbl_SeedBusinessMaster
        WHERE SeedBusinessID = @referenceId
          AND ToMemberID = @memberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES'
      `);
    if (getSender.recordset.length === 0) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Could not reject. Ensure you are the receiver and record is pending.",
      });
    }
    const fromMemberId = Number(getSender.recordset[0].FromMemberID);
    await pool
      .request()
      .input("referenceId", sql.Decimal(18, 0), referenceId)
      .input("memberId", sql.Decimal(18, 0), memberId)
      .query(`
        DELETE FROM dbo.tbl_SeedBusinessMaster
        WHERE SeedBusinessID = @referenceId
          AND ToMemberID = @memberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES'
      `);
    res.status(200).json({
      success: true,
      isSuccess: true,
      message: "Reference deleted successfully!",
    });
    try {
      const receiverName = req.user.name || "A member";
      sendPushToMember(
        fromMemberId,
        "Reference Declined ❌",
        `${receiverName} has declined your reference. The record has been removed.`
      );
    } catch (pushErr) {
      console.log(`Reference reject push skipped: ${pushErr.message}`);
    }
  } catch (err) {
    console.error("Reference Reject Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};
