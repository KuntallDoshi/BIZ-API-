// src/controllers/mobile/memberController.js
const { poolPromise, sql } = require('../../config/db');
const { normalizeSubscriptionId, savePushSubscription } = require('../../features/notifications/pushSubscriptions');

exports.addOneSignalPlayer = async (req, res) => {
    try {
        const memberId = Number(req.user?.memberId);
        const playerId = normalizeSubscriptionId(req.body?.playerID);
        const token = req.body?.tokenID;
        if (!Number.isSafeInteger(memberId) || memberId <= 0 || !playerId ||
            (token != null && (typeof token !== 'string' || token.length > 1000))) {
            return res.status(400).json({ isSuccess: false, message: 'Valid subscription details are required.' });
        }

        await savePushSubscription(await poolPromise, memberId, playerId, token);
        return res.status(200).json({ isSuccess: true, message: 'Player ID saved successfully' });
    } catch (error) {
        console.error('Push registration failed:', error.message);
        return res.status(500).json({ isSuccess: false, message: 'Unable to register push subscription.' });
    }
};

exports.getOneSignalPlayer = async (req, res) => {
    try {
        const memberId = req.query.memberID;
        const pool = await poolPromise;

        // 🚀 THE FIX: Changed tbl_OneSignalPlayer to tbl_OneSignalPlayers
        const result = await pool.request()
            .input('memberId', sql.Int, memberId)
            .query(`SELECT MemberID, PlayerID, TokenID FROM tbl_OneSignalPlayers WHERE MemberID = @memberId`);

        res.status(200).json({ isSuccess: true, data: result.recordset[0] || null });
    } catch (err) {
        res.status(500).json({ isSuccess: false, message: 'Server Error', error: err.message });
    }
};
exports.getMembers = async (req, res) => {
    try {
        const pool = await poolPromise;
        
        // 🚀 THE FIX: We clean up both Address and City to ensure location matching works perfectly on the app side.
        const result = await pool.request().query(`
            SELECT 
                MemberID AS memberId, 
                ISNULL(MemberName, '') AS memberName,
                ISNULL(BusinessName, '') AS company,
                ISNULL(Category, '') AS category,
                ISNULL(Chapter, '') AS chapter,
                ISNULL(Email, '') AS email,
                ISNULL(PhoneNo, '') AS phone,             
                LTRIM(RTRIM(REPLACE(ISNULL(Address, ''), CHAR(13), ' '))) AS officeAddress,
                LTRIM(RTRIM(ISNULL(City, ''))) AS city,
                ISNULL(UploadPath, '') AS uploadPath,     
                ISNULL(CompanyLogo, '') AS companyLogo,
                ISNULL(IsActive, '') AS isActive
            FROM tbl_MemberMaster 
            WHERE UPPER(LTRIM(RTRIM(ISNULL(IsActive, '')))) IN ('YES', '1', 'TRUE')
            ORDER BY MemberName ASC
        `);

        return res.status(200).json({
            isSuccess: true,
            success: true,
            message: "Get Member Successfully",
            data: { table: result.recordset },
            user: null
        });

    } catch (err) {
        console.error("🔥 Get Members Error:", err);
        return res.status(500).json({ isSuccess: false, success: false, message: err.message });
    }
};
