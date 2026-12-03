const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const config = require('./src/config/env');
const healthRoutes = require('./src/routes/health.routes');
const authRoutes = require('./src/routes/auth.routes');
const notFoundHandler = require('./src/middleware/notFoundHandler');
const errorHandler = require('./src/middleware/errorHandler');

const app = express();

// 1. Base Path Normalization Middleware (Bridges local Express and Netlify Serverless Functions)
app.use((req, res, next) => {
  if (req.url.startsWith('/.netlify/functions/api')) {
    req.url = req.url.replace('/.netlify/functions/api', '/api');
  }
  next();
});

// 2. Request logging (morgan)
if (config.nodeEnv !== 'test') {
  app.use(morgan(config.isProduction ? 'combined' : 'dev'));
}

// 3. CORS configuration - allow cross-origin requests from frontend clients
app.use(cors({
  origin: config.clientUrl === '*' ? true : [config.clientUrl, 'http://localhost:3000', 'http://127.0.0.1:5500', 'http://localhost:5000'],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// 4. Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// 5. API Routes mounting
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);

// Public frontend configuration endpoint
// Exposes ONLY public Supabase parameters (URL and Publishable Key).
// Strictly omits DATABASE_URL, secrets, and private credentials.
app.get('/api/config', (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      supabaseUrl: config.supabase.url || null,
      supabasePublishableKey: config.supabase.publishableKey || null
    }
  });
});

// 6. Welcome & Root API route
app.get('/api', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Welcome to CivicConnect REST API - Bashundhara R/A Community Platform',
    version: '1.0.0',
    documentation: '/docs',
    endpoints: {
      health: '/api/health',
      auth: {
        sync: 'POST /api/auth/sync',
        me: 'GET /api/auth/me',
        profile: 'PATCH /api/auth/profile'
      }
    }
  });
});

// 7. Unmatched routes handler (404)
app.use(notFoundHandler);

// 8. Centralized Error Handler (must be the last middleware)
app.use(errorHandler);

module.exports = app;
