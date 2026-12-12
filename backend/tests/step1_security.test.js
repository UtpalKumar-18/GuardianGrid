const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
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
  await AuditLog.deleteMany({});
});

describe('Step 1 — Security & Validation Fixes', () => {
  it('blocks public self-registration as admin with 403', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Attacker',
      email: 'attacker@example.com',
      password: 'Password123!',
      role: 'admin',
    });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ADMIN_REGISTRATION_FORBIDDEN');
    const created = await User.findOne({ email: 'attacker@example.com' });
    expect(created).toBeNull();
  });

  it('rejects disallowed CORS origins with 403', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-site.example');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CORS_FORBIDDEN');
  });

  it('refreshes tokens and blocks restricted users on auth and refresh', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Refresh User',
      email: 'refresh@example.com',
      password: 'Password123!',
    });
    const cookies = reg.headers['set-cookie'];

    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookies);
    expect(refreshRes.status).toBe(200);

    // Restrict user
    await User.findByIdAndUpdate(reg.body.user._id, {
      restrictedUntil: new Date(Date.now() + 60 * 60 * 1000),
    });

    const blockedMe = await request(app)
      .get('/api/users/me')
      .set('Cookie', cookies);
    expect(blockedMe.status).toBe(403);
    expect(blockedMe.body.error.code).toBe('ACCOUNT_RESTRICTED');

    const blockedRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookies);
    expect(blockedRefresh.status).toBe(403);
    expect(blockedRefresh.body.error.code).toBe('ACCOUNT_RESTRICTED');
  });

  it('blocks IDOR on GET /api/incidents/:id/nearby-responders and logs AuditLog', async () => {
    const victim = await request(app).post('/api/auth/register').send({
      name: 'Victim',
      email: 'v1@example.com',
      password: 'Password123!',
    });
    const intruder = await request(app).post('/api/auth/register').send({
      name: 'Intruder',
      email: 'intruder@example.com',
      password: 'Password123!',
    });

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.headers['set-cookie'])
      .send({
        category: 'Medical',
        location: { latitude: 12.9716, longitude: 77.5946 },
      });

    const res = await request(app)
      .get(`/api/incidents/${sos.body.incident._id}/nearby-responders`)
      .set('Cookie', intruder.headers['set-cookie']);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');

    const audit = await AuditLog.findOne({ action: 'security.idor_attempt' });
    expect(audit).not.toBeNull();
  });

  it('returns 400 INVALID_ID instead of 500 on malformed ObjectIds', async () => {
    const user = await request(app).post('/api/auth/register').send({
      name: 'User',
      email: 'oid@example.com',
      password: 'Password123!',
    });
    const cookie = user.headers['set-cookie'];

    const res1 = await request(app).get('/api/incidents/not-an-id').set('Cookie', cookie);
    expect(res1.status).toBe(400);
    expect(res1.body.error.code).toBe('INVALID_ID');

    const res2 = await request(app).delete('/api/contacts/not-an-id').set('Cookie', cookie);
    expect(res2.status).toBe(400);
    expect(res2.body.error.code).toBe('INVALID_ID');

    const res3 = await request(app).get('/api/responders/not-an-id').set('Cookie', cookie);
    expect(res3.status).toBe(400);
    expect(res3.body.error.code).toBe('INVALID_ID');
  });

  it('prevents responder from accepting own SOS or two active incidents simultaneously', async () => {
    const responderReg = await request(app).post('/api/auth/register').send({
      name: 'Self Responder',
      email: 'selfr@example.com',
      password: 'Password123!',
    });
    const rCookie = responderReg.headers['set-cookie'];
    const rUserId = responderReg.body.user._id;

    await ResponderProfile.create({
      userId: rUserId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    const ownIncident = await EmergencyIncident.create({
      userId: rUserId,
      status: 'RESPONDER_SEARCHING',
      category: 'Medical',
      locationAvailable: false,
    });

    const selfAccept = await request(app)
      .post(`/api/incidents/${ownIncident._id}/accept`)
      .set('Cookie', rCookie);
    expect(selfAccept.status).toBe(403);
    expect(selfAccept.body.error.code).toBe('SELF_ACCEPT_FORBIDDEN');

    const otherUser = await request(app).post('/api/auth/register').send({
      name: 'Other Victim',
      email: 'ov@example.com',
      password: 'Password123!',
    });

    const inc1 = await EmergencyIncident.create({
      userId: otherUser.body.user._id,
      status: 'RESPONDER_SEARCHING',
      category: 'Fire',
      locationAvailable: false,
    });
    const inc2 = await EmergencyIncident.create({
      userId: otherUser.body.user._id,
      status: 'RESPONDER_SEARCHING',
      category: 'Accident',
      locationAvailable: false,
    });

    const firstAccept = await request(app)
      .post(`/api/incidents/${inc1._id}/accept`)
      .set('Cookie', rCookie);
    expect(firstAccept.status).toBe(200);

    // Force availability back to available to test DB-level active-incident guard
    await ResponderProfile.findOneAndUpdate({ userId: rUserId }, { availability: 'available' });

    const secondAccept = await request(app)
      .post(`/api/incidents/${inc2._id}/accept`)
      .set('Cookie', rCookie);
    expect(secondAccept.status).toBe(409);
    expect(secondAccept.body.error.code).toBe('ALREADY_ON_ACTIVE_INCIDENT');
  });
});
