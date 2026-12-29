// src/routes/mobileRoutes.js
const express = require('express');
const router = express.Router();

const authController = require('../controllers/mobile/authController');
const dashboardController = require('../controllers/mobile/dashboardController');
const networkingController = require('../controllers/mobile/networkingController');
const businessController = require('../controllers/mobile/businessController');
const referenceController = require('../controllers/mobile/referenceController');
const notificationController = require('../controllers/mobile/notificationController');
const testimonialController = require('../controllers/mobile/testimonialController');
const meetingsController = require('../controllers/mobile/meetingsController');
const profileController = require('../controllers/mobile/profileController');
const memberController = require('../controllers/mobile/memberController');
const adController = require('../controllers/mobile/adController');

// 🚀 ADDED CHAT CONTROLLER
const o2oChatController = require('../controllers/mobile/o2oChatController');

const upload = require('../middlewares/upload');
const { protect } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validate');
const {
  mobileLogin,
  addO2O,
  addBusinessOrReferral,
} = require('../validations/auth.validation');

// AUTH
router.post('/login', validate(mobileLogin), authController.mobileLogin);
router.post('/save-player-id', protect, authController.saveOneSignalPlayerId);
router.post('/member/change-password', protect, authController.changePassword);
router.post('/Member/addonesignalplayer', protect, memberController.addOneSignalPlayer);

// DASHBOARD
router.get('/dashboard/stats', protect, dashboardController.getDashboardStats);

// NOTIFICATIONS
router.post('/notifications', protect, notificationController.getNotifications);
router.post('/notifications/read', protect, notificationController.markAsRead);

// SPECIFIC ASK
router.get('/specific-ask/open', protect, notificationController.getOpenSpecificAsks);
router.get('/specific-ask/my', protect, notificationController.getMySpecificAsks);
router.post('/specific-ask/create', protect, notificationController.createSpecificAsk);
router.post('/specific-ask/fulfill', protect, notificationController.fulfillSpecificAsk);
router.post('/specific-ask/edit', protect, notificationController.editSpecificAsk);
router.post('/specific-ask/delete', protect, notificationController.deleteSpecificAsk);
router.post('/specific-ask/remind', protect, notificationController.remindSpecificAsk);

// BIRTHDAY AUTOMATION
router.post('/notifications/birthday/run', protect, notificationController.runBirthdayNotifications);

// DEBUG
router.get('/debug/tables', networkingController.getAllTables);

// NETWORKING
router.get('/chapters', protect, networkingController.getChapters);
router.get('/members', protect, networkingController.getChapterMembers);
router.get('/o2o/list', protect, networkingController.getO2OList);
router.post('/o2o/list', protect, networkingController.getO2OList);
router.post('/o2o', protect, validate(addO2O), networkingController.submitO2O);
router.post('/o2o/approve', protect, networkingController.approveO2O);
router.post('/o2o/reject', protect, networkingController.rejectO2O);
router.post('/o2o/remind', protect, networkingController.remindO2O);

// 🚀 ADDED: O2O Chat History Route
router.get('/o2o-chat/:o2oId', protect, o2oChatController.getChatHistory);
router.post('/o2o-chat/reply', protect, o2oChatController.replyFromNotification);
// TRANSACTIONS
router.post(
  '/transaction',
  protect,
  validate(addBusinessOrReferral),
  networkingController.submitBusinessOrReferral
);
router.get('/transactions/history', protect, networkingController.getMyTransactions);

// REFERENCES
router.post('/reference', protect, referenceController.submitReference);
router.post('/reference/list', protect, referenceController.getReferenceList);
router.post('/reference/approve', protect, referenceController.approveReference);
router.post('/reference/reject', protect, referenceController.rejectReference);
router.post('/reference/remind', protect, referenceController.remindReference);

// BUSINESS
router.post('/business', protect, businessController.submitBusiness);
router.post('/business/list', protect, businessController.getBusinessList);
router.post('/business/approve', protect, businessController.approveBusiness);
router.post('/business/reject', protect, businessController.rejectBusiness);
router.post('/business/remind', protect, businessController.remindBusiness);

// MEETINGS
router.get('/meetings', protect, meetingsController.getMeetings);
router.post('/meetings/attend', protect, meetingsController.markAttendance);

// PROFILE
router.get('/profile', protect, profileController.getMyProfile);
router.post(
  '/profile/update',
  protect,
  upload.fields([
    { name: 'ProfessionalPhoto', maxCount: 1 },
    { name: 'CompanyLogo', maxCount: 1 },
    { name: 'Screenshotofpayment', maxCount: 1 },
  ]),
  profileController.updateMyProfile
);
router.get('/training', protect, profileController.getMyTraining);

// REVIEWS
router.post('/reviews/add', protect, testimonialController.submitReview);
router.post('/reviews/update', protect, testimonialController.updateReview);
router.post('/reviews/delete', protect, testimonialController.deleteReview);
router.get('/reviews/byme', protect, testimonialController.getReviewsByMe);
router.get('/reviews/member', protect, testimonialController.getMemberReviews);


//AD'S
router.get('/ads/splash', adController.getActiveSplashAd);
router.post('/ads/view', adController.recordAdView);
router.post('/ads/like', adController.toggleAdLike);
// Admin Routes (You can secure these with admin middleware later)
router.get('/admin/ads', adController.getAllAds);
router.post('/admin/ads/create', upload.single('mediaFile'), adController.createAd);
router.post('/admin/ads/:id/media', upload.single('mediaFile'), adController.replaceAdMedia);
router.delete('/admin/ads/:id', adController.deleteAd);
router.get('/admin/chapters', networkingController.getChapters);
router.get('/admin/members', networkingController.getChapterMembers);
module.exports = router;
