/**
 * CSRF Protection middleware
 * Uses double-submit cookie pattern
 */
const crypto = require('crypto');
const config = require('../config');

/**
 * Generate a CSRF token
 */
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Set CSRF cookie and return token
 */
function setCSRFToken(req, res, next) {
  const token = generateToken();
  
  // Set cookie with secure options
  res.cookie('csrf_token', token, {
    httpOnly: false, // Must be readable by JavaScript for double-submit
    secure: config.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
  });

  // Also expose token to locals for server-rendered pages
  res.locals.csrfToken = token;
  
  next();
}

/**
 * Verify CSRF token from request
 */
function verifyCSRF(req, res, next) {
  // Skip for GET, HEAD, OPTIONS (safe methods)
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  const cookieToken = req.cookies.csrf_token;
  const bodyToken = req.body._csrf || req.headers['x-csrf-token'];

  if (!cookieToken || !bodyToken) {
    return res.status(403).json({ error: 'CSRF token missing' });
  }

  if (cookieToken !== bodyToken) {
    return res.status(403).json({ error: 'CSRF token invalid' });
  }

  next();
}

/**
 * Error handler for CSRF errors
 */
function csrfErrorHandler(err, req, res, next) {
  if (err.code === 'EBADCSRFTOKEN') {
    return res.status(403).json({ error: 'Invalid CSRF token' });
  }
  next(err);
}

module.exports = { setCSRFToken, verifyCSRF, csrfErrorHandler, generateToken };