const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const AuditLog = require('../src/models/AuditLog');

let mongoServer;
let adminCookie;
let userCookie;
let responderCookie;
let responderUserId;
let responderProfileId;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const mongoUri = mongoServer.getUri();
  await mongoose.connect(mongoUri);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

beforeEach(async () => {
  await User.deleteMany({});
  await ResponderProfile.deleteMany({});
  await AuditLog.deleteMany({});

  // Provision Admin User in DB and login
  const adminHash = await bcrypt.hash('AdminPassword123!', 10);
  await User.create({
    name: 'Admin Supervisor',
    email: 'admin_phase3@guardiangrid.org',
    passwordHash: adminHash,
    role: 'admin',
  });
  const adminRes = await request(app).post('/api/auth/login').send({
    email: 'admin_phase3@guardiangrid.org',
    password: 'AdminPassword123!',
  });
  adminCookie = adminRes.headers['set-cookie'];

  // Register Normal User
  const userRes = await request(app).post('/api/auth/register').send({
    name: 'Normal Civilian',
    email: 'user_phase3@example.com',
    password: 'UserPassword123!',
  });
  userCookie = userRes.headers['set-cookie'];

  // Register Candidate Responder User
  const responderRes = await request(app).post('/api/auth/register').send({
    name: 'Candidate Responder',
    email: 'responder_phase3@example.com',
    password: 'ResponderPassword123!',
  });
  responderCookie = responderRes.headers['set-cookie'];
  responderUserId = responderRes.body.user._id;

  // Submit responder application
  const applyRes = await request(app)
    .post('/api/responders/apply')
    .set('Cookie', responderCookie)
    .send({
      phone: '+1987654321',
      organization: 'Campus Safety',
      idProofType: 'Student ID',
      notes: 'CPR Certified',
    });

  responderProfileId = applyRes.body.responderProfile._id;
});

describe('GuardianGrid Phase 3 — Admin Verification & Responder Availability Tests', () => {
  describe('Admin Verification Queue & Audit Logs', () => {
    it('should allow admin to view pending responder applications', async () => {
      const res = await request(app)
        .get('/api/admin/responders/pending')
        .set('Cookie', adminCookie);

      expect(res.status).toBe(200);
      expect(res.body.pendingResponders.length).toBe(1);
      expect(res.body.pendingResponders[0]._id).toBe(responderProfileId);
      expect(res.body.pendingResponders[0].userId.email).toBe('responder_phase3@example.com');
    });

    it('should allow admin to verify a responder application and write an AuditLog', async () => {
      const res = await request(app)
        .post(`/api/admin/responders/${responderProfileId}/verify`)
        .set('Cookie', adminCookie)
        .send({ status: 'verified' });

      expect(res.status).toBe(200);
      expect(res.body.responderProfile.verificationStatus).toBe('verified');
      expect(res.body.responderProfile.verifiedBy).toBeDefined();

      // Check AuditLog created
      const auditRes = await request(app)
        .get('/api/admin/audit-logs')
        .set('Cookie', adminCookie);

      expect(auditRes.status).toBe(200);
      expect(auditRes.body.auditLogs.length).toBe(1);
      expect(auditRes.body.auditLogs[0].action).toBe('admin.verify_responder');
      expect(auditRes.body.auditLogs[0].actorType).toBe('admin');
    });

    it('should allow admin to reject a responder application with rejectionReason', async () => {
      const res = await request(app)
        .post(`/api/admin/responders/${responderProfileId}/verify`)
        .set('Cookie', adminCookie)
        .send({ status: 'rejected', rejectionReason: 'ID document unreadable' });

      expect(res.status).toBe(200);
      expect(res.body.responderProfile.verificationStatus).toBe('rejected');
      expect(res.body.responderProfile.rejectionReason).toBe('ID document unreadable');
    });

    it('should reject non-admin users attempting to verify responders with HTTP 403', async () => {
      const res = await request(app)
        .post(`/api/admin/responders/${responderProfileId}/verify`)
        .set('Cookie', userCookie)
        .send({ status: 'verified' });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('Responder Availability Toggle & Location Updates', () => {
    it('should reject unverified responder attempting to toggle availability with HTTP 403', async () => {
      const res = await request(app)
        .put('/api/responders/me/availability')
        .set('Cookie', responderCookie)
        .send({ availability: 'available' });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('UNVERIFIED_RESPONDER');
    });

    it('should allow verified responder to toggle availability and update location', async () => {
      // 1. Admin verifies responder
      await request(app)
        .post(`/api/admin/responders/${responderProfileId}/verify`)
        .set('Cookie', adminCookie)
        .send({ status: 'verified' });

      // 2. Verified responder sets availability to 'available' with location
      const availRes = await request(app)
        .put('/api/responders/me/availability')
        .set('Cookie', responderCookie)
        .send({
          availability: 'available',
          location: { latitude: 12.9716, longitude: 77.5946 },
        });

      expect(availRes.status).toBe(200);
      expect(availRes.body.responderProfile.availability).toBe('available');
      expect(availRes.body.responderProfile.lastKnownLocation.coordinates).toEqual([77.5946, 12.9716]);

      // 3. Responder pings updated location
      const locRes = await request(app)
        .put('/api/responders/me/location')
        .set('Cookie', responderCookie)
        .send({ latitude: 12.972, longitude: 77.595 });

      expect(locRes.status).toBe(200);
      expect(locRes.body.lastKnownLocation.coordinates).toEqual([77.595, 12.972]);
    });
  });
});
