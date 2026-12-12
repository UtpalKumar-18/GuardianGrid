const { z } = require('zod');
const mongoose = require('mongoose');
const ResponderProfile = require('../models/ResponderProfile');
const EmergencyIncident = require('../models/EmergencyIncident');
const User = require('../models/User');

const applySchema = z.object({
  phone: z.string().optional().default(''),
  organization: z.string().optional().default(''),
  idProofType: z.string().optional().default('Government ID'),
  notes: z.string().optional().default(''),
});

const availabilitySchema = z.object({
  availability: z.enum(['available', 'responding', 'temporarily_unavailable', 'offline']),
  location: z
    .object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
    })
    .optional(),
});

const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

const applyResponder = async (req, res, next) => {
  try {
    const parseResult = applySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { phone, organization, idProofType, notes } = parseResult.data;

    let existingProfile = await ResponderProfile.findOne({ userId: req.user.userId });

    if (existingProfile) {
      if (existingProfile.verificationStatus === 'pending') {
        return res.status(409).json({
          error: {
            code: 'APPLICATION_PENDING',
            message: 'Your responder application is already pending admin verification',
          },
          responderProfile: existingProfile,
        });
      }

      if (existingProfile.verificationStatus === 'verified') {
        return res.status(409).json({
          error: {
            code: 'ALREADY_VERIFIED',
            message: 'You are already an approved, verified responder',
          },
          responderProfile: existingProfile,
        });
      }

      // If previously rejected, allow re-application
      existingProfile.verificationStatus = 'pending';
      existingProfile.rejectionReason = null;
      existingProfile.applicationDetails = { phone, organization, idProofType, notes };
      await existingProfile.save();

      return res.status(200).json({
        message: 'Responder re-application submitted successfully',
        responderProfile: existingProfile,
      });
    }

    const newProfile = await ResponderProfile.create({
      userId: req.user.userId,
      verificationStatus: 'pending',
      availability: 'offline',
      reliabilityScore: 85,
      applicationDetails: { phone, organization, idProofType, notes },
    });

    return res.status(201).json({
      message: 'Responder application submitted successfully',
      responderProfile: newProfile,
    });
  } catch (error) {
    next(error);
  }
};

const getMeResponder = async (req, res, next) => {
  try {
    const responderProfile = await ResponderProfile.findOne({ userId: req.user.userId });
    return res.status(200).json({ responderProfile });
  } catch (error) {
    next(error);
  }
};

const updateAvailability = async (req, res, next) => {
  try {
    const parseResult = availabilitySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { availability, location } = parseResult.data;

    const profile = await ResponderProfile.findOne({ userId: req.user.userId });
    if (!profile) {
      return res.status(404).json({
        error: {
          code: 'RESPONDER_NOT_FOUND',
          message: 'No responder profile found for this user',
        },
      });
    }

    // Only verified responders can toggle availability
    if (profile.verificationStatus !== 'verified') {
      return res.status(403).json({
        error: {
          code: 'UNVERIFIED_RESPONDER',
          message: 'Only verified responders can toggle availability states',
        },
      });
    }

    const activeAssignment = await EmergencyIncident.exists({
      primaryResponderId: req.user.userId,
      status: { $in: ['RESPONDER_ASSIGNED', 'EN_ROUTE', 'RESPONDER_REACHED'] },
    });

    if (availability === 'responding' && !activeAssignment) {
      return res.status(400).json({
        error: {
          code: 'INVALID_AVAILABILITY',
          message: 'Cannot manually set availability to "responding" without an active assignment',
        },
      });
    }

    if (availability === 'available' && activeAssignment) {
      return res.status(409).json({
        error: {
          code: 'ACTIVE_ASSIGNMENT_EXISTS',
          message: 'Resolve or cancel your active incident before marking yourself available',
        },
      });
    }

    profile.availability = availability;

    if (location) {
      profile.lastKnownLocation = {
        type: 'Point',
        coordinates: [location.longitude, location.latitude],
      };
      profile.lastLocationAt = new Date();
    }

    await profile.save();

    return res.status(200).json({
      message: `Responder availability updated to ${availability}`,
      responderProfile: profile,
    });
  } catch (error) {
    next(error);
  }
};

const updateLocation = async (req, res, next) => {
  try {
    const parseResult = locationSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { latitude, longitude } = parseResult.data;

    const profile = await ResponderProfile.findOne({ userId: req.user.userId });
    if (!profile) {
      return res.status(404).json({
        error: {
          code: 'RESPONDER_NOT_FOUND',
          message: 'Responder profile not found',
        },
      });
    }

    if (profile.verificationStatus !== 'verified') {
      return res.status(403).json({
        error: {
          code: 'UNVERIFIED_RESPONDER',
          message: 'Only verified responders can broadcast location updates',
        },
      });
    }

    profile.lastKnownLocation = {
      type: 'Point',
      coordinates: [longitude, latitude],
    };
    profile.lastLocationAt = new Date();

    await profile.save();

    return res.status(200).json({
      message: 'Responder location updated successfully',
      lastKnownLocation: profile.lastKnownLocation,
      lastLocationAt: profile.lastLocationAt,
    });
  } catch (error) {
    next(error);
  }
};

const getPublicResponderProfile = async (req, res, next) => {
  try {
    const responderId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(responderId)) {
      return res.status(400).json({
        error: { code: 'INVALID_ID', message: 'Invalid responder ID format' },
      });
    }

    let profile = await ResponderProfile.findById(responderId).populate('userId', 'name role');
    if (!profile) {
      profile = await ResponderProfile.findOne({ userId: responderId }).populate('userId', 'name role');
    }

    if (!profile) {
      return res.status(404).json({
        error: {
          code: 'RESPONDER_NOT_FOUND',
          message: 'Responder profile not found',
        },
      });
    }

    const isNewResponder = (profile.successfulResponses || 0) < 3;

    // Public safe DTO (PRD §15.2)
    const safeProfile = {
      _id: profile._id,
      userId: profile.userId?._id || null,
      name: profile.userId?.name || 'Verified Responder',
      verificationStatus: profile.verificationStatus,
      isNewResponder,
      reliabilityLabel: isNewResponder
        ? 'New responder'
        : `Reliable · ${Math.round(profile.reliabilityScore)}`,
      reliabilityScore: isNewResponder ? null : profile.reliabilityScore,
      totalResponses: profile.totalResponses,
      successfulResponses: profile.successfulResponses,
      avgRating: isNewResponder ? null : profile.avgRating,
      createdAt: profile.createdAt,
    };

    return res.status(200).json({ responderProfile: safeProfile });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  applyResponder,
  getMeResponder,
  updateAvailability,
  updateLocation,
  getPublicResponderProfile,
};
