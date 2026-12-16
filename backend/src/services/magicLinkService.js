const crypto = require('crypto');
const MagicLinkToken = require('../models/MagicLinkToken');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const User = require('../models/User');
const {
  TERMINAL_STATES,
  TRANSITIONS,
  transitionIncidentState,
} = require('./lifecycleService');
const { emitToIncident, emitToAdmins } = require('../sockets/socketServer');

const MAGIC_LINK_TTL_MS = 24 * 60 * 60 * 1000;
const CLAIMABLE_STATES = ['ALERTS_SENT', 'RESPONDER_SEARCHING', 'ESCALATED'];

const hashToken = (rawToken) =>
  crypto.createHash('sha256').update(String(rawToken)).digest('hex');

const getFrontendBaseUrl = () => {
  if (process.env.FRONTEND_URL) {
    return process.env.FRONTEND_URL.replace(/\/+$/, '');
  }
  const corsOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== '*');
  if (corsOrigins.length > 0) {
    return corsOrigins[0].replace(/\/+$/, '');
  }
  return 'http://localhost:5173';
};

const createMagicLinkForContact = async ({ incidentId, contact }) => {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);

  await MagicLinkToken.create({
    tokenHash,
    incidentId,
    contactId: contact._id,
    contactName: contact.name,
    contactEmail: contact.email,
    relationship: contact.relationship || '',
    expiresAt,
  });

  const magicLinkUrl = `${getFrontendBaseUrl()}/respond/${rawToken}`;
  return { rawToken, magicLinkUrl, expiresAt };
};

const resolveMagicToken = async (rawToken) => {
  if (typeof rawToken !== 'string' || !/^[a-f0-9]{64}$/i.test(rawToken)) {
    return {
      ok: false,
      statusCode: 400,
      error: { code: 'INVALID_TOKEN', message: 'Invalid magic link token.' },
    };
  }

  const tokenDoc = await MagicLinkToken.findOne({ tokenHash: hashToken(rawToken) });
  if (!tokenDoc) {
    return {
      ok: false,
      statusCode: 404,
      error: { code: 'TOKEN_NOT_FOUND', message: 'Magic link is invalid or has expired.' },
    };
  }

  if (tokenDoc.revokedAt || tokenDoc.expiresAt <= new Date()) {
    return {
      ok: false,
      statusCode: 410,
      error: { code: 'TOKEN_EXPIRED', message: 'Magic link has expired.' },
    };
  }

  const incident = await EmergencyIncident.findById(tokenDoc.incidentId).populate(
    'primaryResponderId',
    'name'
  );
  if (!incident) {
    return {
      ok: false,
      statusCode: 404,
      error: { code: 'INCIDENT_NOT_FOUND', message: 'Incident not found.' },
    };
  }

  const victim = await User.findById(incident.userId).select('name');
  return { ok: true, tokenDoc, incident, victim };
};

const buildMagicIncidentView = ({ tokenDoc, incident, victim }) => {
  const isTerminal = TERMINAL_STATES.includes(incident.status);
  const contactIdStr = tokenDoc.contactId.toString();
  const claimedByThisContact =
    incident.primaryContactResponder?.contactId?.toString() === contactIdStr;
  const claimedByOther =
    Boolean(incident.primaryResponderId) ||
    (Boolean(incident.primaryContactResponder?.contactId) && !claimedByThisContact);

  let claimedByName = null;
  if (incident.primaryResponderId) {
    claimedByName = incident.primaryResponderId.name || 'Verified Responder';
  } else if (incident.primaryContactResponder?.contactId) {
    claimedByName = incident.primaryContactResponder.name || 'Trusted Contact';
  }

  return {
    incident: {
      _id: incident._id,
      status: incident.status,
      category: incident.category,
      description: incident.description,
      location: incident.location,
      locationAvailable: incident.locationAvailable,
      responderLiveLocation: incident.responderLiveLocation,
      escalationTier: incident.escalationTier,
      createdAt: incident.createdAt,
      resolvedAt: incident.resolvedAt,
      victimName: victim?.name || 'GuardianGrid User',
      claimedByName,
    },
    contact: {
      name: tokenDoc.contactName,
      relationship: tokenDoc.relationship,
      isVerifiedResponder: false,
    },
    permissions: {
      canAccept: !isTerminal && CLAIMABLE_STATES.includes(incident.status) && !claimedByOther && !claimedByThisContact,
      claimedByThisContact,
      claimedByOther,
      readOnly: isTerminal || claimedByOther,
      isTerminal,
    },
  };
};

