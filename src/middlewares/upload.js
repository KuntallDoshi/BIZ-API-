// src/middlewares/upload.js
const multer = require('multer');
const fs = require('fs');
const path = require('path');

// 1. Ensure both upload directories exist
const businessDir = 'Uploads/Business/';
const adsDir = path.join(__dirname, '..', '..', 'Uploads', 'Ads');

[businessDir, adsDir].forEach(dir => {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
});

// 2. Dynamic Storage Routing
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        // If the upload is coming from the Ad Admin Panel
        if (file.fieldname === 'mediaFile') {
            cb(null, adsDir);
        } else {
            // Keep existing logic for profile/business uploads
            cb(null, businessDir);
        }
    },
    filename: function (req, file, cb) {
        if (file.fieldname === 'mediaFile') {
            // Rename ads safely: e.g., AD_169000000.mp4
            cb(null, 'AD_' + Date.now() + path.extname(file.originalname));
        } else {
            // Replicating C#: "Email-FileName.jpg" (Existing logic preserved)
            const email = req.body.Email || req.user?.email || 'user';
            cb(null, `${email}-${file.originalname.replace(/\s+/g, '_')}`);
        }
    }
});

// 3. 🚀 THE FIX: Increased global limits to allow up to 100MB Video Ads
const upload = multer({ 
    storage: storage,
    limits: { fileSize: 100 * 1024 * 1024 } // 100 MB limit (100 * 1024 * 1024 bytes)
});

module.exports = upload;
