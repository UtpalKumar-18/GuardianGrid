const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const nodemailer = require('nodemailer');
const User = require('../src/models/User');
const TrustedContact = require('../src/models/TrustedContact');
const ResponderProfile = require('../src/models/ResponderProfile');
const EmergencyIncident = require('../src/models/EmergencyIncident');
const IncidentEvent = require('../src/models/IncidentEvent');
const Notification = require('../src/models/Notification');
const { dispatchIncident } = require('../src/services/notificationService');
const { processEscalations } = require('../src/services/escalationService');
const { matchBounceToIncidents } = require('../src/services/bounceService');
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
  await IncidentEvent.deleteMany({});
  await Notification.deleteMany({});
  jest.restoreAllMocks();
});

const createScenarioData = async ({ contactEmail = 'bounce-target@invalid.example' } = {}) => {
  const victim = await User.create({
    name: 'Bounce Victim',
    email: `victim-${Date.now()}@example.com`,
    passwordHash: 'hashed',
  });

  const contact = await TrustedContact.create({
    userId: victim._id,
    name: 'Unreachable Contact',
    relationship: 'Friend',
    phone: '+91-90000-00001',
    email: contactEmail,
    priorityOrder: 1,
    active: true,
    notificationPreference: 'email',
  });

  const responderUser = await User.create({
    name: 'Nearby Responder',
    email: `responder-${Date.now()}@example.com`,
    passwordHash: 'hashed',
  });

  await ResponderProfile.create({
    userId: responderUser._id,
    verificationStatus: 'verified',
    availability: 'available',
    lastKnownLocation: { type: 'Point', coordinates: [77.5946, 12.9716] },
    lastLocationAt: new Date(),
  });

  const incident = await EmergencyIncident.create({
    userId: victim._id,
    status: 'SOS_TRIGGERED',
    category: 'Personal Danger',
    description: 'Help needed',
    location: { type: 'Point', coordinates: [77.5946, 12.9716] },
    locationAvailable: true,
  });

  return { victim, contact, responderUser, incident };
};

describe('Email bounce -> direct Tier 2 escalation', () => {
  it('immediately escalates to Tier 2 when SMTP rejects a trusted contact email synchronously', async () => {
    const { incident, responderUser } = await createScenarioData();

    jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: jest.fn().mockRejectedValue(new Error('550 5.1.1 The email account does not exist')),
    });

    const result = await dispatchIncident(incident._id.toString());

    expect(result.success).toBe(true);
    expect(result.bouncedEmails).toEqual(['bounce-target@invalid.example']);
    expect(result.incident.status).toBe('RESPONDER_SEARCHING');
    expect(result.incident.escalationTier).toBe(2);
    expect(result.candidates.map((c) => c.userId.toString())).toContain(responderUser._id.toString());

    const bounceEvent = await IncidentEvent.findOne({
      incidentId: incident._id,
      eventType: 'email_bounced',
    });
    expect(bounceEvent).toBeTruthy();

    const contactNotif = await Notification.findOne({
      incidentId: incident._id,
      recipientType: 'trustedContact',
    });
    expect(contactNotif.status).toBe('failed');
    expect(contactNotif.metadata.emailResult.bounced).toBe(true);
  });

  it('immediately escalates to Tier 2 when sendMail returns rejected recipients', async () => {
    const { incident } = await createScenarioData();

    jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: jest.fn().mockResolvedValue({
        messageId: '<rejected-msg@guardiangrid.local>',
        accepted: [],
        rejected: ['bounce-target@invalid.example'],
      }),
    });

    const result = await dispatchIncident(incident._id.toString());

    expect(result.success).toBe(true);
    expect(result.bouncedEmails).toEqual(['bounce-target@invalid.example']);
    expect(result.incident.status).toBe('RESPONDER_SEARCHING');
    expect(result.incident.escalationTier).toBe(2);
  });

  it('matches async DSN bounce emails by SOS shortId or Message-ID', () => {
    const incId = new mongoose.Types.ObjectId();
    const shortId = incId.toString().slice(-6).toUpperCase();
    const incidents = [{ _id: incId }];

    const rawDsn = [
      'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
      'Subject: Delivery Status Notification (Failure)',
      'Final-Recipient: rfc822; missing-person@gmail.com',
      '',
      `Message not delivered for [GuardianGrid SOS #${shortId}]`,
    ].join('\r\n');

    const matchByShortId = matchBounceToIncidents(rawDsn, incidents);
    expect(matchByShortId).toEqual({
      incident: incidents[0],
      bouncedEmail: 'missing-person@gmail.com',
    });

    const rawDsnByMsgId = [
      'From: MAILER-DAEMON@example.com',
      'X-Failed-Recipients: other@example.com',
      '',
      'Original Message-ID: <abc123@guardiangrid.local>',
    ].join('\r\n');

    const notifMap = new Map([[incId.toString(), ['<abc123@guardiangrid.local>']]]);
    const matchByMsgId = matchBounceToIncidents(rawDsnByMsgId, incidents, notifMap);
    expect(matchByMsgId).toEqual({
      incident: incidents[0],
      bouncedEmail: 'other@example.com',
    });
  });

  it('escalates an ALERTS_SENT Tier 1 incident immediately when async bounceChecker reports a bounce', async () => {
    const { incident, responderUser } = await createScenarioData();

    jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: jest.fn().mockResolvedValue({
        messageId: '<accepted-then-bounced@guardiangrid.local>',
        accepted: ['bounce-target@invalid.example'],
        rejected: [],
      }),
    });

    const initialDispatch = await dispatchIncident(incident._id.toString());
    expect(initialDispatch.incident.status).toBe('ALERTS_SENT');
    expect(initialDispatch.incident.escalationTier).toBe(1);

    const summary = await processEscalations({
      now: new Date(Date.now() + 5000), // Only 5s elapsed (< 180s Tier 2 timer)
      tier2DelayMs: 180000,
      bounceChecker: async () => [
        {
          incidentId: incident._id.toString(),
          bouncedEmail: 'bounce-target@invalid.example',
        },
      ],
    });

    expect(summary.bounced).toBe(1);
    expect(summary.tier2).toBe(1);

    const updated = await EmergencyIncident.findById(incident._id);
    expect(updated.status).toBe('RESPONDER_SEARCHING');
    expect(updated.escalationTier).toBe(2);
    expect(updated.respondersNotified.map((r) => r.responderId.toString())).toContain(
      responderUser._id.toString()
    );

    const bounceEvent = await IncidentEvent.findOne({
      incidentId: incident._id,
      eventType: 'email_bounced',
    });
    expect(bounceEvent).toBeTruthy();

    const contactNotif = await Notification.findOne({
      incidentId: incident._id,
      recipientType: 'trustedContact',
    });
    expect(contactNotif.status).toBe('failed');
    expect(contactNotif.metadata.bounced).toBe(true);
  });
});
