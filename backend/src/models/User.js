const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
    },
    role: {
      type: String,
      enum: ['user', 'admin'],
      default: 'user',
    },
    emergencyPreferences: {
      escalationTiersEnabled: {
        type: [Number],
        default: [1, 2, 3],
      },
      sosConfirmSeconds: {
        type: Number,
        default: 4,
      },
      preferredCategories: {
        type: [String],
        default: [],
      },
    },
    privacySettings: {
      shareLiveLocationDuringIncident: {
        type: Boolean,
        default: true,
      },
    },
    abuseFlag: {
      type: Boolean,
      default: false,
    },
    restrictedUntil: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Method to format public user JSON (excluding passwordHash)
userSchema.methods.toJSON = function () {
  const userObject = this.toObject();
  delete userObject.passwordHash;
  return userObject;
};

module.exports = mongoose.model('User', userSchema);
