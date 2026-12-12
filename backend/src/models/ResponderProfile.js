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

const responderProfileSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: ['pending', 'verified', 'rejected'],
      default: 'pending',
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      default: null,
    },
    availability: {
      type: String,
      enum: ['available', 'responding', 'temporarily_unavailable', 'offline'],
      default: 'offline',
    },
    lastKnownLocation: {
      type: pointSchema,
      default: undefined,
    },
    lastLocationAt: {
      type: Date,
      default: null,
    },
    totalResponses: {
      type: Number,
      default: 0,
    },
    successfulResponses: {
      type: Number,
      default: 0,
    },
    avgResponseTimeSeconds: {
      type: Number,
      default: null,
    },
    cancellationRate: {
      type: Number,
      default: 0,
    },
    avgRating: {
      type: Number,
      default: null,
    },
    complaintCount: {
      type: Number,
      default: 0,
    },
    reliabilityScore: {
      type: Number,
      default: 85, // Prior neutral default score per §15.1
    },
    applicationDetails: {
      phone: { type: String, default: '' },
      organization: { type: String, default: '' },
      idProofType: { type: String, default: 'Government ID' },
      notes: { type: String, default: '' },
    },
  },
  {
    timestamps: true,
  }
);

responderProfileSchema.index({ lastKnownLocation: '2dsphere' }, { sparse: true });

module.exports = mongoose.model('ResponderProfile', responderProfileSchema);
