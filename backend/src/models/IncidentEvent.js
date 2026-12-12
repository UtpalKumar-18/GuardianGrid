const mongoose = require('mongoose');

const incidentEventSchema = new mongoose.Schema(
  {
    incidentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EmergencyIncident',
      required: true,
      index: true,
    },
    eventType: {
      type: String,
      required: true,
    },
    actorType: {
      type: String,
      enum: ['user', 'responder', 'admin', 'system'],
      required: true,
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    metadata: {
      type: Object,
      default: {},
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: false,
  }
);

incidentEventSchema.index({ incidentId: 1, timestamp: 1 });

module.exports = mongoose.model('IncidentEvent', incidentEventSchema);
