
const config = require('../config/env');

/**
 * Centralized Error-Handling Middleware
 * Prevents internal errors and stack traces from leaking in production.
 */
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  const requestedStatus = Number(err.statusCode || err.status || 500);
  const statusCode = Number.isInteger(requestedStatus) &&
    requestedStatus >= 400 &&
    requestedStatus <= 599
      ? requestedStatus
      : 500;

  const isServerError = statusCode >= 500;

  const message = config.isProduction && isServerError
    ? 'An unexpected server error occurred.'
    : (err.message || 'Internal Server Error');

  console.error(
    `[ERROR] ${new Date().toISOString()} - ${req.method} ${req.path}:`,
    {
      status: statusCode,
      message: err.message,
      stack: config.isProduction ? undefined : err.stack
    }
  );

  res.status(statusCode).json({
    success: false,
    error: {
      code: config.isProduction && isServerError
        ? 'INTERNAL_ERROR'
        : (err.code || 'INTERNAL_ERROR'),
      message,
      ...(!config.isProduction && err.details && {
        details: err.details
      }),
      ...(!config.isProduction && {
        stack: err.stack
      })
    }
  });
}

module.exports = errorHandler;
