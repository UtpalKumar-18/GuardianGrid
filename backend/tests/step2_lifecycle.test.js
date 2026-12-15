const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const TrustedContact = require('../src/models/TrustedContact');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');
const Notification = require('../src/models/Notification');
const { processEscalations } = require('../src/services/escalationService');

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
  await TrustedContact.deleteMany({});
  await ResponderProfile.deleteMany({});
  await EmergencyIncident.deleteMany({});
  await IncidentEvent.deleteMany({});
  await Notification.deleteMany({});
});

const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return { cookie: res.headers['set-cookie'], userId: res.body.user._id };
};

describe('Step 2 — Full Lifecycle, Notifications, Cancellation & Incoming Alerts', () => {
  it('auto-dispatches SOS through ALERTS_SENT -> RESPONDER_SEARCHING and logs ranked responders', async () => {
    const victim = await registerUser('Victim', 'v_s2@ex.com');
    const responder = await registerUser('Responder', 'r_s2@ex.com');

    await TrustedContact.create([
      { userId: victim.userId, name: 'Contact B', relationship: 'Friend', email: 'cb@ex.com', priorityOrder: 2 },
      { userId: victim.userId, name: 'Contact A', relationship: 'Parent', phone: '+111222', priorityOrder: 1 },
    ]);

    await ResponderProfile.create({
      userId: responder.userId,
      verificationStatus: 'verified',
      verifiedAt: new Date(),
      availability: 'available',
      lastKnownLocation: { type: 'Point', coordinates: [77.595, 12.972] },
      lastLocationAt: new Date(),
      reliabilityScore: 90,
    });
    await ResponderProfile.ensureIndexes();

    const sosRes = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookie)
      .send({
        category: 'Medical',
        description: 'Need help',
        location: { latitude: 12.9716, longitude: 77.5946 },
        autoDispatch: true,
      });

    expect(sosRes.status).toBe(201);
    expect(sosRes.body.incident.status).toBe('ALERTS_SENT');
    expect(sosRes.body.incident.escalationTier).toBe(1);
    expect(sosRes.body.incident.respondersNotified).toHaveLength(0);

    const events = await IncidentEvent.find({ incidentId: sosRes.body.incident._id }).sort({ timestamp: 1 });
    const types = events.map((e) => e.eventType);
    expect(types).toEqual(
      expect.arrayContaining(['sos_triggered', 'alerts_sent'])
    );

    const contactNotifs = await Notification.find({
      incidentId: sosRes.body.incident._id,
      recipientType: 'trustedContact',
    });
    expect(contactNotifs).toHaveLength(2);
    const emailedContact = contactNotifs.find((n) => n.metadata?.contactName === 'Contact B');
    expect(emailedContact?.metadata?.emailResult?.sent).toBe(true);

    const responderNotifs = await Notification.find({
      incidentId: sosRes.body.incident._id,
      recipientType: 'responder',
    });
    expect(responderNotifs).toHaveLength(0);

    // During Tier 1 wait window, strangers (responders) do NOT see the incident
    const tier1AlertsRes = await request(app)
      .get('/api/incidents/incoming-alerts')
      .set('Cookie', responder.cookie);
    expect(tier1AlertsRes.status).toBe(200);
    expect(tier1AlertsRes.body.alerts).toHaveLength(0);

    // After Tier 1 wait window (3 min), escalates to Tier 2 & notifies verified, well-rated responders
    await processEscalations({ now: new Date(Date.now() + 185 * 1000) });

    const tier2AlertsRes = await request(app)
      .get('/api/incidents/incoming-alerts')
      .set('Cookie', responder.cookie);
    expect(tier2AlertsRes.status).toBe(200);
    expect(tier2AlertsRes.body.alerts).toHaveLength(1);
    expect(tier2AlertsRes.body.alerts[0]._id).toBe(sosRes.body.incident._id);
    expect(tier2AlertsRes.body.alerts[0].escalationTier).toBe(2);
    expect(tier2AlertsRes.body.alerts[0].explanation).toContain('Verified responder');
  });

  it('skips trusted contacts cleanly when user has none configured', async () => {
    const victim = await registerUser('NoContacts', 'nc@ex.com');
    const sosRes = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookie)
      .send({ category: 'Other', autoDispatch: true });

    expect(sosRes.status).toBe(201);
    expect(sosRes.body.incident.status).toBe('RESPONDER_SEARCHING');

    const alertsEvent = await IncidentEvent.findOne({
      incidentId: sosRes.body.incident._id,
      eventType: 'alerts_sent',
    });
    expect(alertsEvent.metadata.skipped).toBe(true);
    expect(alertsEvent.metadata.contactCount).toBe(0);
  });

  it('AC-SOS-04 & TC-07: allows silent cancel in SOS_TRIGGERED, requires reason after alerts sent', async () => {
    const victim = await registerUser('Cancel User', 'cancel@ex.com');

    // 1. Before alerts sent: reason optional
    const sos1 = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookie)
      .send({ category: 'Fire' });
    expect(sos1.body.incident.status).toBe('SOS_TRIGGERED');

    const c1 = await request(app)
      .post(`/api/incidents/${sos1.body.incident._id}/cancel`)
      .set('Cookie', victim.cookie)
      .send({});
    expect(c1.status).toBe(200);
    expect(c1.body.incident.status).toBe('CANCELLED');

    // 2. After alerts sent: reason mandatory
    const sos2 = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookie)
      .send({ category: 'Harassment', autoDispatch: true });
    expect(sos2.body.incident.status).toBe('RESPONDER_SEARCHING');

    const c2Fail = await request(app)
      .post(`/api/incidents/${sos2.body.incident._id}/cancel`)
      .set('Cookie', victim.cookie)
      .send({});
    expect(c2Fail.status).toBe(400);
    expect(c2Fail.body.error.code).toBe('CANCELLATION_REASON_REQUIRED');

    const c2Ok = await request(app)
      .post(`/api/incidents/${sos2.body.incident._id}/cancel`)
      .set('Cookie', victim.cookie)
      .send({ reason: 'False alarm, reached safe area' });
    expect(c2Ok.status).toBe(200);
    expect(c2Ok.body.incident.status).toBe('CANCELLED');
    expect(c2Ok.body.incident.cancellationReason).toBe('False alarm, reached safe area');

    // Further cancel rejected cleanly
    const c2Again = await request(app)
      .post(`/api/incidents/${sos2.body.incident._id}/cancel`)
      .set('Cookie', victim.cookie)
      .send({ reason: 'duplicate' });
    expect(c2Again.status).toBe(409);
    expect(c2Again.body.error.code).toBe('INCIDENT_ALREADY_CLOSED');
  });

  it('allows responder abandon (RESPONDER_ASSIGNED -> RESPONDER_SEARCHING) and victim-resolve from EN_ROUTE', async () => {
    const victim = await registerUser('V3', 'v3@ex.com');
    const r1 = await registerUser('R1', 'r1_s2@ex.com');
    const r2 = await registerUser('R2', 'r2_s2@ex.com');

    await ResponderProfile.create({
      userId: r1.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });
    await ResponderProfile.create({
      userId: r2.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookie)
      .send({ category: 'Accident', autoDispatch: true });
    const incId = sos.body.incident._id;

    // R1 accepts via /respond alias
    const acc1 = await request(app)
      .post(`/api/incidents/${incId}/respond`)
      .set('Cookie', r1.cookie);
    expect(acc1.status).toBe(200);

    // R1 abandons
    const ab = await request(app)
      .post(`/api/incidents/${incId}/abandon`)
      .set('Cookie', r1.cookie)
      .send({ reason: 'Vehicle issue' });
    expect(ab.status).toBe(200);
    expect(ab.body.incident.status).toBe('RESPONDER_SEARCHING');
    expect(ab.body.incident.primaryResponderId).toBeNull();

    const r1Profile = await ResponderProfile.findOne({ userId: r1.userId });
    expect(r1Profile.availability).toBe('available');
    expect(r1Profile.cancellationRate).toBe(1);

    // R2 accepts and marks en-route, then victim resolves directly from EN_ROUTE
    await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', r2.cookie);
    await request(app).post(`/api/incidents/${incId}/en-route`).set('Cookie', r2.cookie);

    const vRes = await request(app)
      .post(`/api/incidents/${incId}/victim-resolve`)
      .set('Cookie', victim.cookie)
      .send({ resolutionNote: 'Help arrived and safe' });
    expect(vRes.status).toBe(200);
    expect(vRes.body.incident.status).toBe('RESOLVED');

    const r2Profile = await ResponderProfile.findOne({ userId: r2.userId });
    expect(r2Profile.availability).toBe('available');
    expect(r2Profile.successfulResponses).toBe(1);
  });

  it('dispatches email alerts via nodemailer for trusted contacts with notificationPreference=email', async () => {
    const victim = await registerUser('Email Victim', 'ev_s2@ex.com');
    await TrustedContact.create({
      userId: victim.userId,
      name: 'Email Contact',
      relationship: 'Parent',
      email: 'parent_alert@ex.com',
      notificationPreference: 'email',
      priorityOrder: 1,
    });

    const sosRes = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookie)
      .send({
        category: 'Medical',
        location: { latitude: 12.9716, longitude: 77.5946 },
        autoDispatch: true,
      });

    expect(sosRes.status).toBe(201);
    const notif = await Notification.findOne({
      incidentId: sosRes.body.incident._id,
      recipientType: 'trustedContact',
    });
    expect(notif).not.toBeNull();
    expect(notif.channel).toBe('email');
    expect(notif.status).toBe('sent');
    expect(notif.metadata.emailResult?.sent).toBe(true);
    expect(notif.metadata.emailResult?.messageId).toBeDefined();
  });
});
