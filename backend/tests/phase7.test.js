const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');

let mongoServer;
let victimCookie;
let victimUserId;

// ─── Helpers ────────────────────────────────────────────────────────────────

const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return { cookie: res.headers['set-cookie'], userId: res.body.user._id };
};

const createResponder = async (name, email, opts = {}) => {
  const { cookie, userId } = await registerUser(name, email);
  const profile = await ResponderProfile.create({
    userId,
    verificationStatus: opts.verificationStatus || 'verified',
    verifiedAt: opts.verifiedAt || new Date(),
    availability: opts.availability || 'available',
    reliabilityScore: opts.reliabilityScore || 85,
    totalResponses: opts.totalResponses || 0,
    successfulResponses: opts.successfulResponses || 0,
  });
  return { cookie, userId, profileId: profile._id };
};



/** Creates an incident in RESPONDER_ASSIGNED state with a given responder as primary. */
const createAssignedIncident = async (victimId, responderUserId, overrideStatus = 'RESPONDER_ASSIGNED') => {
  return EmergencyIncident.create({
    userId: victimId,
    status: overrideStatus,
    category: 'Medical',
    locationAvailable: true,
    location: { type: 'Point', coordinates: [77.5946, 12.9716] },
    primaryResponderId: responderUserId,
  });
};

// ─── Setup / Teardown ────────────────────────────────────────────────────────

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

  const victim = await registerUser('Victim User', 'victim@example.com');
  victimCookie = victim.cookie;
  victimUserId = victim.userId;
});

// ─── Test Suite ──────────────────────────────────────────────────────────────

