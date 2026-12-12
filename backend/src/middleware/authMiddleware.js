const jwt = require('jsonwebtoken');
const User = require('../models/User');

const getAccessSecret = () => {
  if (process.env.JWT_ACCESS_SECRET) return process.env.JWT_ACCESS_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_ACCESS_SECRET must be set in production');
  }
  return 'guardiangrid_access_secret_key_2026_dev';
};

const authenticateToken = async (req, res, next) => {
  let token = req.cookies?.accessToken;

  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication token missing or required',
      },
    });
  }

  try {
    const decoded = jwt.verify(token, getAccessSecret());

    const user = await User.findById(decoded.userId).select('role restrictedUntil');
    if (!user) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'User account no longer exists',
        },
      });
    }

    if (user.restrictedUntil && user.restrictedUntil > new Date()) {
      return res.status(403).json({
        error: {
          code: 'ACCOUNT_RESTRICTED',
          message: `Account is restricted until ${user.restrictedUntil.toISOString()}`,
        },
      });
    }

    req.user = { ...decoded, role: user.role };
    next();
  } catch (err) {
    return res.status(401).json({
      error: {
        code: 'INVALID_TOKEN',
        message: 'Token is invalid or expired',
      },
    });
  }
};

module.exports = { authenticateToken, getAccessSecret };
