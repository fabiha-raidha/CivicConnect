const app = require('../app');
const config = require('./config/env');

const server = app.listen(config.port, () => {
  console.log('====================================================');
  console.log(' CivicConnect Backend Server is Running');
  console.log(` Environment : ${config.nodeEnv}`);
  console.log(` Port        : ${config.port}`);
  console.log(` Health Check: http://localhost:${config.port}/api/health`);
  console.log('====================================================');
});

// Graceful shutdown handling
function handleShutdown(signal) {
  console.log(`\nReceived ${signal}. Shutting down HTTP server gracefully...`);
  server.close(() => {
    console.log('CivicConnect HTTP server closed.');
    process.exit(0);
  });
}

process.on('SIGINT', () => handleShutdown('SIGINT'));
process.on('SIGTERM', () => handleShutdown('SIGTERM'));

module.exports = server;
