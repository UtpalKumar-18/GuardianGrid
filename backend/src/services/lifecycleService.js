const mongoose = require('mongoose');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const ResponderProfile = require('../models/ResponderProfile');
const AuditLog = require('../models/AuditLog');
const { recalculateResponderReputation } = require('./reputationService');

/**
 * Lifecycle & State Machine Service (PRD §13)
 *
 * Single source of truth for incident state transitions:
 *   SOS_TRIGGERED → ALERTS_SENT → RESPONDER_SEARCHING → RESPONDER_ASSIGNED
 *   → EN_ROUTE → RESPONDER_REACHED → RESOLVED
 *   Side branches: CANCELLED, ESCALATED, EXPIRED
 */

const TERMINAL_STATES = ['RESOLVED', 'CANCELLED', 'EXPIRED'];

const VALID_STATE_TRANSITIONS = {
  SOS_TRIGGERED: ['ALERTS_SENT', 'CANCELLED'],
  ALERTS_SENT: ['RESPONDER_SEARCHING', 'RESPONDER_ASSIGNED', 'ESCALATED', 'EXPIRED', 'CANCELLED'],
  RESPONDER_SEARCHING: ['RESPONDER_ASSIGNED', 'ESCALATED', 'EXPIRED', 'CANCELLED'],
  ESCALATED: ['RESPONDER_SEARCHING', 'RESPONDER_ASSIGNED', 'EXPIRED', 'CANCELLED'],
  RESPONDER_ASSIGNED: ['EN_ROUTE', 'CANCELLED', 'RESPONDER_SEARCHING', 'RESOLVED'],
  EN_ROUTE: ['RESPONDER_REACHED', 'RESOLVED', 'CANCELLED'],
  RESPONDER_REACHED: ['RESOLVED'],
  RESOLVED: [],
  CANCELLED: [],
  EXPIRED: [],
};

// Responder-step linear transitions preserved for existing Phase 7 endpoints
const TRANSITIONS = {
  en_route: {
    from: 'RESPONDER_ASSIGNED',
    to: 'EN_ROUTE',
    eventType: 'responder_en_route',
  },
  reached: {
    from: 'EN_ROUTE',
    to: 'RESPONDER_REACHED',
    eventType: 'responder_reached',
  },
  resolve: {
    from: 'RESPONDER_REACHED',
    to: 'RESOLVED',
    eventType: 'incident_resolved',
  },
};

/**
 * Unified state transition guard & executor (PRD §13.2 / §26).
 */
const transitionIncidentState = async (
  incidentId,
  {
    toStatus,
    eventType,
    actorType = 'system',
    actorId = null,
    metadata = {},
    updateFields = {},
    allowAdminOverride = false,
  }
) => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    return {
      success: false,
      statusCode: 400,
      error: { code: 'INVALID_ID', message: 'Invalid incident ID format.' },
    };
  }

  const incident = await EmergencyIncident.findById(incidentId);
  if (!incident) {
    return {
      success: false,
      statusCode: 404,
      error: { code: 'INCIDENT_NOT_FOUND', message: 'The specified emergency incident does not exist.' },
    };
  }

  const currentStatus = incident.status;
  const allowedTargets = VALID_STATE_TRANSITIONS[currentStatus] || [];

  if (!allowedTargets.includes(toStatus)) {
    const canOverride = allowAdminOverride && actorType === 'admin';
    if (!canOverride) {
      if (TERMINAL_STATES.includes(currentStatus)) {
        return {
          success: false,
          statusCode: 409,
          error: {
            code: 'INCIDENT_ALREADY_CLOSED',
            message: `Incident is already closed in "${currentStatus}" state.`,
          },
        };
      }
      return {
        success: false,
        statusCode: 409,
        error: {
          code: 'INVALID_TRANSITION',
          message: `Illegal state transition from "${currentStatus}" to "${toStatus}".`,
        },
      };
    }
  }

  const setPayload = {
    status: toStatus,
    ...updateFields,
  };

  // Atomic check on current status to avoid concurrent transition races
  const updatedIncident = await EmergencyIncident.findOneAndUpdate(
    { _id: incidentId, status: currentStatus },
    { $set: setPayload },
    { new: true }
  );

  if (!updatedIncident) {
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'TRANSITION_CONFLICT',
        message: 'Incident state changed concurrently; please retry.',
      },
    };
  }

  const event = await IncidentEvent.create({
    incidentId: updatedIncident._id,
    eventType,
    actorType,
    actorId: actorId || null,
    metadata: {
      previousStatus: currentStatus,
      newStatus: toStatus,
      ...metadata,
    },
  });

  if (allowAdminOverride && actorType === 'admin') {
    await AuditLog.create({
      actorType: 'admin',
      actorId,
      action: 'admin.incident_override',
      targetType: 'EmergencyIncident',
      targetId: updatedIncident._id,
      metadata: {
        previousStatus: currentStatus,
        newStatus: toStatus,
        ...metadata,
      },
    });
  }

  return {
    success: true,
    statusCode: 200,
    incident: updatedIncident,
    event,
    previousStatus: currentStatus,
  };
};

