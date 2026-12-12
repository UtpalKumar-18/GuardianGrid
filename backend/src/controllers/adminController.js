const { z } = require('zod');
const mongoose = require('mongoose');
const ResponderProfile = require('../models/ResponderProfile');
const AuditLog = require('../models/AuditLog');
const User = require('../models/User');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentReport = require('../models/IncidentReport');
const { transitionIncidentState, TERMINAL_STATES } = require('../services/lifecycleService');
const { recalculateResponderReputation } = require('../services/reputationService');
const {
  getResponseScorecards,
  getPrivacyPreservingHeatmap,
  getStatisticalHotspots,
} = require('../services/analyticsService');
const { emitToIncident, emitToAdmins, closeIncidentRoom } = require('../sockets/socketServer');

const verifySchema = z.object({
  status: z.enum(['verified', 'rejected']),
  rejectionReason: z.string().optional().default('Application reviewed by Safety Authority'),
});

const getPendingResponders = async (req, res, next) => {
  try {
    const pendingResponders = await ResponderProfile.find({
      verificationStatus: 'pending',
    })
      .populate('userId', 'name email role createdAt')
      .sort({ createdAt: 1 });

    return res.status(200).json({ pendingResponders });
  } catch (error) {
    next(error);
  }
};

const getAllResponders = async (req, res, next) => {
  try {
    const { status } = req.query;
    const filter = {};
    if (status && ['pending', 'verified', 'rejected'].includes(status)) {
      filter.verificationStatus = status;
    }

    const responders = await ResponderProfile.find(filter)
      .populate('userId', 'name email role createdAt')
      .populate('verifiedBy', 'name email')
      .sort({ createdAt: -1 });

    return res.status(200).json({ responders });
  } catch (error) {
    next(error);
  }
};

const verifyResponder = async (req, res, next) => {
  try {
    const responderId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(responderId)) {
      return res.status(400).json({
        error: { code: 'INVALID_ID', message: 'Invalid responder ID format' },
      });
    }
    const parseResult = verifySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { status, rejectionReason } = parseResult.data;

    let profile = await ResponderProfile.findById(responderId);
    if (!profile) {
      // Fallback search by userId
      profile = await ResponderProfile.findOne({ userId: responderId });
    }

    if (!profile) {
      return res.status(404).json({
        error: {
          code: 'RESPONDER_NOT_FOUND',
          message: 'Responder profile not found',
        },
      });
    }

    profile.verificationStatus = status;
    profile.verifiedBy = req.user.userId;
    profile.verifiedAt = new Date();

    if (status === 'rejected') {
      profile.rejectionReason = rejectionReason;
      profile.availability = 'offline';
    } else {
      profile.rejectionReason = null;
    }

    await profile.save();

    // Log to AuditLogs
    await AuditLog.create({
      actorType: 'admin',
      actorId: req.user.userId,
      action: status === 'verified' ? 'admin.verify_responder' : 'admin.reject_responder',
      targetType: 'ResponderProfile',
      targetId: profile._id,
      metadata: {
        responderUserId: profile.userId,
        status,
        rejectionReason: status === 'rejected' ? rejectionReason : null,
      },
    });

    const populatedProfile = await ResponderProfile.findById(profile._id)
      .populate('userId', 'name email role')
      .populate('verifiedBy', 'name email');

    return res.status(200).json({
      message: `Responder application ${status} successfully`,
      responderProfile: populatedProfile,
    });
  } catch (error) {
    next(error);
  }
};

const getAuditLogs = async (req, res, next) => {
  try {
    const logs = await AuditLog.find()
      .populate('actorId', 'name email role')
      .sort({ createdAt: -1 })
      .limit(100);

    return res.status(200).json({ auditLogs: logs });
  } catch (error) {
    next(error);
  }
};

