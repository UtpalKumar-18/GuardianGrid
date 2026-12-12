const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');
const TrustedContact = require('../src/models/TrustedContact');
const ResponderProfile = require('../src/models/ResponderProfile');

let mongoServer;
let userCookie;
let userId;
let userEmail = 'user_phase2@example.com';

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
  await TrustedContact.deleteMany({});
  await ResponderProfile.deleteMany({});

  // Setup authenticated user session
  const res = await request(app).post('/api/auth/register').send({
    name: 'Phase2 User',
    email: userEmail,
    password: 'Password123!',
  });

  userCookie = res.headers['set-cookie'];
  userId = res.body.user._id;
});

describe('GuardianGrid Phase 2 — Profile, Contacts & Responder Application Tests', () => {
  describe('User Profile & Emergency Preferences Updates', () => {
    it('should update user profile emergency preferences successfully', async () => {
      const res = await request(app)
        .put('/api/users/me')
        .set('Cookie', userCookie)
        .send({
          name: 'Phase2 Updated Name',
          emergencyPreferences: {
            escalationTiersEnabled: [1, 2],
            sosConfirmSeconds: 5,
            preferredCategories: ['Medical', 'Harassment'],
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.user.name).toBe('Phase2 Updated Name');
      expect(res.body.user.emergencyPreferences.sosConfirmSeconds).toBe(5);
      expect(res.body.user.emergencyPreferences.escalationTiersEnabled).toEqual([1, 2]);
      expect(res.body.user.emergencyPreferences.preferredCategories).toEqual(['Medical', 'Harassment']);
    });

    it('should update user privacy settings successfully', async () => {
      const res = await request(app)
        .put('/api/users/me/privacy-settings')
        .set('Cookie', userCookie)
        .send({
          privacySettings: {
            shareLiveLocationDuringIncident: false,
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.user.privacySettings.shareLiveLocationDuringIncident).toBe(false);
    });
  });

  describe('Trusted Contacts Management & AC-CONTACT-01', () => {
    it('should add a new trusted contact and auto-assign priorityOrder', async () => {
      const res = await request(app)
        .post('/api/contacts')
        .set('Cookie', userCookie)
        .send({
          name: 'Alice Parent',
          relationship: 'Parent',
          phone: '+1234567890',
          email: 'alice@example.com',
          notificationPreference: 'socket',
        });

      expect(res.status).toBe(201);
      expect(res.body.contact.name).toBe('Alice Parent');
      expect(res.body.contact.priorityOrder).toBe(1);
    });

    it('should prevent user from adding themselves as a trusted contact', async () => {
      const res = await request(app)
        .post('/api/contacts')
        .set('Cookie', userCookie)
        .send({
          name: 'Self',
          relationship: 'Self',
          email: userEmail,
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_CONTACT');
    });

    it('AC-CONTACT-01: should perform CRUD and reorder contacts in priority order', async () => {
      // 1. Add contact 1
      const c1Res = await request(app)
        .post('/api/contacts')
        .set('Cookie', userCookie)
        .send({ name: 'Contact 1', relationship: 'Friend', phone: '+1111111' });
      const c1Id = c1Res.body.contact._id;

      // 2. Add contact 2
      const c2Res = await request(app)
        .post('/api/contacts')
        .set('Cookie', userCookie)
        .send({ name: 'Contact 2', relationship: 'Sibling', email: 'c2@example.com' });
      const c2Id = c2Res.body.contact._id;

      expect(c1Res.body.contact.priorityOrder).toBe(1);
      expect(c2Res.body.contact.priorityOrder).toBe(2);

      // 3. GET contacts
      const getRes = await request(app).get('/api/contacts').set('Cookie', userCookie);
      expect(getRes.status).toBe(200);
      expect(getRes.body.contacts.length).toBe(2);
      expect(getRes.body.contacts[0]._id).toBe(c1Id);

      // 4. Update contact 1
      const updateRes = await request(app)
        .put(`/api/contacts/${c1Id}`)
        .set('Cookie', userCookie)
        .send({ name: 'Contact 1 Updated' });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.contact.name).toBe('Contact 1 Updated');

      // 5. Reorder contacts (put Contact 2 first)
      const reorderRes = await request(app)
        .put('/api/contacts/reorder')
        .set('Cookie', userCookie)
        .send({ contactIds: [c2Id, c1Id] });

      expect(reorderRes.status).toBe(200);
      expect(reorderRes.body.contacts[0]._id).toBe(c2Id);
      expect(reorderRes.body.contacts[0].priorityOrder).toBe(1);
      expect(reorderRes.body.contacts[1]._id).toBe(c1Id);
      expect(reorderRes.body.contacts[1].priorityOrder).toBe(2);

      // 6. Delete contact 2
      const delRes = await request(app)
        .delete(`/api/contacts/${c2Id}`)
        .set('Cookie', userCookie);
      expect(delRes.status).toBe(200);

      // Remaining contact 1 should re-index to priorityOrder 1
      const getAfterDel = await request(app).get('/api/contacts').set('Cookie', userCookie);
      expect(getAfterDel.body.contacts.length).toBe(1);
      expect(getAfterDel.body.contacts[0]._id).toBe(c1Id);
      expect(getAfterDel.body.contacts[0].priorityOrder).toBe(1);
    });

    it('should enforce max contact limit cap of 10', async () => {
      for (let i = 1; i <= 10; i++) {
        await request(app)
          .post('/api/contacts')
          .set('Cookie', userCookie)
          .send({ name: `Contact ${i}`, relationship: 'Friend', phone: `+100000${i}` });
      }

      // Attempt 11th contact
      const res = await request(app)
        .post('/api/contacts')
        .set('Cookie', userCookie)
        .send({ name: 'Contact 11', relationship: 'Friend', phone: '+10000011' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MAX_CONTACTS_REACHED');
    });
  });

  describe('Responder Application & Status Lookup', () => {
    it('should submit responder application and return status pending', async () => {
      const res = await request(app)
        .post('/api/responders/apply')
        .set('Cookie', userCookie)
        .send({
          phone: '+1987654321',
          organization: 'Campus Safety Volunteer',
          idProofType: 'Student ID',
          notes: 'First aid certified',
        });

      expect(res.status).toBe(201);
      expect(res.body.responderProfile.verificationStatus).toBe('pending');
      expect(res.body.responderProfile.availability).toBe('offline');

      // GET /api/responders/me
      const meRes = await request(app).get('/api/responders/me').set('Cookie', userCookie);
      expect(meRes.status).toBe(200);
      expect(meRes.body.responderProfile.verificationStatus).toBe('pending');
    });

    it('should return 409 Conflict if user submits duplicate application while pending', async () => {
      // First application
      await request(app)
        .post('/api/responders/apply')
        .set('Cookie', userCookie)
        .send({ phone: '+1987654321' });

      // Second application
      const res = await request(app)
        .post('/api/responders/apply')
        .set('Cookie', userCookie)
        .send({ phone: '+1987654321' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('APPLICATION_PENDING');
    });
  });
});
