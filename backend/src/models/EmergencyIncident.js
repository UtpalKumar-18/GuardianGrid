const mongoose = require('mongoose');

const pointSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['Point'],
      default: 'Point',
      required: true,
    },
    coordinates: {
      type: [Number], // [longitude, latitude]
      required: true,
    },
  },
  { _id: false }
);

const emergencyIncidentSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: [
        'SOS_TRIGGERED',
        'ALERTS_SENT',
        'RESPONDER_SEARCHING',
        'RESPONDER_ASSIGNED',
        'EN_ROUTE',
        'RESPONDER_REACHED',
        'RESOLVED',
        'CANCELLED',
        'ESCALATED',
        'EXPIRED',
      ],
      default: 'SOS_TRIGGERED',
      index: true,
    },
    category: {
      type: String,
      enum: ['Medical', 'Accident', 'Fire', 'Harassment', 'Theft', 'Personal Danger', 'Other'],
      default: 'Personal Danger',
    },
    description: {
      type: String,
      default: '',
    },
    location: {
      type: pointSchema,
      default: undefined,
    },
    responderLiveLocation: {
      type: pointSchema,
      default: undefined,
    },
    locationAvailable: {
      type: Boolean,
      required: true,
      default: false,
    },
    aiClassification: {
      type: mongoose.Schema.Types.Mixed,
      default: 'unavailable',
    },
    respondersNotified: [
      {
        responderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        priorityScore: { type: Number },
        notifiedAt: { type: Date, default: Date.now },
      },
    ],
    primaryResponderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    primaryContactResponder: {
      contactId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'TrustedContact',
        default: null,
      },
      name: { type: String, default: null },
      relationship: { type: String, default: null },
      acceptedAt: { type: Date, default: null },
    },
    escalationTier: {
      type: Number,
      default: 0,
    },
    lastEscalatedAt: {
      type: Date,
      default: null,
    },
    expiredAt: {
      type: Date,
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    resolutionNote: {
      type: String,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancellationReason: {
      type: String,
      default: null,
    },
    idempotencyKey: {
      type: String,
      default: null,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

emergencyIncidentSchema.index({ status: 1, createdAt: -1 });
emergencyIncidentSchema.index({ location: '2dsphere' }, { sparse: true });

module.exports = mongoose.model('EmergencyIncident', emergencyIncidentSchema);
