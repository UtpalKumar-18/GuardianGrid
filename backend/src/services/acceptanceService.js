const mongoose = require('mongoose');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const ResponderProfile = require('../models/ResponderProfile');

/**
 * Acceptance Service — Phase 6
 *
 * Handles the atomic "I'm Responding" acceptance flow per PRD §13.2 / W7 / W8.
 *
 * Key design:
 *   MongoDB findOneAndUpdate with { primaryResponderId: null } filter
 *   guarantees exactly one winner under concurrent acceptance attempts.
 */

// States from which a responder can claim an incident (PRD §13.2)
const ACCEPTING_STATES = ['RESPONDER_SEARCHING', 'ESCALATED'];

/**
 * Atomically attempt to assign a responder as primary on an incident.
 *
 * @param {string} incidentId - The incident to accept
 * @param {string} responderUserId - The userId of the responder attempting to accept
 * @returns {Object} { success, incident?, event?, error? }
 */
const attemptAcceptance = async (incidentId, responderUserId) => {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    return {
      success: false,
      statusCode: 400,
      error: {
        code: 'INVALID_ID',
        message: 'Invalid incident ID format.',
      },
    };
  }

  // 1. Validate responder eligibility (verified + available + not busy on another active incident)
  const [responderProfile, busyOnOther] = await Promise.all([
    ResponderProfile.findOne({ userId: responderUserId }),
    EmergencyIncident.exists({
      _id: { $ne: incidentId },
      primaryResponderId: responderUserId,
      status: { $in: ['RESPONDER_ASSIGNED', 'EN_ROUTE', 'RESPONDER_REACHED'] },
    }),
  ]);

  if (!responderProfile) {
    return {
      success: false,
      statusCode: 403,
      error: {
        code: 'NOT_A_RESPONDER',
        message: 'You do not have a responder profile. Only verified responders can accept incidents.',
      },
    };
  }

  if (responderProfile.verificationStatus !== 'verified') {
    return {
      success: false,
      statusCode: 403,
      error: {
        code: 'RESPONDER_NOT_VERIFIED',
        message: 'Your responder profile has not been verified. Only verified responders can accept incidents.',
      },
    };
  }

  if (busyOnOther) {
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'ALREADY_ON_ACTIVE_INCIDENT',
        message: 'You are already assigned as primary responder on another active incident.',
      },
    };
  }

  // 2. Pre-check: Does the incident exist and is it in an accepting state?
  const existingIncident = await EmergencyIncident.findById(incidentId);

  if (!existingIncident) {
    return {
      success: false,
      statusCode: 404,
      error: {
        code: 'INCIDENT_NOT_FOUND',
        message: 'The specified emergency incident does not exist.',
      },
    };
  }

  // Check if this responder is already the primary responder (idempotent re-acceptance)
  if (
    existingIncident.primaryResponderId &&
    existingIncident.primaryResponderId.toString() === responderUserId
  ) {
    return {
      success: false,
      statusCode: 200,
      error: {
        code: 'ALREADY_ACCEPTED_BY_YOU',
        message: 'You are already the primary responder on this incident.',
      },
      incident: existingIncident,
    };
  }

  if (responderProfile.availability !== 'available') {
    return {
      success: false,
      statusCode: 400,
      error: {
        code: 'RESPONDER_UNAVAILABLE',
        message: `Your availability status is "${responderProfile.availability}". You must be set to "available" to accept incidents.`,
      },
    };
  }

  if (existingIncident.userId.toString() === responderUserId) {
    return {
      success: false,
      statusCode: 403,
      error: {
        code: 'SELF_ACCEPT_FORBIDDEN',
        message: 'You cannot accept your own emergency SOS incident.',
      },
    };
  }

  // If the incident already has a different primary responder assigned
  if (existingIncident.primaryResponderId) {
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'ALREADY_ASSIGNED',
        message: 'This incident has already been accepted by another responder.',
      },
    };
  }

  // If the incident is not in an accepting state
  if (!ACCEPTING_STATES.includes(existingIncident.status)) {
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'INCIDENT_NOT_ACCEPTING',
        message: `This incident is in "${existingIncident.status}" state and is not currently accepting responders.`,
      },
    };
  }

  // 3. ATOMIC ACCEPTANCE — the critical concurrency-safe operation (PRD W8 / AC-CONC-01)
  //
  //    findOneAndUpdate with conditions:
  //      _id matches, status is in ACCEPTING_STATES, primaryResponderId is null
  //    If two requests hit this simultaneously, MongoDB guarantees only one
  //    findOneAndUpdate modifies the document; the other finds no matching document
  //    (because primaryResponderId is no longer null after the first update).
  const updatedIncident = await EmergencyIncident.findOneAndUpdate(
    {
      _id: incidentId,
      status: { $in: ACCEPTING_STATES },
      primaryResponderId: null,
    },
    {
      $set: {
        primaryResponderId: responderUserId,
        status: 'RESPONDER_ASSIGNED',
      },
    },
    {
      new: true, // Return the updated document
    }
  );

  // 4. Handle atomic update result
  if (!updatedIncident) {
    // The atomic update failed — another responder won the race, or state changed
    return {
      success: false,
      statusCode: 409,
      error: {
        code: 'ACCEPTANCE_CONFLICT',
        message: 'This incident has already been accepted by another responder, or is no longer accepting responses.',
      },
    };
  }

  // 5. SUCCESS — mark responder availability as 'responding' and record IncidentEvent
  await ResponderProfile.findOneAndUpdate(
    { userId: responderUserId },
    { $set: { availability: 'responding' } }
  );

  const acceptEvent = await IncidentEvent.create({
    incidentId: updatedIncident._id,
    eventType: 'responder_accepted',
    actorType: 'responder',
    actorId: responderUserId,
    metadata: {
      responderId: responderProfile._id.toString(),
      previousStatus: existingIncident.status,
      newStatus: 'RESPONDER_ASSIGNED',
    },
  });

  return {
    success: true,
    statusCode: 200,
    incident: updatedIncident,
    event: acceptEvent,
  };
};

module.exports = {
  attemptAcceptance,
  ACCEPTING_STATES,
};
