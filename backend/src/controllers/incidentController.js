const { z } = require('zod');
const mongoose = require('mongoose');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const ResponderProfile = require('../models/ResponderProfile');
const { rankResponder, MAX_RADIUS_METERS } = require('../services/rankingService');
const { attemptAcceptance } = require('../services/acceptanceService');
const {
  performTransition,
  cancelIncident,
  abandonResponse,
  victimResolveIncident,
  TERMINAL_STATES,
} = require('../services/lifecycleService');
const {
  dispatchIncident,
  discoverAndNotifyResponders,
  notifyIncidentClosed,
} = require('../services/notificationService');
const {
  emitToUser,
  emitToIncident,
  emitToAdmins,
  closeIncidentRoom,
} = require('../sockets/socketServer');

const SOS_RATE_LIMIT_MAX = Number(process.env.SOS_RATE_LIMIT_MAX) || 3; // Max 3 per 24h before flagging

const sosSchema = z.object({
  category: z
    .enum(['Medical', 'Accident', 'Fire', 'Harassment', 'Theft', 'Personal Danger', 'Other'])
    .optional()
    .default('Personal Danger'),
  description: z.string().optional().default(''),
  location: z
    .object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
    })
    .optional(),
  idempotencyKey: z.string().optional(),
  autoDispatch: z.boolean().optional(),
});

const createSOS = async (req, res, next) => {
  try {
    const parseResult = sosSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { category, description, location, idempotencyKey, autoDispatch } = parseResult.data;
    const userId = req.user.userId;

    // 1. Idempotency Key check (AC-SOS-01)
    if (idempotencyKey) {
      const existingKeyIncident = await EmergencyIncident.findOne({
        userId,
        idempotencyKey,
      });
      if (existingKeyIncident) {
        return res.status(200).json({
          message: 'SOS request already processed (idempotent)',
          incident: existingKeyIncident,
          isDuplicate: true,
        });
      }
    }

    // 2. Rapid Double-Click Dedup check (AC-SOS-01)
    // Check if an active incident was created by this user within the last 10 seconds
    const tenSecondsAgo = new Date(Date.now() - 10000);
    const recentDuplicate = await EmergencyIncident.findOne({
      userId,
      status: { $in: ['SOS_TRIGGERED', 'ALERTS_SENT', 'RESPONDER_SEARCHING'] },
      createdAt: { $gte: tenSecondsAgo },
    });

    if (recentDuplicate) {
      return res.status(200).json({
        message: 'Recent SOS active — deduplicated',
        incident: recentDuplicate,
        isDuplicate: true,
      });
    }

    // 3. Abuse Rate-Limiting Check (AC-ABUSE-01 / FR-13)
    const rolling24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent24hCount = await EmergencyIncident.countDocuments({
      userId,
      createdAt: { $gte: rolling24h },
    });

    let abuseFlagged = false;
    if (recent24hCount >= SOS_RATE_LIMIT_MAX) {
      abuseFlagged = true;
      // Set abuseFlag on User document
      await User.findByIdAndUpdate(userId, { abuseFlag: true });
      // Log suspicious frequency to AuditLogs
      await AuditLog.create({
        actorType: 'user',
        actorId: userId,
        action: 'user.sos_rate_limit_flagged',
        targetType: 'EmergencyIncident',
        metadata: {
          recent24hCount,
          threshold: SOS_RATE_LIMIT_MAX,
          note: 'Excessive SOS frequency flagged for admin review',
        },
      });
      console.warn(`[Abuse Warning] User ${userId} exceeded 24h SOS limit (${recent24hCount + 1}). Flagged for admin review.`);
    }

    // 4. Location Parsing (AC-SOS-02)
    let locationAvailable = false;
    let formattedLocation = undefined;

    if (location && typeof location.latitude === 'number' && typeof location.longitude === 'number') {
      locationAvailable = true;
      formattedLocation = {
        type: 'Point',
        coordinates: [location.longitude, location.latitude],
      };
    }

    // 5. Create EmergencyIncident
    const incident = await EmergencyIncident.create({
      userId,
      status: 'SOS_TRIGGERED',
      category,
      description,
      location: formattedLocation,
      locationAvailable,
      idempotencyKey: idempotencyKey || null,
    });

    // 6. Append First Timeline Event (IncidentEvent)
    const firstEvent = await IncidentEvent.create({
      incidentId: incident._id,
      eventType: 'sos_triggered',
      actorType: 'user',
      actorId: userId,
      metadata: {
        category,
        locationAvailable,
        description,
        abuseFlagged,
      },
    });

    if (abuseFlagged) {
      await IncidentEvent.create({
        incidentId: incident._id,
        eventType: 'sos_rate_limit_flagged',
        actorType: 'system',
        actorId: userId,
        metadata: { recent24hCount: recent24hCount + 1, threshold: SOS_RATE_LIMIT_MAX },
      });
    }

    await AuditLog.create({
      actorType: 'user',
      actorId: userId,
      action: 'incident.sos_created',
      targetType: 'EmergencyIncident',
      targetId: incident._id,
      metadata: { category, locationAvailable, abuseFlagged },
    });

    let responseIncident = incident;
    let dispatchResult = null;
    if (autoDispatch === true) {
      dispatchResult = await dispatchIncident(incident._id.toString());
      if (dispatchResult.incident) {
        responseIncident = dispatchResult.incident;
      }
    } else if (process.env.NODE_ENV !== 'test') {
      // Non-blocking immediate fan-out in dev/prod so response returns <50ms
      setImmediate(() => {
        dispatchIncident(incident._id.toString()).catch((err) => {
          console.error('[Dispatch] Async post-SOS dispatch failed:', err.message);
        });
      });
    }

    emitToUser(userId, 'sos:created', {
      incidentId: responseIncident._id.toString(),
      status: responseIncident.status,
    });
    emitToAdmins('admin:incident-update', {
      incidentId: responseIncident._id.toString(),
      status: responseIncident.status,
      category: responseIncident.category,
    });

    return res.status(201).json({
      message: 'SOS triggered successfully',
      incident: responseIncident,
      firstEvent,
      abuseFlagged,
      ...(dispatchResult ? { candidatesNotified: dispatchResult.candidates?.length || 0 } : {}),
    });
  } catch (error) {
    next(error);
  }
};

