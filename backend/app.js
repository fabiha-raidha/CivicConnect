
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');

const config = require('./src/config/env');

const healthRoutes = require('./src/routes/health.routes');
const authRoutes = require('./src/routes/auth.routes');
const reportRoutes = require('./src/routes/report.routes');
const incidentRoutes = require('./src/routes/incident.routes');
const safetyRoutes = require('./src/routes/safety.routes');
const eventRoutes = require('./src/routes/event.routes');

const notFoundHandler = require('./src/middleware/notFoundHandler');
const errorHandler = require('./src/middleware/errorHandler');

const app = express();

// 1. Base Path Normalization Middleware
// Bridges local Express and Netlify Serverless Functions.
app.use((req, res, next) => {
  if (req.url.startsWith('/.netlify/functions/api')) {
    req.url = req.url.replace('/.netlify/functions/api', '/api');
  }
  next();
});

// 2. Request Logging
if (config.nodeEnv !== 'test') {
  app.use(morgan(config.isProduction ? 'combined' : 'dev'));
}

// 3. CORS Configuration
// Production permits only the configured frontend origin.
// Development retains configured and local development origins.
const allowedOrigins = config.isProduction
  ? config.clientUrl
  : config.clientUrl === '*'
    ? true
    : [
        config.clientUrl,
        'http://localhost:3000',
        'http://127.0.0.1:5500',
        'http://localhost:5000'
      ];

app.use(cors({
  origin: allowedOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// 4. Body Parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// 5. API Routes
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/incidents', incidentRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/safety', safetyRoutes);

// 6. Public Frontend Configuration Endpoint
// Exposes only public Supabase parameters.
// Never expose DATABASE_URL or private credentials here.
app.get('/api/config', (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      supabaseUrl: config.supabase.url || null,
      supabasePublishableKey: config.supabase.publishableKey || null
    }
  });
});

// 7. Welcome & Root API Route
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
      },

      reports: {
        map: 'GET /api/reports/map',
        categories: 'GET /api/reports/categories',
        create: 'POST /api/reports',
        myReports: 'GET /api/reports/my',
        myReportHistory: 'GET /api/reports/my/:reportId/history',
        reportImages: {
          list: 'GET /api/reports/:reportId/images',
          upload: 'POST /api/reports/:reportId/images'
        },
        assignmentHistory: 'GET /api/reports/:reportId/assignment-history',
        bwa: {
          queue: 'GET /api/reports/bwa/queue',
          verify: 'PATCH /api/reports/bwa/:reportId/verify',
          reject: 'PATCH /api/reports/bwa/:reportId/reject',
          escalate: 'POST /api/reports/bwa/:reportId/escalate'
        },
        dncc: {
          queue: 'GET /api/reports/dncc/queue',
          accept: 'PATCH /api/reports/dncc/:reportId/accept',
          progress: 'PATCH /api/reports/dncc/:reportId/progress',
          resolve: 'PATCH /api/reports/dncc/:reportId/resolve'
        }
      },
      incidents: {
        create: 'POST /api/incidents',
        myIncidents: 'GET /api/incidents/my'
      },
      safety: {
        map: 'GET /api/safety/map',
        resources: 'GET /api/safety/resources'
      }
    }
  });
});

// 8. Unmatched Routes Handler
app.use(notFoundHandler);

// 9. Centralized Error Handler
// Must remain the last middleware.
app.use(errorHandler);

module.exports = app;
