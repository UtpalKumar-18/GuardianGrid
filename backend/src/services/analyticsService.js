const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const ResponderProfile = require('../models/ResponderProfile');

const DEFAULT_DAYS = 30;
const DEFAULT_GRID_SIZE_DEG = 0.005; // ~500m grid quantization
const DEFAULT_MIN_CELL_COUNT = 3; // k-anonymity cell suppression threshold

const getWindowStart = (days = DEFAULT_DAYS) => {
  const safeDays = Math.max(1, Math.min(365, Number(days) || DEFAULT_DAYS));
  return {
    days: safeDays,
    since: new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000),
  };
};

/**
 * Compute real database response scorecards and KPIs over the requested time window.
 */
const getResponseScorecards = async ({ days = DEFAULT_DAYS } = {}) => {
  const { days: windowDays, since } = getWindowStart(days);

  const incidents = await EmergencyIncident.find({
    createdAt: { $gte: since },
  }).select('_id status category escalationTier primaryResponderId createdAt resolvedAt');

  const statusBreakdown = {};
  const categoryBreakdown = {};
  let activeCount = 0;
  let resolvedCount = 0;
  let cancelledCount = 0;
  let expiredCount = 0;
  let acceptedCount = 0;
  let escalatedEverCount = 0;

  const terminalSet = new Set(['RESOLVED', 'CANCELLED', 'EXPIRED']);

  for (const inc of incidents) {
    statusBreakdown[inc.status] = (statusBreakdown[inc.status] || 0) + 1;
    categoryBreakdown[inc.category] = (categoryBreakdown[inc.category] || 0) + 1;

    if (terminalSet.has(inc.status)) {
      if (inc.status === 'RESOLVED') resolvedCount += 1;
      else if (inc.status === 'CANCELLED') cancelledCount += 1;
      else if (inc.status === 'EXPIRED') expiredCount += 1;
    } else {
      activeCount += 1;
    }

    if (inc.primaryResponderId) acceptedCount += 1;
    if (inc.status === 'ESCALATED' || (inc.escalationTier && inc.escalationTier >= 2)) {
      escalatedEverCount += 1;
    }
  }

  const incidentIds = incidents.map((i) => i._id);
  let avgTimeToAcceptSeconds = null;
  let avgTimeToReachSeconds = null;

  if (incidentIds.length > 0) {
    const events = await IncidentEvent.find({
      incidentId: { $in: incidentIds },
      eventType: { $in: ['sos_triggered', 'responder_accepted', 'responder_reached'] },
    }).sort({ timestamp: 1 });

    const timings = new Map();
    for (const evt of events) {
      const key = evt.incidentId.toString();
      if (!timings.has(key)) timings.set(key, {});
      const t = timings.get(key);
      if (evt.eventType === 'sos_triggered' && !t.triggeredAt) {
        t.triggeredAt = new Date(evt.timestamp);
      } else if (evt.eventType === 'responder_accepted' && !t.acceptedAt) {
        t.acceptedAt = new Date(evt.timestamp);
      } else if (evt.eventType === 'responder_reached' && !t.reachedAt) {
        t.reachedAt = new Date(evt.timestamp);
      }
    }

    const acceptDurations = [];
    const reachDurations = [];
    for (const t of timings.values()) {
      if (t.triggeredAt && t.acceptedAt && t.acceptedAt >= t.triggeredAt) {
        acceptDurations.push((t.acceptedAt.getTime() - t.triggeredAt.getTime()) / 1000);
      }
      if (t.acceptedAt && t.reachedAt && t.reachedAt >= t.acceptedAt) {
        reachDurations.push((t.reachedAt.getTime() - t.acceptedAt.getTime()) / 1000);
      }
    }

    if (acceptDurations.length > 0) {
      avgTimeToAcceptSeconds = Math.round(
        acceptDurations.reduce((sum, v) => sum + v, 0) / acceptDurations.length
      );
    }
    if (reachDurations.length > 0) {
      avgTimeToReachSeconds = Math.round(
        reachDurations.reduce((sum, v) => sum + v, 0) / reachDurations.length
      );
    }
  }

  const totalIncidents = incidents.length;
  const acceptanceRate = totalIncidents > 0 ? Number(((acceptedCount / totalIncidents) * 100).toFixed(1)) : 0;
  const resolutionRate = totalIncidents > 0 ? Number(((resolvedCount / totalIncidents) * 100).toFixed(1)) : 0;
  const escalationRate = totalIncidents > 0 ? Number(((escalatedEverCount / totalIncidents) * 100).toFixed(1)) : 0;

  const topRespondersRaw = await ResponderProfile.find({ verificationStatus: 'verified' })
    .populate('userId', 'name email')
    .sort({ reliabilityScore: -1, successfulResponses: -1 })
    .limit(5);

  const topResponders = topRespondersRaw.map((r) => ({
    responderProfileId: r._id,
    userId: r.userId?._id || null,
    name: r.userId?.name || 'Verified Responder',
    reliabilityScore: r.reliabilityScore,
    avgRating: r.avgRating,
    successfulResponses: r.successfulResponses,
    totalResponses: r.totalResponses,
    avgResponseTimeSeconds: r.avgResponseTimeSeconds,
    complaintCount: r.complaintCount,
  }));

  return {
    windowDays,
    totalIncidents,
    activeCount,
    resolvedCount,
    cancelledCount,
    expiredCount,
    acceptedCount,
    escalatedEverCount,
    acceptanceRate,
    resolutionRate,
    escalationRate,
    avgTimeToAcceptSeconds,
    avgTimeToReachSeconds,
    statusBreakdown,
    categoryBreakdown,
    topResponders,
  };
};

/**
 * Shared quantized spatial cell aggregator with small-cell suppression.
 * Never returns raw incident coordinates or user identifiers.
 */
