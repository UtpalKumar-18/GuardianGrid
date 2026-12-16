const express = require('express');
const router = express.Router();
const incidentController = require('../controllers/incidentController');
const magicLinkController = require('../controllers/magicLinkController');
const feedbackController = require('../controllers/feedbackController');
const { authenticateToken } = require('../middleware/authMiddleware');

// Public, token-scoped routes for Trusted Contacts responding via email magic link
router.get('/magic/:token', magicLinkController.getMagicIncident);
router.post('/magic/:token/accept', magicLinkController.acceptMagicIncident);
router.patch('/magic/:token/status', magicLinkController.updateMagicIncidentStatus);
router.post('/magic/:token/location', magicLinkController.postMagicIncidentLocation);

router.use(authenticateToken);

router.post('/sos', incidentController.createSOS);
router.get('/history', incidentController.getIncidentHistory);
router.get('/my-assignments', incidentController.getMyAssignments);
router.get('/incoming-alerts', incidentController.getIncomingAlerts);
router.get('/:id/nearby-responders', incidentController.getNearbyResponders);
router.post('/:id/dispatch', incidentController.dispatchIncidentEndpoint);
router.post('/:id/accept', incidentController.acceptIncident);
router.post('/:id/respond', incidentController.acceptIncident);
router.post('/:id/abandon', incidentController.abandonIncidentEndpoint);
router.post('/:id/en-route', incidentController.enRoute);
router.post('/:id/reached', incidentController.reached);
router.post('/:id/resolve', incidentController.resolveIncident);
router.post('/:id/victim-resolve', incidentController.victimResolveEndpoint);
router.post('/:id/cancel', incidentController.cancelIncidentEndpoint);
router.post('/:id/location', incidentController.postIncidentLocation);
router.get('/:id/location', incidentController.getIncidentLocation);
router.post('/:id/rate', feedbackController.rateIncident);
router.post('/:id/report', feedbackController.reportIncident);
router.get('/:id/feedback', feedbackController.getIncidentFeedbackStatus);
router.get('/:id', incidentController.getIncidentById);

module.exports = router;