/**
 * Cancel an incident (PRD FR-10, W12, AC-SOS-04).
 * Before alerts go out (SOS_TRIGGERED), reason is optional.
 * Once alerts have been sent, reason is mandatory.
 */
const cancelIncident = async (incidentId, actorUserId, actorRole, reason = '') => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    return {
      success: false,
      statusCode: 400,
      error: { code: 'INVALID_ID', message: 'Invalid incident ID format.' },
    };
  }

  const incident = await EmergencyIncident.findById(incidentId);
  if (!incident) {
    return {
      success: false,
      statusCode: 404,
      error: { code: 'INCIDENT_NOT_FOUND', message: 'The specified emergency incident does not exist.' },
    };
  }

  const isOwner = incident.userId.toString() === actorUserId;
  const isAdmin = actorRole === 'admin';
  if (!isOwner && !isAdmin) {
    return {
      success: false,
      statusCode: 403,
      error: { code: 'FORBIDDEN', message: 'Only the incident owner or an admin can cancel this incident.' },
    };
  }

  if (TERMINAL_STATES.includes(incident.status)) {
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'INCIDENT_ALREADY_CLOSED',
        message: `Incident is already closed (${incident.status}).`,
      },
    };
  }

  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  const alertsAlreadySent = incident.status !== 'SOS_TRIGGERED';

  if (alertsAlreadySent && !trimmedReason) {
    return {
      success: false,
      statusCode: 400,
      error: {
        code: 'CANCELLATION_REASON_REQUIRED',
        message: 'A cancellation reason is required after emergency alerts have already been sent.',
      },
    };
  }

  const previousResponderId = incident.primaryResponderId;

  const result = await transitionIncidentState(incidentId, {
    toStatus: 'CANCELLED',
    eventType: 'incident_cancelled',
    actorType: isAdmin && !isOwner ? 'admin' : 'user',
    actorId: actorUserId,
    updateFields: {
      cancelledAt: new Date(),
      cancellationReason: trimmedReason || 'Cancelled during grace window',
    },
    metadata: {
      reason: trimmedReason || 'Cancelled during grace window',
      alertsAlreadySent,
    },
  });

  if (!result.success) return result;

  // Release assigned responder back to available if one was assigned
  if (previousResponderId) {
    await ResponderProfile.findOneAndUpdate(
      { userId: previousResponderId, availability: 'responding' },
      { $set: { availability: 'available' } }
    );
  }

  await AuditLog.create({
    actorType: isAdmin && !isOwner ? 'admin' : 'user',
    actorId: actorUserId,
    action: 'incident.cancelled',
    targetType: 'EmergencyIncident',
    targetId: incident._id,
    metadata: {
      previousStatus: incident.status,
      reason: trimmedReason || 'Cancelled during grace window',
      alertsAlreadySent,
    },
  });

  return result;
};

/**
 * Assigned responder abandons/cancels their response (PRD §13.2: RESPONDER_ASSIGNED → RESPONDER_SEARCHING).
 */