const getAdminIncidents = async (req, res, next) => {
  try {
    const { status, category } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const skip = (page - 1) * limit;

    const filter = {};
    if (status) filter.status = status;
    if (category) filter.category = category;

    const [incidents, total] = await Promise.all([
      EmergencyIncident.find(filter)
        .populate('userId', 'name email abuseFlag restrictedUntil')
        .populate('primaryResponderId', 'name email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      EmergencyIncident.countDocuments(filter),
    ]);

    return res.status(200).json({ incidents, total, page, limit });
  } catch (error) {
    next(error);
  }
};

const overrideSchema = z.object({
  toStatus: z.enum([
    'RESPONDER_SEARCHING',
    'ESCALATED',
    'RESOLVED',
    'CANCELLED',
    'EXPIRED',
  ]),
  note: z.string().min(3, 'Override note must be at least 3 characters').max(500),
});

const overrideIncidentStatus = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    const parseResult = overrideSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: parseResult.error.errors[0].message },
      });
    }

    const { toStatus, note } = parseResult.data;
    const updateFields = {};
    if (toStatus === 'RESOLVED') {
      updateFields.resolvedAt = new Date();
      updateFields.resolutionNote = `[Admin Override] ${note}`;
    } else if (toStatus === 'CANCELLED') {
      updateFields.cancelledAt = new Date();
      updateFields.cancellationReason = `[Admin Override] ${note}`;
    } else if (toStatus === 'EXPIRED') {
      updateFields.expiredAt = new Date();
    } else if (toStatus === 'RESPONDER_SEARCHING') {
      updateFields.primaryResponderId = null;
      updateFields.lastEscalatedAt = new Date();
    }

    const existing = await EmergencyIncident.findById(incidentId);
    const previousResponderId = existing?.primaryResponderId;

    const result = await transitionIncidentState(incidentId, {
      toStatus,
      eventType: 'admin_override',
      actorType: 'admin',
      actorId: req.user.userId,
      allowAdminOverride: true,
      updateFields,
      metadata: { note },
    });

    if (!result.success) {
      return res.status(result.statusCode).json({ error: result.error });
    }

    if (TERMINAL_STATES.includes(toStatus) || toStatus === 'RESPONDER_SEARCHING') {
      if (previousResponderId) {
        await ResponderProfile.findOneAndUpdate(
          { userId: previousResponderId, availability: 'responding' },
          { $set: { availability: 'available' } }
        );
      }
    }

    emitToIncident(incidentId, 'sos:status-update', { incidentId, status: toStatus });
    emitToAdmins('admin:incident-update', { incidentId, status: toStatus });
    if (TERMINAL_STATES.includes(toStatus)) {
      closeIncidentRoom(incidentId);
    }

    return res.status(200).json({
      message: `Incident status overridden to ${toStatus}`,
      incident: result.incident,
    });
  } catch (error) {
    next(error);
  }
};

const getAdminUsers = async (req, res, next) => {
  try {
    const { flaggedOnly, restrictedOnly, q } = req.query;
    const filter = {};
    if (flaggedOnly === 'true') filter.abuseFlag = true;
    if (restrictedOnly === 'true') filter.restrictedUntil = { $gt: new Date() };
    if (q && typeof q === 'string' && q.trim()) {
      const regex = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: regex }, { email: regex }];
    }

    const users = await User.find(filter)
      .select('-passwordHash')
      .sort({ abuseFlag: -1, createdAt: -1 })
      .limit(100);

    return res.status(200).json({ users });
  } catch (error) {
    next(error);
  }
};

const moderationSchema = z.object({
  restrictHours: z.number().min(0).max(24 * 365).optional(),
  clearRestriction: z.boolean().optional(),
  clearAbuseFlag: z.boolean().optional(),
  setAbuseFlag: z.boolean().optional(),
  reason: z.string().max(500).optional().default('Admin moderation review'),
});

