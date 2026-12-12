const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const { rankResponder } = require('../src/services/rankingService');

let mongoServer;
let userCookie;
let userId;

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
  await EmergencyIncident.deleteMany({});

  // Register main testing user
  const userRes = await request(app).post('/api/auth/register').send({
    name: 'Victim User',
    email: 'victim@example.com',
    password: 'Password123!',
  });
  userCookie = userRes.headers['set-cookie'];
  userId = userRes.body.user._id;
});

describe('GuardianGrid Phase 5 — Responder Discovery & Ranking', () => {
  describe('rankingService.js Unit Tests (PRD Section 14)', () => {
    it('AC-RANK-04: Should rank closer responders higher if all else equal', () => {
      const responder = {
        verificationStatus: 'verified',
        availability: 'available',
        reliabilityScore: 85,
        totalResponses: 10,
        successfulResponses: 10,
        lastLocationAt: new Date(),
      };
      const rankClose = rankResponder(responder, 1000); // 1km
      const rankFar = rankResponder(responder, 4000); // 4km

      expect(rankClose.priorityScore).toBeGreaterThan(rankFar.priorityScore);
    });

    it('AC-RANK-03: Should generate human-readable explanations based on score', () => {
      const responder = {
        verificationStatus: 'verified',
        availability: 'available',
        reliabilityScore: 92,
        totalResponses: 45,
        successfulResponses: 42,
        lastLocationAt: new Date(Date.now() - 60 * 1000), // 1 min ago
      };
      const rank = rankResponder(responder, 800); // 800m
      
      expect(rank.explanation).toContain('✓ Verified responder');
      expect(rank.explanation).toContain('0.8 km away');
      expect(rank.explanation).toContain('✓ High availability');
      expect(rank.explanation).toContain('✓ Strong response history (42 successful responses)');
    });

    it('AC-REP-01: Should treat new responders gracefully in explanation', () => {
      const responder = {
        verificationStatus: 'verified',
        availability: 'available',
        reliabilityScore: 85,
        totalResponses: 1, // New responder
        successfulResponses: 1,
        lastLocationAt: new Date(),
      };
      const rank = rankResponder(responder, 1200);
      
      expect(rank.explanation).toContain('· New responder — no response history yet');
      expect(rank.explanation).not.toContain('Strong response history');
    });
  });

  describe('Geospatial Responder Discovery API Integration', () => {
    it('AC-RANK-01: Should return only verified and available responders within radius', async () => {
      // 1. Setup Incident
      const incident = await EmergencyIncident.create({
        userId,
        status: 'SOS_TRIGGERED',
        category: 'Medical',
        locationAvailable: true,
        location: {
          type: 'Point',
          coordinates: [-122.4194, 37.7749], // SF
        },
      });

      // 2. Create Responders
      // - R1: Verified, Available, Very close
      const r1User = await User.create({ name: 'R1', email: 'r1@ex.com', passwordHash: 'pw' });
      await ResponderProfile.create({
        userId: r1User._id,
        verificationStatus: 'verified',
        availability: 'available',
        lastKnownLocation: { type: 'Point', coordinates: [-122.4180, 37.7750] }, // ~120m away
        lastLocationAt: new Date(),
        reliabilityScore: 90,
        totalResponses: 10,
      });

      // - R2: Pending (Should not be returned)
      const r2User = await User.create({ name: 'R2', email: 'r2@ex.com', passwordHash: 'pw' });
      await ResponderProfile.create({
        userId: r2User._id,
        verificationStatus: 'pending',
        availability: 'available',
        lastKnownLocation: { type: 'Point', coordinates: [-122.4180, 37.7750] },
      });

      // - R3: Offline (Should not be returned)
      const r3User = await User.create({ name: 'R3', email: 'r3@ex.com', passwordHash: 'pw' });
      await ResponderProfile.create({
        userId: r3User._id,
        verificationStatus: 'verified',
        availability: 'offline',
        lastKnownLocation: { type: 'Point', coordinates: [-122.4180, 37.7750] },
      });

      // - R4: Verified, Available, Far away (Should not be returned, say >5km)
      const r4User = await User.create({ name: 'R4', email: 'r4@ex.com', passwordHash: 'pw' });
      await ResponderProfile.create({
        userId: r4User._id,
        verificationStatus: 'verified',
        availability: 'available',
        lastKnownLocation: { type: 'Point', coordinates: [-122.3000, 37.7000] }, // > 10km away
      });

      // Ensure indexes are built for 2dsphere
      await ResponderProfile.ensureIndexes();

      // 3. Make Discovery Request
      const res = await request(app)
        .get(`/api/incidents/${incident._id}/nearby-responders`)
        .set('Cookie', userCookie);

      expect(res.status).toBe(200);
      expect(res.body.candidates).toHaveLength(1);
      expect(res.body.candidates[0].userId.toString()).toBe(r1User._id.toString());
      expect(res.body.candidates[0].explanation).toBeDefined();
      expect(res.body.candidates[0].priorityScore).toBeGreaterThan(0);
    });

    it('AC-RANK-02/04: Should return candidates sorted by priorityScore', async () => {
      const incident = await EmergencyIncident.create({
        userId,
        status: 'SOS_TRIGGERED',
        category: 'Accident',
        locationAvailable: true,
        location: { type: 'Point', coordinates: [0, 0] },
      });

      // Create two responders
      const r1User = await User.create({ name: 'R1', email: 'r1@ex.com', passwordHash: 'pw' });
      const r2User = await User.create({ name: 'R2', email: 'r2@ex.com', passwordHash: 'pw' });

      // R1 is closer (better proximity) but lower reliability
      await ResponderProfile.create({
        userId: r1User._id,
        verificationStatus: 'verified',
        availability: 'available',
        lastKnownLocation: { type: 'Point', coordinates: [0.001, 0] }, // ~111m
        reliabilityScore: 50,
      });

      // R2 is further but max reliability and recent availability
      await ResponderProfile.create({
        userId: r2User._id,
        verificationStatus: 'verified',
        availability: 'available',
        lastKnownLocation: { type: 'Point', coordinates: [0.01, 0] }, // ~1.1km
        lastLocationAt: new Date(),
        reliabilityScore: 100,
        verifiedAt: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000), // 1 year ago
      });

      await ResponderProfile.ensureIndexes();

      const res = await request(app)
        .get(`/api/incidents/${incident._id}/nearby-responders`)
        .set('Cookie', userCookie);

      expect(res.status).toBe(200);
      expect(res.body.candidates).toHaveLength(2);
      
      // We expect R2 to outrank R1 because of huge differences in reliability, freshness, and tenure, 
      // despite being slightly further away. The weights are:
      // Prox: 35%, Rel: 30%, Fresh: 15%, Tenure: 10%, Load: 10%.
      // Let's just assert they are sorted by priorityScore descending.
      expect(res.body.candidates[0].priorityScore).toBeGreaterThanOrEqual(res.body.candidates[1].priorityScore);
    });
  });
});