const aggregateSpatialCells = async ({
  days = DEFAULT_DAYS,
  gridSizeDeg = DEFAULT_GRID_SIZE_DEG,
  minCellCount = DEFAULT_MIN_CELL_COUNT,
} = {}) => {
  const { days: windowDays, since } = getWindowStart(days);
  const step = Math.max(0.001, Math.min(0.1, Number(gridSizeDeg) || DEFAULT_GRID_SIZE_DEG));
  const threshold = Math.max(1, Math.floor(Number(minCellCount) || DEFAULT_MIN_CELL_COUNT));

  const locatedIncidents = await EmergencyIncident.find({
    createdAt: { $gte: since },
    locationAvailable: true,
    'location.coordinates.1': { $exists: true },
  }).select('location.coordinates category createdAt');

  const cellMap = new Map();

  for (const inc of locatedIncidents) {
    const coords = inc.location?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const [lng, lat] = coords;
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;

    const cellLat = Number((Math.round(lat / step) * step).toFixed(4));
    const cellLng = Number((Math.round(lng / step) * step).toFixed(4));
    const key = `${cellLat},${cellLng}`;

    if (!cellMap.has(key)) {
      cellMap.set(key, {
        cellId: key,
        centerLat: cellLat,
        centerLng: cellLng,
        count: 0,
        categories: {},
        hoursUtc: {},
      });
    }

    const cell = cellMap.get(key);
    cell.count += 1;
    cell.categories[inc.category] = (cell.categories[inc.category] || 0) + 1;
    const hr = new Date(inc.createdAt).getUTCHours();
    cell.hoursUtc[hr] = (cell.hoursUtc[hr] || 0) + 1;
  }

  const qualifyingCells = [];
  let suppressedCellCount = 0;
  let suppressedIncidentCount = 0;

  for (const cell of cellMap.values()) {
    if (cell.count < threshold) {
      suppressedCellCount += 1;
      suppressedIncidentCount += cell.count;
      continue;
    }

    const topCategory =
      Object.entries(cell.categories).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Other';
    const peakHourEntry = Object.entries(cell.hoursUtc).sort((a, b) => b[1] - a[1])[0];

    qualifyingCells.push({
      cellId: cell.cellId,
      centerLat: cell.centerLat,
      centerLng: cell.centerLng,
      count: cell.count,
      topCategory,
      peakHourUtc: peakHourEntry ? Number(peakHourEntry[0]) : null,
      categories: cell.categories,
    });
  }

  qualifyingCells.sort((a, b) => b.count - a.count);

  return {
    windowDays,
    gridSizeDeg: step,
    minCellCount: threshold,
    totalLocatedIncidents: locatedIncidents.length,
    qualifyingCells,
    suppressedCellCount,
    suppressedIncidentCount,
  };
};

/**
 * Privacy-preserving heatmap endpoint payload (suppresses cells below k-anonymity threshold).
 */
const getPrivacyPreservingHeatmap = async (options = {}) => {
  const agg = await aggregateSpatialCells(options);
  return {
    windowDays: agg.windowDays,
    gridSizeDeg: agg.gridSizeDeg,
    minCellCount: agg.minCellCount,
    privacyModel: 'grid_k_anonymity',
    totalLocatedIncidents: agg.totalLocatedIncidents,
    suppressedCellCount: agg.suppressedCellCount,
    suppressedIncidentCount: agg.suppressedIncidentCount,
    cells: agg.qualifyingCells,
  };
};

/**
 * Statistical hotspot detection using cell z-scores over qualifying spatial cells.
 * Strictly statistical analysis (no ML claims).
 */
const getStatisticalHotspots = async ({
  days = DEFAULT_DAYS,
  gridSizeDeg = DEFAULT_GRID_SIZE_DEG,
  minCellCount = DEFAULT_MIN_CELL_COUNT,
  zThreshold = 1.5,
} = {}) => {
  const agg = await aggregateSpatialCells({ days, gridSizeDeg, minCellCount });
  const cells = agg.qualifyingCells;

  if (cells.length === 0) {
    return {
      windowDays: agg.windowDays,
      gridSizeDeg: agg.gridSizeDeg,
      minCellCount: agg.minCellCount,
      methodology: 'statistical_zscore',
      zThreshold,
      meanCellCount: 0,
      stdDevCellCount: 0,
      suppressedCellCount: agg.suppressedCellCount,
      hotspots: [],
    };
  }

  const counts = cells.map((c) => c.count);
  const mean = counts.reduce((sum, v) => sum + v, 0) / counts.length;
  const variance =
    counts.reduce((sum, v) => sum + (v - mean) ** 2, 0) / counts.length;
  const stdDev = Math.sqrt(variance);

  const scoredCells = cells.map((cell) => {
    const zScore = stdDev > 0 ? Number(((cell.count - mean) / stdDev).toFixed(2)) : 0;
    return {
      ...cell,
      zScore,
      isHotspot: zScore >= zThreshold,
    };
  });

  const hotspots = scoredCells.filter((c) => c.isHotspot);

  return {
    windowDays: agg.windowDays,
    gridSizeDeg: agg.gridSizeDeg,
    minCellCount: agg.minCellCount,
    methodology: 'statistical_zscore',
    zThreshold,
    meanCellCount: Number(mean.toFixed(2)),
    stdDevCellCount: Number(stdDev.toFixed(2)),
    suppressedCellCount: agg.suppressedCellCount,
    hotspots,
  };
};

module.exports = {
  getResponseScorecards,
  getPrivacyPreservingHeatmap,
  getStatisticalHotspots,
  DEFAULT_GRID_SIZE_DEG,
  DEFAULT_MIN_CELL_COUNT,
};