const getIncidentById = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({
        error: { code: 'INVALID_ID', message: 'Invalid incident ID format' },
      });
    }

    const incident = await EmergencyIncident.findById(incidentId)
      .populate('userId', 'name email role privacySettings')
      .populate('primaryResponderId', 'name email');

    if (!incident) {
      return res.status(404).json({
        error: {
          code: 'INCIDENT_NOT_FOUND',
          message: 'Emergency incident not found',
        },
      });
    }

    // Authorization & Ownership Check
    const isOwner = incident.userId._id.toString() === req.user.userId;
    const isAssignedResponder =
      incident.primaryResponderId && incident.primaryResponderId._id.toString() === req.user.userId;
    const isAdmin = req.user.role === 'admin';

    if (!isOwner && !isAssignedResponder && !isAdmin) {
      await AuditLog.create({
        actorType: req.user.role,
        actorId: req.user.userId,
        action: 'security.idor_attempt',
        targetType: 'EmergencyIncident',
        targetId: incidentId,
        metadata: { note: 'Unauthorized attempt to access incident details' },
      });

      return res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'You are not authorized to view this emergency incident',
        },
      });
    }

    // Fetch timeline events
    const timeline = await IncidentEvent.find({ incidentId })
      .populate('actorId', 'name role')
      .sort({ timestamp: 1 });

    // Enforce Privacy Model (§18 / AC-PRIV-01): strip live location for non-owners after terminal state or when disabled
    const incidentDto = incident.toObject();
    const isClosed = TERMINAL_STATES.includes(incident.status);
    const liveSharingDisabled = incident.userId?.privacySettings?.shareLiveLocationDuringIncident === false;
    if (incidentDto.userId && incidentDto.userId.privacySettings) {
      delete incidentDto.userId.privacySettings;
    }

    if (!isOwner && (isClosed || liveSharingDisabled)) {
      delete incidentDto.location;
      delete incidentDto.responderLiveLocation;
      incidentDto.locationExpired = isClosed;
    } else if (isClosed) {
      incidentDto.locationExpired = true;
    }

    return res.status(200).json({
      incident: incidentDto,
      timeline,
    });
  } catch (error) {
    next(error);
  }
};

