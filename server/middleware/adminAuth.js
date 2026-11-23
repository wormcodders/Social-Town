/**
 * Admin authentication middleware
 * Verifies JWT admin token from cookies or Authorization header
 */
const jwt = require('jsonwebtoken');
const config = require('../config');
const { dbGet } = require('../db');

/**
 * Middleware to verify admin JWT token
 * Attaches req.admin with decoded payload if valid
 */
function adminAuth(req, res, next) {
  // Get token from cookie or Authorization header
  let token = req.cookies.admin_token;
  
  if (!token && req.headers.authorization) {
    const authHeader = req.headers.authorization;
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }

  try {
    const decoded = jwt.verify(token, config.ADMIN_JWT_SECRET);
    req.admin = decoded;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Admin token expired' });
    }
    return res.status(401).json({ error: 'Invalid admin token' });
  }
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