const abandonResponse = async (incidentId, responderUserId, reason = '') => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    return {
      success: false,
      statusCode: 400,
      error: { code: 'INVALID_ID', message: 'Invalid incident ID format.' },
    };
  }

  const incident = await EmergencyIncident.findById(incidentId);
  if (!incident) {
    return {
      success: false,
      statusCode: 404,
      error: { code: 'INCIDENT_NOT_FOUND', message: 'The specified emergency incident does not exist.' },
    };
  }

  if (!incident.primaryResponderId || incident.primaryResponderId.toString() !== responderUserId) {
    return {
      success: false,
      statusCode: 403,
      error: {
        code: 'NOT_PRIMARY_RESPONDER',
        message: 'Only the assigned primary responder can abandon this response.',
      },
    };
  }

  if (!['RESPONDER_ASSIGNED', 'EN_ROUTE'].includes(incident.status)) {
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'INVALID_TRANSITION',
        message: `Cannot abandon response from "${incident.status}" state.`,
      },
    };
  }

  const previousStatus = incident.status;
  const updatedIncident = await EmergencyIncident.findOneAndUpdate(
    { _id: incidentId, status: previousStatus, primaryResponderId: responderUserId },
    { $set: { status: 'RESPONDER_SEARCHING', primaryResponderId: null, lastEscalatedAt: new Date() } },
    { new: true }
  );

  if (!updatedIncident) {
    return {
      success: false,
      statusCode: 409,
      error: { code: 'TRANSITION_CONFLICT', message: 'Incident state changed concurrently.' },
    };
  }

  const event = await IncidentEvent.create({
    incidentId: updatedIncident._id,
    eventType: 'responder_abandoned',
    actorType: 'responder',
    actorId: responderUserId,
    metadata: {
      previousStatus,
      newStatus: 'RESPONDER_SEARCHING',
      reason: reason || 'Responder unable to continue',
    },
  });

  // Update responder stats: increment totalResponses (without successfulResponses) and restore availability
  const profile = await ResponderProfile.findOne({ userId: responderUserId });
  if (profile) {
    const newTotal = (profile.totalResponses || 0) + 1;
    const newSuccessful = profile.successfulResponses || 0;
    const abandonedCount = Math.max(0, newTotal - newSuccessful);
    profile.totalResponses = newTotal;
    profile.cancellationRate = Number((abandonedCount / newTotal).toFixed(4));
    profile.availability = 'available';
    await profile.save();
    await recalculateResponderReputation(responderUserId);
  }

  return {
    success: true,
    statusCode: 200,
    incident: updatedIncident,
    event,
  };
};

/**
 * Victim (incident owner) resolves their own incident (PRD §8.2 / FR-11 / §13.2).
 */
const victimResolveIncident = async (incidentId, userId, resolutionNote = '') => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    return {
      success: false,
      statusCode: 400,
      error: { code: 'INVALID_ID', message: 'Invalid incident ID format.' },
    };
  }

  const incident = await EmergencyIncident.findById(incidentId);
  if (!incident) {
    return {
      success: false,
      statusCode: 404,
      error: { code: 'INCIDENT_NOT_FOUND', message: 'The specified emergency incident does not exist.' },
    };
  }

  if (incident.userId.toString() !== userId) {
    return {
      success: false,
      statusCode: 403,
      error: { code: 'FORBIDDEN', message: 'Only the incident owner can resolve via this endpoint.' },
    };
  }

  if (TERMINAL_STATES.includes(incident.status)) {
    return {
      success: false,
      statusCode: 409,
      error: { code: 'INCIDENT_ALREADY_CLOSED', message: `Incident is already closed (${incident.status}).` },
    };
  }

  if (!['RESPONDER_ASSIGNED', 'EN_ROUTE', 'RESPONDER_REACHED'].includes(incident.status)) {
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'INVALID_TRANSITION',
        message: 'Use cancel before a responder is assigned; resolve is available once a responder is assigned.',
      },
    };
  }

  const result = await transitionIncidentState(incidentId, {
    toStatus: 'RESOLVED',
    eventType: 'incident_resolved',
    actorType: 'user',
    actorId: userId,
    updateFields: {
      resolvedAt: new Date(),
      ...(resolutionNote ? { resolutionNote } : {}),
    },
    metadata: {
      ...(resolutionNote ? { resolutionNote } : {}),
      resolvedBy: 'user',
    },
  });

  if (result.success && incident.primaryResponderId) {
    await ResponderProfile.findOneAndUpdate(
      { userId: incident.primaryResponderId },
      {
        $inc: { totalResponses: 1, successfulResponses: 1 },
        $set: { availability: 'available' },
      }
    );
    await recalculateResponderReputation(incident.primaryResponderId.toString());
  }

  return result;
};

