const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { emitToAdmins } = require('../sockets/socketServer');

const ABUSE_THRESHOLDS = {
  sosRateLimitMax: Number(process.env.SOS_RATE_LIMIT_MAX) || 3,
  postDispatchCancelMax: Number(process.env.POST_DISPATCH_CANCEL_MAX) || 3,
  responderAbandonMax: Number(process.env.RESPONDER_ABANDON_MAX) || 3,
  windowHours: 24,
};

const getRollingWindowStart = (hours = ABUSE_THRESHOLDS.windowHours) =>
  new Date(Date.now() - hours * 60 * 60 * 1000);

/**
 * Shared helper to flag a user for admin review, record an AuditLog, and alert connected admins.
 * Never blocks or drops live emergency SOS requests (AC-ABUSE-01).
 */
const flagUserAbuse = async ({
  userId,
  action,
  targetType = 'User',
  targetId = userId,
  pattern,
  metadata = {},
}) => {
  await User.findByIdAndUpdate(userId, { abuseFlag: true });

  const audit = await AuditLog.create({
    actorType: 'user',
    actorId: userId,
    action,
    targetType,
    targetId,
    metadata: {
      pattern,
      ...metadata,
    },
  });

  emitToAdmins('admin:abuse-alert', {
    userId: userId.toString(),
    action,
    pattern,
    metadata,
    timestamp: new Date().toISOString(),
  });

  return audit;
};

/**
 * Signal 1: Excessive SOS frequency within a rolling 24h window (AC-ABUSE-01 / FR-13).
 */
const evaluateSosTriggerAbuse = async (userId) => {
  const threshold = ABUSE_THRESHOLDS.sosRateLimitMax;
  const recent24hCount = await EmergencyIncident.countDocuments({
    userId,
    createdAt: { $gte: getRollingWindowStart() },
  });

  if (recent24hCount < threshold) {
    return { flagged: false, recent24hCount, threshold };
  }

  await flagUserAbuse({
    userId,
    action: 'user.sos_rate_limit_flagged',
    targetType: 'EmergencyIncident',
    targetId: null,
    pattern: 'excessive_sos_frequency',
    metadata: {
      recent24hCount,
      threshold,
      note: 'Excessive SOS frequency flagged for admin review',
    },
  });

  console.warn(
    `[Abuse Warning] User ${userId} exceeded 24h SOS limit (${recent24hCount + 1}). Flagged for admin review.`
  );

  return { flagged: true, recent24hCount, threshold };
};

/**
 * Signal 2: Repeated post-dispatch cancellations (>=3 in 24h after alerts were sent).
 * Silent cancellations during SOS_TRIGGERED grace window are excluded.
 */
const evaluatePostDispatchCancelAbuse = async (userId) => {
  const threshold = ABUSE_THRESHOLDS.postDispatchCancelMax;
  const cancelCount = await IncidentEvent.countDocuments({
    eventType: 'incident_cancelled',
    actorId: userId,
    'metadata.alertsAlreadySent': true,
    timestamp: { $gte: getRollingWindowStart() },
  });

  if (cancelCount < threshold) {
    return { flagged: false, cancelCount, threshold };
  }

  await flagUserAbuse({
    userId,
    action: 'user.abuse_pattern_detected',
    targetType: 'User',
    targetId: userId,
    pattern: 'repeated_post_dispatch_cancellation',
    metadata: {
      cancelCount,
      threshold,
      note: 'Repeated SOS cancellations after emergency alerts were dispatched',
    },
  });

  return { flagged: true, cancelCount, threshold };
};

/**
 * Signal 3: Repeated responder abandonments (>=3 in 24h).
 */
const evaluateResponderAbandonAbuse = async (responderUserId) => {
  const threshold = ABUSE_THRESHOLDS.responderAbandonMax;
  const abandonCount = await IncidentEvent.countDocuments({
    eventType: 'responder_abandoned',
    actorId: responderUserId,
    timestamp: { $gte: getRollingWindowStart() },
  });

  if (abandonCount < threshold) {
    return { flagged: false, abandonCount, threshold };
  }

  await flagUserAbuse({
    userId: responderUserId,
    action: 'responder.abandon_pattern_flagged',
    targetType: 'User',
    targetId: responderUserId,
    pattern: 'repeated_responder_abandonment',
    metadata: {
      responderUserId: responderUserId.toString(),
      abandonCount,
      threshold,
      note: 'Responder repeatedly abandoned accepted incidents within 24h',
    },
  });

  return { flagged: true, abandonCount, threshold };
};

module.exports = {
  ABUSE_THRESHOLDS,
  flagUserAbuse,
  evaluateSosTriggerAbuse,
  evaluatePostDispatchCancelAbuse,
  evaluateResponderAbandonAbuse,
};
