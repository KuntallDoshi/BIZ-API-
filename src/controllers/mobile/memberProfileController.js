const { poolPromise, sql } = require('../../config/db');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

// 1. Configure Multer for File Storage
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        const dir = './Uploads/Business/';
        if (!fs.existsSync(dir)){
            fs.mkdirSync(dir, { recursive: true });
        }
        cb(null, dir);
    },
    filename: function (req, file, cb) {
        // e.g., user@email.com-1693474031.jpg
        const email = req.user.email || 'user';
        const uniqueSuffix = Date.now() + path.extname(file.originalname);
        cb(null, email + '-' + uniqueSuffix);
    }
});

const upload = multer({ storage: storage }).fields([
    { name: 'ProfessionalPhoto', maxCount: 1 },
    { name: 'CompanyLogo', maxCount: 1 }
]);

// 2. The API Endpoint
exports.updateProfile = (req, res) => {
    upload(req, res, async (err) => {
        if (err) {
            return res.status(500).json({ success: false, message: 'File upload error', error: err.message });
        }

        try {
            const memberId = req.user.memberId;
            const { 
                Name, Email, PhoneNo, Company, GST, OfficeAddress, 
                Product, BirthDate, AnniversaryDate, WebsiteLink, 
                FBLink, InstaLink, BusinessGoal 
            } = req.body;

            // Get file paths if they were uploaded
            const profPhotoPath = req.files['ProfessionalPhoto'] 
                ? `/Uploads/Business/${req.files['ProfessionalPhoto'][0].filename}` 
                : null;
                
            const compLogoPath = req.files['CompanyLogo'] 
                ? `/Uploads/Business/${req.files['CompanyLogo'][0].filename}` 
                : null;

            const pool = await poolPromise;
            
            // Build the dynamic update query
            let query = `UPDATE tbl_MemberMaster SET `;
            query += `MemberName = @Name, Email = @Email, PhoneNo = @PhoneNo, BusinessName = @Company, `;
            query += `GST = @GST, Address = @OfficeAddress, Category = @Product, `;
            query += `Website = @WebsiteLink, FBLink = @FBLink, InstaLink = @InstaLink, Goal = @BusinessGoal `;

            // Only update images if new ones were provided
            if (profPhotoPath) {
                query += `, UploadPath = @ProfPhoto, UploadPathUpdated = GETDATE() `;
            }
            if (compLogoPath) {
                query += `, CompanyLogo = @CompLogo, CompanyLogoUpdated = GETDATE() `;
            }

            // Handle Dates securely
            if (BirthDate) query += `, DOB = @BirthDate `;
            if (AnniversaryDate) query += `, AnniversaryDate = @AnniversaryDate `;

            query += ` WHERE MemberID = @MemberID`;

            const request = pool.request()
                .input('MemberID', sql.Int, memberId)
                .input('Name', sql.VarChar, Name)
                .input('Email', sql.VarChar, Email)
                .input('PhoneNo', sql.VarChar, PhoneNo)
                .input('Company', sql.VarChar, Company)
                .input('GST', sql.VarChar, GST || '')
                .input('OfficeAddress', sql.VarChar, OfficeAddress)
                .input('Product', sql.VarChar, Product)
                .input('WebsiteLink', sql.VarChar, WebsiteLink || '')
                .input('FBLink', sql.VarChar, FBLink || '')
                .input('InstaLink', sql.VarChar, InstaLink || '')
                .input('BusinessGoal', sql.VarChar, BusinessGoal || '');

            if (profPhotoPath) request.input('ProfPhoto', sql.VarChar, profPhotoPath);
            if (compLogoPath) request.input('CompLogo', sql.VarChar, compLogoPath);
            if (BirthDate) request.input('BirthDate', sql.Date, BirthDate);
            if (AnniversaryDate) request.input('AnniversaryDate', sql.Date, AnniversaryDate);

            await request.query(query);

            res.status(200).json({ success: true, message: 'Profile Updated Successfully' });
        } catch (error) {
            console.error("🔥 Update Profile Error:", error);
            res.status(500).json({ success: false, message: 'Database Error', error: error.message });
        }
    });
};