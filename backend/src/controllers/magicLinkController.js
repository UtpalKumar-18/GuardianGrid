const { z } = require('zod');
const {
  resolveMagicToken,
  buildMagicIncidentView,
  acceptWithMagicToken,
  updateStatusWithMagicToken,
  updateLocationWithMagicToken,
} = require('../services/magicLinkService');

const statusSchema = z.object({
  action: z.enum(['en_route', 'reached', 'resolve', 'abandon']),
  resolutionNote: z.string().max(500).optional(),
});

const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

const getMagicIncident = async (req, res, next) => {
  try {
    const resolved = await resolveMagicToken(req.params.token);
    if (!resolved.ok) {
      return res.status(resolved.statusCode).json({ error: resolved.error });
    }
    return res.status(200).json(buildMagicIncidentView(resolved));
  } catch (err) {
    next(err);
  }
};

const acceptMagicIncident = async (req, res, next) => {
  try {
    const result = await acceptWithMagicToken(req.params.token);
    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(200).json({
      message: result.alreadyAccepted
        ? 'You are already responding to this incident.'
        : 'You are now assigned as the responding trusted contact for this incident.',
      ...result.data,
    });
  } catch (err) {
    next(err);
  }
};

const updateMagicIncidentStatus = async (req, res, next) => {
  try {
    const parsed = statusSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0].message,
        },
      });
    }

    const result = await updateStatusWithMagicToken(
      req.params.token,
      parsed.data.action,
      parsed.data.resolutionNote
    );
    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(200).json(result.data);
  } catch (err) {
    next(err);
  }
};

const postMagicIncidentLocation = async (req, res, next) => {
  try {
    const parsed = locationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0].message,
        },
      });
    }

    const result = await updateLocationWithMagicToken(req.params.token, parsed.data);
    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(200).json({
      message: 'Location updated.',
      responderLiveLocation: result.responderLiveLocation,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getMagicIncident,
  acceptMagicIncident,
  updateMagicIncidentStatus,
  postMagicIncidentLocation,
};
