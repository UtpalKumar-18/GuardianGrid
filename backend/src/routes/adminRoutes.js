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

module.exports = router;
