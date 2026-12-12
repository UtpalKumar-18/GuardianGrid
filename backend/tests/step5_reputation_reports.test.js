const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');
const Rating = require('../src/models/Rating');
const IncidentReport = require('../src/models/IncidentReport');
const { recalculateResponderReputation } = require('../src/services/reputationService');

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
  await Rating.deleteMany({});
  await IncidentReport.deleteMany({});
});

const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return { cookies: res.headers['set-cookie'], userId: res.body.user._id };
};

describe('Step 5 — Ratings, Incident Reports & Responder Reputation', () => {
  it('enforces rating authorization, resolved-state requirement, duplicate guard, and updates Bayesian reputation', async () => {
    const victim = await registerUser('Victim R', 'vr5@ex.com');
    const intruder = await registerUser('Intruder R', 'ir5@ex.com');
    const responder = await registerUser('Resp R', 'rr5@ex.com');

    await ResponderProfile.create({
      userId: responder.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({ category: 'Medical', autoDispatch: true });
    const incId = sos.body.incident._id;

    await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', responder.cookies);

    // Cannot rate before RESOLVED
    const earlyRate = await request(app)
      .post(`/api/incidents/${incId}/rate`)
      .set('Cookie', victim.cookies)
      .send({ score: 5 });
    expect(earlyRate.status).toBe(409);
    expect(earlyRate.body.error.code).toBe('INCIDENT_NOT_RESOLVED');

    // Progress to RESOLVED
    await request(app).post(`/api/incidents/${incId}/en-route`).set('Cookie', responder.cookies);
    await request(app).post(`/api/incidents/${incId}/reached`).set('Cookie', responder.cookies);
    await request(app)
      .post(`/api/incidents/${incId}/resolve`)
      .set('Cookie', responder.cookies)
      .send({ resolutionNote: 'Done' });

    // Non-owner cannot rate
    const intruderRate = await request(app)
      .post(`/api/incidents/${incId}/rate`)
      .set('Cookie', intruder.cookies)
      .send({ score: 1 });
    expect(intruderRate.status).toBe(403);
    expect(intruderRate.body.error.code).toBe('FORBIDDEN');

    // Responder cannot rate own incident
    const selfRate = await request(app)
      .post(`/api/incidents/${incId}/rate`)
      .set('Cookie', responder.cookies)
      .send({ score: 5 });
    expect(selfRate.status).toBe(403);

    // Owner submits valid 5-star rating
    const validRate = await request(app)
      .post(`/api/incidents/${incId}/rate`)
      .set('Cookie', victim.cookies)
      .send({ score: 5, comment: 'Fast and professional help' });
    expect(validRate.status).toBe(201);
    expect(validRate.body.responderReputation.avgRating).toBe(5);
    expect(validRate.body.responderReputation.reliabilityScore).toBeGreaterThan(85);

    // Duplicate rating rejected
    const dupRate = await request(app)
      .post(`/api/incidents/${incId}/rate`)
      .set('Cookie', victim.cookies)
      .send({ score: 4 });
    expect(dupRate.status).toBe(409);
    expect(dupRate.body.error.code).toBe('ALREADY_RATED');

    // Responder profile has updated avgRating and avgResponseTimeSeconds
    const profile = await ResponderProfile.findOne({ userId: responder.userId });
    expect(profile.avgRating).toBe(5);
    expect(profile.avgResponseTimeSeconds).not.toBeNull();
  });

  it('allows participant safety reports, prevents duplicates/outsiders, protects privacy, and penalizes verified complaints', async () => {
    const victim = await registerUser('Victim Rep', 'vrep5@ex.com');
    const responder = await registerUser('Resp Rep', 'rrep5@ex.com');
    const outsider = await registerUser('Outsider Rep', 'orep5@ex.com');

    await ResponderProfile.create({
      userId: responder.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({ category: 'Harassment', autoDispatch: true });
    const incId = sos.body.incident._id;
    await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', responder.cookies);

    // Outsider blocked
    const outRes = await request(app)
      .post(`/api/incidents/${incId}/report`)
      .set('Cookie', outsider.cookies)
      .send({ reason: 'misconduct', details: 'Fake' });
    expect(outRes.status).toBe(403);

    // Victim reports responder misconduct
    const vRep = await request(app)
      .post(`/api/incidents/${incId}/report`)
      .set('Cookie', victim.cookies)
      .send({ reason: 'misconduct', details: 'Unprofessional conduct' });
    expect(vRep.status).toBe(201);
    expect(vRep.body.report.status).toBe('open');

    // Duplicate report rejected
    const dupRep = await request(app)
      .post(`/api/incidents/${incId}/report`)
      .set('Cookie', victim.cookies)
      .send({ reason: 'no_show' });
    expect(dupRep.status).toBe(409);
    expect(dupRep.body.error.code).toBe('ALREADY_REPORTED');

    // Responder checking /feedback does NOT see victim's private report
    const respFeedback = await request(app)
      .get(`/api/incidents/${incId}/feedback`)
      .set('Cookie', responder.cookies);
    expect(respFeedback.status).toBe(200);
    expect(respFeedback.body.hasReported).toBe(false);
    expect(respFeedback.body.myReport).toBeNull();

    // Responder can submit own report (e.g. false_sos)
    const rRep = await request(app)
      .post(`/api/incidents/${incId}/report`)
      .set('Cookie', responder.cookies)
      .send({ reason: 'false_sos', details: 'Prank call on arrival' });
    expect(rRep.status).toBe(201);

    // Resolving victim's report against responder increments complaintCount and lowers reliabilityScore
    const beforeProfile = await ResponderProfile.findOne({ userId: responder.userId });
    await IncidentReport.findByIdAndUpdate(vRep.body.report._id, { status: 'resolved' });
    const afterProfile = await recalculateResponderReputation(responder.userId);
    expect(afterProfile.complaintCount).toBe(1);
    expect(afterProfile.reliabilityScore).toBeLessThan(beforeProfile.reliabilityScore);
  });
});
