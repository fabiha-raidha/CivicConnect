/**
 * 404 Route Not Found Middleware
 * Intercepts any request that does not match a registered API endpoint.
 */
function notFoundHandler(req, res) {
  res.status(404).json({
    success: false,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `The requested endpoint ${req.method} ${req.originalUrl} does not exist on this server.`
    }
  });
}

module.exports = notFoundHandler;
