const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const Notification = require('../models/Notification');
const User = require('../models/User');
const { transitionIncidentState } = require('./lifecycleService');
const { discoverAndNotifyResponders, notifyIncidentClosed } = require('./notificationService');
const { checkForBouncedIncidents } = require('./bounceService');
const { emitToIncident, emitToAdmins, closeIncidentRoom } = require('../sockets/socketServer');

const ESCALATION_DEFAULTS = {
  tier2DelayMs: (Number(process.env.ESCALATION_TIER2_SECONDS) || 180) * 1000,
  tier3DelayMs: (Number(process.env.ESCALATION_TIER3_SECONDS) || 120) * 1000,
  expireDelayMs: (Number(process.env.ESCALATION_EXPIRE_SECONDS) || 300) * 1000,
  tier2RadiusMeters: 5000,
  tier3RadiusMeters: 10000,
  workerIntervalMs: 15000,
};

let workerTimer = null;
let isProcessing = false;

/**
 * Escalate a RESPONDER_SEARCHING incident from Tier 1 to Tier 2 (wider responder pool).
 */
const escalateToTier2 = async (
  incident,
  radiusMeters,
  now,
  reason = 'No resolution within Tier 1 trusted-contact window; escalating to verified responders'
) => {
  const claimed = await EmergencyIncident.findOneAndUpdate(
    {
      _id: incident._id,
      status: { $in: ['ALERTS_SENT', 'RESPONDER_SEARCHING'] },
      primaryResponderId: null,
      'primaryContactResponder.contactId': null,
      escalationTier: { $lte: 1 },
    },
    { $set: { escalationTier: 2, lastEscalatedAt: now } },
    { new: true }
  );
  if (!claimed) return false;

  await IncidentEvent.create({
    incidentId: claimed._id,
    eventType: 'incident_escalated',
    actorType: 'system',
    metadata: {
      previousTier: incident.escalationTier || 1,
      tier: 2,
      radiusMeters,
      reason,
    },
  });

  const discovery = await discoverAndNotifyResponders(claimed._id.toString(), {
    radiusMeters,
    limit: 10,
    isEscalation: true,
    initialTier: 2,
  });

  emitToIncident(claimed._id, 'sos:escalated', {
    incidentId: claimed._id.toString(),
    status: claimed.status,
    escalationTier: 2,
    radiusMeters,
    newlyNotified: discovery.candidates?.length || 0,
  });
  emitToAdmins('admin:incident-update', {
    incidentId: claimed._id.toString(),
    status: claimed.status,
    escalationTier: 2,
  });

  return true;
};

/**
 * Escalate an unaccepted incident to Tier 3 (ESCALATED status + wider pool + Safety Authority alert).
 */
const escalateToTier3 = async (incident, radiusMeters, now) => {
  const transition = await transitionIncidentState(incident._id.toString(), {
    toStatus: 'ESCALATED',
    eventType: 'incident_escalated',
    actorType: 'system',
    updateFields: {
      escalationTier: 3,
      lastEscalatedAt: now,
    },
    metadata: {
      previousTier: incident.escalationTier || 1,
      tier: 3,
      radiusMeters,
      reason: 'No responder accepted; escalated to Safety Authority & wider pool',
    },
  });

  if (!transition.success) return false;

  const discovery = await discoverAndNotifyResponders(incident._id.toString(), {
    radiusMeters,
    limit: 15,
    isEscalation: true,
  });

  await Notification.create({
    incidentId: incident._id,
    recipientType: 'admin',
    recipientId: null,
    channel: 'socket',
    type: 'sos_escalated_authority',
    status: 'sent',
    metadata: {
      category: incident.category,
      escalationTier: 3,
      radiusMeters,
    },
  });

  emitToIncident(incident._id, 'sos:escalated', {
    incidentId: incident._id.toString(),
    status: 'ESCALATED',
    escalationTier: 3,
    radiusMeters,
    newlyNotified: discovery.candidates?.length || 0,
  });
  emitToIncident(incident._id, 'sos:status-update', {
    incidentId: incident._id.toString(),
    status: 'ESCALATED',
  });
  emitToAdmins('admin:incident-update', {
    incidentId: incident._id.toString(),
    status: 'ESCALATED',
    escalationTier: 3,
  });

  return true;
};

/**
 * Expire an unaccepted incident once configured escalation tiers are exhausted.
 */
const expireIncident = async (incident, now) => {
  const transition = await transitionIncidentState(incident._id.toString(), {
    toStatus: 'EXPIRED',
    eventType: 'incident_expired',
    actorType: 'system',
    updateFields: {
      expiredAt: now,
    },
    metadata: {
      finalTier: incident.escalationTier || 1,
      reason: 'Escalation window exhausted with no accepting responder',
    },
  });

  if (!transition.success) return false;

  await notifyIncidentClosed(transition.incident, 'sos_expired', {
    reason: 'No responder accepted within escalation window',
  });

  const incId = incident._id.toString();
  emitToIncident(incId, 'sos:expired', {
    incidentId: incId,
    status: 'EXPIRED',
  });
  emitToIncident(incId, 'sos:status-update', {
    incidentId: incId,
    status: 'EXPIRED',
  });
  emitToAdmins('admin:incident-update', {
    incidentId: incId,
    status: 'EXPIRED',
  });
  closeIncidentRoom(incId);

  return true;
};

/**
 * Evaluate all active unaccepted incidents for tiered escalation or expiry.
 * Safe to invoke directly in tests or periodically from the background worker.
 */
