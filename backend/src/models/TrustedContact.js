const mongoose = require('mongoose');

const trustedContactSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Contact name is required'],
      trim: true,
    },
    relationship: {
      type: String,
      required: [true, 'Relationship is required'],
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      default: '',
    },
    notificationPreference: {
      type: String,
      enum: ['socket', 'webpush', 'email'],
      default: 'socket',
    },
    priorityOrder: {
      type: Number,
      required: true,
      default: 1,
    },
    active: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

// Validate at least one contact method (phone or email)
trustedContactSchema.pre('save', function (next) {
  if (!this.phone && !this.email) {
    return next(new Error('At least one of phone or email is required for a trusted contact'));
  }
  next();
});

module.exports = mongoose.model('TrustedContact', trustedContactSchema);
