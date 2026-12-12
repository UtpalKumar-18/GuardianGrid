const mongoose = require('mongoose');
const ResponderProfile = require('../models/ResponderProfile');
const Rating = require('../models/Rating');
const IncidentReport = require('../models/IncidentReport');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');

const PRIOR_RELIABILITY = 85;
const BAYESIAN_SMOOTHING_M = 5;

/**
 * Recompute responder reliability, average rating, complaint count, and average response time
 * strictly from documented, verifiable database records (PRD §15).
 */
const recalculateResponderReputation = async (responderUserId) => {
  if (!responderUserId || !mongoose.Types.ObjectId.isValid(responderUserId)) {
    return null;
  }

  const profile = await ResponderProfile.findOne({ userId: responderUserId });
  if (!profile) return null;

  const userObjId = new mongoose.Types.ObjectId(responderUserId);

  const [ratingAgg, substantiatedComplaints, responderIncidents] = await Promise.all([
    Rating.aggregate([
      { $match: { responderUserId: userObjId } },
      { $group: { _id: null, avgScore: { $avg: '$score' }, count: { $sum: 1 } } },
    ]),
    IncidentReport.countDocuments({
      reportedUserId: responderUserId,
      status: 'resolved',
    }),
    EmergencyIncident.find({ primaryResponderId: responderUserId }).select('_id'),
  ]);

  const ratingsCount = ratingAgg[0]?.count || 0;
  const avgRating = ratingsCount > 0 ? Number(ratingAgg[0].avgScore.toFixed(2)) : null;

  // Compute average response time (seconds) from responder_accepted -> responder_reached events
  let avgResponseTimeSeconds = null;
  if (responderIncidents.length > 0) {
    const incidentIds = responderIncidents.map((i) => i._id);
    const events = await IncidentEvent.find({
      incidentId: { $in: incidentIds },
      eventType: { $in: ['responder_accepted', 'responder_reached'] },
    }).sort({ timestamp: 1 });

    const byIncident = new Map();
    for (const evt of events) {
      const key = evt.incidentId.toString();
      if (!byIncident.has(key)) byIncident.set(key, {});
      const entry = byIncident.get(key);
      if (evt.eventType === 'responder_accepted' && !entry.acceptedAt) {
        entry.acceptedAt = new Date(evt.timestamp);
      } else if (evt.eventType === 'responder_reached' && !entry.reachedAt) {
        entry.reachedAt = new Date(evt.timestamp);
      }
    }

    const durations = [];
    for (const { acceptedAt, reachedAt } of byIncident.values()) {
      if (acceptedAt && reachedAt && reachedAt >= acceptedAt) {
        durations.push((reachedAt.getTime() - acceptedAt.getTime()) / 1000);
      }
    }
    if (durations.length > 0) {
      const sum = durations.reduce((acc, d) => acc + d, 0);
      avgResponseTimeSeconds = Math.round(sum / durations.length);
    }
  }

  // Bayesian-shrinkage reliability formula:
  // Combines verifiable completion rate (totalResponses / successfulResponses) with ratings,
  // smoothed toward platform prior (85) with weight m=5, minus verified complaint penalties.
  const nResponses = profile.totalResponses || 0;
  const nSuccess = profile.successfulResponses || 0;
  const completionPct = nResponses > 0 ? (nSuccess / nResponses) * 100 : PRIOR_RELIABILITY;
  const ratingPct = avgRating !== null ? (avgRating / 5) * 100 : completionPct;

  const observedScore =
    avgRating !== null ? 0.65 * completionPct + 0.35 * ratingPct : completionPct;
  const sampleWeight = Math.max(nResponses, ratingsCount);

  const rawBayesian =
    (BAYESIAN_SMOOTHING_M * PRIOR_RELIABILITY + sampleWeight * observedScore) /
    (BAYESIAN_SMOOTHING_M + sampleWeight);

  const complaintPenalty = Math.min(30, substantiatedComplaints * 5);
  const finalReliability = Math.max(0, Math.min(100, Number((rawBayesian - complaintPenalty).toFixed(2))));

  profile.avgRating = avgRating;
  profile.complaintCount = substantiatedComplaints;
  profile.avgResponseTimeSeconds = avgResponseTimeSeconds;
  profile.reliabilityScore = finalReliability;
  await profile.save();

  return profile;
};

module.exports = {
  recalculateResponderReputation,
  PRIOR_RELIABILITY,
  BAYESIAN_SMOOTHING_M,
};