const processEscalations = async (options = {}) => {
  const cfg = {
    tier2DelayMs: options.tier2DelayMs ?? ESCALATION_DEFAULTS.tier2DelayMs,
    tier3DelayMs: options.tier3DelayMs ?? ESCALATION_DEFAULTS.tier3DelayMs,
    expireDelayMs: options.expireDelayMs ?? ESCALATION_DEFAULTS.expireDelayMs,
    tier2RadiusMeters: options.tier2RadiusMeters ?? ESCALATION_DEFAULTS.tier2RadiusMeters,
    tier3RadiusMeters: options.tier3RadiusMeters ?? ESCALATION_DEFAULTS.tier3RadiusMeters,
  };
  const now = options.now ? new Date(options.now) : new Date();

  const openIncidents = await EmergencyIncident.find({
    status: { $in: ['ALERTS_SENT', 'RESPONDER_SEARCHING', 'ESCALATED'] },
    primaryResponderId: null,
    'primaryContactResponder.contactId': null,
  });

  const summary = { checked: openIncidents.length, tier2: 0, tier3: 0, expired: 0, bounced: 0 };

  const tier1Incidents = openIncidents.filter(
    (inc) => inc.status === 'ALERTS_SENT' && (inc.escalationTier || 1) <= 1
  );
  const bounceMap = new Map();
  const shouldCheckBounces =
    typeof options.bounceChecker === 'function' ||
    (options.checkBounces !== false && process.env.NODE_ENV !== 'test');

  if (tier1Incidents.length > 0 && shouldCheckBounces) {
    const checker = options.bounceChecker || checkForBouncedIncidents;
    try {
      const bounces = await checker(tier1Incidents);
      for (const b of bounces || []) {
        if (b?.incidentId) {
          bounceMap.set(b.incidentId.toString(), b.bouncedEmail || null);
        }
      }
    } catch (err) {
      console.error('[EscalationWorker] Bounce check failed:', err.message);
    }
  }

  for (const incident of openIncidents) {
    const owner = await User.findById(incident.userId).select('emergencyPreferences');
    const tiers = owner?.emergencyPreferences?.escalationTiersEnabled;
    const enabledTiers = Array.isArray(tiers) && tiers.length > 0 ? tiers : [1, 2, 3];

    const incIdStr = incident._id.toString();
    if (bounceMap.has(incIdStr) && (incident.escalationTier || 1) <= 1) {
      const bouncedEmail = bounceMap.get(incIdStr);
      await Notification.updateMany(
        {
          incidentId: incident._id,
          recipientType: 'trustedContact',
          ...(bouncedEmail ? { 'metadata.to': bouncedEmail } : {}),
        },
        {
          $set: {
            status: 'failed',
            'metadata.bounced': true,
            ...(bouncedEmail ? { 'metadata.bouncedEmail': bouncedEmail } : {}),
          },
        }
      );
      await IncidentEvent.create({
        incidentId: incident._id,
        eventType: 'email_bounced',
        actorType: 'system',
        metadata: {
          bouncedEmail,
          reason: 'Trusted contact email bounced asynchronously (DSN)',
        },
      });
      summary.bounced += 1;

      if (enabledTiers.includes(2)) {
        if (
          await escalateToTier2(
            incident,
            cfg.tier2RadiusMeters,
            now,
            'Trusted contact email bounced; escalating directly to Tier 2'
          )
        ) {
          summary.tier2 += 1;
        }
        continue;
      }
    }

    const anchor = incident.lastEscalatedAt || incident.createdAt;
    const elapsedMs = now.getTime() - new Date(anchor).getTime();

    if (incident.status === 'ALERTS_SENT' || incident.status === 'RESPONDER_SEARCHING') {
      const currentTier = incident.escalationTier || 1;

      if (currentTier <= 1) {
        if (enabledTiers.includes(2) && elapsedMs >= cfg.tier2DelayMs) {
          if (await escalateToTier2(incident, cfg.tier2RadiusMeters, now)) summary.tier2 += 1;
        } else if (!enabledTiers.includes(2) && enabledTiers.includes(3) && elapsedMs >= cfg.tier3DelayMs) {
          if (await escalateToTier3(incident, cfg.tier3RadiusMeters, now)) summary.tier3 += 1;
        } else if (!enabledTiers.includes(2) && !enabledTiers.includes(3) && elapsedMs >= cfg.expireDelayMs) {
          if (await expireIncident(incident, now)) summary.expired += 1;
        }
      } else if (currentTier === 2) {
        if (enabledTiers.includes(3) && elapsedMs >= cfg.tier3DelayMs) {
          if (await escalateToTier3(incident, cfg.tier3RadiusMeters, now)) summary.tier3 += 1;
        } else if (!enabledTiers.includes(3) && elapsedMs >= cfg.expireDelayMs) {
          if (await expireIncident(incident, now)) summary.expired += 1;
        }
      }
    } else if (incident.status === 'ESCALATED' && elapsedMs >= cfg.expireDelayMs) {
      if (await expireIncident(incident, now)) summary.expired += 1;
    }
  }

  return summary;
};

const startEscalationWorker = (intervalMs = ESCALATION_DEFAULTS.workerIntervalMs) => {
  if (workerTimer) return workerTimer;

  workerTimer = setInterval(async () => {
    if (isProcessing) return;
    isProcessing = true;
    try {
      await processEscalations();
    } catch (err) {
      console.error('[EscalationWorker] Tick failed:', err.message);
    } finally {
      isProcessing = false;
    }
  }, intervalMs);

  if (typeof workerTimer.unref === 'function') {
    workerTimer.unref();
  }
  return workerTimer;
};

const stopEscalationWorker = () => {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
};

module.exports = {
  ESCALATION_DEFAULTS,
  processEscalations,
  startEscalationWorker,
  stopEscalationWorker,
};
