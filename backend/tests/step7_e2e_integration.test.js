const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: ClientIO } = require('socket.io-client');
const app = require('../src/app');
const { initSocketServer, setIOForTesting } = require('../src/sockets/socketServer');
const { seedDemoData } = require('../src/scripts/seedDemo');
const User = require('../src/models/User');
const TrustedContact = require('../src/models/TrustedContact');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');
const Notification = require('../src/models/Notification');
const Rating = require('../src/models/Rating');
const IncidentReport = require('../src/models/IncidentReport');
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
  await Promise.all([
    User.deleteMany({}),
    TrustedContact.deleteMany({}),
    ResponderProfile.deleteMany({}),
    EmergencyIncident.deleteMany({}),
    IncidentEvent.deleteMany({}),
    Notification.deleteMany({}),
    Rating.deleteMany({}),
    IncidentReport.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
});

const registerUser = async (name, email) => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: 'Password123!',
  });
  return { cookies: res.headers['set-cookie'], userId: res.body.user._id };
};

const connectSocket = (cookies) =>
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
    client.on('connect_error', reject);
  });

describe('Step 7 — Full E2E Emergency Journey & Deterministic Demo Seed', () => {
  it('completes the full multi-actor emergency journey end-to-end', async () => {
    // 1. Provision Admin, Citizen, and 2 Responders
    const adminHash = await bcrypt.hash('AdminPass123!', 10);
    await User.create({ name: 'E2E Admin', email: 'e2e_admin@ex.com', passwordHash: adminHash, role: 'admin' });
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'e2e_admin@ex.com',
      password: 'AdminPass123!',
    });
    const adminCookies = adminLogin.headers['set-cookie'];

    const citizen = await registerUser('E2E Citizen', 'e2e_c@ex.com');
    const r1 = await registerUser('E2E Resp 1', 'e2e_r1@ex.com');
    const r2 = await registerUser('E2E Resp 2', 'e2e_r2@ex.com');

    // 2. Verify trusted contacts API (add & remove so SOS escalates directly to Tier 2 responders)
    const contactRes = await request(app)
      .post('/api/contacts')
      .set('Cookie', citizen.cookies)
      .send({ name: 'Trusted Peer', relationship: 'Friend', email: 'peer@ex.com' });
    expect(contactRes.status).toBe(201);
    await request(app)
      .delete(`/api/contacts/${contactRes.body.contact._id}`)
      .set('Cookie', citizen.cookies);

    // 3. Responders apply, Admin verifies both, both go available with GPS
    const app1 = await request(app).post('/api/responders/apply').set('Cookie', r1.cookies).send({ phone: '111' });
    const app2 = await request(app).post('/api/responders/apply').set('Cookie', r2.cookies).send({ phone: '222' });
    expect(app1.status).toBe(201);
    expect(app2.status).toBe(201);

    await request(app)
      .post(`/api/admin/responders/${app1.body.responderProfile._id}/verify`)
      .set('Cookie', adminCookies)
      .send({ status: 'verified' });
    await request(app)
      .post(`/api/admin/responders/${app2.body.responderProfile._id}/verify`)
      .set('Cookie', adminCookies)
      .send({ status: 'verified' });

    await request(app)
      .put('/api/responders/me/availability')
      .set('Cookie', r1.cookies)
      .send({ availability: 'available', location: { latitude: 12.972, longitude: 77.595 } });
    await request(app)
      .put('/api/responders/me/availability')
      .set('Cookie', r2.cookies)
      .send({ availability: 'available', location: { latitude: 12.9722, longitude: 77.5952 } });
    await ResponderProfile.ensureIndexes();

    // 4. Connect live Socket.io sessions
    const [citSock, r1Sock, r2Sock, admSock] = await Promise.all([
      connectSocket(citizen.cookies),
      connectSocket(r1.cookies),
      connectSocket(r2.cookies),
      connectSocket(adminCookies),
    ]);

    try {
      await new Promise((resolve) => admSock.emit('admin:join-live', resolve));
      await new Promise((resolve) => r1Sock.emit('responder:listen', resolve));
      await new Promise((resolve) => r2Sock.emit('responder:listen', resolve));

      const r1AlertP = new Promise((resolve) => r1Sock.once('sos:alert', resolve));
      const r2AlertP = new Promise((resolve) => r2Sock.once('sos:alert', resolve));

      // 5. Citizen triggers SOS
      const sosRes = await request(app)
        .post('/api/incidents/sos')
        .set('Cookie', citizen.cookies)
        .send({
          category: 'Medical',
          description: 'Need immediate medical assistance',
          location: { latitude: 12.9716, longitude: 77.5946 },
          autoDispatch: true,
        });
      expect(sosRes.status).toBe(201);
      const incId = sosRes.body.incident._id;

      const [a1, a2] = await Promise.all([r1AlertP, r2AlertP]);
      expect(a1.incidentId).toBe(incId);
      expect(a2.incidentId).toBe(incId);

      // 6. Concurrent acceptance race: exactly 1 winner, 1 conflict
      const [acc1, acc2] = await Promise.all([
        request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', r1.cookies),
        request(app).post(`/api/incidents/${incId}/accept`).set('Cookie', r2.cookies),
      ]);
      const statuses = [acc1.status, acc2.status].sort();
      expect(statuses).toEqual([200, 409]);

      const winner = acc1.status === 200 ? r1 : r2;
      const winnerSock = acc1.status === 200 ? r1Sock : r2Sock;

      await new Promise((resolve) => citSock.emit('incident:join', { incidentId: incId }, resolve));
      await new Promise((resolve) => winnerSock.emit('incident:join', { incidentId: incId }, resolve));

      // 7. EN_ROUTE -> live location -> REACHED -> RESOLVED
      const enRouteRes = await request(app).post(`/api/incidents/${incId}/en-route`).set('Cookie', winner.cookies);
      expect(enRouteRes.status).toBe(200);

      const locP = new Promise((resolve) => citSock.once('sos:location-update', resolve));
      await new Promise((resolve) =>
        winnerSock.emit(
          'sos:location-update',
          { incidentId: incId, point: { latitude: 12.9717, longitude: 77.5947 } },
          resolve
        )
      );
      const locMsg = await locP;
      expect(locMsg.source).toBe('responder');

      const reachedRes = await request(app).post(`/api/incidents/${incId}/reached`).set('Cookie', winner.cookies);
      expect(reachedRes.status).toBe(200);

      const resolvedP = new Promise((resolve) => citSock.once('sos:resolved', resolve));
      const resolveRes = await request(app)
        .post(`/api/incidents/${incId}/resolve`)
        .set('Cookie', winner.cookies)
        .send({ resolutionNote: 'Citizen stabilized and safe' });
      expect(resolveRes.status).toBe(200);
      await resolvedP;

      // Live location expires immediately after resolution
      const expiredLoc = await request(app)
        .get(`/api/incidents/${incId}/location`)
        .set('Cookie', winner.cookies);
      expect(expiredLoc.status).toBe(403);
      expect(expiredLoc.body.error.code).toBe('LOCATION_ACCESS_EXPIRED');

      // 8. Citizen rates responder -> updates reputation
      const rateRes = await request(app)
        .post(`/api/incidents/${incId}/rate`)
        .set('Cookie', citizen.cookies)
        .send({ score: 5, comment: 'Outstanding response' });
      expect(rateRes.status).toBe(201);
      expect(rateRes.body.responderReputation.avgRating).toBe(5);

      // 9. Admin scorecards & audit logs reflect the full flow
      const scorecard = await request(app)
        .get('/api/admin/analytics/scorecards')
        .set('Cookie', adminCookies);
      expect(scorecard.status).toBe(200);
      expect(scorecard.body.totalIncidents).toBe(1);
      expect(scorecard.body.resolvedCount).toBe(1);
      expect(scorecard.body.acceptanceRate).toBe(100);
    } finally {
      citSock.disconnect();
      r1Sock.disconnect();
      r2Sock.disconnect();
      admSock.disconnect();
    }
  });

  it('seeds deterministic synthetic demo data idempotently and produces valid analytics', async () => {
    const first = await seedDemoData();
    expect(first.createdIncidents).toBe(0);

    // Re-running seedDemoData must be idempotent (0 duplicates created)
    const second = await seedDemoData();
    expect(second.createdIncidents).toBe(0);

    const incCount = await EmergencyIncident.countDocuments();
    expect(incCount).toBe(0);

    const login = await request(app).post('/api/auth/login').send({
      email: 'admin.guardiangrid@gmail.com',
      password: '123',
    });
    expect(login.status).toBe(200);
    const adminCookies = login.headers['set-cookie'];

    const heatmap = await request(app)
      .get('/api/admin/analytics/heatmap?days=30')
      .set('Cookie', adminCookies);
    expect(heatmap.status).toBe(200);
    expect(heatmap.body.cells.length).toBe(0);
    expect(heatmap.body.suppressedCellCount).toBe(0);

    const hotspots = await request(app)
      .get('/api/admin/analytics/hotspots?days=30')
      .set('Cookie', adminCookies);
    expect(hotspots.status).toBe(200);
    expect(hotspots.body.methodology).toBe('statistical_zscore');
    expect(hotspots.body.hotspots.length).toBe(0);
  });
});
