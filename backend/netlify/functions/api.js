const serverless = require('serverless-http');
const app = require('../../app');

// Wrap the Express app for Netlify Serverless Functions
const serverlessHandler = serverless(app);

exports.handler = async (event, context) => {
  // Prevent function timeout from hanging database/network sockets
  context.callbackWaitsForEmptyEventLoop = false;
  return await serverlessHandler(event, context);
};