const moderateUser = async (req, res, next) => {
  try {
    const targetUserId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid user ID format' } });
    }
    if (targetUserId === req.user.userId) {
      return res.status(400).json({
        error: { code: 'SELF_MODERATION_FORBIDDEN', message: 'Admins cannot restrict their own account' },
      });
    }

    const parseResult = moderationSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: parseResult.error.errors[0].message },
      });
    }

    const user = await User.findById(targetUserId);
    if (!user) {
      return res.status(404).json({ error: { code: 'USER_NOT_FOUND', message: 'User not found' } });
    }

    const { restrictHours, clearRestriction, clearAbuseFlag, setAbuseFlag, reason } = parseResult.data;

    if (clearRestriction || restrictHours === 0) {
      user.restrictedUntil = null;
    } else if (typeof restrictHours === 'number' && restrictHours > 0) {
      user.restrictedUntil = new Date(Date.now() + restrictHours * 60 * 60 * 1000);
    }

    if (clearAbuseFlag) user.abuseFlag = false;
    if (setAbuseFlag) user.abuseFlag = true;

    await user.save();

    await AuditLog.create({
      actorType: 'admin',
      actorId: req.user.userId,
      action: 'admin.user_moderation',
      targetType: 'User',
      targetId: user._id,
      metadata: {
        restrictedUntil: user.restrictedUntil,
        abuseFlag: user.abuseFlag,
        reason,
      },
    });

    return res.status(200).json({
      message: 'User moderation settings updated',
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

const getAdminReports = async (req, res, next) => {
  try {
    const { status } = req.query;
    const filter = {};
    if (status && ['open', 'under_review', 'resolved', 'dismissed'].includes(status)) {
      filter.status = status;
    }

    const reports = await IncidentReport.find(filter)
      .populate('incidentId', 'category status createdAt')
      .populate('reporterId', 'name email')
      .populate('reportedUserId', 'name email abuseFlag')
      .populate('reviewedBy', 'name email')
      .sort({ createdAt: -1 })
      .limit(100);

    return res.status(200).json({ reports });
  } catch (error) {
    next(error);
  }
};

const reviewReportSchema = z.object({
  status: z.enum(['under_review', 'resolved', 'dismissed']),
  resolutionNote: z.string().max(500).optional().default(''),
});

const reviewReport = async (req, res, next) => {
  try {
    const reportId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(reportId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid report ID format' } });
    }

    const parseResult = reviewReportSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: parseResult.error.errors[0].message },
      });
    }

    const report = await IncidentReport.findById(reportId);
    if (!report) {
      return res.status(404).json({ error: { code: 'REPORT_NOT_FOUND', message: 'Incident report not found' } });
    }

    const { status, resolutionNote } = parseResult.data;
    report.status = status;
    report.resolutionNote = resolutionNote;
    report.reviewedBy = req.user.userId;
    report.reviewedAt = new Date();
    await report.save();

    if (report.reportedUserId) {
      if (status === 'resolved' && report.reason === 'false_sos') {
        await User.findByIdAndUpdate(report.reportedUserId, { abuseFlag: true });
      }
      await recalculateResponderReputation(report.reportedUserId.toString());
    }

    await AuditLog.create({
      actorType: 'admin',
      actorId: req.user.userId,
      action: 'admin.report_reviewed',
      targetType: 'IncidentReport',
      targetId: report._id,
      metadata: { status, reason: report.reason, resolutionNote },
    });

    const populated = await IncidentReport.findById(report._id)
      .populate('incidentId', 'category status createdAt')
      .populate('reporterId', 'name email')
      .populate('reportedUserId', 'name email abuseFlag')
      .populate('reviewedBy', 'name email');

    return res.status(200).json({
      message: `Report marked as ${status}`,
      report: populated,
    });
  } catch (error) {
    next(error);
  }
};

const getScorecardsEndpoint = async (req, res, next) => {
  try {
    const data = await getResponseScorecards({ days: req.query.days });
    return res.status(200).json(data);
  } catch (error) {
    next(error);
  }
};

const getHeatmapEndpoint = async (req, res, next) => {
  try {
    const data = await getPrivacyPreservingHeatmap({
      days: req.query.days,
      gridSizeDeg: req.query.gridSizeDeg,
      minCellCount: req.query.minCellCount,
    });
    return res.status(200).json(data);
  } catch (error) {
    next(error);
  }
};

const getHotspotsEndpoint = async (req, res, next) => {
  try {
    const data = await getStatisticalHotspots({
      days: req.query.days,
      gridSizeDeg: req.query.gridSizeDeg,
      minCellCount: req.query.minCellCount,
      zThreshold: req.query.zThreshold ? Number(req.query.zThreshold) : undefined,
    });
    return res.status(200).json(data);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getPendingResponders,
  getAllResponders,
  verifyResponder,
  getAuditLogs,
  getAdminIncidents,
  overrideIncidentStatus,
  getAdminUsers,
  moderateUser,
  getAdminReports,
  reviewReport,
  getScorecardsEndpoint,
  getHeatmapEndpoint,
  getHotspotsEndpoint,
};