const getIncidentHistory = async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const skip = (page - 1) * limit;

    const filter = {
      $or: [
        { userId: req.user.userId },
        { primaryResponderId: req.user.userId },
      ],
    };

    const [incidents, total] = await Promise.all([
      EmergencyIncident.find(filter)
        .populate('userId', 'name email')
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

const getNearbyResponders = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({
        error: { code: 'INVALID_ID', message: 'Invalid incident ID format' },
      });
    }

    const rawRadius = Number(req.query.radius);
    const rawLimit = Number(req.query.limit);
    const radius = Number.isFinite(rawRadius) && rawRadius > 0 ? Math.min(rawRadius, 50000) : MAX_RADIUS_METERS;
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 50) : 10;

    const incident = await EmergencyIncident.findById(incidentId);
    if (!incident) {
      return res.status(404).json({
        error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' },
      });
    }

    const isOwner = incident.userId.toString() === req.user.userId;
    const isAdmin = req.user.role === 'admin';
    if (!isOwner && !isAdmin) {
      await AuditLog.create({
        actorType: req.user.role,
        actorId: req.user.userId,
        action: 'security.idor_attempt',
        targetType: 'EmergencyIncident',
        targetId: incidentId,
        metadata: { note: 'Unauthorized attempt to query nearby responders' },
      });
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'You are not authorized to view nearby responders for this incident' },
      });
    }

    if (!incident.locationAvailable || !incident.location) {
      return res.status(400).json({
        error: { code: 'LOCATION_UNAVAILABLE', message: 'Incident has no location data for discovery' },
      });
    }

    // Coordinates are [longitude, latitude]
    const [longitude, latitude] = incident.location.coordinates;

    // Exclude responders currently holding an active primary assignment (PRD §14.1)
    const busyResponderUserIds = await EmergencyIncident.distinct('primaryResponderId', {
      status: { $in: ['RESPONDER_ASSIGNED', 'EN_ROUTE', 'RESPONDER_REACHED'] },
      primaryResponderId: { $ne: null },
    });

    // 1. Geospatial Query (2dsphere)
    // Find verified and available responders within radius
    const responders = await ResponderProfile.aggregate([
      {
        $geoNear: {
          near: { type: 'Point', coordinates: [longitude, latitude] },
          distanceField: 'distanceMeters',
          maxDistance: radius,
          query: {
            verificationStatus: 'verified',
            availability: 'available',
            userId: { $nin: [...busyResponderUserIds, incident.userId] },
          },
          spherical: true,
        },
      },
    ]);

    // 2. Rank Candidates
    const rankedCandidates = responders.map(responder => {
      const ranking = rankResponder(responder, responder.distanceMeters, radius);
      return {
        responderId: responder._id,
        userId: responder.userId,
        distanceMeters: responder.distanceMeters,
        priorityScore: ranking.priorityScore,
        breakdown: ranking.breakdown,
        explanation: ranking.explanation,
        // Include basic responder details for client display
        reliabilityScore: responder.reliabilityScore,
        totalResponses: responder.totalResponses,
      };
    });

    // 3. Sort by priority score (descending)
    rankedCandidates.sort((a, b) => b.priorityScore - a.priorityScore);

    // Apply limit
    const topCandidates = rankedCandidates.slice(0, limit);

    // Optional: Log an event if we want to simulate the notification phase
    // if state needs to change to RESPONDER_SEARCHING, we can do it here or in a separate endpoint
    // For now, just return the ranked candidates

    return res.status(200).json({
      message: 'Nearby responders discovered and ranked',
      count: topCandidates.length,
      candidates: topCandidates,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/incidents/:id/accept (and /respond alias)
 * "I'm Responding" — Phase 6 atomic acceptance endpoint.
 * Delegates all business logic to acceptanceService.attemptAcceptance().
 */
const acceptIncident = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    const responderUserId = req.user.userId;

    const result = await attemptAcceptance(incidentId, responderUserId);

    if (!result.success) {
      return res.status(result.statusCode).json({
        error: result.error,
        ...(result.incident && { incident: result.incident }),
      });
    }

    const incId = result.incident._id.toString();
    const acceptedPayload = { incidentId: incId, responderId: responderUserId };
    emitToIncident(incId, 'sos:responder-accepted', acceptedPayload);
    emitToIncident(incId, 'sos:status-update', { incidentId: incId, status: 'RESPONDER_ASSIGNED' });
    emitToUser(result.incident.userId, 'sos:responder-accepted', acceptedPayload);
    for (const r of result.incident.respondersNotified || []) {
      if (r.responderId && r.responderId.toString() !== responderUserId) {
        emitToUser(r.responderId, 'sos:responder-accepted', acceptedPayload);
      }
    }
    emitToAdmins('admin:incident-update', { incidentId: incId, status: 'RESPONDER_ASSIGNED' });

    return res.status(200).json({
      message: "You are now the primary responder for this incident.",
      incident: result.incident,
      event: result.event,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/incidents/:id/en-route
 * Responder marks themselves as en route to the incident scene.
 */
const enRoute = async (req, res, next) => {
  try {
    const result = await performTransition(req.params.id, req.user.userId, 'en_route');
    if (!result.success) {
      return res.status(result.statusCode).json({
        error: result.error,
        ...(result.incident && { incident: result.incident }),
      });
    }
    emitToIncident(req.params.id, 'sos:status-update', { incidentId: req.params.id, status: 'EN_ROUTE' });
    emitToAdmins('admin:incident-update', { incidentId: req.params.id, status: 'EN_ROUTE' });
    return res.status(200).json({
      message: 'Status updated to EN_ROUTE. Navigate safely!',
      incident: result.incident,
      event: result.event,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/incidents/:id/reached
 * Responder marks themselves as having physically reached the scene.
 */
const reached = async (req, res, next) => {
  try {
    const result = await performTransition(req.params.id, req.user.userId, 'reached');
    if (!result.success) {
      return res.status(result.statusCode).json({
        error: result.error,
        ...(result.incident && { incident: result.incident }),
      });
    }
    emitToIncident(req.params.id, 'sos:status-update', { incidentId: req.params.id, status: 'RESPONDER_REACHED' });
    emitToAdmins('admin:incident-update', { incidentId: req.params.id, status: 'RESPONDER_REACHED' });
    return res.status(200).json({
      message: 'You have reached the scene. Help is here!',
      incident: result.incident,
      event: result.event,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/incidents/:id/resolve
 * Responder marks the incident as resolved.
 * Optionally accepts a resolutionNote in the request body.
 */
const resolveIncident = async (req, res, next) => {
  try {
    const { resolutionNote } = req.body || {};
    const result = await performTransition(
      req.params.id,
      req.user.userId,
      'resolve',
      { resolutionNote }
    );
    if (!result.success) {
      return res.status(result.statusCode).json({
        error: result.error,
        ...(result.incident && { incident: result.incident }),
      });
    }
    emitToIncident(req.params.id, 'sos:resolved', {
      incidentId: req.params.id,
      resolutionNote: result.incident.resolutionNote || '',
    });
    emitToIncident(req.params.id, 'sos:status-update', { incidentId: req.params.id, status: 'RESOLVED' });
    emitToAdmins('admin:incident-update', { incidentId: req.params.id, status: 'RESOLVED' });
    closeIncidentRoom(req.params.id);

    return res.status(200).json({
      message: 'Incident successfully resolved. Thank you for responding!',
      incident: result.incident,
      event: result.event,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/incidents/my-assignments
 * Returns incidents where the authenticated user is the primary responder,
 * filtered to active (non-terminal) states.
 */
const getMyAssignments = async (req, res, next) => {
  try {
    const responderId = req.user.userId;
    const { includeResolved } = req.query;

    const statusFilter = includeResolved === 'true'
      ? { $nin: ['CANCELLED', 'EXPIRED'] }
      : { $nin: ['RESOLVED', 'CANCELLED', 'EXPIRED'] };

    const incidents = await EmergencyIncident.find({
      primaryResponderId: responderId,
      status: statusFilter,
    })
      .populate('userId', 'name email')
      .sort({ updatedAt: -1 })
      .limit(20);

    return res.status(200).json({ incidents });
  } catch (error) {
    next(error);
  }
};

const cancelIncidentEndpoint = async (req, res, next) => {
  try {
    const { reason, cancellationReason } = req.body || {};
    const result = await cancelIncident(
      req.params.id,
      req.user.userId,
      req.user.role,
      cancellationReason || reason || ''
    );
    if (!result.success) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    await notifyIncidentClosed(result.incident, 'sos_cancelled', {
      reason: result.incident.cancellationReason,
    });
    emitToIncident(req.params.id, 'sos:cancelled', {
      incidentId: req.params.id,
      reason: result.incident.cancellationReason,
    });
    emitToIncident(req.params.id, 'sos:status-update', { incidentId: req.params.id, status: 'CANCELLED' });
    for (const r of result.incident.respondersNotified || []) {
      if (r.responderId) {
        emitToUser(r.responderId, 'sos:cancelled', {
          incidentId: req.params.id,
          reason: result.incident.cancellationReason,
        });
      }
    }
    emitToAdmins('admin:incident-update', { incidentId: req.params.id, status: 'CANCELLED' });
    closeIncidentRoom(req.params.id);

    return res.status(200).json({
      message: 'Incident cancelled successfully',
      incident: result.incident,
      event: result.event,
    });
  } catch (error) {
    next(error);
  }
};

const abandonIncidentEndpoint = async (req, res, next) => {
  try {
    const { reason } = req.body || {};
    const result = await abandonResponse(req.params.id, req.user.userId, reason || '');
    if (!result.success) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    // Re-notify nearby/backup responders immediately
    await discoverAndNotifyResponders(result.incident._id.toString());
    emitToIncident(req.params.id, 'sos:status-update', {
      incidentId: req.params.id,
      status: 'RESPONDER_SEARCHING',
    });
    emitToAdmins('admin:incident-update', {
      incidentId: req.params.id,
      status: 'RESPONDER_SEARCHING',
    });
    return res.status(200).json({
      message: 'Response cancelled; incident reopened for nearby responders',
      incident: result.incident,
      event: result.event,
    });
  } catch (error) {
    next(error);
  }
};

const victimResolveEndpoint = async (req, res, next) => {
  try {
    const { resolutionNote } = req.body || {};
    const result = await victimResolveIncident(
      req.params.id,
      req.user.userId,
      resolutionNote || ''
    );
    if (!result.success) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    await notifyIncidentClosed(result.incident, 'sos_resolved', {
      resolutionNote: result.incident.resolutionNote,
    });
    emitToIncident(req.params.id, 'sos:resolved', {
      incidentId: req.params.id,
      resolutionNote: result.incident.resolutionNote || '',
    });
    emitToIncident(req.params.id, 'sos:status-update', { incidentId: req.params.id, status: 'RESOLVED' });
    emitToAdmins('admin:incident-update', { incidentId: req.params.id, status: 'RESOLVED' });
    closeIncidentRoom(req.params.id);

    return res.status(200).json({
      message: 'Incident marked as resolved by user',
      incident: result.incident,
      event: result.event,
    });
  } catch (error) {
    next(error);
  }
};

const dispatchIncidentEndpoint = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid incident ID format' } });
    }
    const incident = await EmergencyIncident.findById(incidentId);
    if (!incident) {
      return res.status(404).json({ error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' } });
    }
    if (incident.userId.toString() !== req.user.userId && req.user.role !== 'admin') {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not authorized' } });
    }
    const result = await dispatchIncident(incidentId);
    return res.status(200).json({
      message: 'Incident alerts dispatched',
      incident: result.incident || incident,
      contactsCount: result.contactsCount || 0,
      candidates: result.candidates || [],
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/incidents/incoming-alerts
 * Returns open RESPONDER_SEARCHING / ESCALATED incidents for verified, available responders
 * with privacy-minimal fields (PRD §18: category, distance/area, priorityScore, no live trail).
 */
const getIncomingAlerts = async (req, res, next) => {
  try {
    const responderProfile = await ResponderProfile.findOne({ userId: req.user.userId });
    if (!responderProfile || responderProfile.verificationStatus !== 'verified') {
      return res.status(403).json({
        error: {
          code: 'RESPONDER_NOT_VERIFIED',
          message: 'Only verified responders can view incoming SOS alerts',
        },
      });
    }

    if (responderProfile.availability !== 'available') {
      return res.status(200).json({ alerts: [], availability: responderProfile.availability });
    }

    const openIncidents = await EmergencyIncident.find({
      status: { $in: ['RESPONDER_SEARCHING', 'ESCALATED'] },
      primaryResponderId: null,
      userId: { $ne: req.user.userId },
    })
      .sort({ createdAt: -1 })
      .limit(20);

    const hasResponderLoc = responderProfile.lastKnownLocation?.coordinates?.length === 2;
    const [rLng, rLat] = hasResponderLoc ? responderProfile.lastKnownLocation.coordinates : [0, 0];

    const toRadians = (deg) => (deg * Math.PI) / 180;
    const calcMeters = (lat1, lon1, lat2, lon2) => {
      const R = 6371000;
      const dLat = toRadians(lat2 - lat1);
      const dLon = toRadians(lon2 - lon1);
      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    };

    const alerts = [];
    for (const inc of openIncidents) {
      const notifiedEntry = (inc.respondersNotified || []).find(
        (n) => n.responderId && n.responderId.toString() === req.user.userId
      );

      let distanceMeters = null;
      if (hasResponderLoc && inc.locationAvailable && inc.location?.coordinates?.length === 2) {
        const [iLng, iLat] = inc.location.coordinates;
        distanceMeters = Math.round(calcMeters(rLat, rLng, iLat, iLng));
      }

      // Show if explicitly notified OR within wider discovery radius OR incident has no GPS
      const radiusLimit = inc.escalationTier >= 2 ? 15000 : MAX_RADIUS_METERS;
      if (!notifiedEntry && distanceMeters !== null && distanceMeters > radiusLimit) {
        continue;
      }

      const ranking = rankResponder(
        responderProfile,
        distanceMeters !== null ? distanceMeters : radiusLimit * 0.5,
        radiusLimit
      );

      alerts.push({
        _id: inc._id,
        category: inc.category,
        status: inc.status,
        escalationTier: inc.escalationTier,
        locationAvailable: inc.locationAvailable,
        distanceMeters,
        priorityScore: notifiedEntry?.priorityScore ?? ranking.priorityScore,
        explanation: ranking.explanation,
        createdAt: inc.createdAt,
      });
    }

    alerts.sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));

    return res.status(200).json({ alerts });
  } catch (error) {
    next(error);
  }
};

const locationUpdateSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

/**
 * POST /api/incidents/:id/location
 * Live location update during active incident; strictly rejected once closed (AC-PRIV-01 / TC-12).
 */
const postIncidentLocation = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid incident ID format' } });
    }

    const parseResult = locationUpdateSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: parseResult.error.errors[0].message },
      });
    }

    const incident = await EmergencyIncident.findById(incidentId);
    if (!incident) {
      return res.status(404).json({ error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' } });
    }

    if (TERMINAL_STATES.includes(incident.status)) {
      return res.status(409).json({
        error: {
          code: 'INCIDENT_ALREADY_CLOSED',
          message: `Live location updates are disabled because incident is ${incident.status}`,
        },
      });
    }

    const isOwner = incident.userId.toString() === req.user.userId;
    const isAssignedResponder =
      incident.primaryResponderId && incident.primaryResponderId.toString() === req.user.userId;

    if (!isOwner && !isAssignedResponder) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Not authorized to update location for this incident' },
      });
    }

    const { latitude, longitude } = parseResult.data;
    const geoPoint = { type: 'Point', coordinates: [longitude, latitude] };
    const source = isAssignedResponder ? 'responder' : 'user';

    if (source === 'user') {
      const owner = await User.findById(req.user.userId).select('privacySettings');
      if (owner?.privacySettings?.shareLiveLocationDuringIncident === false) {
        return res.status(403).json({
          error: { code: 'PRIVACY_DISABLED', message: 'Live location sharing is disabled in your privacy settings' },
        });
      }
      await EmergencyIncident.findByIdAndUpdate(incidentId, {
        $set: { location: geoPoint, locationAvailable: true },
      });
    } else {
      await EmergencyIncident.findByIdAndUpdate(incidentId, {
        $set: { responderLiveLocation: geoPoint },
      });
      await ResponderProfile.findOneAndUpdate(
        { userId: req.user.userId },
        { $set: { lastKnownLocation: geoPoint, lastLocationAt: new Date() } }
      );
    }

    emitToIncident(incidentId, 'sos:location-update', {
      incidentId,
      source,
      point: { latitude, longitude },
      timestamp: new Date().toISOString(),
    });

    return res.status(200).json({
      message: 'Location updated',
      source,
      point: { latitude, longitude },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/incidents/:id/location
 * Returns live location only while incident is active (AC-PRIV-01 / TC-12).
 */
const getIncidentLocation = async (req, res, next) => {
  try {
    const incidentId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(incidentId)) {
      return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Invalid incident ID format' } });
    }

    const incident = await EmergencyIncident.findById(incidentId).populate('userId', 'privacySettings');
    if (!incident) {
      return res.status(404).json({ error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' } });
    }

    const isOwner = incident.userId._id.toString() === req.user.userId;
    const isAssignedResponder =
      incident.primaryResponderId && incident.primaryResponderId.toString() === req.user.userId;
    const isAdmin = req.user.role === 'admin';

    if (!isOwner && !isAssignedResponder && !isAdmin) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Unauthorized' } });
    }

    if (TERMINAL_STATES.includes(incident.status)) {
      return res.status(403).json({
        error: {
          code: 'LOCATION_ACCESS_EXPIRED',
          message: `Live location access expired when incident became ${incident.status}`,
        },
      });
    }

    if (!isOwner && incident.userId?.privacySettings?.shareLiveLocationDuringIncident === false) {
      return res.status(403).json({
        error: { code: 'PRIVACY_DISABLED', message: 'User has disabled live location sharing' },
      });
    }

    return res.status(200).json({
      incidentId,
      status: incident.status,
      location: incident.location || null,
      responderLiveLocation: incident.responderLiveLocation || null,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createSOS,
  getIncidentById,
  getIncidentHistory,
  getNearbyResponders,
  acceptIncident,
  enRoute,
  reached,
  resolveIncident,
  getMyAssignments,
  cancelIncidentEndpoint,
  abandonIncidentEndpoint,
  victimResolveEndpoint,
  dispatchIncidentEndpoint,
  getIncomingAlerts,
  postIncidentLocation,
  getIncidentLocation,
};

