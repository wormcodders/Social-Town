/**
 * User authentication middleware
 * Verifies JWT token from cookies and attaches user to request
 */
const jwt = require('jsonwebtoken');
const config = require('../config');
const { dbGet } = require('../db');

/**
 * Middleware to verify user JWT token
 * Attaches req.user with decoded payload if valid
 */
function userAuth(req, res, next) {
  const token = req.cookies.user_token;

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const decoded = jwt.verify(token, config.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired' });
    }
    return res.status(401).json({ error: 'Invalid token' });
  }
}

/**
 * Optional user auth - doesn't fail if no token
 * Useful for endpoints that behave differently for auth'd users
 */
function optionalAuth(req, res, next) {
  const token = req.cookies.user_token;

  if (!token) {
    req.user = null;
    return next();
  }

  try {
    const decoded = jwt.verify(token, config.JWT_SECRET);
    req.user = decoded;
  } catch (err) {
    req.user = null;
  }

  next();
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

module.exports = { userAuth, optionalAuth, getUserById };