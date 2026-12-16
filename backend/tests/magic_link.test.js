const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const nodemailer = require('nodemailer');
const app = require('../src/app');
const User = require('../src/models/User');
const TrustedContact = require('../src/models/TrustedContact');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const MagicLinkToken = require('../src/models/MagicLinkToken');
const { dispatchIncident } = require('../src/services/notificationService');
const { processEscalations } = require('../src/services/escalationService');
const { resetTransporterForTesting } = require('../src/services/emailService');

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
  resetTransporterForTesting();
  await User.deleteMany({});
  await TrustedContact.deleteMany({});
  await ResponderProfile.deleteMany({});
  await EmergencyIncident.deleteMany({});
  await MagicLinkToken.deleteMany({});
  jest.restoreAllMocks();
});

const extractTokenFromMailText = (text) => {
  const match = text.match(/\/respond\/([a-f0-9]{64})/i);
  return match ? match[1] : null;
};

describe('Magic Link Responder Flow for Trusted Contacts', () => {
  it('embeds a magic link in SOS emails and lets an unverified trusted contact respond end-to-end without becoming a verified responder', async () => {
    const sentMails = [];
    jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: jest.fn().mockImplementation(async (mail) => {
        sentMails.push(mail);
        return { messageId: `<ml-${sentMails.length}@test>`, accepted: [mail.to], rejected: [] };
      }),
    });

    const victim = await User.create({
      name: 'Magic Victim',
      email: 'magic_victim@example.com',
      passwordHash: 'hashed',
    });

    const contact1 = await TrustedContact.create({
      userId: victim._id,
      name: 'Trusted Friend 1',
      relationship: 'Friend',
      phone: '+91-90000-11111',
      email: 'friend1@example.com',
      priorityOrder: 1,
      active: true,
    });

    const contact2 = await TrustedContact.create({
      userId: victim._id,
      name: 'Trusted Friend 2',
      relationship: 'Sibling',
      phone: '+91-90000-22222',
      email: 'friend2@example.com',
      priorityOrder: 2,
      active: true,
    });

    const incident = await EmergencyIncident.create({
      userId: victim._id,
      status: 'SOS_TRIGGERED',
      category: 'Medical',
      description: 'Need help',
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      locationAvailable: true,
    });

    const dispatch = await dispatchIncident(incident._id.toString());
    expect(dispatch.success).toBe(true);
    expect(dispatch.incident.status).toBe('ALERTS_SENT');
    expect(sentMails).toHaveLength(2);

    const token1 = extractTokenFromMailText(sentMails[0].text);
    const token2 = extractTokenFromMailText(sentMails[1].text);
    expect(token1).toMatch(/^[a-f0-9]{64}$/);
    expect(token2).toMatch(/^[a-f0-9]{64}$/);
    expect(token1).not.toBe(token2);

    // Token stored as hash only
    const rawLookup = await MagicLinkToken.findOne({ tokenHash: token1 });
    expect(rawLookup).toBeNull();

    // 1. Contact 1 views incident via magic link
    const getRes = await request(app).get(`/api/incidents/magic/${token1}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.contact.isVerifiedResponder).toBe(false);
    expect(getRes.body.permissions.canAccept).toBe(true);

    // 2. Contact 1 accepts incident directly from ALERTS_SENT
    const acceptRes = await request(app).post(`/api/incidents/magic/${token1}/accept`);
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.incident.status).toBe('RESPONDER_ASSIGNED');
    expect(acceptRes.body.permissions.claimedByThisContact).toBe(true);

    // Confirm no ResponderProfile was created for the trusted contact
    expect(await ResponderProfile.countDocuments({})).toBe(0);

    // 3. Escalation worker does not escalate once claimed by trusted contact
    const escSummary = await processEscalations({
      now: new Date(Date.now() + 600000),
      tier2DelayMs: 180000,
    });
    expect(escSummary.checked).toBe(0);

    // 4. Contact 2 sees read-only view and cannot claim or mutate
    const getRes2 = await request(app).get(`/api/incidents/magic/${token2}`);
    expect(getRes2.status).toBe(200);
    expect(getRes2.body.permissions.claimedByOther).toBe(true);
    expect(getRes2.body.permissions.readOnly).toBe(true);
    expect(getRes2.body.permissions.canAccept).toBe(false);

    const acceptRes2 = await request(app).post(`/api/incidents/magic/${token2}/accept`);
    expect(acceptRes2.status).toBe(409);

    const statusRes2 = await request(app)
      .patch(`/api/incidents/magic/${token2}/status`)
      .send({ action: 'en_route' });
    expect(statusRes2.status).toBe(403);

    // 5. Contact 1 shares live location and progresses en_route -> reached -> resolve
    const locRes = await request(app)
      .post(`/api/incidents/magic/${token1}/location`)
      .send({ latitude: 12.972, longitude: 77.595 });
    expect(locRes.status).toBe(200);

    const enRouteRes = await request(app)
      .patch(`/api/incidents/magic/${token1}/status`)
      .send({ action: 'en_route' });
    expect(enRouteRes.status).toBe(200);
    expect(enRouteRes.body.incident.status).toBe('EN_ROUTE');

    const reachedRes = await request(app)
      .patch(`/api/incidents/magic/${token1}/status`)
      .send({ action: 'reached' });
    expect(reachedRes.status).toBe(200);
    expect(reachedRes.body.incident.status).toBe('RESPONDER_REACHED');

    const resolveRes = await request(app)
      .patch(`/api/incidents/magic/${token1}/status`)
      .send({ action: 'resolve', resolutionNote: 'Friend is safe' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.incident.status).toBe('RESOLVED');
    expect(resolveRes.body.permissions.isTerminal).toBe(true);
  });

  it('allows a trusted contact to abandon and hands back to Tier 2 responder search', async () => {
    const sentMails = [];
    jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: jest.fn().mockImplementation(async (mail) => {
        sentMails.push(mail);
        return { messageId: '<ml-abandon@test>', accepted: [mail.to], rejected: [] };
      }),
    });

    const victim = await User.create({
      name: 'Abandon Victim',
      email: 'abandon_victim@example.com',
      passwordHash: 'hashed',
    });

    await TrustedContact.create({
      userId: victim._id,
      name: 'Friend',
      relationship: 'Friend',
      phone: '+91-90000-33333',
      email: 'abandon_friend@example.com',
      priorityOrder: 1,
      active: true,
    });

    const incident = await EmergencyIncident.create({
      userId: victim._id,
      status: 'SOS_TRIGGERED',
      category: 'Other',
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      locationAvailable: true,
    });

    await dispatchIncident(incident._id.toString());
    const token = extractTokenFromMailText(sentMails[0].text);

    await request(app).post(`/api/incidents/magic/${token}/accept`).expect(200);
    const abandonRes = await request(app)
      .patch(`/api/incidents/magic/${token}/status`)
      .send({ action: 'abandon' });

    expect(abandonRes.status).toBe(200);
    expect(abandonRes.body.incident.status).toBe('RESPONDER_SEARCHING');

    const updated = await EmergencyIncident.findById(incident._id);
    expect(updated.primaryContactResponder?.contactId).toBeNull();
  });
});
