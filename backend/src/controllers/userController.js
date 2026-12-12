const { z } = require('zod');
const User = require('../models/User');

const VALID_CATEGORIES = ['Medical', 'Accident', 'Fire', 'Harassment', 'Theft', 'Personal Danger', 'Other'];

const updateProfileSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').optional(),
  emergencyPreferences: z
    .object({
      escalationTiersEnabled: z
        .array(z.number().int().min(1).max(3))
        .refine((tiers) => tiers.includes(1), 'Tier 1 must remain enabled')
        .optional(),
      sosConfirmSeconds: z.number().min(1).max(30).optional(),
      preferredCategories: z.array(z.enum(VALID_CATEGORIES)).optional(),
    })
    .optional(),
});

const updatePrivacySettingsSchema = z.object({
  privacySettings: z.object({
    shareLiveLocationDuringIncident: z.boolean(),
  }),
});

const updateProfile = async (req, res, next) => {
  try {
    const parseResult = updateProfileSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({
        error: { code: 'USER_NOT_FOUND', message: 'User not found' },
      });
    }

    if (parseResult.data.name) {
      user.name = parseResult.data.name;
    }

    if (parseResult.data.emergencyPreferences) {
      const prefs = parseResult.data.emergencyPreferences;
      if (prefs.escalationTiersEnabled !== undefined) {
        user.emergencyPreferences.escalationTiersEnabled = prefs.escalationTiersEnabled;
      }
      if (prefs.sosConfirmSeconds !== undefined) {
        user.emergencyPreferences.sosConfirmSeconds = prefs.sosConfirmSeconds;
      }
      if (prefs.preferredCategories !== undefined) {
        user.emergencyPreferences.preferredCategories = prefs.preferredCategories;
      }
    }

    await user.save();

    return res.status(200).json({
      message: 'Profile updated successfully',
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

const updatePrivacySettings = async (req, res, next) => {
  try {
    const parseResult = updatePrivacySettingsSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({
        error: { code: 'USER_NOT_FOUND', message: 'User not found' },
      });
    }

    user.privacySettings = parseResult.data.privacySettings;
    await user.save();

    return res.status(200).json({
      message: 'Privacy settings updated successfully',
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  updateProfile,
  updatePrivacySettings,
};
