const { z } = require('zod');
const mongoose = require('mongoose');
const ResponderProfile = require('../models/ResponderProfile');
const AuditLog = require('../models/AuditLog');
const User = require('../models/User');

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

module.exports = {
  getPendingResponders,
  getAllResponders,
  verifyResponder,
  getAuditLogs,
};
