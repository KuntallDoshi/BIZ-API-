// src/controllers/mobile/testimonialController.js
const { poolPromise, sql } = require('../../config/db');
const { sendPushToMember } = require('../../utils/oneSignal');

// 1. Submit a New Review (Testimonial)
exports.submitReview = async (req, res) => {
    try {
        const memberId = Number(req.user.memberId);
        const { toMemberId, description, rating } = req.body;
        const targetId = Number(toMemberId);
        const reviewText = String(description ?? '').trim();
        // Older app versions did not send stars and always displayed five.
        const stars = Number(rating ?? 5);

        if (!Number.isInteger(memberId) || memberId <= 0 ||
            !Number.isInteger(targetId) || targetId <= 0 ||
            !Number.isInteger(stars) || stars < 1 || stars > 5 ||
            reviewText.length === 0 || reviewText.length > 200) {
            return res.status(400).json({
                success: false,
                message: 'A member, a 1–5 star rating, and a review of at most 200 characters are required.'
            });
        }
        const pool = await poolPromise;

        const senderName = String(req.user.name || 'A member').trim() || 'A member';
        const title = 'New Review';
        const message = `${senderName} left you a review.`.slice(0, 100);
        const transaction = new sql.Transaction(pool);
        await transaction.begin();
        try {
            await new sql.Request(transaction)
                .input('memberId', sql.Decimal(18, 0), memberId)
                .input('toMemberId', sql.Decimal(18, 0), targetId)
                .input('testimonial', sql.NVarChar(200), reviewText)
                .input('rating', sql.Decimal(18, 0), stars)
                .query(`
                    INSERT INTO dbo.tbl_Testimonial
                        (MemberID, ToMemberID, Testimonial, QualityRatings, CreatedDate, IsApprove)
                    VALUES (@memberId, @toMemberId, @testimonial, @rating, GETDATE(), 'Yes')
                `);

            const notification = await new sql.Request(transaction)
                .input('fromMemberId', sql.Decimal(18, 0), memberId)
                .input('toMemberId', sql.Decimal(18, 0), targetId)
                .input('title', sql.NVarChar(50), title)
                .input('message', sql.NVarChar(100), message)
                .query(`
                    INSERT INTO dbo.tbl_Notification
                        (NotificationFromID, ToUserID, NotificationType, NotificationMsg, NotificationDate, IsRead)
                    OUTPUT INSERTED.NotificationID AS notificationId
                    VALUES (@fromMemberId, @toMemberId, @title, @message, GETDATE(), 0)
                `);

            await new sql.Request(transaction)
                .input('notificationId', sql.Decimal(18, 0), notification.recordset[0].notificationId)
                .input('toMemberId', sql.Decimal(18, 0), targetId)
                .query(`
                    INSERT INTO dbo.tbl_NotificationDetail
                        (NotificationID, MemberID, NotificationDate, IsRead)
                    VALUES (@notificationId, @toMemberId, GETDATE(), 0)
                `);
            await transaction.commit();
        } catch (saveError) {
            await transaction.rollback();
            throw saveError;
        }

        // The review and in-app notification are saved together. A missing or
        // offline push subscription must not make the submission fail.
        const push = await sendPushToMember(targetId, title, message);

        res.status(200).json({
            success: true,
            message: 'Review submitted successfully!',
            notificationSaved: true,
            pushSent: push.sent === true
        });
    } catch (err) {
        console.error("🔥 Submit Review Error:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// 2. Update an Existing Review
exports.updateReview = async (req, res) => {
    try {
        const memberId = Number(req.user.memberId);
        const { testimonialId, description, rating } = req.body;
        const reviewId = Number(testimonialId);
        const reviewText = String(description ?? '').trim();
        const stars = rating == null ? null : Number(rating);
        if (!Number.isInteger(memberId) || memberId <= 0 ||
            !Number.isInteger(reviewId) || reviewId <= 0 ||
            reviewText.length === 0 || reviewText.length > 200 ||
            (stars != null && (!Number.isInteger(stars) || stars < 1 || stars > 5))) {
            return res.status(400).json({
                success: false,
                message: 'A valid review, a 1–5 star rating, and text of at most 200 characters are required.'
            });
        }
        const pool = await poolPromise;

        const result = await pool.request()
            .input('id', sql.Decimal(18, 0), reviewId)
            .input('memberId', sql.Decimal(18, 0), memberId)
            .input('testimonial', sql.NVarChar(200), reviewText)
            .input('rating', sql.Decimal(18, 0), stars)
            .query(`
                UPDATE dbo.tbl_Testimonial
                SET Testimonial = @testimonial,
                    QualityRatings = COALESCE(@rating, QualityRatings),
                    ModifyBy = @memberId,
                    ModifyDate = GETDATE()
                OUTPUT INSERTED.TestimonialID AS id
                WHERE TestimonialID = @id AND MemberID = @memberId
            `);

        if (result.recordset.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Review not found or you are not its author.'
            });
        }

        res.status(200).json({ success: true, message: 'Review updated successfully!' });
    } catch (err) {
        console.error("🔥 Update Review Error:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// 3. Delete a Review
exports.deleteReview = async (req, res) => {
    try {
        const memberId = req.user.memberId;
        const { testimonialId } = req.body;
        const pool = await poolPromise;

        // 🚀 THE FIX: Use MemberID
        await pool.request()
            .input('id', sql.Decimal, testimonialId)
            .input('memberId', sql.Decimal, memberId)
            .query(`DELETE FROM tbl_Testimonial WHERE TestimonialID = @id AND MemberID = @memberId`);

        res.status(200).json({ success: true, message: 'Review deleted successfully!' });
    } catch (err) {
        console.error("🔥 Delete Review Error:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// 4. Get Reviews Given By ME
exports.getReviewsByMe = async (req, res) => {
    try {
        const memberId = req.user.memberId;
        const pool = await poolPromise;

        // 🚀 THE FIX: Use MemberID and Testimonial
        const result = await pool.request()
            .input('memberId', sql.Decimal, memberId)
            .query(`
                SELECT 
                    t.TestimonialID as id,
                    t.Testimonial as description,
                    t.QualityRatings as rating,
                    t.CreatedDate as date,
                    m.MemberID as toMemberId,
                    ISNULL(m.MemberName, 'Unknown') as toMemberName,
                    ISNULL(m.UploadPath, '') as toMemberImage,
                    ISNULL(m.BusinessName, '') as toMemberCompany
                FROM tbl_Testimonial t
                JOIN tbl_MemberMaster m ON t.ToMemberID = m.MemberID
                WHERE t.MemberID = @memberId
                ORDER BY t.CreatedDate DESC
            `);

        res.status(200).json({ success: true, data: result.recordset });
    } catch (err) {
        console.error("🔥 Get Reviews By Me Error:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// 5. Get Reviews FOR a Specific Member (Profile View)
exports.getMemberReviews = async (req, res) => {
    try {
        const targetMemberId = req.query.memberId || req.user.memberId;
        const pool = await poolPromise;

        // 🚀 THE FIX: Use MemberID and Testimonial
        const result = await pool.request()
            .input('targetId', sql.Decimal, targetMemberId)
            .query(`
                SELECT 
                    t.TestimonialID as id,
                    t.Testimonial as description,
                    t.QualityRatings as rating,
                    t.CreatedDate as date,
                    m.MemberID as fromMemberId,
                    ISNULL(m.MemberName, 'Unknown') as fromMemberName,
                    ISNULL(m.UploadPath, '') as fromMemberImage,
                    ISNULL(m.BusinessName, '') as fromMemberCompany
                FROM tbl_Testimonial t
                JOIN tbl_MemberMaster m ON t.MemberID = m.MemberID
                WHERE t.ToMemberID = @targetId
                ORDER BY t.CreatedDate DESC
            `);

        res.status(200).json({ success: true, data: result.recordset });
    } catch (err) {
        console.error("🔥 Get Member Reviews Error:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};