const acceptWithMagicToken = async (rawToken) => {
  const resolved = await resolveMagicToken(rawToken);
  if (!resolved.ok) return resolved;

  const { tokenDoc, incident, victim } = resolved;
  const contactIdStr = tokenDoc.contactId.toString();

  if (TERMINAL_STATES.includes(incident.status)) {
    return {
      ok: false,
      statusCode: 409,
      error: {
        code: 'INCIDENT_ALREADY_CLOSED',
        message: `Incident is already closed (${incident.status}).`,
      },
    };
  }

  if (incident.primaryContactResponder?.contactId?.toString() === contactIdStr) {
    return {
      ok: true,
      alreadyAccepted: true,
      data: buildMagicIncidentView({ tokenDoc, incident, victim }),
    };
  }

  const now = new Date();
  const claimed = await EmergencyIncident.findOneAndUpdate(
    {
      _id: incident._id,
      status: { $in: CLAIMABLE_STATES },
      primaryResponderId: null,
      'primaryContactResponder.contactId': null,
    },
    {
      $set: {
        status: 'RESPONDER_ASSIGNED',
        primaryContactResponder: {
          contactId: tokenDoc.contactId,
          name: tokenDoc.contactName,
          relationship: tokenDoc.relationship,
          acceptedAt: now,
        },
      },
    },
    { new: true }
  );

  if (!claimed) {
    return {
      ok: false,
      statusCode: 409,
      error: {
        code: 'INCIDENT_ALREADY_CLAIMED',
        message: 'Another responder or trusted contact has already claimed this incident.',
      },
    };
  }

  await IncidentEvent.create({
    incidentId: claimed._id,
    eventType: 'responder_assigned',
    actorType: 'system',
    metadata: {
      responderType: 'trusted_contact',
      viaMagicLink: true,
      isVerifiedResponder: false,
      contactId: contactIdStr,
      contactName: tokenDoc.contactName,
      relationship: tokenDoc.relationship,
      previousStatus: incident.status,
    },
  });

  const incIdStr = claimed._id.toString();
  emitToIncident(incIdStr, 'sos:responder-assigned', {
    incidentId: incIdStr,
    status: 'RESPONDER_ASSIGNED',
    responderName: tokenDoc.contactName,
    responderType: 'trusted_contact',
    isVerifiedResponder: false,
  });
  emitToIncident(incIdStr, 'sos:status-update', {
    incidentId: incIdStr,
    status: 'RESPONDER_ASSIGNED',
  });
  emitToAdmins('admin:incident-update', {
    incidentId: incIdStr,
    status: 'RESPONDER_ASSIGNED',
  });

  return {
    ok: true,
    alreadyAccepted: false,
    data: buildMagicIncidentView({ tokenDoc, incident: claimed, victim }),
  };
};

