const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');
const IncidentReport = require('../src/models/IncidentReport');
const AuditLog = require('../src/models/AuditLog');

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

beforeEach(async () => {
  await User.deleteMany({});
  await ResponderProfile.deleteMany({});
  await EmergencyIncident.deleteMany({});
  await IncidentEvent.deleteMany({});
  await IncidentReport.deleteMany({});
  await AuditLog.deleteMany({});
});

const createAdminAndLogin = async () => {
  const passwordHash = await bcrypt.hash('AdminPass123!', 10);
  const admin = await User.create({
    name: 'Safety Admin',
    email: 'admin6@ex.com',
    passwordHash,
    role: 'admin',
  });
  const login = await request(app).post('/api/auth/login').send({
    email: 'admin6@ex.com',
    password: 'AdminPass123!',
  });
  return { adminId: admin._id.toString(), cookies: login.headers['set-cookie'] };
};

const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return { cookies: res.headers['set-cookie'], userId: res.body.user._id };
};

describe('Step 6 — Admin Governance, Scorecards, Privacy Heatmap & Statistical Hotspots', () => {
  it('enforces admin-only RBAC on all admin management and analytics endpoints', async () => {
    const citizen = await registerUser('Citizen', 'cit6@ex.com');
    const endpoints = [
      ['get', '/api/admin/incidents'],
      ['get', '/api/admin/users'],
      ['get', '/api/admin/reports'],
      ['get', '/api/admin/analytics/scorecards'],
      ['get', '/api/admin/analytics/heatmap'],
      ['get', '/api/admin/analytics/hotspots'],
    ];

    for (const [method, url] of endpoints) {
      const res = await request(app)[method](url).set('Cookie', citizen.cookies);
      expect(res.status).toBe(403);
    }
  });

  it('computes scorecards, suppresses small heatmap cells (<3), and detects statistical z-score hotspots', async () => {
    const admin = await createAdminAndLogin();
    const citizen = await registerUser('Citizen', 'cit6a@ex.com');
    const resp = await registerUser('Resp', 'resp6a@ex.com');

    await ResponderProfile.create({
      userId: resp.userId,
      verificationStatus: 'verified',
      availability: 'available',
      reliabilityScore: 94,
      successfulResponses: 5,
      totalResponses: 5,
    });

    // Cell 1 (12.970, 77.595): 10 incidents (dense cluster -> statistical hotspot)
    const tBase = Date.now() - 60 * 60 * 1000;
    for (let i = 0; i < 10; i++) {
      const inc = await EmergencyIncident.create({
        userId: citizen.userId,
        primaryResponderId: i === 0 ? resp.userId : null,
        status: i === 0 ? 'RESOLVED' : 'CANCELLED',
        category: 'Medical',
        locationAvailable: true,
        location: { type: 'Point', coordinates: [77.5948 + i * 0.00005, 12.9702 + i * 0.00005] },
      });
      if (i === 0) {
        await IncidentEvent.insertMany([
          { incidentId: inc._id, eventType: 'sos_triggered', actorType: 'user', timestamp: new Date(tBase) },
          { incidentId: inc._id, eventType: 'responder_accepted', actorType: 'responder', timestamp: new Date(tBase + 20000) },
          { incidentId: inc._id, eventType: 'responder_reached', actorType: 'responder', timestamp: new Date(tBase + 80000) },
        ]);
      }
    }

    // 4 baseline qualifying cells (3 incidents each) so z-score stdDev > 0 and dense cell z >= 1.5
    const baselineCoords = [
      [77.610, 12.980],
      [77.620, 12.990],
      [77.630, 13.000],
      [77.640, 13.010],
    ];
    for (const [lng, lat] of baselineCoords) {
      for (let j = 0; j < 3; j++) {
        await EmergencyIncident.create({
          userId: citizen.userId,
          status: 'RESOLVED',
          category: 'Accident',
          locationAvailable: true,
          location: { type: 'Point', coordinates: [lng, lat] },
        });
      }
    }

    // 1 small cell with only 2 incidents (< 3 -> MUST be suppressed in heatmap & hotspots)
    for (let k = 0; k < 2; k++) {
      await EmergencyIncident.create({
        userId: citizen.userId,
        status: 'RESOLVED',
        category: 'Fire',
        locationAvailable: true,
        location: { type: 'Point', coordinates: [77.690, 13.050] },
      });
    }

    const scRes = await request(app)
      .get('/api/admin/analytics/scorecards?days=30')
      .set('Cookie', admin.cookies);
    expect(scRes.status).toBe(200);
    expect(scRes.body.totalIncidents).toBe(24);
    expect(scRes.body.resolvedCount).toBe(15);
    expect(scRes.body.avgTimeToAcceptSeconds).toBe(20);
    expect(scRes.body.avgTimeToReachSeconds).toBe(60);
    expect(scRes.body.topResponders).toHaveLength(1);

    const hmRes = await request(app)
      .get('/api/admin/analytics/heatmap?days=30')
      .set('Cookie', admin.cookies);
    expect(hmRes.status).toBe(200);
    expect(hmRes.body.privacyModel).toBe('grid_k_anonymity');
    expect(hmRes.body.suppressedCellCount).toBe(1);
    expect(hmRes.body.suppressedIncidentCount).toBe(2);
    expect(hmRes.body.cells).toHaveLength(5);
    expect(hmRes.body.cells[0].count).toBe(10);
    expect(hmRes.body.cells.every((c) => c.count >= 3)).toBe(true);

    const hsRes = await request(app)
      .get('/api/admin/analytics/hotspots?days=30')
      .set('Cookie', admin.cookies);
    expect(hsRes.status).toBe(200);
    expect(hsRes.body.methodology).toBe('statistical_zscore');
    expect(hsRes.body.hotspots.length).toBeGreaterThanOrEqual(1);
    expect(hsRes.body.hotspots[0].count).toBe(10);
    expect(hsRes.body.hotspots[0].zScore).toBeGreaterThanOrEqual(1.5);
  });

  it('supports admin incident override, user moderation, and report resolution updating responder reputation', async () => {
    const admin = await createAdminAndLogin();
    const victim = await registerUser('V6', 'v6@ex.com');
    const resp = await registerUser('R6', 'r6@ex.com');

    await ResponderProfile.create({
      userId: resp.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({ category: 'Theft', autoDispatch: true });
    const incId = sos.body.incident._id;

    await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', resp.cookies);

    // Override incident to RESOLVED and release responder
    const ovRes = await request(app)
      .post(`/api/admin/incidents/${incId}/override`)
      .set('Cookie', admin.cookies)
      .send({ toStatus: 'RESOLVED', note: 'Confirmed safe by dispatch' });
    expect(ovRes.status).toBe(200);
    expect(ovRes.body.incident.status).toBe('RESOLVED');

    const respAfterOv = await ResponderProfile.findOne({ userId: resp.userId });
    expect(respAfterOv.availability).toBe('available');

    // Report responder and substantiate via admin review
    const repRes = await request(app)
      .post(`/api/incidents/${incId}/report`)
      .set('Cookie', victim.cookies)
      .send({ reason: 'misconduct', details: 'Late and unhelpful' });
    expect(repRes.status).toBe(201);

    const revRes = await request(app)
      .patch(`/api/admin/reports/${repRes.body.report._id}`)
      .set('Cookie', admin.cookies)
      .send({ status: 'resolved', resolutionNote: 'Verified against timeline' });
    expect(revRes.status).toBe(200);
    expect(revRes.body.report.status).toBe('resolved');

    const respAfterRep = await ResponderProfile.findOne({ userId: resp.userId });
    expect(respAfterRep.complaintCount).toBe(1);
    expect(respAfterRep.reliabilityScore).toBeLessThan(85);

    // Moderate user: restrict 24h then clear
    const modRes = await request(app)
      .patch(`/api/admin/users/${victim.userId}/restriction`)
      .set('Cookie', admin.cookies)
      .send({ restrictHours: 24, setAbuseFlag: true, reason: 'Abuse check' });
    expect(modRes.status).toBe(200);
    expect(modRes.body.user.abuseFlag).toBe(true);
    expect(modRes.body.user.restrictedUntil).not.toBeNull();

    const blocked = await request(app).get('/api/users/me').set('Cookie', victim.cookies);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('ACCOUNT_RESTRICTED');
  });
});
