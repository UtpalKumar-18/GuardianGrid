const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const User = require('../models/User');

const { getAccessSecret } = require('../middleware/authMiddleware');

const getRefreshSecret = () => {
  if (process.env.JWT_REFRESH_SECRET) return process.env.JWT_REFRESH_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_REFRESH_SECRET must be set in production');
  }
  return 'guardiangrid_refresh_secret_key_2026_dev';
};

const registerSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  email: z.string().email('Invalid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  role: z.enum(['user', 'admin']).optional().default('user'),
});

const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});

const generateTokens = (user) => {
  const payload = {
    userId: user._id.toString(),
    role: user.role,
    name: user.name,
    email: user.email,
  };

  const accessToken = jwt.sign(payload, getAccessSecret(), {
    expiresIn: process.env.ACCESS_TOKEN_EXPIRY || '15m',
  });

  const refreshToken = jwt.sign(payload, getRefreshSecret(), {
    expiresIn: process.env.REFRESH_TOKEN_EXPIRY || '7d',
  });

  return { accessToken, refreshToken };
};

const setTokenCookies = (res, accessToken, refreshToken) => {
  const isProd = process.env.NODE_ENV === 'production';

  res.cookie('accessToken', accessToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: 15 * 60 * 1000, // 15 minutes
  });

  res.cookie('refreshToken', refreshToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  });
};

const clearTokenCookies = (res) => {
  const isProd = process.env.NODE_ENV === 'production';
  const cookieOpts = {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
  };
  res.clearCookie('accessToken', cookieOpts);
  res.clearCookie('refreshToken', cookieOpts);
};

const register = async (req, res, next) => {
  try {
    const parseResult = registerSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
          details: parseResult.error.errors,
        },
      });
    }

    const { name, email, password, role } = parseResult.data;

    // Prevent privilege escalation via public registration (PRD §8.2)
    if (role === 'admin') {
      return res.status(403).json({
        error: {
          code: 'ADMIN_REGISTRATION_FORBIDDEN',
          message: 'Admin accounts must be provisioned by an authority and cannot be self-registered',
        },
      });
    }

    // Check if user already exists (AC-AUTH-01)
    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(409).json({
        error: {
          code: 'EMAIL_ALREADY_EXISTS',
          message: 'User with this email address already exists',
        },
      });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // Create user (always base 'user' role)
    const user = await User.create({
      name,
      email: email.toLowerCase(),
      passwordHash,
      role: 'user',
    });

    const { accessToken, refreshToken } = generateTokens(user);
    setTokenCookies(res, accessToken, refreshToken);

    return res.status(201).json({
      message: 'Registration successful',
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

const login = async (req, res, next) => {
  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parseResult.error.errors[0].message,
        },
      });
    }

    const { email, password } = parseResult.data;

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      // Return 401 for wrong credentials (AC-AUTH-02)
      return res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password',
        },
      });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      // Return 401 for wrong password (AC-AUTH-02)
      return res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password',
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

    const { accessToken, refreshToken } = generateTokens(user);
    setTokenCookies(res, accessToken, refreshToken);

    return res.status(200).json({
      message: 'Login successful',
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

const refreshToken = async (req, res, next) => {
  try {
    let token = req.cookies?.refreshToken || req.body?.refreshToken;
    if (!token) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Refresh token required',
        },
      });
    }

    const decoded = jwt.verify(token, getRefreshSecret());

    const user = await User.findById(decoded.userId);
    if (!user) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'User no longer exists',
        },
      });
    }

    if (user.restrictedUntil && user.restrictedUntil > new Date()) {
      clearTokenCookies(res);
      return res.status(403).json({
        error: {
          code: 'ACCOUNT_RESTRICTED',
          message: `Account is restricted until ${user.restrictedUntil.toISOString()}`,
        },
      });
    }

    const tokens = generateTokens(user);
    setTokenCookies(res, tokens.accessToken, tokens.refreshToken);

    return res.status(200).json({
      message: 'Token refreshed',
      user: user.toJSON(),
    });
  } catch (error) {
    return res.status(401).json({
      error: {
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired refresh token',
      },
    });
  }
};

const logout = async (req, res) => {
  clearTokenCookies(res);
  return res.status(200).json({
    message: 'Logout successful',
  });
};

const getMe = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({
        error: {
          code: 'USER_NOT_FOUND',
          message: 'User profile not found',
        },
      });
    }
    return res.status(200).json({
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  refreshToken,
  logout,
  getMe,
};
