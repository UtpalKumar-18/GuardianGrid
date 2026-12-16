const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const TrustedContact = require('../models/TrustedContact');
const ResponderProfile = require('../models/ResponderProfile');
const Notification = require('../models/Notification');
const User = require('../models/User');
const { rankResponder, MAX_RADIUS_METERS } = require('./rankingService');
const { transitionIncidentState } = require('./lifecycleService');
const { sendSosEmailAlert } = require('./emailService');
const { createMagicLinkForContact } = require('./magicLinkService');
const { emitToUser, emitToIncident, emitToAdmins } = require('../sockets/socketServer');

const DEFAULT_TOP_N = 5;

/**
 * Notify active trusted contacts in priority order (PRD W5)
 * and transition SOS_TRIGGERED -> ALERTS_SENT.
 */
const notifyTrustedContacts = async (incidentId) => {
  const incident = await EmergencyIncident.findById(incidentId);
  if (!incident) return { success: false, reason: 'INCIDENT_NOT_FOUND' };
  if (incident.status !== 'SOS_TRIGGERED') {
    return { success: false, reason: `INVALID_STATUS_${incident.status}` };
  }

  const [contacts, victim] = await Promise.all([
    TrustedContact.find({ userId: incident.userId, active: true }).sort({ priorityOrder: 1 }),
    User.findById(incident.userId).select('name'),
  ]);

  const notificationDocs = [];
  const bouncedEmails = [];
  let deliveredEmailCount = 0;

  for (const contact of contacts) {
    let status = contact.phone || contact.email ? 'sent' : 'failed';
    let emailResult = null;

    if (contact.email) {
      try {
        const { magicLinkUrl } = await createMagicLinkForContact({
          incidentId: incident._id,
          contact,
        });
        emailResult = await sendSosEmailAlert({
          to: contact.email,
          contactName: contact.name,
          victimName: victim?.name,
          category: incident.category,
          description: incident.description,
          location: incident.location,
          locationAvailable: incident.locationAvailable,
          incidentId: incident._id,
          magicLinkUrl,
        });
        if (emailResult?.sent === false || emailResult?.bounced) {
          status = 'failed';
          bouncedEmails.push(contact.email);
        } else if (emailResult?.sent) {
          deliveredEmailCount += 1;
        }
      } catch (err) {
        console.error(`[EmailService] Failed to send SOS email to ${contact.email}:`, err.message);
        status = 'failed';
        emailResult = { sent: false, bounced: true, error: err.message };
        bouncedEmails.push(contact.email);
      }
    }

    notificationDocs.push({
      incidentId: incident._id,
      recipientType: 'trustedContact',
      recipientId: contact._id,
      channel: contact.notificationPreference || 'socket',
      type: 'sos_alert_contact',
      status,
      metadata: {
        contactName: contact.name,
        relationship: contact.relationship,
        priorityOrder: contact.priorityOrder,
        ...(contact.email ? { to: contact.email } : {}),
        ...(emailResult ? { emailResult } : {}),
      },
    });
  }

  if (notificationDocs.length > 0) {
    await Notification.insertMany(notificationDocs);
  }

  const transition = await transitionIncidentState(incident._id.toString(), {
    toStatus: 'ALERTS_SENT',
    eventType: 'alerts_sent',
    actorType: 'system',
    updateFields: {
      escalationTier: 1,
      lastEscalatedAt: new Date(),
    },
    metadata: {
      contactCount: contacts.length,
      skipped: contacts.length === 0,
      contactsNotified: contacts.map((c) => ({
        contactId: c._id.toString(),
        name: c.name,
        priorityOrder: c.priorityOrder,
        channel: c.notificationPreference,
      })),
    },
  });

  if (transition.success) {
    emitToIncident(incident._id, 'sos:status-update', {
      incidentId: incident._id.toString(),
      status: 'ALERTS_SENT',
    });
    emitToAdmins('admin:incident-update', {
      incidentId: incident._id.toString(),
      status: 'ALERTS_SENT',
    });
  }

  return {
    success: transition.success,
    incident: transition.incident,
    contactsCount: contacts.length,
    notifications: notificationDocs,
    bouncedEmails,
    hasEmailBounce: bouncedEmails.length > 0,
    deliveredEmailCount,
  };
};

