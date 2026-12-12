const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: ClientIO } = require('socket.io-client');
const app = require('../src/app');
const { initSocketServer, setIOForTesting } = require('../src/sockets/socketServer');
const User = require('../src/models/User');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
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

describe('Step 3 — Socket.io Real-Time Coordination & Privacy Expiry (TC-11, TC-12)', () => {
  it('TC-11: rejects unauthenticated socket connections and unauthorized incident room joins', async () => {
    // 1. Unauthenticated socket rejected
    await expect(connectSocketWithCookies([])).rejects.toThrow();

    const victim = await registerUser('Victim', 'v_rt@ex.com');
    const intruder = await registerUser('Intruder', 'i_rt@ex.com');

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({ category: 'Medical', autoDispatch: true });
    const incId = sos.body.incident._id;

    const victimSocket = await connectSocketWithCookies(victim.cookies);
    const intruderSocket = await connectSocketWithCookies(intruder.cookies);

    try {
      // Victim can join
      const victimAck = await new Promise((resolve) =>
        victimSocket.emit('incident:join', { incidentId: incId }, resolve)
      );
      expect(victimAck.ok).toBe(true);

      // Intruder cannot join
      const intruderAck = await new Promise((resolve) =>
        intruderSocket.emit('incident:join', { incidentId: incId }, resolve)
      );
      expect(intruderAck.ok).toBe(false);
      expect(intruderAck.code).toBe('FORBIDDEN');

      const audit = await AuditLog.findOne({ action: 'security.idor_attempt' });
      expect(audit).not.toBeNull();
    } finally {
      victimSocket.disconnect();
      intruderSocket.disconnect();
    }
  });

  it('delivers sos:alert, sos:responder-accepted, sos:location-update, and sos:resolved over Socket.io', async () => {
    const victim = await registerUser('Victim', 'v_rt2@ex.com');
    const responder = await registerUser('Responder', 'r_rt2@ex.com');

    await ResponderProfile.create({
      userId: responder.userId,
      verificationStatus: 'verified',
      availability: 'available',
      lastKnownLocation: { type: 'Point', coordinates: [77.595, 12.972] },
      lastLocationAt: new Date(),
    });
    await ResponderProfile.ensureIndexes();

    const victimSocket = await connectSocketWithCookies(victim.cookies);
    const responderSocket = await connectSocketWithCookies(responder.cookies);

    try {
      const alertPromise = new Promise((resolve) => responderSocket.once('sos:alert', resolve));

      const sosRes = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', victim.cookies)
        .send({
          category: 'Accident',
          location: { latitude: 12.9716, longitude: 77.5946 },
          autoDispatch: true,
        });
      const incId = sosRes.body.incident._id;

      const alertPayload = await alertPromise;
      expect(alertPayload.incidentId).toBe(incId);
      expect(alertPayload.category).toBe('Accident');

      // Victim joins incident room
      await new Promise((resolve) => victimSocket.emit('incident:join', { incidentId: incId }, resolve));

      const acceptedPromise = new Promise((resolve) =>
        victimSocket.once('sos:responder-accepted', resolve)
      );
      await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', responder.cookies);
      const acceptedPayload = await acceptedPromise;
      expect(acceptedPayload.responderId).toBe(responder.userId);

      // Responder joins incident room and sends live location update
      const joinResp = await new Promise((resolve) =>
        responderSocket.emit('incident:join', { incidentId: incId }, resolve)
      );
      expect(joinResp.ok).toBe(true);

      const locPromise = new Promise((resolve) => victimSocket.once('sos:location-update', resolve));
      const locAck = await new Promise((resolve) =>
        responderSocket.emit(
          'sos:location-update',
          { incidentId: incId, point: { latitude: 12.9718, longitude: 77.5948 } },
          resolve
        )
      );
      expect(locAck.ok).toBe(true);
      const locPayload = await locPromise;
      expect(locPayload.source).toBe('responder');
      expect(locPayload.point.latitude).toBe(12.9718);

      // Progress to RESOLVED and verify sos:resolved + location update rejection afterward
      await request(app).post(`/api/incidents/${incId}/en-route`).set('Cookie', responder.cookies);
      await request(app).post(`/api/incidents/${incId}/reached`).set('Cookie', responder.cookies);

      const resolvedPromise = new Promise((resolve) => victimSocket.once('sos:resolved', resolve));
      await request(app)
        .post(`/api/incidents/${incId}/resolve`)
        .set('Cookie', responder.cookies)
        .send({ resolutionNote: 'All clear' });
      const resolvedPayload = await resolvedPromise;
      expect(resolvedPayload.resolutionNote).toBe('All clear');

      // Further location updates via socket or REST are rejected (TC-12 / AC-PRIV-01)
      const postCloseSocketLoc = await new Promise((resolve) =>
        responderSocket.emit(
          'sos:location-update',
          { incidentId: incId, point: { latitude: 12.972, longitude: 77.595 } },
          resolve
        )
      );
      expect(postCloseSocketLoc.ok).toBe(false);
      expect(postCloseSocketLoc.code).toBe('INCIDENT_ALREADY_CLOSED');
    } finally {
      victimSocket.disconnect();
      responderSocket.disconnect();
    }
  });

  it('TC-12 & AC-PRIV-01: expires live location access immediately on resolution/cancellation', async () => {
    const victim = await registerUser('V Priv', 'vpriv@ex.com');
    const responder = await registerUser('R Priv', 'rpriv@ex.com');

    await ResponderProfile.create({
      userId: responder.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({
        category: 'Fire',
        location: { latitude: 12.9716, longitude: 77.5946 },
        autoDispatch: true,
      });
    const incId = sos.body.incident._id;

    await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', responder.cookies);

    // While active, responder can read & post location
    const activeLoc = await request(app)
      .get(`/api/incidents/${incId}/location`)
      .set('Cookie', responder.cookies);
    expect(activeLoc.status).toBe(200);
    expect(activeLoc.body.location.coordinates).toEqual([77.5946, 12.9716]);

    // Victim resolves incident
    await request(app)
      .post(`/api/incidents/${incId}/victim-resolve`)
      .set('Cookie', victim.cookies)
      .send({ resolutionNote: 'Safe' });

    // Location read/write rejected
    const expiredRead = await request(app)
      .get(`/api/incidents/${incId}/location`)
      .set('Cookie', responder.cookies);
    expect(expiredRead.status).toBe(403);
    expect(expiredRead.body.error.code).toBe('LOCATION_ACCESS_EXPIRED');

    const expiredWrite = await request(app)
      .post(`/api/incidents/${incId}/location`)
      .set('Cookie', responder.cookies)
      .send({ latitude: 12.97, longitude: 77.59 });
    expect(expiredWrite.status).toBe(409);
    expect(expiredWrite.body.error.code).toBe('INCIDENT_ALREADY_CLOSED');

    // Responder fetching incident detail sees locationExpired: true and no live coordinates
    const responderDetail = await request(app)
      .get(`/api/incidents/${incId}`)
      .set('Cookie', responder.cookies);
    expect(responderDetail.status).toBe(200);
    expect(responderDetail.body.incident.locationExpired).toBe(true);
    expect(responderDetail.body.incident.location).toBeUndefined();
  });

  it('enforces RBAC on admin:join-live and responder:listen, and blocks joins on closed incidents', async () => {
    const citizen = await registerUser('Citizen', 'cit_rt@ex.com');
    const responder = await registerUser('Resp', 'resp_rt@ex.com');

    const passwordHash = await bcrypt.hash('AdminPass123!', 10);
    await User.create({
      name: 'Admin User',
      email: 'admin_rt@ex.com',
      passwordHash,
      role: 'admin',
    });
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'admin_rt@ex.com',
      password: 'AdminPass123!',
    });
    const adminCookies = adminLogin.headers['set-cookie'];

    const citizenSocket = await connectSocketWithCookies(citizen.cookies);
    const responderSocket = await connectSocketWithCookies(responder.cookies);
    const adminSocket = await connectSocketWithCookies(adminCookies);

    try {
      // Non-admin cannot join admin:live
      const nonAdminAck = await new Promise((resolve) =>
        citizenSocket.emit('admin:join-live', resolve)
      );
      expect(nonAdminAck.ok).toBe(false);
      expect(nonAdminAck.code).toBe('FORBIDDEN');

      // Admin can join admin:live
      const adminAck = await new Promise((resolve) =>
        adminSocket.emit('admin:join-live', resolve)
      );
      expect(adminAck.ok).toBe(true);

      // Unverified responder cannot listen
      const unverifiedAck = await new Promise((resolve) =>
        responderSocket.emit('responder:listen', resolve)
      );
      expect(unverifiedAck.ok).toBe(false);
      expect(unverifiedAck.code).toBe('RESPONDER_NOT_VERIFIED');

      // Verified but offline responder cannot listen
      await ResponderProfile.create({
        userId: responder.userId,
        verificationStatus: 'verified',
        availability: 'offline',
      });
      const offlineAck = await new Promise((resolve) =>
        responderSocket.emit('responder:listen', resolve)
      );
      expect(offlineAck.ok).toBe(false);
      expect(offlineAck.code).toBe('RESPONDER_UNAVAILABLE');

      // Available verified responder can listen
      await ResponderProfile.findOneAndUpdate(
        { userId: responder.userId },
        { availability: 'available' }
      );
      const availAck = await new Promise((resolve) =>
        responderSocket.emit('responder:listen', resolve)
      );
      expect(availAck.ok).toBe(true);

      // Joining a cancelled incident room fails with INCIDENT_CLOSED
      const sos = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', citizen.cookies)
        .send({ category: 'Other' });
      const incId = sos.body.incident._id;
      await request(app).post(`/api/incidents/${incId}/cancel`).set('Cookie', citizen.cookies).send({});

      const closedJoinAck = await new Promise((resolve) =>
        citizenSocket.emit('incident:join', { incidentId: incId }, resolve)
      );
      expect(closedJoinAck.ok).toBe(false);
      expect(closedJoinAck.code).toBe('INCIDENT_CLOSED');
    } finally {
      citizenSocket.disconnect();
      responderSocket.disconnect();
      adminSocket.disconnect();
    }
  });

  it('respects shareLiveLocationDuringIncident: false on socket and REST location endpoints', async () => {
    const victim = await registerUser('Private Victim', 'priv_u@ex.com');
    const responder = await registerUser('Assigned Resp', 'priv_r@ex.com');

    await ResponderProfile.create({
      userId: responder.userId,
      verificationStatus: 'verified',
      availability: 'available',
    });

    const privRes = await request(app)
      .put('/api/users/me/privacy-settings')
      .set('Cookie', victim.cookies)
      .send({ privacySettings: { shareLiveLocationDuringIncident: false } });
    expect(privRes.status).toBe(200);

    const sos = await request(app)
      .post('/api/incidents/sos')
      .set('Cookie', victim.cookies)
      .send({ category: 'Medical', autoDispatch: true });
    const incId = sos.body.incident._id;

    await request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', responder.cookies);

    const victimSocket = await connectSocketWithCookies(victim.cookies);
    try {
      const sockRes = await new Promise((resolve) =>
        victimSocket.emit(
          'sos:location-update',
          { incidentId: incId, point: { latitude: 12.9716, longitude: 77.5946 } },
          resolve
        )
      );
      expect(sockRes.ok).toBe(false);
      expect(sockRes.code).toBe('PRIVACY_DISABLED');

      const respRead = await request(app)
        .get(`/api/incidents/${incId}/location`)
        .set('Cookie', responder.cookies);
      expect(respRead.status).toBe(403);
      expect(respRead.body.error.code).toBe('PRIVACY_DISABLED');
    } finally {
      victimSocket.disconnect();
    }
  });
});
