const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');
const AuditLog = require('../src/models/AuditLog');

let mongoServer;
let userCookie;
let userId;
let otherUserCookie;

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
  await EmergencyIncident.deleteMany({});
  await IncidentEvent.deleteMany({});
  await AuditLog.deleteMany({});

  // Register main testing user
  const userRes = await request(app).post('/api/auth/register').send({
    name: 'Victim User',
    email: 'victim@example.com',
    password: 'Password123!',
  });
  userCookie = userRes.headers['set-cookie'];
  userId = userRes.body.user._id;

  // Register secondary user (for IDOR authorization tests)
  const otherRes = await request(app).post('/api/auth/register').send({
    name: 'Other User',
    email: 'other@example.com',
    password: 'Password123!',
  });
  otherUserCookie = otherRes.headers['set-cookie'];
});

describe('GuardianGrid Phase 4 — SOS Triggering & Emergency Incidents Tests', () => {
  describe('AC-SOS-02: Location Capture & Graceful Fallback', () => {
    it('should create an EmergencyIncident with locationAvailable: true when GPS coordinates provided', async () => {
      const res = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({
          category: 'Medical',
          description: 'Severe ankle injury on campus stairs',
          location: { latitude: 12.9716, longitude: 77.5946 },
        });

      expect(res.status).toBe(201);
      expect(res.body.incident.status).toBe('SOS_TRIGGERED');
      expect(res.body.incident.category).toBe('Medical');
      expect(res.body.incident.locationAvailable).toBe(true);
      expect(res.body.incident.location.coordinates).toEqual([77.5946, 12.9716]);

      // Check first timeline event created
      const event = await IncidentEvent.findOne({ incidentId: res.body.incident._id });
      expect(event).toBeDefined();
      expect(event.eventType).toBe('sos_triggered');
    });

    it('should create an EmergencyIncident with locationAvailable: false when GPS denied/unavailable', async () => {
      const res = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({
          category: 'Personal Danger',
          description: 'Location permission denied by user',
        });

      expect(res.status).toBe(201);
      expect(res.body.incident.locationAvailable).toBe(false);
      expect(res.body.incident.location).toBeUndefined();
    });
  });

  describe('AC-SOS-01: Rapid Double-Click Idempotency & Deduplication', () => {
    it('should return existing incident when rapid double-click SOS is triggered within 10s', async () => {
      // First SOS click
      const res1 = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({ category: 'Harassment', description: 'First click' });

      expect(res1.status).toBe(201);
      const incidentId1 = res1.body.incident._id;

      // Second SOS click immediately after
      const res2 = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({ category: 'Harassment', description: 'Second click double' });

      expect(res2.status).toBe(200);
      expect(res2.body.isDuplicate).toBe(true);
      expect(res2.body.incident._id).toBe(incidentId1);

      // Verify DB total count is still 1
      const count = await EmergencyIncident.countDocuments({ userId });
      expect(count).toBe(1);
    });
  });

  describe('AC-ABUSE-01: SOS Abuse Flagging without Request Suppression', () => {
    it('should flag user for abuse when 24h SOS threshold exceeded, but NEVER drop request', async () => {
      // Create 3 incidents to reach threshold
      for (let i = 1; i <= 3; i++) {
        await EmergencyIncident.create({
          userId,
          status: 'RESOLVED',
          category: 'Medical',
          locationAvailable: false,
        });
      }

      // Trigger 4th SOS
      const res = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({ category: 'Other', description: '4th SOS attempt' });

      expect(res.status).toBe(201);
      expect(res.body.abuseFlagged).toBe(true);
      expect(res.body.incident.status).toBe('SOS_TRIGGERED');

      // Check User abuseFlag updated in DB
      const user = await User.findById(userId);
      expect(user.abuseFlag).toBe(true);

      // Check AuditLog created
      const audit = await AuditLog.findOne({ action: 'user.sos_rate_limit_flagged' });
      expect(audit).toBeDefined();
    });
  });

  describe('Incident Authorization & Ownership Checks', () => {
    it('should allow owner to fetch incident details and timeline', async () => {
      const sosRes = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({ category: 'Fire' });

      const incidentId = sosRes.body.incident._id;

      const res = await request(app)
        .get(`/api/incidents/${incidentId}`)
        .set('Cookie', userCookie);

      expect(res.status).toBe(200);
      expect(res.body.incident._id).toBe(incidentId);
      expect(res.body.timeline.length).toBeGreaterThanOrEqual(1);
    });

    it('should reject non-owner user attempting to access incident with HTTP 403', async () => {
      const sosRes = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({ category: 'Fire' });

      const incidentId = sosRes.body.incident._id;

      const res = await request(app)
        .get(`/api/incidents/${incidentId}`)
        .set('Cookie', otherUserCookie);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should allow user to view their own incident history', async () => {
      await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', userCookie)
        .send({ category: 'Accident' });

      const res = await request(app)
        .get('/api/incidents/history')
        .set('Cookie', userCookie);

      expect(res.status).toBe(200);
      expect(res.body.incidents.length).toBe(1);
      expect(res.body.incidents[0].category).toBe('Accident');
    });
  });
});
