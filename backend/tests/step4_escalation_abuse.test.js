const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: ClientIO } = require('socket.io-client');
const app = require('../src/app');
const { initSocketServer, setIOForTesting } = require('../src/sockets/socketServer');
const { processEscalations } = require('../src/services/escalationService');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');
const Notification = require('../src/models/Notification');
const AuditLog = require('../src/models/AuditLog');

let mongoServer;
let httpServer;
let ioServer;
let serverUrl;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());

  httpServer = http.createServer(app);
  ioServer = initSocketServer(httpServer);
  await new Promise((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address();
  serverUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  setIOForTesting(null);
  if (ioServer) {
    await new Promise((resolve) => ioServer.close(resolve));
  } else if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

beforeEach(async () => {
  await User.deleteMany({});
  await ResponderProfile.deleteMany({});
  await EmergencyIncident.deleteMany({});
  await IncidentEvent.deleteMany({});
  await Notification.deleteMany({});
  await AuditLog.deleteMany({});
});

const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return { cookies: res.headers['set-cookie'], userId: res.body.user._id };
};

const connectSocketWithCookies = (cookies) =>
  new Promise((resolve, reject) => {
    const cookieHeader = Array.isArray(cookies)
      ? cookies.map((c) => c.split(';')[0]).join('; ')
      : '';
    const client = ClientIO(serverUrl, {
      extraHeaders: cookieHeader ? { Cookie: cookieHeader } : {},
      transports: ['websocket'],
      forceNew: true,
    });
    client.on('connect', () => resolve(client));
    client.on('connect_error', (err) => reject(err));
  });

describe('Step 4 — Tiered Escalation Worker & Abuse-Pattern Detection', () => {
  it('progresses Tier 1 -> Tier 2 (5km) -> Tier 3 ESCALATED (10km) -> EXPIRED and closes room', async () => {
    const victim = await registerUser('Esc Victim', 'esc_v@ex.com');
    await request(app)
      .post('/api/contacts')
      .set('Cookie', victim.cookies)
      .send({ name: 'Esc Contact', relationship: 'Friend', phone: '+91-90000-00010', email: 'esc_c@gmail.com', priorityOrder: 1 });
    const respTier2 = await registerUser('Resp 3km', 'esc_r2@ex.com');
    const respTier3 = await registerUser('Resp 8km', 'esc_r3@ex.com');

    // Origin ~ (12.9716, 77.5946)
    // ~3 km north -> lat ~12.9986 (inside 5km Tier 2)
    await ResponderProfile.create({
      userId: respTier2.userId,
      verificationStatus: 'verified',
      availability: 'available',
      lastKnownLocation: { type: 'Point', coordinates: [77.5946, 12.9986] },
      lastLocationAt: new Date(),
    });
    // ~8 km north -> lat ~13.0436 (outside 5km Tier 2, inside 10km Tier 3)
    await ResponderProfile.create({
      userId: respTier3.userId,
      verificationStatus: 'verified',
      availability: 'available',
      lastKnownLocation: { type: 'Point', coordinates: [77.5946, 13.0436] },
      lastLocationAt: new Date(),
    });
    await ResponderProfile.ensureIndexes();

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({
        category: 'Medical',
        location: { latitude: 12.9716, longitude: 77.5946 },
        autoDispatch: true,
      });

    const incId = sos.body.incident._id;
    expect(sos.body.incident.status).toBe('RESPONDER_SEARCHING');
    expect(sos.body.incident.escalationTier).toBe(1);
    expect(sos.body.incident.respondersNotified).toHaveLength(0);

    const victimSocket = await connectSocketWithCookies(victim.cookies);
    try {
      await new Promise((resolve) =>
        victimSocket.emit('incident:join', { incidentId: incId }, resolve)
      );

      // 1. Advance +65s -> Tier 2 (15km) notifies respTier2
      const t2EventPromise = new Promise((resolve) => victimSocket.once('sos:escalated', resolve));
      const t2Now = new Date(Date.now() + 65 * 1000);
      const resT2 = await processEscalations({ now: t2Now });
      expect(resT2.tier2).toBe(1);

      const t2Payload = await t2EventPromise;
      expect(t2Payload.escalationTier).toBe(2);
      expect(t2Payload.newlyNotified).toBe(1);

      let updated = await EmergencyIncident.findById(incId);
      expect(updated.status).toBe('RESPONDER_SEARCHING');
      expect(updated.escalationTier).toBe(2);
      expect(updated.respondersNotified.map((r) => r.responderId.toString())).toContain(respTier2.userId);

      // 2. Advance +125s past Tier 2 -> Tier 3 ESCALATED (30km) notifies respTier3 + admin notification
      const t3EventPromise = new Promise((resolve) => victimSocket.once('sos:escalated', resolve));
      const t3Now = new Date(t2Now.getTime() + 125 * 1000);
      const resT3 = await processEscalations({ now: t3Now });
      expect(resT3.tier3).toBe(1);

      const t3Payload = await t3EventPromise;
      expect(t3Payload.status).toBe('ESCALATED');
      expect(t3Payload.escalationTier).toBe(3);
      expect(t3Payload.newlyNotified).toBe(1);

      updated = await EmergencyIncident.findById(incId);
      expect(updated.status).toBe('ESCALATED');
      expect(updated.respondersNotified.map((r) => r.responderId.toString())).toContain(respTier3.userId);

      const adminNotif = await Notification.findOne({
        incidentId: incId,
        recipientType: 'admin',
        type: 'sos_escalated_authority',
      });
      expect(adminNotif).not.toBeNull();

      // 3. Advance +305s past Tier 3 -> EXPIRED, room closed, location blocked
      const expPromise = new Promise((resolve) => victimSocket.once('sos:expired', resolve));
      const expNow = new Date(t3Now.getTime() + 305 * 1000);
      const resExp = await processEscalations({ now: expNow });
      expect(resExp.expired).toBe(1);

      const expPayload = await expPromise;
      expect(expPayload.status).toBe('EXPIRED');

      updated = await EmergencyIncident.findById(incId);
      expect(updated.status).toBe('EXPIRED');
      expect(updated.expiredAt).not.toBeNull();

      const postExpireLoc = await request(app)
        .post(`/api/incidents/${incId}/location`)
        .set('Cookie', victim.cookies)
        .send({ latitude: 12.97, longitude: 77.59 });
      expect(postExpireLoc.status).toBe(409);
      expect(postExpireLoc.body.error.code).toBe('INCIDENT_ALREADY_CLOSED');
    } finally {
      victimSocket.disconnect();
    }
  });

  it('halts escalation when incident is accepted or cancelled and respects disabled escalation tiers', async () => {
    const victim = await registerUser('Pref Victim', 'pref_v@ex.com');
    const responder = await registerUser('Accept Resp', 'acc_r@ex.com');

    await ResponderProfile.create({
      userId: responder.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    // Incident 1: Accepted stops escalation
    const sos1 = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({ category: 'Fire', autoDispatch: true });
    const inc1Id = sos1.body.incident._id;
    await request(app).post(`/api/incidents/${inc1Id}/accept`).set('Cookie', responder.cookies);

    const future = new Date(Date.now() + 600 * 1000);
    const run1 = await processEscalations({ now: future });
    expect(run1.tier2).toBe(0);
    expect(run1.tier3).toBe(0);
    expect(run1.expired).toBe(0);

    // Incident 2: User disables Tier 2 & 3 -> expires directly after expireDelayMs
    await request(app)
      .put('/api/users/me')
      .set('Cookie', victim.cookies)
      .send({ emergencyPreferences: { escalationTiersEnabled: [1] } });

    const sos2 = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({ category: 'Other', autoDispatch: true });
    const inc2Id = sos2.body.incident._id;

    // At +70s (Tier 2 skipped, not yet expired)
    const run2 = await processEscalations({ now: new Date(Date.now() + 70 * 1000) });
    expect(run2.tier2).toBe(0);
    expect(run2.expired).toBe(0);

    // At +310s -> expires directly from RESPONDER_SEARCHING
    const run3 = await processEscalations({ now: new Date(Date.now() + 310 * 1000) });
    expect(run3.expired).toBe(1);
    const inc2 = await EmergencyIncident.findById(inc2Id);
    expect(inc2.status).toBe('EXPIRED');
  });

  it('flags repeated post-dispatch cancellations as abuse while ignoring grace-window cancellations', async () => {
    const graceUser = await registerUser('Grace User', 'grace_u@ex.com');

    // 3 grace-window cancellations in SOS_TRIGGERED should NOT trigger abuseFlag
    for (let i = 0; i < 3; i++) {
      const sos = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', graceUser.cookies)
        .send({ category: 'Other' });
      expect(sos.status).toBe(201);
      await request(app)
        .post(`/api/incidents/${sos.body.incident._id}/cancel`)
        .set('Cookie', graceUser.cookies)
        .send({});
    }

    const cleanUser = await User.findById(graceUser.userId);
    expect(cleanUser.abuseFlag).toBe(false);

    // 3 post-dispatch cancellations within 24h MUST trigger user.abuse_pattern_detected
    const repeatUser = await registerUser('Repeat Canceller', 'repeat_c@ex.com');
    for (let i = 0; i < 3; i++) {
      const sos = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', repeatUser.cookies)
        .send({ category: 'Medical', autoDispatch: true });
      expect(sos.status).toBe(201);
      expect(sos.body.abuseFlagged).toBe(false);

      const cancelRes = await request(app)
        .post(`/api/incidents/${sos.body.incident._id}/cancel`)
        .set('Cookie', repeatUser.cookies)
        .send({ reason: 'False alarm' });
      expect(cancelRes.status).toBe(200);
    }

    const flaggedUser = await User.findById(repeatUser.userId);
    expect(flaggedUser.abuseFlag).toBe(true);

    const audit = await AuditLog.findOne({
      actorId: repeatUser.userId,
      action: 'user.abuse_pattern_detected',
    });
    expect(audit).not.toBeNull();
    expect(audit.metadata.pattern).toBe('repeated_post_dispatch_cancellation');
  });

  it('flags repeated responder abandonments within 24h for admin review', async () => {
    const victim = await registerUser('Victim Ab', 'v_ab@ex.com');
    const flakyResp = await registerUser('Flaky Resp', 'flaky_r@ex.com');

    await ResponderProfile.create({
      userId: flakyResp.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    for (let i = 0; i < 3; i++) {
      const sos = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', victim.cookies)
        .send({ category: 'Accident', autoDispatch: true });
      const incId = sos.body.incident._id;

      await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', flakyResp.cookies);
      const abRes = await request(app)
        .post(`/api/incidents/${incId}/abandon`)
        .set('Cookie', flakyResp.cookies)
        .send({ reason: 'Changed mind' });
      expect(abRes.status).toBe(200);
    }

    const flaggedResp = await User.findById(flakyResp.userId);
    expect(flaggedResp.abuseFlag).toBe(true);

    const audit = await AuditLog.findOne({
      actorId: flakyResp.userId,
      action: 'responder.abandon_pattern_flagged',
    });
    expect(audit).not.toBeNull();
    expect(audit.metadata.pattern).toBe('repeated_responder_abandonment');
  });
});
