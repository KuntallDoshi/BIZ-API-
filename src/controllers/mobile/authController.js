const { normalizeSubscriptionId, savePushSubscription } = require('../../features/notifications/pushSubscriptions');
// src/controllers/mobile/authController.js
const jwt = require("jsonwebtoken");
const { sql, poolPromise } = require("../../config/db");
const { encryptData } = require("../../utils/encrypt");
const crypto = require("crypto"); 

exports.mobileLogin = async (req, res) => {
  try {
    const rawPhone = req.body.phoneNumber || req.body.PhoneNumber || req.body.phone || req.body.PhoneNo;
    const rawPassword = req.body.password || req.body.Password;

    const phone = rawPhone ? String(rawPhone).trim() : "";
    const password = rawPassword ? String(rawPassword).trim() : "";

    if (!phone || !password) {
      return res.status(400).json({ isSuccess: false, message: "Phone number and password are required" });
    }

    const pool = await poolPromise;

    const result = await pool.request()
      .input("phone", sql.VarChar, phone)
      .query(`
        SELECT TOP 1
          MemberID            AS memberID,
          MemberName          AS name,
          Chapter             AS chapter,
          Email               AS email,
          PhoneNo             AS phoneNo,
          IsAdmin             AS isAdminRaw,
          IsActive            AS isActiveRaw,
          MemberRole          AS memberRole,
          MemberType          AS memberType,
          City                AS city,
          BusinessName        AS company,
          GST                 AS gst,
          Address             AS officeAddress,
          HomeAddress         AS homeAddress,
          Category            AS product,
          DOB                 AS birthDate,
          AnniversaryDate     AS anniversaryDate,
          RegistrationDate    AS registrationDate,
          RenewalDate         AS renewalDate,
          Website             AS websiteLink,
          UploadPath          AS professionalPhotoFileName,
          CompanyLogo         AS companyLogoFileName,
          FBLink              AS fbLink,
          InstaLink           AS instaLink,
          Goal                AS businessGoal,
          Gender              AS gender,
          PaymentMode         AS paymentMode,
          PaymentStatus       AS paymentStatus,
          Password            AS password,
          PaymentSS           AS paymentSS,
          UserLastLogin       AS userLastLogin,
          UploadPathUpdated   AS uploadPathUpdated,
          CompanyLogoUpdated  AS companyLogoUpdated,
          AadharCard          AS aadharCard,
          PaymentId           AS paymentId,
          PaidUnpaid          AS paidUnpaid
        FROM tbl_MemberMaster
        WHERE LTRIM(RTRIM(PhoneNo)) = @phone
        ORDER BY
          CASE
            WHEN LTRIM(RTRIM(LOWER(ISNULL(IsActive, 'no')))) IN ('yes', 'true', '1')
            THEN 1
            ELSE 2
          END ASC,
          MemberID DESC
      `);

    if (!result.recordset || result.recordset.length === 0) {
      return res.status(401).json({ isSuccess: false, message: "Invalid Credentials" });
    }

    const user = result.recordset[0];
    const safeMemberId = user.memberID || user.memberId || user.MemberID || user.id || user.ID;

    const activeStr = String(user.isActiveRaw || "").trim().toLowerCase();
    const isAdminStr = String(user.isAdminRaw || "").trim().toLowerCase();

    const isUserActive = activeStr === "yes" || activeStr === "true" || activeStr === "1";
    const isUserAdmin = isAdminStr === "yes" || isAdminStr === "true" || isAdminStr === "1";

    if (!isUserActive) {
      return res.status(403).json({ isSuccess: false, message: "Your account is currently inactive. Please contact your Chapter Admin." });
    }

    const dbPassword = String(user.password || "").trim();
    const encryptedAttempt = encryptData(password, "");

    if (dbPassword !== encryptedAttempt) {
      return res.status(401).json({ isSuccess: false, message: "Invalid Credentials" });
    }

    const currentSessionId = crypto.randomUUID(); 

    // Update session ID in the database to automatically invalidate other devices
    await pool.request()
      .input("ID", sql.Decimal, safeMemberId)
      .input("SessionID", sql.NVarChar, currentSessionId)
      .query(`
        UPDATE tbl_MemberMaster
        SET UserLastLogin = GETDATE(),
            CurrentSessionID = @SessionID
        WHERE MemberID = @ID
      `);

    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ isSuccess: false, message: "JWT_SECRET is missing in .env" });
    }

    const token = jwt.sign(
      {
        nameid: String(safeMemberId),
        sub: user.phoneNo,
        email: user.email || "",
        memberId: safeMemberId, 
        chapter: user.chapter || "",
        name: user.name || "",
        isActive: isUserActive,
        isAdmin: isUserAdmin,
        sessionId: currentSessionId 
      },
      process.env.JWT_SECRET,
      {
        expiresIn: "365d", 
        algorithm: "HS512",
        issuer: process.env.JWT_ISSUER || "Issuer",
        audience: process.env.JWT_AUDIENCE || "Audience",
      }
    );

    return res.status(200).json({
      isSuccess: true,
      message: "Token generated Successfully",
      data: { token },
      user: {
        memberID: safeMemberId,
        name: user.name || "",
        chapter: user.chapter || "",
        email: user.email || "",
        phoneNo: user.phoneNo || "",
        isAdmin: isUserAdmin,
        isActive: isUserActive,
        memberRole: user.memberRole || "",
        memberType: user.memberType || "Offline",
        city: user.city || "",
        company: user.company || "",
        gst: user.gst || "",
        officeAddress: user.officeAddress || "",
        homeAddress: user.homeAddress || "",
        product: user.product || "",
        birthDate: user.birthDate || "",
        anniversaryDate: user.anniversaryDate || "",
        registrationDate: user.registrationDate || "",
        renewalDate: user.renewalDate || "",
        websiteLink: user.websiteLink || "",
        professionalPhotoFileName: user.professionalPhotoFileName || "",
        companyLogoFileName: user.companyLogoFileName || "",
        fbLink: user.fbLink || "",
        instaLink: user.instaLink || "",
        businessGoal: user.businessGoal || "",
        gender: user.gender || "",
        paymentMode: user.paymentMode || "",
        paymentStatus: user.paymentStatus || "",
        paymentSS: user.paymentSS || "",
        userLastLogin: user.userLastLogin || "",
        uploadPathUpdated: user.uploadPathUpdated || "",
        companyLogoUpdated: user.companyLogoUpdated || "",
        aadharCard: user.aadharCard || "",
        paymentId: user.paymentId || "",
        paidUnpaid: user.paidUnpaid || "",
      },
    });
  } catch (err) {
    console.error("🚨 Login Error:", err);
    return res.status(500).json({ isSuccess: false, message: err.message || "Internal server error" });
  }
};

