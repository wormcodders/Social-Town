/**
 * Global error handling middleware
 */

/**
 * Not found handler (404)
 */
function notFoundHandler(req, res, next) {
  res.status(404).json({
    error: 'Not found',
    path: req.originalUrl,
  });
}

/**
 * Global error handler
 */
function errorHandler(err, req, res, next) {
  console.error(`[Server Error] ${req ? req.method : ''} ${req ? req.originalUrl : ''}:`, err);
  if (err && err.stack) console.error(err.stack);

  // Handle known error types
  if (err.name === 'ValidationError') {
    return res.status(400).json({
      error: 'Validation error',
      details: err.details || err.message,
    });
  }

  if (err.name === 'UnauthorizedError') {
    return res.status(401).json({
      error: 'Unauthorized',
    });
  }

  if (err.name === 'ForbiddenError') {
    return res.status(403).json({
      error: 'Forbidden',
    });
  }

  if (err.name === 'NotFoundError') {
    return res.status(404).json({
      error: err.message || 'Resource not found',
    });
  }

  // Handle Zod validation errors
  if (err.name === 'ZodError') {
    return res.status(400).json({
      error: 'Validation error',
      details: err.errors,
    });
  }

  // Handle multer file upload errors
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      error: 'File too large',
    });
  }

  if (err.code === 'LIMIT_UNEXPECTED_FILE') {
    return res.status(400).json({
      error: 'Unexpected file field',
    });
  }

  // Default error response
  const statusCode = err.status || err.statusCode || 500;
  const message = config.NODE_ENV === 'production' && statusCode === 500
    ? 'Internal server error'
    : err.message || 'Internal server error';

  if (statusCode >= 500) {
    try {
      const { logSystemError } = require('../db');
      if (typeof logSystemError === 'function') {
        logSystemError('server', err.message || 'Internal server error', err.stack, req?.originalUrl || '');
      }
    } catch (_) {}
  }

  res.status(statusCode).json({
    error: message,
    ...(config.NODE_ENV !== 'production' && { stack: err.stack }),
  });
}

/**
 * Async handler wrapper to catch errors in async route handlers
 */
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Custom error classes
 */
class ValidationError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

class ForbiddenError extends Error {
  constructor(message = 'Forbidden') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

class NotFoundError extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

module.exports = {
  notFoundHandler,
  errorHandler,
  asyncHandler,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
};