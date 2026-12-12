const { z } = require('zod');
const mongoose = require('mongoose');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const Rating = require('../models/Rating');
const IncidentReport = require('../models/IncidentReport');
const AuditLog = require('../models/AuditLog');
const { recalculateResponderReputation } = require('../services/reputationService');
const { emitToAdmins } = require('../sockets/socketServer');

const ratingSchema = z.object({
  score: z.number().int().min(1).max(5),
  comment: z.string().max(500).optional().default(''),
});

const reportSchema = z.object({
  reason: z.enum(['no_show', 'misconduct', 'false_sos', 'harassment', 'other']),
  details: z.string().max(1000).optional().default(''),
});

/**
 * POST /api/incidents/:id/rate
 * Incident owner rates the assigned primary responder after resolution.
 */
const rateIncident = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid incident ID format' } });
    }

    const parseResult = ratingSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: parseResult.error.errors[0].message },
      });
    }

    const incident = await EmergencyIncident.findById(incidentId);
    if (!incident) {
      return res.status(404).json({ error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' } });
    }

    if (incident.userId.toString() !== req.user.userId) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Only the incident owner can submit a responder rating' },
      });
    }

    if (incident.status !== 'RESOLVED') {
      return res.status(409).json({
        error: { code: 'INCIDENT_NOT_RESOLVED', message: 'Ratings can only be submitted after an incident is RESOLVED' },
      });
    }

    if (!incident.primaryResponderId) {
      return res.status(400).json({
        error: { code: 'NO_RESPONDER_TO_RATE', message: 'No primary responder was assigned to this incident' },
      });
    }

    if (incident.primaryResponderId.toString() === req.user.userId) {
      return res.status(403).json({
        error: { code: 'SELF_RATING_FORBIDDEN', message: 'You cannot rate yourself' },
      });
    }

    const existing = await Rating.findOne({ incidentId, raterId: req.user.userId });
    if (existing) {
      return res.status(409).json({
        error: { code: 'ALREADY_RATED', message: 'You have already rated this incident' },
      });
    }

    const { score, comment } = parseResult.data;
    const rating = await Rating.create({
      incidentId,
      raterId: req.user.userId,
      responderUserId: incident.primaryResponderId,
      score,
      comment,
    });

    await IncidentEvent.create({
      incidentId: incident._id,
      eventType: 'responder_rated',
      actorType: 'user',
      actorId: req.user.userId,
      metadata: { score },
    });

    const updatedProfile = await recalculateResponderReputation(incident.primaryResponderId.toString());

    return res.status(201).json({
      message: 'Rating submitted successfully',
      rating,
      responderReputation: updatedProfile
        ? {
            avgRating: updatedProfile.avgRating,
            reliabilityScore: updatedProfile.reliabilityScore,
          }
        : null,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        error: { code: 'ALREADY_RATED', message: 'You have already rated this incident' },
      });
    }
    next(error);
  }
};

/**
 * POST /api/incidents/:id/report
 * Authorized incident participant (owner or assigned responder) submits a safety/conduct report.
 */
const reportIncident = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid incident ID format' } });
    }

    const parseResult = reportSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: parseResult.error.errors[0].message },
      });
    }

    const incident = await EmergencyIncident.findById(incidentId);
    if (!incident) {
      return res.status(404).json({ error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' } });
    }

    const isOwner = incident.userId.toString() === req.user.userId;
    const isAssignedResponder =
      incident.primaryResponderId && incident.primaryResponderId.toString() === req.user.userId;

    if (!isOwner && !isAssignedResponder) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Only incident participants can submit a report' },
      });
    }

    const reportedUserId = isOwner ? incident.primaryResponderId || null : incident.userId;
    if (reportedUserId && reportedUserId.toString() === req.user.userId) {
      return res.status(403).json({
        error: { code: 'SELF_REPORT_FORBIDDEN', message: 'You cannot report yourself' },
      });
    }

    const existing = await IncidentReport.findOne({ incidentId, reporterId: req.user.userId });
    if (existing) {
      return res.status(409).json({
        error: { code: 'ALREADY_REPORTED', message: 'You have already submitted a report for this incident' },
      });
    }

    const { reason, details } = parseResult.data;
    const report = await IncidentReport.create({
      incidentId,
      reporterId: req.user.userId,
      reportedUserId,
      reason,
      details,
    });

    await AuditLog.create({
      actorType: 'user',
      actorId: req.user.userId,
      action: 'incident.report_submitted',
      targetType: 'IncidentReport',
      targetId: report._id,
      metadata: {
        incidentId,
        reason,
      },
    });

    emitToAdmins('admin:report-created', {
      reportId: report._id.toString(),
      incidentId,
      reason,
      status: report.status,
      createdAt: report.createdAt,
    });

    return res.status(201).json({
      message: 'Report submitted for Safety Authority review',
      report: {
        _id: report._id,
        incidentId: report.incidentId,
        reason: report.reason,
        status: report.status,
        createdAt: report.createdAt,
      },
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        error: { code: 'ALREADY_REPORTED', message: 'You have already submitted a report for this incident' },
      });
    }
    next(error);
  }
};

/**
 * GET /api/incidents/:id/feedback
 * Returns the caller's own rating/report status without exposing other participants' private reports.
 */
const getIncidentFeedbackStatus = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid incident ID format' } });
    }

    const incident = await EmergencyIncident.findById(incidentId);
    if (!incident) {
      return res.status(404).json({ error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' } });
    }

    const isOwner = incident.userId.toString() === req.user.userId;
    const isAssignedResponder =
      incident.primaryResponderId && incident.primaryResponderId.toString() === req.user.userId;
    const isAdmin = req.user.role === 'admin';

    if (!isOwner && !isAssignedResponder && !isAdmin) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Unauthorized' } });
    }

    const [myRating, myReport] = await Promise.all([
      Rating.findOne({ incidentId, raterId: req.user.userId }).select('score comment createdAt'),
      IncidentReport.findOne({ incidentId, reporterId: req.user.userId }).select('reason status createdAt'),
    ]);

    return res.status(200).json({
      hasRated: Boolean(myRating),
      myRating: myRating || null,
      hasReported: Boolean(myReport),
      myReport: myReport || null,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  rateIncident,
  reportIncident,
  getIncidentFeedbackStatus,
};
