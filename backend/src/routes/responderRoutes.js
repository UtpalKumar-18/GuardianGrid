const express = require('express');
const router = express.Router();
const responderController = require('../controllers/responderController');
const { authenticateToken } = require('../middleware/authMiddleware');

router.use(authenticateToken);

router.post('/apply', responderController.applyResponder);
router.get('/me', responderController.getMeResponder);
router.put('/me/availability', responderController.updateAvailability);
router.put('/me/location', responderController.updateLocation);
router.get('/:id', responderController.getPublicResponderProfile);

module.exports = router;