/**
 * Discover and rank nearby verified+available responders, record respondersNotified +
 * responder_notified IncidentEvents with score breakdowns (PRD §14.5), and transition
 * ALERTS_SENT -> RESPONDER_SEARCHING.
 */
const discoverAndNotifyResponders = async (
  incidentId,
  { radiusMeters = MAX_RADIUS_METERS, limit = DEFAULT_TOP_N, isEscalation = false, initialTier } = {}
) => {
  const incident = await EmergencyIncident.findById(incidentId);
  if (!incident) return { success: false, candidates: [] };

  const alreadyNotifiedSet = new Set(
    (incident.respondersNotified || []).map((r) => r.responderId?.toString())
  );

  let rankedCandidates = [];

  if (incident.locationAvailable && incident.location?.coordinates?.length === 2) {
    const [longitude, latitude] = incident.location.coordinates;

    const busyResponderUserIds = await EmergencyIncident.distinct('primaryResponderId', {
      status: { $in: ['RESPONDER_ASSIGNED', 'EN_ROUTE', 'RESPONDER_REACHED'] },
      primaryResponderId: { $ne: null },
    });

    const responders = await ResponderProfile.aggregate([
      {
        $geoNear: {
          near: { type: 'Point', coordinates: [longitude, latitude] },
          distanceField: 'distanceMeters',
          maxDistance: radiusMeters,
          query: {
            verificationStatus: 'verified',
            availability: 'available',
            reliabilityScore: { $gte: 60 },
            $or: [{ avgRating: null }, { avgRating: { $gte: 3.0 } }],
            userId: { $nin: [...busyResponderUserIds, incident.userId] },
          },
          spherical: true,
        },
      },
    ]);

    rankedCandidates = responders
      .map((responder) => {
        const ranking = rankResponder(responder, responder.distanceMeters, radiusMeters);
        return {
          responderId: responder._id,
          userId: responder.userId,
          distanceMeters: responder.distanceMeters,
          priorityScore: ranking.priorityScore,
          breakdown: ranking.breakdown,
          explanation: ranking.explanation,
        };
      })
      .filter((c) => !alreadyNotifiedSet.has(c.userId.toString()))
      .sort((a, b) => b.priorityScore - a.priorityScore)
      .slice(0, limit);
  }

  const now = new Date();
  if (rankedCandidates.length > 0) {
    const newEntries = rankedCandidates.map((c) => ({
      responderId: c.userId,
      priorityScore: c.priorityScore,
      notifiedAt: now,
    }));

    await EmergencyIncident.findByIdAndUpdate(incident._id, {
      $push: { respondersNotified: { $each: newEntries } },
    });

    await IncidentEvent.insertMany(
      rankedCandidates.map((c) => ({
        incidentId: incident._id,
        eventType: 'responder_notified',
        actorType: 'system',
        metadata: {
          responderProfileId: c.responderId.toString(),
          responderUserId: c.userId.toString(),
          distanceMeters: Math.round(c.distanceMeters),
          priorityScore: c.priorityScore,
          breakdown: c.breakdown,
          explanation: c.explanation,
          isEscalation,
        },
      }))
    );

    await Notification.insertMany(
      rankedCandidates.map((c) => ({
        incidentId: incident._id,
        recipientType: 'responder',
        recipientId: c.userId,
        channel: 'socket',
        type: isEscalation ? 'sos_alert_escalated' : 'sos_alert',
        status: 'sent',
        metadata: {
          category: incident.category,
          distanceMeters: Math.round(c.distanceMeters),
          priorityScore: c.priorityScore,
        },
      }))
    );
  }

  let updatedIncident = await EmergencyIncident.findById(incident._id);
  if (updatedIncident && updatedIncident.status === 'ALERTS_SENT') {
    const resolvedTier = initialTier ?? (isEscalation ? 2 : 1);
    const transition = await transitionIncidentState(incident._id.toString(), {
      toStatus: 'RESPONDER_SEARCHING',
      eventType: 'responder_search_started',
      actorType: 'system',
      updateFields: {
        escalationTier: resolvedTier,
        lastEscalatedAt: new Date(),
      },
      metadata: {
        radiusMeters,
        notifiedCount: rankedCandidates.length,
        escalationTier: resolvedTier,
      },
    });
    if (transition.success) {
      updatedIncident = transition.incident;
      emitToIncident(incident._id, 'sos:status-update', {
        incidentId: incident._id.toString(),
        status: 'RESPONDER_SEARCHING',
        escalationTier: resolvedTier,
      });
      emitToAdmins('admin:incident-update', {
        incidentId: incident._id.toString(),
        status: 'RESPONDER_SEARCHING',
        escalationTier: resolvedTier,
      });
    }
  }

  for (const c of rankedCandidates) {
    emitToUser(c.userId, 'sos:alert', {
      incidentId: incident._id.toString(),
      category: incident.category,
      distance: Math.round(c.distanceMeters),
      priorityScore: c.priorityScore,
      explanation: c.explanation,
      isEscalation,
    });
  }

  return {
    success: true,
    incident: updatedIncident,
    candidates: rankedCandidates,
  };
};