exports.saveOneSignalPlayerId = async (req, res) => {
    try {
        const memberId = Number(req.user.memberId);
        const playerId = normalizeSubscriptionId(req.body?.playerId);
        if (!Number.isSafeInteger(memberId) || memberId <= 0 || !playerId) {
            return res.status(400).json({ success: false, message: 'A valid Player ID is required.' });
        }

        await savePushSubscription(await poolPromise, memberId, playerId);
        return res.status(200).json({ success: true, message: 'Player ID safely saved without duplicates.' });
    } catch (error) {
        console.error('Push registration failed:', error.message);
        return res.status(500).json({ success: false, message: 'Unable to register push subscription.' });
    }
};

exports.changePassword = async (req, res) => {
    try {
        const memberId = req.user.memberId;
        const { oldPassword, newPassword } = req.body;

        if (!oldPassword || !newPassword) {
            return res.status(400).json({ success: false, message: 'Old and new passwords are required.' });
        }

        const pool = await poolPromise;

        // 1. Encrypt both passwords using the exact same logic as your login flow
        const encryptedOldPassword = encryptData(oldPassword.trim(), "");
        const encryptedNewPassword = encryptData(newPassword.trim(), "");

        // 2. Check against the encrypted old password
        const checkResult = await pool.request()
            .input('memberId', sql.Int, memberId)
            .input('oldPassword', sql.VarChar, encryptedOldPassword)
            .query(`
                SELECT MemberID FROM tbl_MemberMaster 
                WHERE MemberID = @memberId AND LTRIM(RTRIM(Password)) = @oldPassword
            `);

        if (checkResult.recordset.length === 0) {
            return res.status(400).json({ success: false, message: 'Incorrect Old Password.' });
        }

        // 3. Save the encrypted new password
        await pool.request()
            .input('memberId', sql.Int, memberId)
            .input('newPassword', sql.VarChar, encryptedNewPassword)
            .query(`
                UPDATE tbl_MemberMaster 
                SET Password = @newPassword 
                WHERE MemberID = @memberId
            `);

        res.status(200).json({ success: true, message: 'Password changed successfully!' });
    } catch (err) {
        console.error("🚨 Change Password Error:", err);
        res.status(500).json({ success: false, message: 'Server Error', error: err.message });
    }
};