require('dotenv').config();
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');
const TrustedContact = require('../models/TrustedContact');
const ResponderProfile = require('../models/ResponderProfile');
const EmergencyIncident = require('../models/EmergencyIncident');
const IncidentEvent = require('../models/IncidentEvent');
const Rating = require('../models/Rating');
const IncidentReport = require('../models/IncidentReport');
const AuditLog = require('../models/AuditLog');
const { recalculateResponderReputation } = require('../services/reputationService');

const DEMO_PASSWORD = '123';

const upsertDemoUser = async ({ name, email, role = 'user', abuseFlag = false, passwordHash }) => {
  let user = await User.findOne({ email });
  if (!user) {
    user = await User.create({
      name,
      email,
      passwordHash,
      role,
      abuseFlag,
    });
  }
  return user;
};

/**
 * Deterministic, idempotent synthetic demo seed data (fake names, emails, and coordinates only).
 */
const seedDemoData = async () => {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  const admin = await upsertDemoUser({
    name: 'Aarav Rao (Demo Admin)',
    email: 'admin.guardiangrid@gmail.com',
    role: 'admin',
    passwordHash,
  });

  const citizens = await Promise.all([
    upsertDemoUser({ name: 'Meera Nair (Demo)', email: 'citizen1.guardiangrid@gmail.com', passwordHash }),
    upsertDemoUser({ name: 'Rohan Verma (Demo)', email: 'citizen2.guardiangrid@gmail.com', passwordHash }),
    upsertDemoUser({ name: 'Kavya Iyer (Demo)', email: 'citizen3.guardiangrid@gmail.com', passwordHash }),
    upsertDemoUser({ name: 'Vikram Joshi (Demo)', email: 'citizen4.guardiangrid@gmail.com', abuseFlag: true, passwordHash }),
  ]);

  const responderSpecs = [
    {
      name: 'Siddharth Menon (Demo Responder)',
      email: 'responder1.guardiangrid@gmail.com',
      status: 'verified',
      availability: 'available',
      coords: [77.5948, 12.9718],
      org: 'Metro Community First Aid',
    },
    {
      name: 'Ananya Sharma (Demo Responder)',
      email: 'responder2.guardiangrid@gmail.com',
      status: 'verified',
      availability: 'available',
      coords: [77.605, 12.975],
      org: 'Campus Safety Volunteers',
    },
    {
      name: 'Karan Patel (Demo Responder)',
      email: 'responder3.guardiangrid@gmail.com',
      status: 'verified',
      availability: 'available',
      coords: [77.62, 12.985],
      org: 'Civic Emergency Corps',
    },
    {
      name: 'Neha Kulkarni (Pending Demo)',
      email: 'responder4.guardiangrid@gmail.com',
      status: 'pending',
      availability: 'offline',
      coords: [77.58, 12.96],
      org: 'Neighborhood Watch',
    },
  ];

  const responders = [];
  for (const spec of responderSpecs) {
    const user = await upsertDemoUser({ name: spec.name, email: spec.email, passwordHash });
    let profile = await ResponderProfile.findOne({ userId: user._id });
    if (!profile) {
      profile = await ResponderProfile.create({
        userId: user._id,
        verificationStatus: spec.status,
        verifiedBy: spec.status === 'verified' ? admin._id : null,
        verifiedAt: spec.status === 'verified' ? new Date(Date.now() - 120 * 86400 * 1000) : null,
        availability: spec.availability,
        lastKnownLocation: { type: 'Point', coordinates: spec.coords },
        lastLocationAt: new Date(),
        applicationDetails: {
          phone: '+91-90000-00000',
          organization: spec.org,
          idProofType: 'Demo Synthetic ID',
          notes: 'Synthetic demo responder profile',
        },
      });
    }
    responders.push({ user, profile });
  }

  // Trusted contact for primary demo citizen
  const existingContacts = await TrustedContact.countDocuments({ userId: citizens[0]._id });
  if (existingContacts === 0) {
    await TrustedContact.create([
      {
        userId: citizens[0]._id,
        name: 'Priya Nair (Demo Contact)',
        relationship: 'Sister',
        email: 'contact1.guardiangrid@gmail.com',
        phone: '+91-90000-00001',
        priorityOrder: 1,
      },
      {
        userId: citizens[0]._id,
        name: 'Suresh Nair (Demo Contact)',
        relationship: 'Father',
        phone: '+91-90000-00002',
        priorityOrder: 2,
      },
    ]);
  }

  return {
    adminEmail: admin.email,
    citizenEmails: citizens.map((c) => c.email),
    responderEmails: responders.map((r) => r.user.email),
    createdIncidents: 0,
  };

  // Deterministic clustered incidents (creates dense hotspot cell, baseline cells, and 1 suppressed cell)
  const incidentSpecs = [];
  // 8 incidents in central hotspot cell (~12.970, 77.595)
  for (let i = 1; i <= 8; i++) {
    incidentSpecs.push({
      key: `demo-inc-hs-${i}`,
      citizen: citizens[i % 3],
      responder: responders[i % 2].user,
      status: 'RESOLVED',
      category: i % 2 === 0 ? 'Medical' : 'Accident',
      coords: [77.5948 + i * 0.00004, 12.9702 + i * 0.00004],
      ratingScore: i % 3 === 0 ? 4 : 5,
    });
  }
  // 3 baseline cells with 3 incidents each
  const baselineCenters = [
    [77.61, 12.98, 'Fire'],
    [77.625, 12.99, 'Harassment'],
    [77.64, 13.0, 'Theft'],
  ];
  baselineCenters.forEach(([lng, lat, category], idx) => {
    for (let j = 1; j <= 3; j++) {
      incidentSpecs.push({
        key: `demo-inc-base-${idx}-${j}`,
        citizen: citizens[(idx + j) % 3],
        responder: responders[(idx + 1) % 3].user,
        status: j === 3 ? 'CANCELLED' : 'RESOLVED',
        category,
        coords: [lng + j * 0.00005, lat + j * 0.00005],
        ratingScore: 5,
      });
    }
  });
  // 2 far-away citizen clusters (~15-20 km from responders) to demonstrate escalations
  // North cluster (~13.12, 77.72) & South-East cluster (~12.84, 77.78)
  incidentSpecs.push(
    {
      key: 'demo-inc-supp-1',
      citizen: citizens[3],
      responder: null,
      status: 'EXPIRED',
      category: 'Other',
      coords: [77.720, 13.120],
    },
    {
      key: 'demo-inc-active-1',
      citizen: citizens[0],
      responder: null,
      status: 'RESPONDER_SEARCHING',
      category: 'Personal Danger',
      coords: [77.722, 13.122],
    },
    {
      key: 'demo-inc-active-2',
      citizen: citizens[1],
      responder: null,
      status: 'RESPONDER_SEARCHING',
      category: 'Medical',
      coords: [77.780, 12.840],
    },
    {
      key: 'demo-inc-active-3',
      citizen: citizens[2],
      responder: null,
      status: 'RESPONDER_SEARCHING',
      category: 'Accident',
      coords: [77.782, 12.842],
    }
  );

  let createdCount = 0;
  for (let idx = 0; idx < incidentSpecs.length; idx++) {
    const spec = incidentSpecs[idx];
    const exists = await EmergencyIncident.findOne({ idempotencyKey: spec.key });
    if (exists) continue;

    const triggeredAt = new Date(Date.now() - (idx + 2) * 3600 * 1000);
    const acceptedAt = new Date(triggeredAt.getTime() + 25 * 1000);
    const reachedAt = new Date(acceptedAt.getTime() + 90 * 1000);
    const resolvedAt = new Date(reachedAt.getTime() + 180 * 1000);

    const inc = await EmergencyIncident.create({
      userId: spec.citizen._id,
      primaryResponderId: spec.status === 'RESOLVED' ? spec.responder?._id : null,
      status: spec.status,
      category: spec.category,
      description: `Synthetic demo incident (${spec.key})`,
      locationAvailable: true,
      location: { type: 'Point', coordinates: spec.coords },
      escalationTier: spec.status === 'EXPIRED' ? 3 : 1,
      resolvedAt: spec.status === 'RESOLVED' ? resolvedAt : null,
      cancelledAt: spec.status === 'CANCELLED' ? acceptedAt : null,
      cancellationReason: spec.status === 'CANCELLED' ? 'Demo resolved before arrival' : null,
      expiredAt: spec.status === 'EXPIRED' ? resolvedAt : null,
      idempotencyKey: spec.key,
    });

    const events = [
      { incidentId: inc._id, eventType: 'sos_triggered', actorType: 'user', actorId: spec.citizen._id, timestamp: triggeredAt },
    ];
    if (spec.status === 'RESOLVED' && spec.responder) {
      events.push(
        { incidentId: inc._id, eventType: 'responder_accepted', actorType: 'responder', actorId: spec.responder._id, timestamp: acceptedAt },
        { incidentId: inc._id, eventType: 'responder_reached', actorType: 'responder', actorId: spec.responder._id, timestamp: reachedAt },
        { incidentId: inc._id, eventType: 'incident_resolved', actorType: 'responder', actorId: spec.responder._id, timestamp: resolvedAt }
      );
      await ResponderProfile.findOneAndUpdate(
        { userId: spec.responder._id },
        { $inc: { totalResponses: 1, successfulResponses: 1 } }
      );
      if (spec.ratingScore) {
        await Rating.create({
          incidentId: inc._id,
          raterId: spec.citizen._id,
          responderUserId: spec.responder._id,
          score: spec.ratingScore,
          comment: 'Demo synthetic rating',
        });
      }
    }
    await IncidentEvent.insertMany(events);
    createdCount += 1;
  }

  // Sample open report for Admin review
  const existingReports = await IncidentReport.countDocuments();
  if (existingReports === 0) {
    const sampleInc = await EmergencyIncident.findOne({ idempotencyKey: 'demo-inc-supp-1' });
    if (sampleInc) {
      await IncidentReport.create({
        incidentId: sampleInc._id,
        reporterId: responders[0].user._id,
        reportedUserId: citizens[3]._id,
        reason: 'false_sos',
        details: 'Demo synthetic report for Safety Authority review queue',
      });
    }
  }

  for (const r of responders.slice(0, 3)) {
    await recalculateResponderReputation(r.user._id.toString());
  }

  const existingLogs = await AuditLog.countDocuments({ action: 'system.demo_seeded' });
  if (existingLogs === 0) {
    await AuditLog.create({
      actorType: 'system',
      action: 'system.demo_seeded',
      targetType: 'User',
      targetId: admin._id,
      metadata: { createdIncidents: createdCount },
    });
  }

  return {
    adminEmail: admin.email,
    citizenEmails: citizens.map((c) => c.email),
    responderEmails: responders.map((r) => r.user.email),
    createdIncidents: createdCount,
  };
};

if (require.main === module) {
  (async () => {
    try {
      await connectDB();
      const summary = await seedDemoData();
      console.log('[GuardianGrid Seed] Demo seed complete:', summary);
      await mongoose.disconnect();
      process.exit(0);
    } catch (err) {
      console.error('[GuardianGrid Seed] Failed:', err);
      process.exit(1);
    }
  })();
}

module.exports = { seedDemoData, DEMO_PASSWORD };
