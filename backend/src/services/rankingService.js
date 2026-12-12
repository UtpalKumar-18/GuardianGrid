const { differenceInMinutes, differenceInMonths } = require('date-fns');

/**
 * Prioritization Algorithm for Responder Candidates
 * Based on GuardianGrid PRD Section 14
 */

const MAX_RADIUS_METERS = 5000; // Default 5km radius
const PLATFORM_AVERAGE_RELIABILITY = 85;

/**
 * Computes the ranking score for a responder candidate and generates an explanation.
 * @param {Object} responder - Populated ResponderProfile object
 * @param {Number} distanceMeters - Distance from incident to responder in meters
 * @param {Number} radiusMeters - Current search radius in meters
 * @returns {Object} { priorityScore, breakdown, explanation }
 */
const rankResponder = (responder, distanceMeters, radiusMeters = MAX_RADIUS_METERS) => {
  // 1. Proximity Score (35%)
  // Normalized inverse distance: 1 - (distance / radius), clamped [0,1]
  let proximityScore = 1 - (distanceMeters / radiusMeters);
  if (proximityScore < 0) proximityScore = 0;
  if (proximityScore > 1) proximityScore = 1;

  // 2. Reliability Score (30%)
  // Directly use the reliabilityScore computed via the Bayesian-shrinkage formula (Section 15)
  // Default is 85/100
  const reliability = responder.reliabilityScore ?? PLATFORM_AVERAGE_RELIABILITY;
  const reliabilityScore = reliability / 100;

  // 3. Availability Freshness Score (15%)
  // 1.0 if updated <2min ago, decaying to 0 by 10min
  let availabilityFreshnessScore = 0;
  if (responder.lastLocationAt) {
    const minsSinceUpdate = differenceInMinutes(new Date(), responder.lastLocationAt);
    if (minsSinceUpdate <= 2) {
      availabilityFreshnessScore = 1.0;
    } else if (minsSinceUpdate < 10) {
      // Linear decay from 2 to 10 mins: (10 - mins) / 8
      availabilityFreshnessScore = (10 - minsSinceUpdate) / 8;
    }
  }

  // 4. Verification Tenure Score (10%)
  // Capped normalization, e.g., min(monthsVerified / 12, 1)
  let verificationTenureScore = 0;
  if (responder.verifiedAt) {
    const monthsVerified = differenceInMonths(new Date(), responder.verifiedAt);
    verificationTenureScore = Math.min(monthsVerified / 12, 1.0);
  } else if (responder.verificationStatus === 'verified') {
      // Fallback if verifiedAt is missing for some reason
      verificationTenureScore = 0.1; 
  }

  // 5. Active Load Penalty (10%)
  // Currently, a responder either is 'available' (load=0) or 'responding' (load=1)
  // The query only pulls 'available' responders, but we apply this factor as designed
  const loadPenalty = (responder.availability === 'available') ? 0 : 1;
  const loadScore = 1 - loadPenalty;

  // Final Priority Score Computation
  const priorityScore = (
    0.35 * proximityScore +
    0.30 * reliabilityScore +
    0.15 * availabilityFreshnessScore +
    0.10 * verificationTenureScore +
    0.10 * loadScore
  );

  // Generate Explanation
  const breakdown = {
    proximity: proximityScore,
    reliability: reliabilityScore,
    freshness: availabilityFreshnessScore,
    tenure: verificationTenureScore,
    load: loadScore
  };

  const explanation = generateExplanation(responder, distanceMeters, breakdown);

  return {
    priorityScore: parseFloat(priorityScore.toFixed(4)),
    breakdown,
    explanation
  };
};

/**
 * Generates human-readable explanation based on scores (Section 14.7)
 */
const generateExplanation = (responder, distanceMeters, breakdown) => {
  const lines = ['Prioritized because:'];

  if (responder.verificationStatus === 'verified') {
    lines.push('✓ Verified responder');
  }

  // Distance
  const km = (distanceMeters / 1000).toFixed(1);
  lines.push(`✓ ${km} km away`);

  // Availability
  if (breakdown.freshness === 1.0) {
    lines.push('✓ High availability (last active <2 min ago)');
  } else if (breakdown.freshness > 0) {
    lines.push('✓ Recently available (last active <10 min ago)');
  } else {
    lines.push('· Availability unconfirmed recently (last active >10 min ago)');
  }

  // History & Reliability
  if (responder.totalResponses >= 3) {
    lines.push(`✓ Strong response history (${responder.successfulResponses} successful responses)`);
    lines.push(`✓ Good reliability score (${Math.round(breakdown.reliability * 100)}/100)`);
  } else {
    lines.push('· New responder — no response history yet');
  }

  return lines.join('\n');
};

module.exports = {
  rankResponder,
  MAX_RADIUS_METERS
};