/**
 * Full post-SOS dispatch pipeline: SOS_TRIGGERED -> ALERTS_SENT -> RESPONDER_SEARCHING.
 */
const dispatchIncident = async (incidentId) => {
  const contactResult = await notifyTrustedContacts(incidentId);
  if (!contactResult.success) {
    return { success: false, contactResult, discoveryResult: null };
  }

  // Tier 1: If user has trusted contacts and no email bounced, stay in ALERTS_SENT (Tier 1)
  // and wait for the Tier 1 window before escalating to Tier 2 (verified, well-rated responders).
  if (contactResult.contactsCount > 0 && !contactResult.hasEmailBounce) {
    const current = contactResult.incident || (await EmergencyIncident.findById(incidentId));
    emitToIncident(incidentId, 'sos:status-update', {
      incidentId,
      status: current?.status || 'ALERTS_SENT',
      escalationTier: 1,
    });
    emitToAdmins('admin:incident-update', {
      incidentId,
      status: current?.status || 'ALERTS_SENT',
      escalationTier: 1,
    });
    return {
      success: true,
      incident: current,
      contactsCount: contactResult.contactsCount,
      candidates: [],
      bouncedEmails: [],
    };
  }

  if (contactResult.hasEmailBounce) {
    await IncidentEvent.insertMany([
      {
        incidentId,
        eventType: 'email_bounced',
        actorType: 'system',
        metadata: {
          bouncedEmails: contactResult.bouncedEmails,
          reason: 'Trusted contact email bounced during Tier 1 dispatch',
        },
      },
      {
        incidentId,
        eventType: 'incident_escalated',
        actorType: 'system',
        metadata: {
          previousTier: 1,
          tier: 2,
          radiusMeters: 5000,
          reason: 'Trusted contact email bounced; escalating directly to Tier 2',
          bouncedEmails: contactResult.bouncedEmails,
        },
      },
    ]);
  }

  // No trusted contacts or trusted contact email bounced -> directly escalate to Tier 2 (5 km radius)
  const discoveryResult = await discoverAndNotifyResponders(incidentId, {
    radiusMeters: 5000,
    isEscalation: true,
    initialTier: 2,
  });

  if (contactResult.hasEmailBounce) {
    emitToIncident(incidentId, 'sos:escalated', {
      incidentId: incidentId.toString(),
      status: discoveryResult.incident?.status || 'RESPONDER_SEARCHING',
      escalationTier: 2,
      radiusMeters: 5000,
      newlyNotified: discoveryResult.candidates?.length || 0,
      reason: 'Trusted contact email bounced; escalated directly to Tier 2',
    });
  }

  return {
    success: true,
    incident: discoveryResult.incident,
    contactsCount: contactResult.contactsCount,
    candidates: discoveryResult.candidates,
    bouncedEmails: contactResult.bouncedEmails || [],
  };
};

/**
 * Record cancellation/resolution notifications for already-notified participants.
 */
const notifyIncidentClosed = async (incident, type, metadata = {}) => {
  const docs = [];
  for (const r of incident.respondersNotified || []) {
    if (r.responderId) {
      docs.push({
        incidentId: incident._id,
        recipientType: 'responder',
        recipientId: r.responderId,
        channel: 'socket',
        type,
        status: 'sent',
        metadata,
      });
    }
  }
  if (docs.length > 0) {
    await Notification.insertMany(docs);
  }
};

module.exports = {
  notifyTrustedContacts,
  discoverAndNotifyResponders,
  dispatchIncident,
  notifyIncidentClosed,
  DEFAULT_TOP_N,
};
