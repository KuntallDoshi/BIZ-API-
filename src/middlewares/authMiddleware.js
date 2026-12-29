// const jwt = require('jsonwebtoken');

// const protect = (req, res, next) => {
//     let token;

//     // Check if the token exists in the headers
//     if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
//         try {
//             // Get token from header (Format: "Bearer <token>")
//             token = req.headers.authorization.split(' ')[1];

//             // Verify the token using your secret key
//             const decoded = jwt.verify(token, process.env.JWT_SECRET);

//             // Add the user info (memberId, chapter) to the request object
//             req.user = decoded;
            
//             next(); // Move to the actual controller
//         } catch (error) {
//             return res.status(401).json({ success: false, message: 'Not authorized, token failed' });
//         }
//     }

//     if (!token) {
//         return res.status(401).json({ success: false, message: 'Not authorized, no token' });
//     }
// };

// module.exports = { protect };
// src/middlewares/authMiddleware.js
const jwt = require('jsonwebtoken');
const { poolPromise, sql } = require('../config/db');

const protect = async (req, res, next) => {
    let token;

    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        try {
            token = req.headers.authorization.split(' ')[1];
            const decoded = jwt.verify(token, process.env.JWT_SECRET);

            // 🚀 THE FIX: Only verify the Session ID if the token actually contains one!
            // This prevents older valid tokens from being instantly rejected.
            if (decoded.sessionId) {
                const pool = await poolPromise;
                const result = await pool.request()
                    .input('memberId', sql.Decimal, decoded.memberId)
                    .query('SELECT CurrentSessionID FROM tbl_MemberMaster WHERE MemberID = @memberId');

                if (result.recordset.length > 0) {
                    const dbSessionId = result.recordset[0].CurrentSessionID;

                    // If DB has a session ID and it DOES NOT match the token's session ID
                    if (dbSessionId && decoded.sessionId !== dbSessionId) {
                        return res.status(401).json({ success: false, message: 'ALREADY_LOGGED_IN' });
                    }
                }
            }

            req.user = decoded;
            next(); 
        } catch (error) {
            // 🚀 THE FIX: Catch specific expiration errors so you can debug easily
            console.error("🔥 Token Verification Error:", error.message);
            return res.status(401).json({ success: false, message: 'SESSION_EXPIRED' });
        }
    } else {
        return res.status(401).json({ success: false, message: 'Not authorized, no token' });
    }
};

module.exports = { protect };