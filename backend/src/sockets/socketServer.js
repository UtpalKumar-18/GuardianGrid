const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const ResponderProfile = require('../models/ResponderProfile');
const EmergencyIncident = require('../models/EmergencyIncident');
const AuditLog = require('../models/AuditLog');
const { getAccessSecret } = require('../middleware/authMiddleware');
const { TERMINAL_STATES } = require('../services/lifecycleService');

let ioInstance = null;

const parseCookies = (cookieHeader = '') => {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (key) cookies[key] = val;
  });
  return cookies;
};

const initSocketServer = (httpServer) => {
  const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:5174')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Not allowed by CORS'));
        }
      },
      credentials: true,
    },
  });

  // Authenticate every socket handshake via HTTP-only accessToken cookie (or auth.token fallback)
  io.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers?.cookie);
      const token = cookies.accessToken || socket.handshake.auth?.token;

      if (!token) {
        return next(new Error('UNAUTHORIZED'));
      }

      const decoded = jwt.verify(token, getAccessSecret());
      const user = await User.findById(decoded.userId).select('role restrictedUntil name');

      if (!user) {
        return next(new Error('UNAUTHORIZED'));
      }
      if (user.restrictedUntil && user.restrictedUntil > new Date()) {
        return next(new Error('ACCOUNT_RESTRICTED'));
      }

      socket.user = {
        userId: user._id.toString(),
        role: user.role,
        name: user.name,
      };
      next();
    } catch (err) {
      next(new Error('INVALID_TOKEN'));
    }
  });

  io.on('connection', (socket) => {
    const { userId, role } = socket.user;

    // Personal room for targeted notifications (sos:created, sos:alert, sos:responder-accepted)
    socket.join(`user:${userId}`);

    // Responder dashboard listening room (verified + available only)
    socket.on('responder:listen', async (ack) => {
      try {
        const profile = await ResponderProfile.findOne({ userId });
        if (!profile || profile.verificationStatus !== 'verified') {
          if (typeof ack === 'function') ack({ ok: false, code: 'RESPONDER_NOT_VERIFIED' });
          return;
        }
        if (profile.availability !== 'available') {
          socket.leave('responders:available');
          if (typeof ack === 'function') ack({ ok: false, code: 'RESPONDER_UNAVAILABLE' });
          return;
        }
        socket.join('responders:available');
        if (typeof ack === 'function') ack({ ok: true });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, code: 'INTERNAL_ERROR' });
      }
    });

    socket.on('responder:unlisten', () => {
      socket.leave('responders:available');
    });

    // Admin live incidents dashboard room
    socket.on('admin:join-live', (ack) => {
      if (role !== 'admin') {
        if (typeof ack === 'function') ack({ ok: false, code: 'FORBIDDEN' });
        return;
      }
      socket.join('admin:live');
      if (typeof ack === 'function') ack({ ok: true });
    });

    // Incident room authorization (PRD §23, TC-11)
    socket.on('incident:join', async ({ incidentId } = {}, ack) => {
      try {
        if (!incidentId || !mongoose.Types.ObjectId.isValid(incidentId)) {
          if (typeof ack === 'function') ack({ ok: false, code: 'INVALID_ID', message: 'Invalid incident ID' });
          return;
        }

        const incident = await EmergencyIncident.findById(incidentId);
        if (!incident) {
          if (typeof ack === 'function') ack({ ok: false, code: 'INCIDENT_NOT_FOUND', message: 'Incident not found' });
          return;
        }

        const isOwner = incident.userId.toString() === userId;
        const isAssignedResponder =
          incident.primaryResponderId && incident.primaryResponderId.toString() === userId;
        const isAdmin = role === 'admin';

        if (!isOwner && !isAssignedResponder && !isAdmin) {
          await AuditLog.create({
            actorType: role,
            actorId: userId,
            action: 'security.idor_attempt',
            targetType: 'EmergencyIncident',
            targetId: incidentId,
            metadata: { note: 'Unauthorized Socket.io room join attempt' },
          });
          if (typeof ack === 'function') ack({ ok: false, code: 'FORBIDDEN', message: 'Unauthorized room access' });
          socket.emit('socket:error', { code: 'FORBIDDEN', message: 'Unauthorized room access' });
          return;
        }

        if (TERMINAL_STATES.includes(incident.status)) {
          if (typeof ack === 'function') {
            ack({ ok: false, code: 'INCIDENT_CLOSED', message: 'Incident is already closed' });
          }
          return;
        }

        socket.join(`incident:${incidentId}`);
        if (typeof ack === 'function') ack({ ok: true, room: `incident:${incidentId}` });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, code: 'INTERNAL_ERROR' });
      }
    });

    socket.on('incident:leave', ({ incidentId } = {}) => {
      if (incidentId) {
        socket.leave(`incident:${incidentId}`);
      }
    });

    // Live location update via Socket.io (PRD §23 / AC-PRIV-01)
    socket.on('sos:location-update', async ({ incidentId, point } = {}, ack) => {
      try {
        if (!incidentId || !mongoose.Types.ObjectId.isValid(incidentId)) {
          if (typeof ack === 'function') ack({ ok: false, code: 'INVALID_ID' });
          return;
        }
        if (
          !point ||
          typeof point.latitude !== 'number' ||
          typeof point.longitude !== 'number' ||
          point.latitude < -90 ||
          point.latitude > 90 ||
          point.longitude < -180 ||
          point.longitude > 180
        ) {
          if (typeof ack === 'function') ack({ ok: false, code: 'VALIDATION_ERROR' });
          return;
        }

        const incident = await EmergencyIncident.findById(incidentId);
        if (!incident) {
          if (typeof ack === 'function') ack({ ok: false, code: 'INCIDENT_NOT_FOUND' });
          return;
        }

        if (TERMINAL_STATES.includes(incident.status)) {
          if (typeof ack === 'function') ack({ ok: false, code: 'INCIDENT_ALREADY_CLOSED' });
          return;
        }

        const isOwner = incident.userId.toString() === userId;
        const isAssignedResponder =
          incident.primaryResponderId && incident.primaryResponderId.toString() === userId;

        if (!isOwner && !isAssignedResponder) {
          if (typeof ack === 'function') ack({ ok: false, code: 'FORBIDDEN' });
          return;
        }

        const geoPoint = { type: 'Point', coordinates: [point.longitude, point.latitude] };
        const source = isAssignedResponder ? 'responder' : 'user';

        if (source === 'user') {
          const owner = await User.findById(userId).select('privacySettings');
          if (owner?.privacySettings?.shareLiveLocationDuringIncident === false) {
            if (typeof ack === 'function') ack({ ok: false, code: 'PRIVACY_DISABLED' });
            return;
          }
          await EmergencyIncident.findByIdAndUpdate(incidentId, {
            $set: { location: geoPoint, locationAvailable: true },
          });
        } else {
          await EmergencyIncident.findByIdAndUpdate(incidentId, {
            $set: { responderLiveLocation: geoPoint },
          });
          await ResponderProfile.findOneAndUpdate(
            { userId },
            { $set: { lastKnownLocation: geoPoint, lastLocationAt: new Date() } }
          );
        }

        io.to(`incident:${incidentId}`).emit('sos:location-update', {
          incidentId,
          source,
          point,
          timestamp: new Date().toISOString(),
        });

        if (typeof ack === 'function') ack({ ok: true });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, code: 'INTERNAL_ERROR' });
      }
    });
  });

  ioInstance = io;
  return io;
};

const getIO = () => ioInstance;

const setIOForTesting = (io) => {
  ioInstance = io;
};

const emitToUser = (userId, event, payload) => {
  if (!ioInstance || !userId) return;
  ioInstance.to(`user:${userId.toString()}`).emit(event, payload);
};

const emitToIncident = (incidentId, event, payload) => {
  if (!ioInstance || !incidentId) return;
  ioInstance.to(`incident:${incidentId.toString()}`).emit(event, payload);
};

const emitToAdmins = (event, payload) => {
  if (!ioInstance) return;
  ioInstance.to('admin:live').emit(event, payload);
};

const closeIncidentRoom = (incidentId) => {
  if (!ioInstance || !incidentId) return;
  ioInstance.in(`incident:${incidentId.toString()}`).socketsLeave(`incident:${incidentId.toString()}`);
};

module.exports = {
  initSocketServer,
  getIO,
  setIOForTesting,
  emitToUser,
  emitToIncident,
  emitToAdmins,
  closeIncidentRoom,
};