/**
 * Perform a lifecycle state transition.
 *
 * @param {string} incidentId
 * @param {string} responderUserId - The userId attempting the transition
 * @param {'en_route'|'reached'|'resolve'} action - Which transition to apply
 * @param {object} [extras={}] - Optional extra data (e.g. resolutionNote for resolve)
 * @returns {object} { success, incident?, event?, error?, statusCode }
 */
const performTransition = async (incidentId, responderUserId, action, extras = {}) => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    return {
      success: false,
      statusCode: 400,
      error: { code: 'INVALID_ID', message: 'Invalid incident ID format.' },
    };
  }

  const transition = TRANSITIONS[action];
  if (!transition) {
    return {
      success: false,
      statusCode: 400,
      error: { code: 'INVALID_ACTION', message: `Unknown lifecycle action: "${action}"` },
    };
  }

  // 1. Load the incident
  const incident = await EmergencyIncident.findById(incidentId);
  if (!incident) {
    return {
      success: false,
      statusCode: 404,
      error: { code: 'INCIDENT_NOT_FOUND', message: 'The specified emergency incident does not exist.' },
    };
  }

  // 2. Verify caller is the assigned primary responder
  if (!incident.primaryResponderId || incident.primaryResponderId.toString() !== responderUserId) {
    return {
      success: false,
      statusCode: 403,
      error: {
        code: 'NOT_PRIMARY_RESPONDER',
        message: 'Only the assigned primary responder can update this incident status.',
      },
    };
  }

  // 3. Check the incident is in the expected "from" state
  if (incident.status !== transition.from) {
    // Special: idempotent — already in target state
    if (incident.status === transition.to) {
      return {
        success: false,
        statusCode: 200,
        error: {
          code: 'ALREADY_IN_STATE',
          message: `Incident is already in "${transition.to}" state.`,
        },
        incident,
      };
    }

    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'INVALID_TRANSITION',
        message: `Cannot transition from "${incident.status}" to "${transition.to}". Expected current status: "${transition.from}".`,
      },
    };
  }

  // 4. Apply the transition
  const updateFields = { status: transition.to };
  const metadataFields = {
    previousStatus: incident.status,
    newStatus: transition.to,
    responderId: responderUserId,
  };

  if (action === 'resolve') {
    updateFields.resolvedAt = new Date();
    if (extras.resolutionNote) {
      updateFields.resolutionNote = extras.resolutionNote;
      metadataFields.resolutionNote = extras.resolutionNote;
    }
  }

  const updatedIncident = await EmergencyIncident.findByIdAndUpdate(
    incidentId,
    { $set: updateFields },
    { new: true }
  );

  // 5. Create IncidentEvent
  const event = await IncidentEvent.create({
    incidentId: incident._id,
    eventType: transition.eventType,
    actorType: 'responder',
    actorId: responderUserId,
    metadata: metadataFields,
  });

  // 6. On resolution: update responder profile stats (totalResponses, successfulResponses)
  if (action === 'resolve') {
    try {
      await ResponderProfile.findOneAndUpdate(
        { userId: responderUserId },
        {
          $inc: { totalResponses: 1, successfulResponses: 1 },
          $set: { availability: 'available' }, // Auto-set back to available after resolve
        }
      );
      await recalculateResponderReputation(responderUserId);
    } catch (statsErr) {
      // Non-fatal — log but don't fail the response
      console.warn(`[LifecycleService] Failed to update responder stats for ${responderUserId}:`, statsErr.message);
    }
  }

  // 7. On EN_ROUTE: set responder availability to 'responding'
  if (action === 'en_route') {
    try {
      await ResponderProfile.findOneAndUpdate(
        { userId: responderUserId },
        { $set: { availability: 'responding' } }
      );
    } catch (err) {
      console.warn(`[LifecycleService] Failed to update responder availability:`, err.message);
    }
  }

  return {
    success: true,
    statusCode: 200,
    incident: updatedIncident,
    event,
  };
};

module.exports = {
  performTransition,
  TRANSITIONS,
  TERMINAL_STATES,
  VALID_STATE_TRANSITIONS,
  transitionIncidentState,
  cancelIncident,
  abandonResponse,
  victimResolveIncident,
};
