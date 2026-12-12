const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const User = require('../src/models/User');

let mongoServer;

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
});

describe('GuardianGrid Phase 1 — Auth & RBAC Tests', () => {
  describe('Registration & AC-AUTH-01', () => {
    it('should register a new normal user successfully and set HTTP-only cookies', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Jane Doe',
          email: 'jane@example.com',
          password: 'Password123!',
        });

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty('message', 'Registration successful');
      expect(res.body.user).toHaveProperty('email', 'jane@example.com');
      expect(res.body.user).toHaveProperty('role', 'user');
      expect(res.body.user).not.toHaveProperty('passwordHash');

      // Verify cookies set
      const cookies = res.headers['set-cookie'];
      expect(cookies).toBeDefined();
      expect(cookies.some((c) => c.includes('accessToken'))).toBe(true);
      expect(cookies.some((c) => c.includes('refreshToken'))).toBe(true);
    });

    it('AC-AUTH-01: should reject duplicate email registration with HTTP 409', async () => {
      // First registration
      await request(app).post('/api/auth/register').send({
        name: 'Jane Doe',
        email: 'duplicate@example.com',
        password: 'Password123!',
      });

      // Second registration with same email
      const res = await request(app).post('/api/auth/register').send({
        name: 'Jane Smith',
        email: 'duplicate@example.com',
        password: 'DifferentPassword123!',
      });

      expect(res.status).toBe(409);
      expect(res.body.error).toHaveProperty('code', 'EMAIL_ALREADY_EXISTS');
    });
  });

  describe('Login & AC-AUTH-02', () => {
    beforeEach(async () => {
      await request(app).post('/api/auth/register').send({
        name: 'Valid User',
        email: 'user@example.com',
        password: 'CorrectPassword123!',
      });
    });

    it('should login successfully with correct credentials', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: 'user@example.com',
        password: 'CorrectPassword123!',
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('message', 'Login successful');
      expect(res.body.user).toHaveProperty('email', 'user@example.com');

      const cookies = res.headers['set-cookie'];
      expect(cookies.some((c) => c.includes('accessToken'))).toBe(true);
    });

    it('AC-AUTH-02: should return HTTP 401 for wrong password and not issue tokens', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: 'user@example.com',
        password: 'WrongPassword123!',
      });

      expect(res.status).toBe(401);
      expect(res.body.error).toHaveProperty('code', 'INVALID_CREDENTIALS');
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('AC-AUTH-02: should return HTTP 401 for non-existent email', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: 'nobody@example.com',
        password: 'SomePassword123!',
      });

      expect(res.status).toBe(401);
      expect(res.body.error).toHaveProperty('code', 'INVALID_CREDENTIALS');
    });
  });

  describe('RBAC & AC-AUTH-03', () => {
    let normalUserCookie;
    let adminUserCookie;

    beforeEach(async () => {
      // Register Normal User
      const userRes = await request(app).post('/api/auth/register').send({
        name: 'Normal User',
        email: 'normal@example.com',
        password: 'UserPass123!',
        role: 'user',
      });
      normalUserCookie = userRes.headers['set-cookie'];

      // Provision Admin User in DB and login (admin cannot self-register)
      const passwordHash = await bcrypt.hash('AdminPass123!', 10);
      await User.create({
        name: 'Admin User',
        email: 'admin@example.com',
        passwordHash,
        role: 'admin',
      });
      const adminRes = await request(app).post('/api/auth/login').send({
        email: 'admin@example.com',
        password: 'AdminPass123!',
      });
      adminUserCookie = adminRes.headers['set-cookie'];
    });

    it('AC-AUTH-03: should return HTTP 403 when a normal user accesses an admin endpoint', async () => {
      const res = await request(app)
        .get('/api/admin/test')
        .set('Cookie', normalUserCookie);

      expect(res.status).toBe(403);
      expect(res.body.error).toHaveProperty('code', 'FORBIDDEN');
    });

    it('should allow admin user to access admin endpoint with HTTP 200', async () => {
      const res = await request(app)
        .get('/api/admin/test')
        .set('Cookie', adminUserCookie);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('message', 'Welcome to Admin Portal');
    });

    it('should return HTTP 401 when an unauthenticated request hits a protected route', async () => {
      const res = await request(app).get('/api/users/me');

      expect(res.status).toBe(401);
      expect(res.body.error).toHaveProperty('code', 'UNAUTHORIZED');
    });

    it('should allow authenticated user to fetch their own profile via GET /api/users/me', async () => {
      const res = await request(app)
        .get('/api/users/me')
        .set('Cookie', normalUserCookie);

      expect(res.status).toBe(200);
      expect(res.body.user).toHaveProperty('email', 'normal@example.com');
      expect(res.body.user).toHaveProperty('emergencyPreferences');
    });
  });
});
