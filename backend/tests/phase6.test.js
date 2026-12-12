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

// Helper: Register a user and return { cookie, userId }
const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return {
    cookie: res.headers['set-cookie'],
    userId: res.body.user._id,
  };
};

// Helper: Create a verified, available responder with a cookie (via login)
const createResponder = async (name, email, opts = {}) => {
  const { cookie, userId } = await registerUser(name, email);
  const profile = await ResponderProfile.create({
    userId,
    verificationStatus: opts.verificationStatus || 'verified',
    verifiedAt: opts.verifiedAt || new Date(),
    availability: opts.availability || 'available',
    lastKnownLocation: opts.location || undefined,
    lastLocationAt: opts.lastLocationAt || new Date(),
    reliabilityScore: opts.reliabilityScore || 85,
  });
  return { cookie, userId, profileId: profile._id };
};

// Helper: Create an incident in RESPONDER_SEARCHING state
const createSearchingIncident = async (userId) => {
  return EmergencyIncident.create({
    userId,
    status: 'RESPONDER_SEARCHING',
    category: 'Medical',
    locationAvailable: true,
    location: { type: 'Point', coordinates: [77.5946, 12.9716] },
  });
};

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

describe('GuardianGrid Phase 6 — "I\'m Responding" + Concurrency Handling', () => {
  // ───────────────────────────────────────────────
  // HAPPY PATH
  // ───────────────────────────────────────────────
  describe('Successful Acceptance', () => {
    it('should allow an eligible responder to accept an unassigned incident', async () => {
      const responder = await createResponder('Responder A', 'ra@ex.com');
      const incident = await createSearchingIncident(victimUserId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.message).toMatch(/primary responder/i);
      expect(res.body.incident.primaryResponderId).toBe(responder.userId);
      expect(res.body.incident.status).toBe('RESPONDER_ASSIGNED');
    });

    it('should set primaryResponderId correctly on the database document', async () => {
      const responder = await createResponder('Responder B', 'rb@ex.com');
      const incident = await createSearchingIncident(victimUserId);

      await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      const dbIncident = await EmergencyIncident.findById(incident._id);
      expect(dbIncident.primaryResponderId.toString()).toBe(responder.userId);
      expect(dbIncident.status).toBe('RESPONDER_ASSIGNED');
    });

    it('should create a responder_accepted IncidentEvent on success', async () => {
      const responder = await createResponder('Responder C', 'rc@ex.com');
      const incident = await createSearchingIncident(victimUserId);

      await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      const events = await IncidentEvent.find({
        incidentId: incident._id,
        eventType: 'responder_accepted',
      });

      expect(events).toHaveLength(1);
      expect(events[0].actorId.toString()).toBe(responder.userId);
      expect(events[0].actorType).toBe('responder');
      expect(events[0].metadata.newStatus).toBe('RESPONDER_ASSIGNED');
    });

    it('should accept from ESCALATED state as well (PRD §13.2)', async () => {
      const responder = await createResponder('Responder D', 'rd@ex.com');
      const incident = await EmergencyIncident.create({
        userId: victimUserId,
        status: 'ESCALATED',
        category: 'Fire',
        locationAvailable: false,
      });

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(200);
      expect(res.body.incident.status).toBe('RESPONDER_ASSIGNED');
    });
  });

  // ───────────────────────────────────────────────
  // AUTHORIZATION & ELIGIBILITY CHECKS
  // ───────────────────────────────────────────────
  describe('Authorization & Eligibility', () => {
    it('should reject unauthenticated request with 401', async () => {
      const incident = await createSearchingIncident(victimUserId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`);

      expect(res.status).toBe(401);
    });

    it('should reject a normal user (non-responder) with 403', async () => {
      const incident = await createSearchingIncident(victimUserId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', victimCookie);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('NOT_A_RESPONDER');
    });

    it('should reject an unverified (pending) responder with 403', async () => {
      const responder = await createResponder('Pending R', 'pending@ex.com', {
        verificationStatus: 'pending',
      });
      const incident = await createSearchingIncident(victimUserId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('RESPONDER_NOT_VERIFIED');
    });

    it('should reject a verified but unavailable responder with 400', async () => {
      const responder = await createResponder('Offline R', 'offline@ex.com', {
        availability: 'offline',
      });
      const incident = await createSearchingIncident(victimUserId);

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('RESPONDER_UNAVAILABLE');
    });
  });

  // ───────────────────────────────────────────────
  // EDGE CASES
  // ───────────────────────────────────────────────
  describe('Edge Cases', () => {
    it('should return 404 for a nonexistent incident', async () => {
      const responder = await createResponder('R0', 'r404@ex.com');
      const fakeId = new mongoose.Types.ObjectId();

      const res = await request(app)
        .post(`/api/incidents/${fakeId}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('INCIDENT_NOT_FOUND');
    });

    it('should return 409 for an already-assigned incident', async () => {
      const r1 = await createResponder('R1', 'r1edge@ex.com');
      const r2 = await createResponder('R2', 'r2edge@ex.com');
      const incident = await createSearchingIncident(victimUserId);

      // R1 accepts first
      await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', r1.cookie);

      // R2 tries to accept the same incident
      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', r2.cookie);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ALREADY_ASSIGNED');
    });

    it('should handle repeated acceptance by the same responder gracefully', async () => {
      const responder = await createResponder('R Repeat', 'rrepeat@ex.com');
      const incident = await createSearchingIncident(victimUserId);

      // First acceptance
      const res1 = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);
      expect(res1.status).toBe(200);

      // Same responder tries again
      const res2 = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res2.status).toBe(200); // Not an error — idempotent
      expect(res2.body.error.code).toBe('ALREADY_ACCEPTED_BY_YOU');
    });

    it('should reject acceptance on a RESOLVED incident', async () => {
      const responder = await createResponder('R Resolved', 'rresolved@ex.com');
      const incident = await EmergencyIncident.create({
        userId: victimUserId,
        status: 'RESOLVED',
        category: 'Accident',
        locationAvailable: false,
        resolvedAt: new Date(),
      });

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INCIDENT_NOT_ACCEPTING');
    });

    it('should reject acceptance on a CANCELLED incident', async () => {
      const responder = await createResponder('R Cancelled', 'rcancelled@ex.com');
      const incident = await EmergencyIncident.create({
        userId: victimUserId,
        status: 'CANCELLED',
        category: 'Other',
        locationAvailable: false,
        cancelledAt: new Date(),
      });

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INCIDENT_NOT_ACCEPTING');
    });

    it('should reject acceptance on a SOS_TRIGGERED incident (not yet searching)', async () => {
      const responder = await createResponder('R Early', 'rearly@ex.com');
      const incident = await EmergencyIncident.create({
        userId: victimUserId,
        status: 'SOS_TRIGGERED',
        category: 'Medical',
        locationAvailable: false,
      });

      const res = await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', responder.cookie);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INCIDENT_NOT_ACCEPTING');
    });

    it('should never create duplicate IncidentEvents on failed acceptance', async () => {
      const r1 = await createResponder('R1 Dup', 'r1dup@ex.com');
      const r2 = await createResponder('R2 Dup', 'r2dup@ex.com');
      const incident = await createSearchingIncident(victimUserId);

      await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', r1.cookie);

      await request(app)
        .post(`/api/incidents/${incident._id}/accept`)
        .set('Cookie', r2.cookie);

      const events = await IncidentEvent.find({
        incidentId: incident._id,
        eventType: 'responder_accepted',
      });

      // Only one accepted event should exist (from R1)
      expect(events).toHaveLength(1);
      expect(events[0].actorId.toString()).toBe(r1.userId);
    });
  });

  // ───────────────────────────────────────────────
  // TC-05: CONCURRENT ACCEPTANCE / RACE CONDITION
  // ───────────────────────────────────────────────
  describe('TC-05: Concurrent Acceptance (Race Condition)', () => {
    it('AC-CONC-01: Exactly one responder wins under simultaneous acceptance — atomic DB guarantee', async () => {
      const r1 = await createResponder('Race R1', 'race1@ex.com');
      const r2 = await createResponder('Race R2', 'race2@ex.com');
      const incident = await createSearchingIncident(victimUserId);

      // Fire both acceptance requests SIMULTANEOUSLY using Promise.all
      // This tests the real MongoDB atomic findOneAndUpdate behavior
      const [res1, res2] = await Promise.all([
        request(app)
          .post(`/api/incidents/${incident._id}/accept`)
          .set('Cookie', r1.cookie),
        request(app)
          .post(`/api/incidents/${incident._id}/accept`)
          .set('Cookie', r2.cookie),
      ]);

      // Exactly ONE should succeed (200 with message), ONE should conflict (409)
      const statuses = [res1.status, res2.status].sort();
      expect(statuses).toEqual([200, 409]);

      // Determine the winner and loser
      const winner = res1.status === 200 ? res1 : res2;
      const loser = res1.status === 200 ? res2 : res1;

      // Winner gets the success response
      expect(winner.body.incident.status).toBe('RESPONDER_ASSIGNED');
      expect(winner.body.incident.primaryResponderId).toBeDefined();

      // Loser gets a clean conflict response
      expect(loser.body.error.code).toBe('ACCEPTANCE_CONFLICT');

      // Verify database state: exactly one primaryResponderId
      const dbIncident = await EmergencyIncident.findById(incident._id);
      expect(dbIncident.primaryResponderId).toBeDefined();
      expect(dbIncident.primaryResponderId).not.toBeNull();
      expect(dbIncident.status).toBe('RESPONDER_ASSIGNED');

      // Verify exactly one accepted event
      const events = await IncidentEvent.find({
        incidentId: incident._id,
        eventType: 'responder_accepted',
      });
      expect(events).toHaveLength(1);
    });

    it('should never result in two primary responders even with 5 concurrent attempts', async () => {
      const responders = [];
      for (let i = 0; i < 5; i++) {
        const r = await createResponder(`Racer ${i}`, `racer${i}@ex.com`);
        responders.push(r);
      }
      const incident = await createSearchingIncident(victimUserId);

      // Fire all 5 simultaneously
      const results = await Promise.all(
        responders.map((r) =>
          request(app)
            .post(`/api/incidents/${incident._id}/accept`)
            .set('Cookie', r.cookie)
        )
      );

      // Exactly one 200, the rest 409
      const successCount = results.filter((r) => r.status === 200).length;
      const conflictCount = results.filter((r) => r.status === 409).length;

      expect(successCount).toBe(1);
      expect(conflictCount).toBe(4);

      // Database integrity check
      const dbIncident = await EmergencyIncident.findById(incident._id);
      expect(dbIncident.status).toBe('RESPONDER_ASSIGNED');
      expect(dbIncident.primaryResponderId).not.toBeNull();

      // Only one IncidentEvent of type responder_accepted
      const events = await IncidentEvent.find({
        incidentId: incident._id,
        eventType: 'responder_accepted',
      });
      expect(events).toHaveLength(1);
    });
  });

  // ───────────────────────────────────────────────
  // REGRESSION: Existing Phase 1-5 endpoints still work
  // ───────────────────────────────────────────────
  describe('Regression: Phase 1-5 endpoints', () => {
    it('should still create SOS incidents normally', async () => {
      const res = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', victimCookie)
        .send({ category: 'Medical' });

      expect(res.status).toBe(201);
      expect(res.body.incident.status).toBe('SOS_TRIGGERED');
    });

    it('should still fetch incident by ID for owner', async () => {
      const sosRes = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', victimCookie)
        .send({ category: 'Fire' });

      const res = await request(app)
        .get(`/api/incidents/${sosRes.body.incident._id}`)
        .set('Cookie', victimCookie);

      expect(res.status).toBe(200);
    });
  });
});