describe('GuardianGrid Phase 7 — Lifecycle Transitions (EN_ROUTE → REACHED → RESOLVED)', () => {

  // ─────────────────────────────────────────────
  // HAPPY PATH: EN_ROUTE
  // ─────────────────────────────────────────────
  describe('POST /:id/en-route — Happy Path', () => {
    it('should transition RESPONDER_ASSIGNED → EN_ROUTE and return 200', async () => {
      const responder = await createResponder('R1', 'r1@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/en-route`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incident.status).toBe('EN_ROUTE');
      expect(res.body.message).toMatch(/en_route/i);
    });

    it('should persist EN_ROUTE status in the database', async () => {
      const responder = await createResponder('R2', 'r2@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId);

      await request(app)
        .post(`/api/incidents/${incident._id}/en-route`)
        .set('Cookie', responder.cookie);

      const dbIncident = await EmergencyIncident.findById(incident._id);
      expect(dbIncident.status).toBe('EN_ROUTE');
    });

    it('should create a responder_en_route IncidentEvent', async () => {
      const responder = await createResponder('R3', 'r3@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId);

      await request(app)
        .post(`/api/incidents/${incident._id}/en-route`)
        .set('Cookie', responder.cookie);

      const events = await IncidentEvent.find({
        incidentId: incident._id,
        eventType: 'responder_en_route',
      });
      expect(events).toHaveLength(1);
      expect(events[0].actorId.toString()).toBe(responder.userId);
    });

    it('should update responder availability to "responding" on EN_ROUTE', async () => {
      const responder = await createResponder('R4', 'r4@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId);

      await request(app)
        .post(`/api/incidents/${incident._id}/en-route`)
        .set('Cookie', responder.cookie);

      const profile = await ResponderProfile.findOne({ userId: responder.userId });
      expect(profile.availability).toBe('responding');
    });
  });

  // ─────────────────────────────────────────────
  // HAPPY PATH: RESPONDER_REACHED
  // ─────────────────────────────────────────────
  describe('POST /:id/reached — Happy Path', () => {
    it('should transition EN_ROUTE → RESPONDER_REACHED and return 200', async () => {
      const responder = await createResponder('R5', 'r5@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'EN_ROUTE');

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/reached`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incident.status).toBe('RESPONDER_REACHED');
    });

    it('should create a responder_reached IncidentEvent', async () => {
      const responder = await createResponder('R6', 'r6@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'EN_ROUTE');

      await request(app)
        .post(`/api/incidents/${incident._id}/reached`)
        .set('Cookie', responder.cookie);

      const events = await IncidentEvent.find({
        incidentId: incident._id,
        eventType: 'responder_reached',
      });
      expect(events).toHaveLength(1);
    });
  });

  // ─────────────────────────────────────────────
  // HAPPY PATH: RESOLVED
  // ─────────────────────────────────────────────
  describe('POST /:id/resolve — Happy Path', () => {
    it('should transition RESPONDER_REACHED → RESOLVED and return 200', async () => {
      const responder = await createResponder('R7', 'r7@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_REACHED');

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/resolve`)
        .set('Cookie', responder.cookie)
        .send({ resolutionNote: 'Victim was assisted and is safe.' });

      expect(res.status).toBe(200);
      expect(res.body.incident.status).toBe('RESOLVED');
      expect(res.body.incident.resolvedAt).toBeDefined();
      expect(res.body.incident.resolutionNote).toBe('Victim was assisted and is safe.');
    });

    it('should create an incident_resolved IncidentEvent', async () => {
      const responder = await createResponder('R8', 'r8@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_REACHED');

      await request(app)
        .post(`/api/incidents/${incident._id}/resolve`)
        .set('Cookie', responder.cookie);

      const events = await IncidentEvent.find({
        incidentId: incident._id,
        eventType: 'incident_resolved',
      });
      expect(events).toHaveLength(1);
    });

    it('should increment responder totalResponses and successfulResponses on resolve', async () => {
      const responder = await createResponder('R9', 'r9@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_REACHED');

      await request(app)
        .post(`/api/incidents/${incident._id}/resolve`)
        .set('Cookie', responder.cookie);

      const profile = await ResponderProfile.findOne({ userId: responder.userId });
      expect(profile.totalResponses).toBe(1);
      expect(profile.successfulResponses).toBe(1);
    });

    it('should auto-set responder availability back to "available" after resolve', async () => {
      const responder = await createResponder('R10', 'r10@ex.com', { availability: 'responding' });
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_REACHED');

      await request(app)
        .post(`/api/incidents/${incident._id}/resolve`)
        .set('Cookie', responder.cookie);

      const profile = await ResponderProfile.findOne({ userId: responder.userId });
      expect(profile.availability).toBe('available');
    });
  });

  // ─────────────────────────────────────────────
  // FULL LIFECYCLE END-TO-END
  // ─────────────────────────────────────────────
  describe('Full Lifecycle: accept → en-route → reached → resolve', () => {
    it('should walk through all 4 lifecycle stages sequentially', async () => {
      const responder = await createResponder('Lifecycle R', 'lifecycle@ex.com');
      const incident = await EmergencyIncident.create({
        userId: victimUserId,
        status: 'RESPONDER_SEARCHING',
        category: 'Medical',
        locationAvailable: false,
      });

      // Stage 1: Accept
      const acceptRes = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);
      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body.incident.status).toBe('RESPONDER_ASSIGNED');

      // Stage 2: En Route
      const enRouteRes = await request(app)
        .post(`/api/incidents/${incident._id}/en-route`)
        .set('Cookie', responder.cookie);
      expect(enRouteRes.status).toBe(200);
      expect(enRouteRes.body.incident.status).toBe('EN_ROUTE');

      // Stage 3: Reached
      const reachedRes = await request(app)
        .post(`/api/incidents/${incident._id}/reached`)
        .set('Cookie', responder.cookie);
      expect(reachedRes.status).toBe(200);
      expect(reachedRes.body.incident.status).toBe('RESPONDER_REACHED');

      // Stage 4: Resolve
      const resolveRes = await request(app)
        .post(`/api/incidents/${incident._id}/resolve`)
        .set('Cookie', responder.cookie)
        .send({ resolutionNote: 'Scene secured, no further danger.' });
      expect(resolveRes.status).toBe(200);
      expect(resolveRes.body.incident.status).toBe('RESOLVED');
      expect(resolveRes.body.incident.resolvedAt).toBeDefined();

      // Timeline should have: accept, en_route, reached, resolved
      const events = await IncidentEvent.find({ incidentId: incident._id }).sort({ timestamp: 1 });
      const eventTypes = events.map(e => e.eventType);
      expect(eventTypes).toContain('responder_accepted');
      expect(eventTypes).toContain('responder_en_route');
      expect(eventTypes).toContain('responder_reached');
      expect(eventTypes).toContain('incident_resolved');
    });
  });

  // ─────────────────────────────────────────────
  // AUTHORIZATION GUARDS
  // ─────────────────────────────────────────────
  describe('Authorization Guards', () => {
    it('should reject unauthenticated en-route request with 401', async () => {
      const responder = await createResponder('Auth R', 'auth@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/en-route`);
      expect(res.status).toBe(401);
    });

    it('should reject non-primary-responder attempting en-route with 403', async () => {
      const r1 = await createResponder('Primary R', 'primary@ex.com');
      const r2 = await createResponder('Intruder R', 'intruder@ex.com');
      const incident = await createAssignedIncident(victimUserId, r1.userId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/en-route`)
        .set('Cookie', r2.cookie);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('NOT_PRIMARY_RESPONDER');
    });

    it('should reject victim attempting to resolve their own incident with 403', async () => {
      const responder = await createResponder('R Victim', 'rvictim@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_REACHED');

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/resolve`)
        .set('Cookie', victimCookie);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('NOT_PRIMARY_RESPONDER');
    });
  });

  // ─────────────────────────────────────────────
  // INVALID STATE TRANSITIONS
  // ─────────────────────────────────────────────
  describe('Invalid Transition Guards', () => {
    it('should reject en-route on a non-RESPONDER_ASSIGNED incident (e.g. SOS_TRIGGERED)', async () => {
      const responder = await createResponder('R Inv1', 'inv1@ex.com');
      const incident = await EmergencyIncident.create({
        userId: victimUserId,
        status: 'SOS_TRIGGERED',
        category: 'Fire',
        locationAvailable: false,
        primaryResponderId: responder.userId,
      });

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/en-route`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVALID_TRANSITION');
    });

    it('should reject reached if not in EN_ROUTE state', async () => {
      const responder = await createResponder('R Inv2', 'inv2@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_ASSIGNED');

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/reached`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVALID_TRANSITION');
    });

    it('should reject resolve if not in RESPONDER_REACHED state', async () => {
      const responder = await createResponder('R Inv3', 'inv3@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'EN_ROUTE');

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/resolve`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVALID_TRANSITION');
    });

    it('should return 404 for lifecycle action on nonexistent incident', async () => {
      const responder = await createResponder('R 404', 'r404p7@ex.com');
      const fakeId = new mongoose.Types.ObjectId();

      const res = await request(app)
        .post(`/api/incidents/${fakeId}/en-route`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('INCIDENT_NOT_FOUND');
    });

    it('should handle idempotent repeat (already in target state) with 200 + error code', async () => {
      const responder = await createResponder('R Idempotent', 'idm@ex.com');
      const incident = await createAssignedIncident(victimUserId, responder.userId, 'EN_ROUTE');

      // EN_ROUTE is already the target of en-route from RESPONDER_ASSIGNED
      // So try to en-route from EN_ROUTE state (should detect "already in state")
      const res = await request(app)
        .post(`/api/incidents/${incident._id}/reached`)
        .set('Cookie', responder.cookie);

      // First reached is valid
      expect(res.status).toBe(200);

      // Repeat — now it's RESPONDER_REACHED, try reached again
      const res2 = await request(app)
        .post(`/api/incidents/${incident._id}/reached`)
        .set('Cookie', responder.cookie);

      expect(res2.status).toBe(200);
      expect(res2.body.error.code).toBe('ALREADY_IN_STATE');
    });
  });

  // ─────────────────────────────────────────────
  // RESPONDER ASSIGNMENT FEED
  // ─────────────────────────────────────────────
  describe('GET /incidents/my-assignments — Responder Feed', () => {
    it('should return active assigned incidents for the responder', async () => {
      const responder = await createResponder('Feed R', 'feed@ex.com');

      await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_ASSIGNED');
      await createAssignedIncident(victimUserId, responder.userId, 'EN_ROUTE');

      const res = await request(app)
        .get('/api/incidents/my-assignments')
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incidents).toHaveLength(2);
      expect(res.body.incidents.every(i => i.primaryResponderId === responder.userId)).toBe(true);
    });

    it('should NOT include RESOLVED incidents by default', async () => {
      const responder = await createResponder('Feed R2', 'feed2@ex.com');

      await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_ASSIGNED');
      await EmergencyIncident.create({
        userId: victimUserId,
        status: 'RESOLVED',
        category: 'Medical',
        locationAvailable: false,
        primaryResponderId: responder.userId,
        resolvedAt: new Date(),
      });

      const res = await request(app)
        .get('/api/incidents/my-assignments')
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incidents).toHaveLength(1);
      expect(res.body.incidents[0].status).toBe('RESPONDER_ASSIGNED');
    });

    it('should include RESOLVED incidents when includeResolved=true', async () => {
      const responder = await createResponder('Feed R3', 'feed3@ex.com');

      await createAssignedIncident(victimUserId, responder.userId, 'RESPONDER_ASSIGNED');
      await EmergencyIncident.create({
        userId: victimUserId,
        status: 'RESOLVED',
        category: 'Medical',
        locationAvailable: false,
        primaryResponderId: responder.userId,
        resolvedAt: new Date(),
      });

      const res = await request(app)
        .get('/api/incidents/my-assignments?includeResolved=true')
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incidents).toHaveLength(2);
    });

    it('should return 401 for unauthenticated feed request', async () => {
      const res = await request(app).get('/api/incidents/my-assignments');
      expect(res.status).toBe(401);
    });

    it('should return empty array for responder with no assignments', async () => {
      const responder = await createResponder('Feed Empty', 'empty@ex.com');

      const res = await request(app)
        .get('/api/incidents/my-assignments')
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incidents).toHaveLength(0);
    });
  });

  // ─────────────────────────────────────────────
  // REGRESSION: Phase 6 still works
  // ─────────────────────────────────────────────
  describe('Regression: Phase 6 acceptance still works', () => {
    it('should still accept a RESPONDER_SEARCHING incident correctly', async () => {
      const responder = await createResponder('Reg R', 'reg@ex.com');
      const incident = await EmergencyIncident.create({
        userId: victimUserId,
        status: 'RESPONDER_SEARCHING',
        category: 'Accident',
        locationAvailable: false,
      });

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incident.status).toBe('RESPONDER_ASSIGNED');
    });
  });
});
