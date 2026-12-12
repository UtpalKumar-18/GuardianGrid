const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
  {
    incidentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EmergencyIncident',
      default: null,
      index: true,
    },
    recipientType: {
      type: String,
      enum: ['user', 'trustedContact', 'responder', 'admin'],
      required: true,
    },
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    channel: {
      type: String,
      enum: ['socket', 'webpush', 'email'],
      default: 'socket',
    },
    type: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ['sent', 'delivered', 'failed'],
      default: 'sent',
    },
    metadata: {
      type: Object,
      default: {},
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

notificationSchema.index({ incidentId: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', notificationSchema);
