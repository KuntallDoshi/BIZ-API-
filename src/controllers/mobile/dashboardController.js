// src/controllers/mobile/dashboardController.js
const { poolPromise, sql } = require("../../config/db");

exports.getDashboardStats = async (req, res) => {
  try {
    if (!req.user || !req.user.memberId) {
      return res.status(401).json({
        isSuccess: false,
        success: false,
        message: "Invalid Session. Please log out and log back in.",
      });
    }

    const memberId = Number(req.user.memberId);
    const chapter = req.user.chapter || "All";
    const filter = String(req.query.filter || "all").trim().toLowerCase();
    const requestedSuggestionCategory = String(req.query.suggestionCategory || "").trim();
    const pool = await poolPromise;

    const activeMemberCondition = `UPPER(LTRIM(RTRIM(ISNULL(m.IsActive, '')))) IN ('YES', '1', 'TRUE')`;

    let dateFilterBiz = "1=1";
    let dateFilterO2O = "1=1";
    let dateFilterInduction = "1=1";
    let dateFilterVisitor = "1=1";

    if (filter === "weekly") {
      dateFilterBiz =
        "CAST(SeedBusinessDate AS DATE) >= DATEADD(day, -7, CAST(GETDATE() AS DATE))";
      dateFilterO2O =
        "CAST(O2ODate AS DATE) >= DATEADD(day, -7, CAST(GETDATE() AS DATE))";
      dateFilterInduction =
        "CAST(JoiningDate AS DATE) >= DATEADD(day, -7, CAST(GETDATE() AS DATE))";
      dateFilterVisitor =
        "CAST(VisitDate AS DATE) >= DATEADD(day, -7, CAST(GETDATE() AS DATE))";
    } else if (filter === "monthly") {
      dateFilterBiz =
        "CAST(SeedBusinessDate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)";
      dateFilterO2O =
        "CAST(O2ODate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)";
      dateFilterInduction =
        "CAST(JoiningDate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)";
      dateFilterVisitor =
        "CAST(VisitDate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)";
    }

    const currentMonthFilterBiz = `CAST(b.SeedBusinessDate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)`;
    const currentMonthFilterO2O = `CAST(o.O2ODate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)`;
    const currentMonthFilterVisitor = `CAST(v.VisitDate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)`;
    const currentMonthFilterInduction = `CAST(i.JoiningDate AS DATE) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()), 0)`;

    const cleanDbChapter = `UPPER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(ISNULL(Chapter, ''), CHAR(13), ''), CHAR(10), ''), CHAR(9), ''))))`;
    const cleanInputChapter = `UPPER(LTRIM(RTRIM(@Chapter)))`;

    const reqPool = () =>
      pool
        .request()
        .input("MemberId", sql.Decimal(18, 0), memberId)
        .input("Chapter", sql.VarChar(150), chapter);

    // ---------------------------------------------------------
    // SMART SUGGESTION SAFE COLUMN DETECTION
    // This prevents API crash if DB column names differ.
    // ---------------------------------------------------------
    const memberColumnsResult = await pool.request().query(`
      SELECT COLUMN_NAME
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'dbo'
        AND TABLE_NAME = 'tbl_MemberMaster'
    `);

    const memberColumns = new Set(
      (memberColumnsResult.recordset || []).map((row) =>
        String(row.COLUMN_NAME || "").toLowerCase()
      )
    );

    const pickColumn = (candidates) => {
      for (const col of candidates) {
        if (memberColumns.has(String(col).toLowerCase())) {
          return col;
        }
      }
      return null;
    };

    const memberExpr = (alias, col, fallbackSql = "''") => {
      if (!col) return fallbackSql;
      const prefix = alias ? `${alias}.` : "";
      return `ISNULL(${prefix}[${col}], '')`;
    };

    const categoryCol = pickColumn([
      "Category",
      "BusinessCategory",
      "MemberCategory",
    ]);

    const companyCol = pickColumn([
      "CompanyName",
      "BusinessName",
      "Company",
      "FirmName",
    ]);

   const phoneCol = pickColumn([
      "PhoneNo",        // 🚀 ADD THIS EXACT COLUMN NAME HERE
      "Phone",
      "MobileNo",
      "Mobile",
      "MobileNumber",
      "ContactNo",
      "ContactNumber",
      "PhoneNumber",
    ]);
    const cityCol = pickColumn(["City", "CityName"]);

    const officeAddressCol = pickColumn([
      "OfficeAddress",
      "Address",
      "BusinessAddress",
    ]);

    const emailCol = pickColumn([
      "Email",
      "EmailID",
      "EmailId",
      "EmailAddress",
    ]);

    const websiteCol = pickColumn([
      "Website",
      "WebsiteUrl",
      "WebsiteURL",
    ]);

    const uploadPathCol = pickColumn([
      "UploadPath",
      "ProfessionalPhoto",
      "ProfessionalPhotoFileName",
      "Photo",
      "ProfilePhoto",
    ]);

    const companyLogoCol = pickColumn([
      "CompanyLogo",
      "CompanyLogoFileName",
      "Logo",
      "BusinessLogo",
    ]);

    const [
      o2oData,
      bizGivenData,
      bizRecvData,
      refGivenData,
      refRecvData,
      cntInduction,
      cntVisitor,
      topO2O,
      topBizGiven,
      topBizRecv,
      topSeedPass,
      topVisitor,
      topInduction,
      ads,
      meetings,
      trainings,
      events,
      notifs,
      starMonth,
      faceDay,
    ] = await Promise.all([
      reqPool().query(`
        SELECT
          COUNT(O2OID) AS cnt,
          ISNULL(SUM(ISNULL(Points, 0)), 0) AS points
        FROM dbo.tbl_O2OMaster
        WHERE FromMemberID = @MemberId
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${dateFilterO2O}
      `),

      reqPool().query(`
        SELECT
          COUNT(SeedBusinessID) AS cnt,
          ISNULL(SUM(Amount), 0) AS amt,
          ISNULL(SUM(ISNULL(Score, 0)), 0) AS points
        FROM dbo.tbl_SeedBusinessMaster
        WHERE FromMemberID = @MemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB')
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${dateFilterBiz}
      `),

      reqPool().query(`
        SELECT
          COUNT(SeedBusinessID) AS cnt,
          ISNULL(SUM(Amount), 0) AS amt,
          ISNULL(SUM(ISNULL(Score, 0)), 0) AS points
        FROM dbo.tbl_SeedBusinessMaster
        WHERE ToMemberID = @MemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB')
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${dateFilterBiz}
      `),

      reqPool().query(`
        SELECT
          COUNT(SeedBusinessID) AS cnt,
          ISNULL(SUM(Amount), 0) AS amt,
          ISNULL(SUM(ISNULL(Score, 0)), 0) AS points
        FROM dbo.tbl_SeedBusinessMaster
        WHERE FromMemberID = @MemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${dateFilterBiz}
      `),

      reqPool().query(`
        SELECT
          COUNT(SeedBusinessID) AS cnt,
          ISNULL(SUM(Amount), 0) AS amt,
          ISNULL(SUM(ISNULL(Score, 0)), 0) AS points
        FROM dbo.tbl_SeedBusinessMaster
        WHERE ToMemberID = @MemberId
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND UPPER(LTRIM(RTRIM(ISNULL(IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${dateFilterBiz}
      `),

      reqPool().query(`
        SELECT COUNT(InductionID) AS val
        FROM dbo.tbl_InductionHistory
        WHERE Referredby = @MemberId
          AND ${dateFilterInduction}
      `),

      reqPool().query(`
        SELECT COUNT(VisitorID) AS val
        FROM dbo.tbl_VisitorHistory
        WHERE Referredby = @MemberId
          AND ${dateFilterVisitor}
      `),

      reqPool().query(`
        SELECT TOP 5
          m.MemberID AS memberId,
          ISNULL(m.MemberName, '') AS memberName,
          ISNULL(m.UploadPath, '') AS uploadPath,
          ISNULL(m.IsActive, '') AS isActive,
          COUNT(o.O2OID) AS totalCount
        FROM dbo.tbl_MemberMaster m
        INNER JOIN dbo.tbl_O2OMaster o ON m.MemberID = o.FromMemberID
        WHERE (m.Chapter = @Chapter OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all')
          AND ${activeMemberCondition}
          AND UPPER(LTRIM(RTRIM(ISNULL(o.IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${currentMonthFilterO2O}
        GROUP BY m.MemberID, m.MemberName, m.UploadPath, m.IsActive
        ORDER BY totalCount DESC, m.MemberName ASC
      `),

      reqPool().query(`
        SELECT TOP 5
          m.MemberID AS memberId,
          ISNULL(m.MemberName, '') AS memberName,
          ISNULL(m.UploadPath, '') AS uploadPath,
          ISNULL(m.IsActive, '') AS isActive,
          ISNULL(SUM(b.Amount), 0) AS totalCount
        FROM dbo.tbl_MemberMaster m
        INNER JOIN dbo.tbl_SeedBusinessMaster b ON m.MemberID = b.FromMemberID
        WHERE (m.Chapter = @Chapter OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all')
          AND ${activeMemberCondition}
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', '')) IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB')
          AND UPPER(LTRIM(RTRIM(ISNULL(b.IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${currentMonthFilterBiz}
        GROUP BY m.MemberID, m.MemberName, m.UploadPath, m.IsActive
        ORDER BY totalCount DESC, m.MemberName ASC
      `),

      reqPool().query(`
        SELECT TOP 5
          m.MemberID AS memberId,
          ISNULL(m.MemberName, '') AS memberName,
          ISNULL(m.UploadPath, '') AS uploadPath,
          ISNULL(m.IsActive, '') AS isActive,
          ISNULL(SUM(b.Amount), 0) AS totalCount
        FROM dbo.tbl_MemberMaster m
        INNER JOIN dbo.tbl_SeedBusinessMaster b ON m.MemberID = b.ToMemberID
        WHERE (m.Chapter = @Chapter OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all')
          AND ${activeMemberCondition}
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', '')) IN ('BUSINESSGIVEN', 'BUSINESS', 'TYFCB')
          AND UPPER(LTRIM(RTRIM(ISNULL(b.IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${currentMonthFilterBiz}
        GROUP BY m.MemberID, m.MemberName, m.UploadPath, m.IsActive
        ORDER BY totalCount DESC, m.MemberName ASC
      `),

      reqPool().query(`
        SELECT TOP 5
          m.MemberID AS memberId,
          ISNULL(m.MemberName, '') AS memberName,
          ISNULL(m.UploadPath, '') AS uploadPath,
          ISNULL(m.IsActive, '') AS isActive,
          COUNT(b.SeedBusinessID) AS totalCount
        FROM dbo.tbl_MemberMaster m
        INNER JOIN dbo.tbl_SeedBusinessMaster b ON m.MemberID = b.FromMemberID
        WHERE (m.Chapter = @Chapter OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all')
          AND ${activeMemberCondition}
          AND UPPER(REPLACE(LTRIM(RTRIM(ISNULL(b.BusinessType, ''))), ' ', '')) = 'SEEDPASS'
          AND UPPER(LTRIM(RTRIM(ISNULL(b.IsApproved, '')))) IN ('YES', '1', 'TRUE')
          AND ${currentMonthFilterBiz}
        GROUP BY m.MemberID, m.MemberName, m.UploadPath, m.IsActive
        ORDER BY totalCount DESC, m.MemberName ASC
      `),

      reqPool().query(`
        SELECT TOP 5
          m.MemberID AS memberId,
          ISNULL(m.MemberName, '') AS memberName,
          ISNULL(m.UploadPath, '') AS uploadPath,
          ISNULL(m.IsActive, '') AS isActive,
          COUNT(v.VisitorID) AS totalCount
        FROM dbo.tbl_MemberMaster m
        INNER JOIN dbo.tbl_VisitorHistory v ON m.MemberID = v.Referredby
        WHERE (m.Chapter = @Chapter OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all')
          AND ${activeMemberCondition}
          AND ${currentMonthFilterVisitor}
        GROUP BY m.MemberID, m.MemberName, m.UploadPath, m.IsActive
        ORDER BY totalCount DESC, m.MemberName ASC
      `),

      reqPool().query(`
        SELECT TOP 5
          m.MemberID AS memberId,
          ISNULL(m.MemberName, '') AS memberName,
          ISNULL(m.UploadPath, '') AS uploadPath,
          ISNULL(m.IsActive, '') AS isActive,
          COUNT(i.InductionID) AS totalCount
        FROM dbo.tbl_MemberMaster m
        INNER JOIN dbo.tbl_InductionHistory i ON m.MemberID = i.Referredby
        WHERE (m.Chapter = @Chapter OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all')
          AND ${activeMemberCondition}
          AND ${currentMonthFilterInduction}
        GROUP BY m.MemberID, m.MemberName, m.UploadPath, m.IsActive
        ORDER BY totalCount DESC, m.MemberName ASC
      `),

      reqPool().query(`
        SELECT
          AdvertiseID AS advertiseID,
          AdvertiseImg AS advertiseImg
        FROM dbo.tbl_AdvertiseMaster
      `),

      reqPool().query(`
        SELECT
          MeetingID AS meetingID,
          MeetingType AS meetingType,
          Chapter AS chapter,
          CONVERT(VARCHAR(10), MeetingDate, 105) AS meetingDate,
          ISNULL(CAST(MeetingTime AS VARCHAR(50)), '') AS meetingTime,
          Venue AS venue,
          Description AS description,
          MeetingImage AS meetingImage
        FROM dbo.tbl_MeetingMaster
        WHERE UPPER(LTRIM(RTRIM(MeetingType))) IN
          ('MEETING', 'MONTHLY MEETING', 'ALL CHAPTER MEET', 'ALL CHAPTER MEETING')
          AND CAST(MeetingDate AS DATE) >= CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)
          AND (
            ${cleanDbChapter} = ${cleanInputChapter}
            OR ${cleanDbChapter} IN ('ALL CHAPTER MEET', 'ALL CHAPTER MEETING')
            OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all'
          )
        ORDER BY MeetingDate ASC
      `),

      reqPool().query(`
        SELECT
          MeetingID AS meetingID,
          MeetingType AS meetingType,
          Chapter AS chapter,
          CONVERT(VARCHAR(10), MeetingDate, 105) AS meetingDate,
          ISNULL(CAST(MeetingTime AS VARCHAR(50)), '') AS meetingTime,
          Venue AS venue,
          Description AS description,
          MeetingImage AS meetingImage
        FROM dbo.tbl_MeetingMaster
        WHERE MeetingType = 'Training'
          AND CAST(MeetingDate AS DATE) >= CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)
        ORDER BY MeetingDate ASC
      `),

      reqPool().query(`
        SELECT
          EventID AS eventID,
          EventName AS eventName,
          CONVERT(VARCHAR(10), EventDate, 105) AS eventDate,
          EventTime AS eventTime,
          EventAddress AS eventAddress,
          Amount AS amount,
          EventPhoto AS eventPhoto
        FROM dbo.tbl_EventMaster
        WHERE CAST(EventDate AS DATE) >= CAST(GETDATE() AS DATE)
        ORDER BY EventDate ASC
      `),

      reqPool().query(`
        SELECT COUNT(NotificationDetID) AS val
        FROM dbo.tbl_NotificationDetail
        WHERE MemberID = @MemberId
          AND (IsRead = 0 OR IsRead IS NULL)
      `),

      reqPool().query(`
        SELECT TOP 5
          Chapter AS chapter,
          StarOfMonth AS starOfMonth
        FROM dbo.tbl_MeetingMaster
        WHERE StarOfMonth IS NOT NULL
          AND StarOfMonth <> ''
          AND MONTH(MeetingDate) = MONTH(GETDATE())
          AND YEAR(MeetingDate) = YEAR(GETDATE())
          AND (
            ${cleanDbChapter} = ${cleanInputChapter}
            OR ${cleanDbChapter} IN ('ALL CHAPTER MEET', 'ALL CHAPTER MEETING')
            OR LOWER(LTRIM(RTRIM(@Chapter))) = 'all'
          )
        ORDER BY MeetingID DESC
      `),

      reqPool().query(`
        SELECT TOP 1
          MeetingID AS meetingID,
          MeetingType AS meetingType,
          Chapter AS chapter,
          CONVERT(VARCHAR(10), MeetingDate, 105) AS meetingDate,
          ISNULL(CAST(MeetingTime AS VARCHAR(50)), '') AS meetingTime,
          Venue AS venue,
          Description AS description,
          MeetingImage AS meetingImage
        FROM dbo.tbl_MeetingMaster
        WHERE MeetingType = 'Face Of the Day'
          AND MeetingImage IS NOT NULL
          AND MeetingImage <> ''
          AND CAST(MeetingDate AS DATE) >= CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)
        ORDER BY MeetingDate ASC
      `),
    ]);

    // ---------------------------------------------------------
    // SMART SUGGESTIONS
    // Rule:
    // 1. Get logged-in member category.
    // 2. Pick active members from same category.
    // 3. Same chapter members get extra score.
    // 4. Exclude logged-in member.
    // ---------------------------------------------------------
    let loginCategory = "";
    let smartSuggestionMemberList = [];
let smartSuggestionCategoryList = [];
    try {
      const currentMemberInfo = await pool
        .request()
        .input("MemberId", sql.Decimal(18, 0), memberId)
        .query(`
          SELECT TOP 1 ${memberExpr("", categoryCol)} AS category
          FROM dbo.tbl_MemberMaster
          WHERE MemberID = @MemberId
        `);

const defaultLoginCategory = String(
  currentMemberInfo.recordset?.[0]?.category ||
    req.user.category ||
    req.user.Category ||
    ""
).trim();

loginCategory = requestedSuggestionCategory || defaultLoginCategory;

      if (loginCategory && categoryCol) {
        const categoryExpr = memberExpr("m", categoryCol);
        const companyExpr = memberExpr("m", companyCol);
        const phoneExpr = memberExpr("m", phoneCol);
        const cityExpr = memberExpr("m", cityCol);
        const officeAddressExpr = memberExpr("m", officeAddressCol);
        const emailExpr = memberExpr("m", emailCol);
        const websiteExpr = memberExpr("m", websiteCol);
        const uploadPathExpr = memberExpr("m", uploadPathCol || "UploadPath");
        const companyLogoExpr = memberExpr("m", companyLogoCol, uploadPathExpr);

        const smartScoreExpr = `
          80 +
          CASE
            WHEN UPPER(LTRIM(RTRIM(ISNULL(m.Chapter, '')))) = UPPER(LTRIM(RTRIM(@Chapter))) THEN 15
            ELSE 0
          END +
          CASE
            WHEN ${cityExpr} <> '' THEN 5
            ELSE 0
          END
        `;
        const categoryArray = loginCategory.split(',').map(c => c.trim()).filter(c => c);
        let categoryCondition = `1=1`; // Fallback
        
        if (categoryArray.length > 0) {
          // Format for SQL IN clause safely: 'IT', 'MARKETING'
          const inClause = categoryArray.map(c => `'${c.replace(/'/g, "''").toUpperCase()}'`).join(',');
          categoryCondition = `UPPER(LTRIM(RTRIM(${categoryExpr}))) IN (${inClause})`;
        }

const smartSuggestions = await pool
          .request()
          .input("MemberId", sql.Decimal(18, 0), memberId)
          .input("Chapter", sql.VarChar(150), chapter)
       .input("LoginCategory", sql.VarChar(sql.MAX), loginCategory)
          .query(`
            SELECT TOP 10
              m.MemberID AS memberId,
              m.MemberID AS id,
              ISNULL(m.MemberName, '') AS memberName,
              ISNULL(m.MemberName, '') AS name,
              ${companyExpr} AS company,
              ${companyExpr} AS businessName,
              ${categoryExpr} AS category,
              ISNULL(m.Chapter, '') AS chapter,
              ${cityExpr} AS city,
              ${phoneExpr} AS phone,
              ${phoneExpr} AS mobile,
              ${emailExpr} AS email,
              ${officeAddressExpr} AS officeAddress,
              ${websiteExpr} AS website,
              ${uploadPathExpr} AS uploadPath,
              ${uploadPathExpr} AS profileImageUrl,
              ${uploadPathExpr} AS professionalPhotoFileName,
              ${companyLogoExpr} AS companyLogoUrl,
              ${companyLogoExpr} AS companyLogoFileName,
              ISNULL(m.IsActive, '') AS isActive,
              CAST((${smartScoreExpr}) AS INT) AS smartScore,
              CASE
                WHEN UPPER(LTRIM(RTRIM(ISNULL(m.Chapter, '')))) = UPPER(LTRIM(RTRIM(@Chapter)))
                  THEN 'Same category + same chapter'
                ELSE 'Same category as you'
              END AS suggestionReason,
              @LoginCategory AS matchCategory
            FROM dbo.tbl_MemberMaster m
            WHERE m.MemberID <> @MemberId
              AND ${activeMemberCondition}
              AND ${categoryCondition} -- 🚀 UPDATED LINE: Supports multiple categories seamlessly
            ORDER BY smartScore DESC, ISNULL(m.MemberName, '') ASC
          `);
        smartSuggestionMemberList = smartSuggestions.recordset || [];
        let smartSuggestionCategoryList = [];

try {
  if (categoryCol) {
    const categoryListResult = await pool.request().query(`
      SELECT DISTINCT
        ISNULL([${categoryCol}], '') AS category
      FROM dbo.tbl_MemberMaster
      WHERE UPPER(LTRIM(RTRIM(ISNULL(IsActive, '')))) IN ('YES', '1', 'TRUE')
        AND ISNULL([${categoryCol}], '') <> ''
      ORDER BY category ASC
    `);

    smartSuggestionCategoryList = categoryListResult.recordset || [];
  }
} catch (categoryErr) {
  console.error("SMART CATEGORY LIST ERROR:", categoryErr.message);
  smartSuggestionCategoryList = [];
}
      }
    } catch (smartErr) {
      console.error("SMART SUGGESTION ERROR:", smartErr.message);
      smartSuggestionMemberList = [];
    }

  const dashboardData = {
      noOfO2O: Number(o2oData.recordset[0]?.cnt || 0),
      noOfInduction: Number(cntInduction.recordset[0]?.val || 0),
      noOfVisitor: Number(cntVisitor.recordset[0]?.val || 0),

      businessGivenCount: Number(bizGivenData.recordset[0]?.cnt || 0),
      businessReceiveCount: Number(bizRecvData.recordset[0]?.cnt || 0),
      refGivenCount: Number(refGivenData.recordset[0]?.cnt || 0),
      refReceiveCount: Number(refRecvData.recordset[0]?.cnt || 0),

      businessGivenAmount: Number(bizGivenData.recordset[0]?.amt || 0),
      businessReceiveAmount: Number(bizRecvData.recordset[0]?.amt || 0),
      seedPassAmount: Number(refGivenData.recordset[0]?.amt || 0),
      refGivenAmount: Number(refGivenData.recordset[0]?.amt || 0),
      refReceiveAmount: Number(refRecvData.recordset[0]?.amt || 0),

      businessGivenTotal: Number(bizGivenData.recordset[0]?.amt || 0),
      businessReceiveTotal: Number(bizRecvData.recordset[0]?.amt || 0),

      o2oPoints: Number(o2oData.recordset[0]?.points || 0),
      businessGivenPoints: Number(bizGivenData.recordset[0]?.points || 0),
      businessReceivePoints: Number(bizRecvData.recordset[0]?.points || 0),
      refGivenPoints: Number(refGivenData.recordset[0]?.points || 0),
      refReceivePoints: Number(refRecvData.recordset[0]?.points || 0),

      top5O2OMemberList: topO2O.recordset || [],
      top5BusinessGivenMemberList: topBizGiven.recordset || [],
      top5BusinessReceiverMemberList: topBizRecv.recordset || [],
      top5SeedPassMemberList: topSeedPass.recordset || [],
      top5VisitorMemberList: topVisitor.recordset || [],
      top5InductionMemberList: topInduction.recordset || [],

      smartSuggestionMemberList,
      smartSuggestionCategoryList, // <--- ADD THIS LINE HERE
      smartSuggestionMeta: {
        category: loginCategory,
        title: loginCategory
          ? `Best ${loginCategory} members for you`
          : "Best members for you",
        rule: "same_category_active_members",
      },

      upcomingMeetingList: meetings.recordset || [],
      upcomingTrainingList: trainings.recordset || [],
      upcomingEventList: events.recordset || [],
      starOfTheMonthList: starMonth.recordset || [],
      faceOfTheDay: faceDay.recordset || [],

      noOfUnreadNotifiction: Number(notifs.recordset[0]?.val || 0),
      advertiseList: ads.recordset || [],
    };
    return res.status(200).json({
      isSuccess: true,
      success: true,
      message: `Data fetched Successfully for filter: ${filter}`,
      appliedFilter: filter,
      data: {
        count: 0,
        results: dashboardData,
      },
    });
  } catch (err) {
    console.error("FATAL DASHBOARD ERROR:", err);

    return res.status(500).json({
      isSuccess: false,
      success: false,
      message: "Server Error",
      error: err.message,
    });
  }
};
