const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const Notification = require('../src/models/Notification');
const { processEscalations: evaluateEscalations } = require('../src/services/escalationService');

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return {
    userId: res.body.user._id,
    cookies: res.headers['set-cookie'],
  };
};

describe('Multi-SOS Escalation & Response Scenarios', () => {
  it('runs 3 concurrent SOS scenarios (Tier 1 family, immediate Tier 2 5km, Tier 3 10km stranger)', async () => {
    // ── Actors ────────────────────────────────────────────────────────────────
    // SOS #1: Citizen 1 has a trusted contact (family responds in Tier 1)
    const cit1 = await registerUser('Citizen One', 'cit1_multi@gmail.com');
    await request(app)
      .post('/api/contacts')
      .set('Cookie', cit1.cookies)
      .send({
        name: 'Family Member',
        relationship: 'Sister',
        phone: '+91-90000-00011',
        email: 'family1@gmail.com',
        priorityOrder: 1,
      });

    // SOS #2: Citizen 2 has NO trusted contacts (skips Tier 1 -> immediate Tier 2 5km)
    const cit2 = await registerUser('Citizen Two', 'cit2_multi@gmail.com');

    // SOS #3: Citizen 3 has a trusted contact, no responders within 5km, 1 responder at ~8km (Tier 3 10km)
    const cit3 = await registerUser('Citizen Three', 'cit3_multi@gmail.com');
    await request(app)
      .post('/api/contacts')
      .set('Cookie', cit3.cookies)
      .send({
        name: 'Family Three',
        relationship: 'Brother',
        phone: '+91-90000-00033',
        email: 'family3@gmail.com',
        priorityOrder: 1,
      });

    // Responders:
    // - respNear2km: ~2 km from (12.9716, 77.5946) -> inside Tier 2 (5km)
    // - respFar8km:  ~8 km from (13.2000, 77.8000) -> outside Tier 2 (5km), inside Tier 3 (10km)
    const respNear2km = await registerUser('Resp Near 2km', 'resp_near2@gmail.com');
    await ResponderProfile.create({
      userId: respNear2km.userId,
      verificationStatus: 'verified',
      availability: 'available',
      lastKnownLocation: { type: 'Point', coordinates: [77.5946, 12.9896] },
      lastLocationAt: new Date(),
    });

    const respFar8km = await registerUser('Resp Far 8km', 'resp_far8@gmail.com');
    await ResponderProfile.create({
      userId: respFar8km.userId,
      verificationStatus: 'verified',
      availability: 'available',
      lastKnownLocation: { type: 'Point', coordinates: [77.8000, 13.2720] },
      lastLocationAt: new Date(),
    });

    await ResponderProfile.ensureIndexes();

    // ── Trigger all 3 SOSs concurrently ───────────────────────────────────────
    const [sos1Res, sos2Res, sos3Res] = await Promise.all([
      request(app)
        .post('/api/incidents/sos')
        .set('Cookie', cit1.cookies)
        .send({
          category: 'Medical',
          description: 'SOS 1 - family nearby',
          location: { latitude: 12.9716, longitude: 77.5946 },
          autoDispatch: true,
        }),
      request(app)
        .post('/api/incidents/sos')
        .set('Cookie', cit2.cookies)
        .send({
          category: 'Accident',
          description: 'SOS 2 - no contacts',
          location: { latitude: 12.9716, longitude: 77.5946 },
          autoDispatch: true,
        }),
      request(app)
        .post('/api/incidents/sos')
        .set('Cookie', cit3.cookies)
        .send({
          category: 'Personal Danger',
          description: 'SOS 3 - far from 5km, inside 10km',
          location: { latitude: 13.2000, longitude: 77.8000 },
          autoDispatch: true,
        }),
    ]);

    expect(sos1Res.status).toBe(201);
    expect(sos2Res.status).toBe(201);
    expect(sos3Res.status).toBe(201);

    const inc1Id = sos1Res.body.incident._id;
    const inc2Id = sos2Res.body.incident._id;
    const inc3Id = sos3Res.body.incident._id;

    // SOS #1: Tier 1 only -> 0 responders notified, 1 contact notified
    expect(sos1Res.body.incident.escalationTier).toBe(1);
    expect(sos1Res.body.incident.respondersNotified).toHaveLength(0);
    const sos1ContactNotifs = await Notification.find({ incidentId: inc1Id });
    expect(sos1ContactNotifs).toHaveLength(1);

    // SOS #2: No contacts -> skipped Tier 1 -> immediate Tier 2 (5km) -> respNear2km notified
    expect(sos2Res.body.incident.escalationTier).toBe(2);
    expect(sos2Res.body.incident.respondersNotified.map((r) => r.responderId)).toEqual([respNear2km.userId]);

    // SOS #3: Tier 1 only -> 0 responders notified initially
    expect(sos3Res.body.incident.escalationTier).toBe(1);
    expect(sos3Res.body.incident.respondersNotified).toHaveLength(0);

    // ── SOS #1: Family responds, citizen cancels before Tier 2 ────────────────
    const cancel1 = await request(app)
      .post(`/api/incidents/${inc1Id}/cancel`)
      .set('Cookie', cit1.cookies)
      .send({ reason: 'Family arrived and helped' });
    expect(cancel1.status).toBe(200);
    expect(cancel1.body.incident.status).toBe('CANCELLED');

    // ── SOS #2: respNear2km accepts, reaches, and resolves ────────────────────
    const accept2 = await request(app)
      .post(`/api/incidents/${inc2Id}/accept`)
      .set('Cookie', respNear2km.cookies);
    expect(accept2.status).toBe(200);
    expect(accept2.body.incident.status).toBe('RESPONDER_ASSIGNED');

    const enRoute2 = await request(app)
      .post(`/api/incidents/${inc2Id}/en-route`)
      .set('Cookie', respNear2km.cookies);
    expect(enRoute2.status).toBe(200);

    const reach2 = await request(app)
      .post(`/api/incidents/${inc2Id}/reached`)
      .set('Cookie', respNear2km.cookies);
    expect(reach2.status).toBe(200);

    const resolve2 = await request(app)
      .post(`/api/incidents/${inc2Id}/resolve`)
      .set('Cookie', respNear2km.cookies)
      .send({ notes: 'Resolved at scene' });
    expect(resolve2.status).toBe(200);
    expect(resolve2.body.incident.status).toBe('RESOLVED');

    // ── SOS #3: Escalate Tier 1 -> Tier 2 (5km, 0 found) -> Tier 3 (10km, respFar8km) ──
    const t0 = new Date(sos3Res.body.incident.createdAt).getTime();
    await evaluateEscalations({
      now: new Date(t0 + 65000),
      tier2DelayMs: 60000,
      tier3DelayMs: 120000,
      expiryDelayMs: 240000,
    });
    const inc3Tier2 = await EmergencyIncident.findById(inc3Id);
    expect(inc3Tier2.escalationTier).toBe(2);
    expect(inc3Tier2.respondersNotified).toHaveLength(0);

    await evaluateEscalations({
      now: new Date(t0 + 200000),
      tier2DelayMs: 60000,
      tier3DelayMs: 120000,
      expiryDelayMs: 240000,
    });
    const inc3Tier3 = await EmergencyIncident.findById(inc3Id);
    expect(inc3Tier3.status).toBe('ESCALATED');
    expect(inc3Tier3.escalationTier).toBe(3);
    expect(inc3Tier3.respondersNotified.map((r) => r.responderId.toString())).toEqual([respFar8km.userId]);

    // respFar8km accepts and resolves SOS #3
    const accept3 = await request(app)
      .post(`/api/incidents/${inc3Id}/accept`)
      .set('Cookie', respFar8km.cookies);
    expect(accept3.status).toBe(200);

    const enRoute3 = await request(app)
      .post(`/api/incidents/${inc3Id}/en-route`)
      .set('Cookie', respFar8km.cookies);
    expect(enRoute3.status).toBe(200);

    const reach3 = await request(app)
      .post(`/api/incidents/${inc3Id}/reached`)
      .set('Cookie', respFar8km.cookies);
    expect(reach3.status).toBe(200);

    const resolve3 = await request(app)
      .post(`/api/incidents/${inc3Id}/resolve`)
      .set('Cookie', respFar8km.cookies);
    expect(resolve3.status).toBe(200);
    expect(resolve3.body.incident.status).toBe('RESOLVED');
  });

  it('expires an SOS when no responders exist within 10km (Tier 3)', async () => {
    const cit = await registerUser('Isolated Citizen', 'iso_cit@gmail.com');
    const sosRes = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', cit.cookies)
      .send({
        category: 'Other',
        location: { latitude: 14.0, longitude: 78.0 },
        autoDispatch: true,
      });

    const incId = sosRes.body.incident._id;
    const t0 = new Date(sosRes.body.incident.createdAt).getTime();

    await evaluateEscalations({
      now: new Date(t0 + 125000),
      tier2DelayMs: 60000,
      tier3DelayMs: 120000,
      expireDelayMs: 240000,
    });
    await evaluateEscalations({
      now: new Date(t0 + 600000),
      tier2DelayMs: 60000,
      tier3DelayMs: 120000,
    });

    const expired = await EmergencyIncident.findById(incId);
    expect(expired.status).toBe('EXPIRED');
  });

  it('excludes offline and unverified responders even if within 2km', async () => {
    const cit = await registerUser('Edge Citizen', 'edge_cit@gmail.com');
    const offlineResp = await registerUser('Offline Resp', 'off_r@gmail.com');
    const pendingResp = await registerUser('Pending Resp', 'pend_r@gmail.com');

    await ResponderProfile.create([
      {
        userId: offlineResp.userId,
        verificationStatus: 'verified',
        availability: 'offline',
        lastKnownLocation: { type: 'Point', coordinates: [79.0000, 15.0004] },
        lastLocationAt: new Date(),
      },
      {
        userId: pendingResp.userId,
        verificationStatus: 'pending',
        availability: 'available',
        lastKnownLocation: { type: 'Point', coordinates: [79.0000, 15.0004] },
        lastLocationAt: new Date(),
      },
    ]);
    await ResponderProfile.ensureIndexes();

    const sosRes = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', cit.cookies)
      .send({
        category: 'Fire',
        location: { latitude: 15.0, longitude: 79.0 },
        autoDispatch: true,
      });

    expect(sosRes.status).toBe(201);
    expect(sosRes.body.incident.escalationTier).toBe(2);
    expect(sosRes.body.incident.respondersNotified).toHaveLength(0);
  });
});
