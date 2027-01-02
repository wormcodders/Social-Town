/**
 * User authentication middleware
 * Verifies JWT token from cookies and attaches user to request
 */
const jwt = require('jsonwebtoken');
const config = require('../config');
const { dbGet } = require('../db');

function isUserBannedOrInactive(userRow) {
  if (!userRow) return true;
  if (userRow.is_active !== undefined && userRow.is_active !== null && Number(userRow.is_active) === 0) {
    return true;
  }
  if (String(userRow.status || '').trim().toLowerCase() === 'banned') {
    return true;
  }
  return false;
}

/**
 * Middleware to verify user JWT token and confirm account is active (not banned/deleted)
 * Attaches req.user with decoded payload if valid
 */
async function userAuth(req, res, next) {
  const token = req.cookies.user_token;

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, config.JWT_SECRET);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired' });
    }
    return res.status(401).json({ error: 'Invalid token' });
  }

  try {
    const userRow = await dbGet(
      'SELECT id, is_active, status FROM users WHERE id = ?',
      [decoded.id]
    );
    if (!userRow) {
      res.clearCookie('user_token');
      return res.status(401).json({ error: 'Account not found' });
    }
    if (isUserBannedOrInactive(userRow)) {
      res.clearCookie('user_token');
      return res.status(403).json({ error: 'Your account has been suspended.' });
    }
    req.user = decoded;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Optional user auth - doesn't fail if no token or invalid/banned account
 * Useful for endpoints that behave differently for auth'd users
 */
async function optionalAuth(req, res, next) {
  const token = req.cookies.user_token;

  if (!token) {
    req.user = null;
    return next();
  }

  let decoded;
  try {
    decoded = jwt.verify(token, config.JWT_SECRET);
  } catch (err) {
    req.user = null;
    return next();
  }

  try {
    const userRow = await dbGet(
      'SELECT id, is_active, status FROM users WHERE id = ?',
      [decoded.id]
    );
    if (isUserBannedOrInactive(userRow)) {
      req.user = null;
      if (typeof res.clearCookie === 'function') {
        res.clearCookie('user_token');
      }
      return next();
    }
    req.user = decoded;
  } catch (err) {
    console.warn('[optionalAuth] Status lookup warning:', err.message);
    req.user = null;
  }

  return next();
}

/**
 * Get user from database by ID
 */
async function getUserById(userId) {
  return dbGet(
    'SELECT id, username, email, display_name, bio, avatar_url, created_at FROM users WHERE id = ?',
    [userId]
  );
}

module.exports = { userAuth, optionalAuth, getUserById, isUserBannedOrInactive };