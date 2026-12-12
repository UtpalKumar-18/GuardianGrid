const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const userController = require('../controllers/userController');
const { authenticateToken } = require('../middleware/authMiddleware');

router.use(authenticateToken);

router.get('/me', authController.getMe);
router.put('/me', userController.updateProfile);
router.put('/me/privacy-settings', userController.updatePrivacySettings);

module.exports = router;
