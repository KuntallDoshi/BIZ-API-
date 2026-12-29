const { poolPromise, sql } = require("../../config/db");
const { getLeagueAward, getRules, isLeagueOpen } = require('../../features/league/leagueService');
const {
  ensureScratchSchema, issueCardForApproval,
  reserveClaimedCard, redeemReservedCard,
} = require('../../features/scratch_cards/scratchService');
const { getScratchMemberName, notifyScratchCardIssued } =
  require('../../features/scratch_cards/scratchNotifications');
const { sendPushToMember } = require("../../utils/oneSignal");
const { notifyMember, notifyActivityApproval } = require('../../features/notifications/memberNotification');
const { dailyEntryLimitMessage, businessApprovalLimitMessage, hasEntryToday } = require('../../features/league/dailyEntryLimit');

const isValidNumberId = (value) => {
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

const normalizeBusinessType = (value) => {
  return String(value || "").trim().replace(/\s+/g, " ").toUpperCase();
};

const isApprovedStatus = (value) => {
  const status = String(value || "").trim().toUpperCase();
  return status === "YES" || status === "1" || status === "TRUE";
};

exports.submitBusiness = async (req, res) => {
  let transaction;
  try {
    const fromMemberId = Number(req.user.memberId);
    const { toMemberId, date, amount, referalName, referalMobile, rewardCardId } = req.body;
    if (rewardCardId != null && !Number.isSafeInteger(Number(rewardCardId)))
      return res.status(400).json({ success: false, message: 'Invalid reward card.' });
    if (!isValidNumberId(fromMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidNumberId(toMemberId)) {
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
        message: "You cannot give business to yourself.",
      });
    }
    const businessAmount = safeAmount(amount);
    if (businessAmount <= 0) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Business amount must be greater than 0.",
      });
    }
    const businessDate = toDateOnlyString(date || new Date());
    if (!businessDate || !isValidDateOnly(businessDate)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Valid business date is required in YYYY-MM-DD format.",
      });
    }
    if (businessDate !== getIndiaToday()) {
      return res.status(400).json({ success: false, isSuccess: false,
        message: "Only today's date is allowed. Please select today's date." });
    }
    const pool = await poolPromise;
    const leagueOpen = isLeagueOpen(await getRules(pool));
    if (rewardCardId != null && !leagueOpen)
      return res.status(409).json({ success: false, message: 'Rewards are available only during the active league.' });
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
    if (leagueOpen || rewardCardId != null) {
      if (rewardCardId != null) await ensureScratchSchema(pool);
      transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    }
    if (transaction && leagueOpen) {
      const duplicate = await hasEntryToday(transaction, sql, {
        type: 'BUSINESS', fromMemberId, toMemberId: Number(toMemberId),
      });
      if (duplicate) {
        await transaction.rollback(); transaction = null;
        return res.status(409).json({ success: false, isSuccess: false,
          message: dailyEntryLimitMessage('BUSINESS') });
      }
    }
    const insertResult = await (transaction ? new sql.Request(transaction) : pool.request())
      .input("fromMemberId", sql.Decimal(18, 0), fromMemberId)
      .input("toMemberId", sql.Decimal(18, 0), Number(toMemberId))
      .input("businessType", sql.VarChar(50), "Business Given")
      .input("amount", sql.Decimal(18, 2), businessAmount)
      .input("seedBusinessDate", sql.Date, businessDate)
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
          CreatedDate,
          IsApproved,
          Points,
          MultiplyBy,
          Score,
          ReferalName,
          ReferalMobile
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
          DATEADD(MINUTE, 330, SYSUTCDATETIME()),
          'No',
          0,
          1,
          0,
          @referalName,
          @referalMobile
        )
      `);
    const inserted = insertResult.recordset?.[0];
    if (rewardCardId != null) {
      const reserved = await reserveClaimedCard(transaction, {
        cardId: Number(rewardCardId),
        recipientMemberId: fromMemberId,
        sponsorMemberId: Number(toMemberId),
        businessId: Number(inserted.SeedBusinessID),
      });
      if (!reserved) {
        await transaction.rollback(); transaction = null;
        return res.status(409).json({ success: false, message: 'This reward is unavailable, expired, or belongs to another sponsor.' });
      }
      await transaction.commit(); transaction = null;
    }
    if (transaction) {
      await transaction.commit();
      transaction = null;
    }
    res.status(201).json({
      success: true,
      isSuccess: true,
      message: "Business submitted successfully!",
      data: {
        seedBusinessID: inserted?.SeedBusinessID ? Number(inserted.SeedBusinessID) : null,
        seedBusinessDate: inserted?.SeedBusinessDate || businessDate,
        rewardCardId: rewardCardId == null ? null : Number(rewardCardId),
      },
    });
    try {
      const senderName = req.user.name || "A member";
      sendPushToMember(
        Number(toMemberId),
        "New Business Received! 💼",
        `${senderName} just gave you business worth ₹${businessAmount}. Tap to approve it!`
      );
    } catch (pushErr) {
      console.log(`Push Notification skipped: ${pushErr.message}`);
    }
  } catch (err) {
    if (transaction) {
      try { await transaction.rollback(); } catch (_) {}
    }
    console.error("Business Submit Error:", err);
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

exports.getBusinessList = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    if (!isValidNumberId(memberId)) {
      return res.status(401).json({
        isSuccess: false,
        success: false,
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
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', ''))
            IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB')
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
    const allBiz = result.recordset || [];
    const approved = [];
    const pending = [];
    allBiz.forEach((b) => {
      const isApproved = isApprovedStatus(b.isApprovedRaw);
      const item = {
        seedBusinessID: Number(b.seedBusinessID || 0),
        memberName: b.memberName,
        seedBusinessDate: b.rawDate,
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
    return res.status(200).json({
      isSuccess: true,
      success: true,
      message: "Data fetched Successfully",
      data: {
        count: allBiz.length,
        approved,
        pending,
      },
    });
  } catch (err) {
    console.error("Business List Error:", err);
    return res.status(500).json({
      isSuccess: false,
      success: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.approveBusiness = async (req, res) => {
  let transaction;
  try {
    const pool = await poolPromise;
    await ensureScratchSchema(pool);
    const toMemberId = Number(req.user?.memberId);
    const businessId = Number(
      req.body?.businessId ??
        req.body?.businessID ??
        req.body?.BusinessID ??
        req.body?.seedBusinessID ??
        req.body?.SeedBusinessID
    );
    if (!isValidNumberId(toMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidNumberId(businessId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Business ID is required.",
      });
    }
    transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const getBiz = await new sql.Request(transaction)
      .input("businessId", sql.Decimal(18, 0), businessId)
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
        WHERE b.SeedBusinessID = @businessId
          AND b.ToMemberID = @toMemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', ''))
              IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB')
      `);
    if (getBiz.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({
        success: false,
        isSuccess: false,
        message: "Record not found or you are not the receiver.",
      });
    }
    const record = getBiz.recordset[0];
    if (isApprovedStatus(record.IsApproved)) {
      await transaction.rollback();
      return res.status(409).json({
        success: false,
        isSuccess: false,
        message: "This business is already approved.",
      });
    }
    const fromMemberId = Number(record.FromMemberID);
    const amount = safeAmount(record.Amount);
    const leagueRules = await getRules(pool);
    if (isLeagueOpen(leagueRules)) {
      const duplicate = await hasEntryToday(transaction, sql, {
        type: 'BUSINESS', fromMemberId, toMemberId, excludeEntryId: businessId,
        entryDate: record.SeedBusinessDate, approvedOnly: true,
      });
      if (duplicate) {
        await transaction.rollback(); transaction = null;
        return res.status(409).json({ success: false, isSuccess: false,
          message: businessApprovalLimitMessage(record.SeedBusinessDate) });
      }
    }

    const award = await getLeagueAward(pool, fromMemberId, {
      type: 'business', date: record.CreatedDate || record.SeedBusinessDate,
      boostDate: record.CreatedDate, recipientMemberId: toMemberId, amount,
    });
    const updateResult = await new sql.Request(transaction)
      .input("businessId", sql.Decimal(18, 0), businessId)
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
        WHERE SeedBusinessID = @businessId
          AND ToMemberID = @toMemberId
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES';
      `);
    const updatedRecord = updateResult.recordset?.[0];
    if (!updatedRecord) {
      await transaction.rollback();
      return res.status(409).json({
        success: false,
        isSuccess: false,
        message: "Business approval update failed. Please refresh and try again.",
      });
    }
    const leagueOpen = isLeagueOpen(leagueRules);
    const redeemed = leagueOpen ? await redeemReservedCard(transaction, businessId) : null;
    if (!leagueOpen) await new sql.Request(transaction)
      .input('BusinessID', sql.Decimal(18, 0), businessId)
      .query(`UPDATE dbo.tbl_LeagueScratchCards SET RedemptionBusinessID = NULL
        WHERE RedemptionBusinessID = @BusinessID AND RedeemedAt IS NULL`);
    const issuedCard = await issueCardForApproval(transaction, {
      businessId, recipientMemberId: fromMemberId,
      sponsorMemberId: toMemberId,
      amount,
      isInLeague: award.isInLeague && leagueOpen,
      leagueEndDate: leagueRules.endDate,
    });
    await transaction.commit();
    transaction = null;
    res.status(200).json({
      success: true,
      isSuccess: true,
      message: "Business Approved!",
      earnedScore: award.score,
      data: {
        seedBusinessID: Number(updatedRecord.SeedBusinessID),
        seedBusinessDate: updatedRecord.SeedBusinessDate,
        amount,
        points: award.points,
        multiplyBy: award.multiplyBy,
        score: award.score,
        isInCampaign: award.isInLeague,
        issuedScratchCardId: issuedCard == null ? null : Number(issuedCard.cardId),
        redeemedScratchCardId: redeemed?.cardId == null ? null : Number(redeemed.cardId),
      },
    });
    try {
      const notifications = [
        notifyActivityApproval(pool, fromMemberId,
          "✅ Business Approved", "Your business entry was approved.", award),
      ];
      if (issuedCard) notifications.push(notifyScratchCardIssued(pool, fromMemberId, issuedCard));
      if (redeemed) {
        notifications.push(notifyMember(pool, fromMemberId, 'Sponsor reward used',
          `Your ${redeemed.offerTitle} reward was marked used.`));
        notifications.push(getScratchMemberName(pool, fromMemberId).then(memberName =>
          notifyMember(pool, toMemberId, 'Sponsor reward used',
            `${memberName} used your ${redeemed.offerTitle} reward with this approved business.`)));
      }
      await Promise.all(notifications);
    } catch (pushErr) {
      console.log(`Business approve push skipped: ${pushErr.message}`);
    }
  } catch (err) {
    if (transaction) await transaction.rollback();
    console.error("Business Approve Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.remindBusiness = async (req, res) => {
  try {
    const businessId = Number(req.body.businessId || req.body.seedBusinessID);
    const fromMemberId = Number(req.user.memberId);
    const senderName = req.user.name || "A member";
    if (!isValidNumberId(fromMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidNumberId(businessId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Business ID is required.",
      });
    }
    const pool = await poolPromise;
    const result = await pool
      .request()
      .input("businessId", sql.Decimal(18, 0), businessId)
      .input("fromMemberId", sql.Decimal(18, 0), fromMemberId)
      .query(`
        SELECT
          ToMemberID,
          Amount,
          CONVERT(VARCHAR(10), SeedBusinessDate, 23) AS SeedBusinessDate
        FROM dbo.tbl_SeedBusinessMaster
        WHERE SeedBusinessID = @businessId
          AND FromMemberID = @fromMemberId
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
        "Approval Reminder! ⏰",
        `${senderName} is waiting for you to approve their business of ₹${record.Amount}. Tap here to approve it now!`
      );
    } catch (pushErr) {
      console.log(`Reminder Push skipped: ${pushErr.message}`);
    }
    return res.status(200).json({
      success: true,
      isSuccess: true,
      message: "Reminder sent successfully!",
    });
  } catch (err) {
    console.error("Reminder Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.rejectBusiness = async (req, res) => {
  try {
    const memberId = Number(req.user.memberId);
    const businessId = Number(req.body.businessId || req.body.seedBusinessID);
    if (!isValidNumberId(memberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid logged-in member.",
      });
    }
    if (!isValidNumberId(businessId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Business ID is required.",
      });
    }
    const pool = await poolPromise;
    const getSender = await pool
      .request()
      .input("businessId", sql.Decimal(18, 0), businessId)
      .input("memberId", sql.Decimal(18, 0), memberId)
      .query(`
        SELECT FromMemberID
        FROM dbo.tbl_SeedBusinessMaster
        WHERE SeedBusinessID = @businessId
          AND ToMemberID = @memberId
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
    await ensureScratchSchema(pool);
    await pool
      .request()
      .input("businessId", sql.Decimal(18, 0), businessId)
      .input("memberId", sql.Decimal(18, 0), memberId)
      .query(`
        DELETE FROM dbo.tbl_SeedBusinessMaster
        WHERE SeedBusinessID = @businessId
          AND ToMemberID = @memberId
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, 'No')))) <> 'YES'
      `);
    await pool.request()
      .input('businessId', sql.Decimal(18, 0), businessId)
      .query(`UPDATE dbo.tbl_LeagueScratchCards
        SET RedemptionBusinessID = NULL
        WHERE RedemptionBusinessID = @businessId AND RedeemedAt IS NULL;`);
    res.status(200).json({ 
      success: true,
      isSuccess: true,
      message: "Business deleted successfully!",
    });
    try {
      const receiverName = req.user.name || "A member";
      sendPushToMember(
        fromMemberId,
        "Business Declined ❌",
        `${receiverName} has declined your business entry. The record has been removed.`
      );
    } catch (pushErr) {
      console.log(`Reject Push skipped: ${pushErr.message}`);
    }
  } catch (err) {
    console.error("Business Reject Error:", err);
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.submitBusinessOrReferral = async (req, res) => {
  try {
    const fromMemberId = Number(req.user.memberId);
    const {
      toMemberId,
      businessType,
      amount,
      transactionDate,
      referralName,
      referralMobile,
    } = req.body;
    if (!isValidNumberId(fromMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid authenticated member.",
      });
    }
    if (!isValidNumberId(toMemberId)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Valid toMemberId is required.",
      });
    }
    const businessDate = toDateOnlyString(transactionDate || new Date());
    if (!businessDate || !isValidDateOnly(businessDate)) {
      return res.status(400).json({
        success: false,
        isSuccess: false,
        message: "Valid transactionDate is required in YYYY-MM-DD format.",
      });
    }
    if (businessDate !== getIndiaToday()) {
      return res.status(400).json({ success: false, isSuccess: false,
        message: "Only today's date is allowed. Please select today's date." });
    }
    const pool = await poolPromise;
    await pool
      .request()
      .input("fromMemberId", sql.Numeric(18, 0), fromMemberId)
      .input("toMemberId", sql.Numeric(18, 0), Number(toMemberId))
      .input("businessType", sql.VarChar(50), businessType || "")
      .input("amount", sql.Decimal(18, 2), Number(amount || 0))
      .input("transactionDate", sql.Date, businessDate)
      .input("referralName", sql.VarChar(150), referralName || "")
      .input("referralMobile", sql.VarChar(30), referralMobile || "")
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
          IsApproved
        )
        VALUES
        (
          @fromMemberId,
          @toMemberId,
          @businessType,
          @amount,
          @transactionDate,
          @referralName,
          @referralMobile,
          DATEADD(MINUTE, 330, SYSUTCDATETIME()),
          'Yes'
        )
      `);
    return res.status(201).json({
      success: true,
      isSuccess: true,
      message: `${businessType} logged successfully!`,
      data: {
        seedBusinessDate: businessDate,
      },
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.getMyTransactions = async (req, res) => {
  try {
    const myMemberId = Number(req.user.memberId);
    if (!isValidNumberId(myMemberId)) {
      return res.status(401).json({
        success: false,
        isSuccess: false,
        message: "Invalid authenticated member.",
      });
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
          CONVERT(VARCHAR(10), b.SeedBusinessDate, 23) AS SeedBusinessDate,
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
        WHERE
          (b.FromMemberID = @myMemberId OR b.ToMemberID = @myMemberId)
          AND UPPER(LTRIM(RTRIM(ISNULL(b.IsApproved, '')))) = 'YES'
        ORDER BY b.SeedBusinessDate DESC, b.SeedBusinessID DESC
      `);
    const history = result.recordset || [];
    const businessGiven = history.filter(
      (item) =>
        item.Direction === "Given" &&
        normalizeBusinessType(item.BusinessType) === "BUSINESS GIVEN"
    );
    const businessReceived = history.filter(
      (item) =>
        item.Direction === "Received" &&
        ["BUSINESS GIVEN", "BUSINESS", "TYFCB"].includes(
          normalizeBusinessType(item.BusinessType)
        )
    );
    const referralsGiven = history.filter(
      (item) =>
        item.Direction === "Given" &&
        normalizeBusinessType(item.BusinessType) === "SEED PASS"
    );
    const referralsReceived = history.filter(
      (item) =>
        item.Direction === "Received" &&
        normalizeBusinessType(item.BusinessType) === "SEED PASS"
    );
    return res.status(200).json({
      success: true,
      isSuccess: true,
      data: {
        businessGiven,
        businessReceived,
        referralsGiven,
        referralsReceived,
      },
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      isSuccess: false,
      message: "Server Error",
      error: err.message,
    });
  }
};

exports.getAllTables = async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query(`
      SELECT TABLE_NAME
      FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_TYPE = 'BASE TABLE'
      ORDER BY TABLE_NAME ASC
    `);
    const tables = result.recordset.map((row) => row.TABLE_NAME);
    return res.status(200).json({
      success: true,
      isSuccess: true,
      tables,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      isSuccess: false,
      error: err.message,
    });
  }
};