const updateStatusWithMagicToken = async (rawToken, action, resolutionNote) => {
  const resolved = await resolveMagicToken(rawToken);
  if (!resolved.ok) return resolved;

  const { tokenDoc, incident, victim } = resolved;
  const contactIdStr = tokenDoc.contactId.toString();

  if (incident.primaryContactResponder?.contactId?.toString() !== contactIdStr) {
    return {
      ok: false,
      statusCode: 403,
      error: {
        code: 'NOT_ASSIGNED_CONTACT',
        message: 'Only the trusted contact who claimed this incident can update its status.',
      },
    };
  }

  if (action === 'abandon') {
    if (TERMINAL_STATES.includes(incident.status)) {
      return {
        ok: false,
        statusCode: 409,
        error: {
          code: 'INCIDENT_ALREADY_CLOSED',
          message: `Cannot abandon closed incident (${incident.status}).`,
        },
      };
    }

    const transition = await transitionIncidentState(incident._id.toString(), {
      toStatus: 'RESPONDER_SEARCHING',
      eventType: 'responder_abandoned',
      actorType: 'system',
      updateFields: {
        primaryContactResponder: {
          contactId: null,
          name: null,
          relationship: null,
          acceptedAt: null,
        },
      },
      metadata: {
        responderType: 'trusted_contact',
        contactId: contactIdStr,
        contactName: tokenDoc.contactName,
      },
    });

    if (!transition.success) {
      return { ok: false, statusCode: transition.statusCode, error: transition.error };
    }

    const { discoverAndNotifyResponders } = require('./notificationService');
    await discoverAndNotifyResponders(incident._id.toString(), {
      radiusMeters: 5000,
      isEscalation: true,
      initialTier: 2,
    });

    const incIdStr = incident._id.toString();
    emitToIncident(incIdStr, 'sos:status-update', {
      incidentId: incIdStr,
      status: 'RESPONDER_SEARCHING',
    });
    emitToAdmins('admin:incident-update', {
      incidentId: incIdStr,
      status: 'RESPONDER_SEARCHING',
    });

    return {
      ok: true,
      data: buildMagicIncidentView({ tokenDoc, incident: transition.incident, victim }),
    };
  }

  const rule = TRANSITIONS[action];
  if (!rule) {
    return {
      ok: false,
      statusCode: 400,
      error: {
        code: 'INVALID_ACTION',
        message: 'Action must be one of: en_route, reached, resolve, abandon.',
      },
    };
  }

  const updateFields = {};
  if (action === 'resolve') {
    updateFields.resolvedAt = new Date();
    if (resolutionNote) updateFields.resolutionNote = resolutionNote;
  }

  const transition = await transitionIncidentState(incident._id.toString(), {
    toStatus: rule.to,
    eventType: rule.eventType,
    actorType: 'system',
    updateFields,
    metadata: {
      responderType: 'trusted_contact',
      viaMagicLink: true,
      contactId: contactIdStr,
      contactName: tokenDoc.contactName,
    },
  });

  if (!transition.success) {
    return { ok: false, statusCode: transition.statusCode, error: transition.error };
  }

  const incIdStr = incident._id.toString();
  emitToIncident(incIdStr, 'sos:status-update', {
    incidentId: incIdStr,
    status: rule.to,
  });
  emitToAdmins('admin:incident-update', {
    incidentId: incIdStr,
    status: rule.to,
  });

  return {
    ok: true,
    data: buildMagicIncidentView({ tokenDoc, incident: transition.incident, victim }),
  };
};

const updateLocationWithMagicToken = async (rawToken, { latitude, longitude }) => {
  const resolved = await resolveMagicToken(rawToken);
  if (!resolved.ok) return resolved;

  const { tokenDoc, incident } = resolved;
  const contactIdStr = tokenDoc.contactId.toString();

  if (incident.primaryContactResponder?.contactId?.toString() !== contactIdStr) {
    return {
      ok: false,
      statusCode: 403,
      error: {
        code: 'NOT_ASSIGNED_CONTACT',
        message: 'Only the assigned trusted contact can share live location.',
      },
    };
  }

  if (TERMINAL_STATES.includes(incident.status)) {
    return {
      ok: false,
      statusCode: 409,
      error: {
        code: 'INCIDENT_ALREADY_CLOSED',
        message: `Incident is closed (${incident.status}).`,
      },
    };
  }

  const updated = await EmergencyIncident.findByIdAndUpdate(
    incident._id,
    {
      $set: {
        responderLiveLocation: {
          type: 'Point',
          coordinates: [longitude, latitude],
        },
      },
    },
    { new: true }
  );

  const incIdStr = incident._id.toString();
  emitToIncident(incIdStr, 'sos:location-update', {
    incidentId: incIdStr,
    location: { latitude, longitude },
    updatedAt: new Date().toISOString(),
  });

  return {
    ok: true,
    responderLiveLocation: updated.responderLiveLocation,
  };
};

module.exports = {
  getFrontendBaseUrl,
  createMagicLinkForContact,
  resolveMagicToken,
  buildMagicIncidentView,
  acceptWithMagicToken,
  updateStatusWithMagicToken,
  updateLocationWithMagicToken,
};
