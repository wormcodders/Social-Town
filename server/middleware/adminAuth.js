/**
 * Admin authentication middleware
 * Verifies JWT admin token from cookies or Authorization header
 */
const jwt = require('jsonwebtoken');
const config = require('../config');
const { dbGet } = require('../db');

/**
 * Middleware to verify admin JWT token
 * Attaches req.admin with decoded payload if valid.
 * If token belongs to remote scheduler (role === 'scheduler'), verifies pairing is currently enabled.
 */
async function adminAuth(req, res, next) {
  // Get token from cookie or Authorization header
  let token = req.cookies?.admin_token;
  
  if (!token && req.headers.authorization) {
    const authHeader = req.headers.authorization;
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, config.ADMIN_JWT_SECRET);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Admin token expired' });
    }
    return res.status(401).json({ error: 'Invalid admin token' });
  }

  if (decoded && decoded.role === 'scheduler') {
    try {
      const pairRow = await dbGet('SELECT scheduler_pair_enabled FROM ai_settings WHERE id = 1');
      if (!pairRow || !pairRow.scheduler_pair_enabled) {
        return res.status(403).json({
          error: 'Remote scheduler sharing is disabled on this Content Share server.',
          code: 'SCHEDULER_PAIR_DISABLED'
        });
      }
    } catch (dbErr) {
      return next(dbErr);
    }
  }

  req.admin = decoded;
  next();
}

/**
 * Get admin from database by ID
 */
async function getAdminById(adminId) {
  return dbGet(
    'SELECT id, username, created_at FROM admins WHERE id = ?',
    [adminId]
  );
}

module.exports = { adminAuth, getAdminById };