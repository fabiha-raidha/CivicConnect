const config = require('../config/env');

/**
 * Centralized Error-Handling Middleware
 * Standardizes error responses across all routes.
 * Ensures stack traces are never leaked in production mode.
 */
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  const statusCode = err.statusCode || err.status || 500;
  const message = err.message || 'Internal Server Error';

  // Log error on the backend console for diagnostics
  console.error(`[ERROR] ${new Date().toISOString()} - ${req.method} ${req.originalUrl}:`, {
    status: statusCode,
    message: err.message,
    stack: config.isProduction ? undefined : err.stack
  });

  res.status(statusCode).json({
    success: false,
    error: {
      code: err.code || 'INTERNAL_ERROR',
      message: message,
      ...(err.details && { details: err.details }),
      ...(!config.isProduction && { stack: err.stack })
    }
  });
}

module.exports = errorHandler;
