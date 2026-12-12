const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { authenticateToken } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/rbacMiddleware');

// All admin routes require valid token + admin role
router.use(authenticateToken, requireRole('admin'));

router.get('/test', (req, res) => {
  res.status(200).json({
    message: 'Welcome to Admin Portal',
    user: req.user,
  });
});

router.get('/responders/pending', adminController.getPendingResponders);
router.get('/responders', adminController.getAllResponders);
router.post('/responders/:id/verify', adminController.verifyResponder);
router.get('/audit-logs', adminController.getAuditLogs);

router.get('/incidents', adminController.getAdminIncidents);
router.post('/incidents/:id/override', adminController.overrideIncidentStatus);
router.get('/users', adminController.getAdminUsers);
router.patch('/users/:id/restriction', adminController.moderateUser);
router.get('/reports', adminController.getAdminReports);
router.patch('/reports/:id', adminController.reviewReport);
router.get('/analytics/scorecards', adminController.getScorecardsEndpoint);
router.get('/analytics/heatmap', adminController.getHeatmapEndpoint);
router.get('/analytics/hotspots', adminController.getHotspotsEndpoint);

module.exports = router;
