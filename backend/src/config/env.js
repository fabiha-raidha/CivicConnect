
const path = require('path');
const dotenv = require('dotenv');

// Load environment variables from backend and root directories.
// Existing environment variables are not overwritten.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// Clean Supabase Base URL.
const rawSupabaseUrl = process.env.SUPABASE_URL || '';
const cleanSupabaseUrl = rawSupabaseUrl.trim().replace(/\/+$/, '');

// Support modern SUPABASE_PUBLISHABLE_KEY with fallback to SUPABASE_ANON_KEY.
const supabasePublishableKey = (
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  ''
).trim();

// Validate the frontend origin in production.
// Production must never fall back to a wildcard CORS policy.
const isProduction = process.env.NODE_ENV === 'production';
const rawClientUrl = (process.env.CLIENT_URL || '').trim();
let clientUrl = rawClientUrl || '*';

if (isProduction) {
  if (!rawClientUrl || rawClientUrl === '*') {
    throw new Error(
      'CLIENT_URL must be configured with a valid HTTPS frontend origin in production.'
    );
  }

  let parsedClientUrl;

  try {
    parsedClientUrl = new URL(rawClientUrl);
  } catch {
    throw new Error('CLIENT_URL must be a valid URL in production.');
  }

  if (
    parsedClientUrl.protocol !== 'https:' ||
    parsedClientUrl.username ||
    parsedClientUrl.password ||
    parsedClientUrl.pathname !== '/' ||
    parsedClientUrl.search ||
    parsedClientUrl.hash
  ) {
    throw new Error(
      'CLIENT_URL must be an HTTPS origin without credentials, paths, query strings, or fragments.'
    );
  }

  clientUrl = parsedClientUrl.origin;
}

/**
 * Centralized Configuration Object
 */
const config = {
  port: parseInt(process.env.PORT || '5000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction,
  clientUrl,

  // Supabase Configuration
  supabase: {
    url: cleanSupabaseUrl,
    publishableKey: supabasePublishableKey,
    jwksUri: cleanSupabaseUrl
      ? `${cleanSupabaseUrl}/auth/v1/.well-known/jwks.json`
      : null,
    issuer: cleanSupabaseUrl
      ? `${cleanSupabaseUrl}/auth/v1`
      : null
  },

  // Direct PostgreSQL Database Connection & SSL Settings
  database: {
    url: (process.env.DATABASE_URL || '').trim(),
    sslCaCert: process.env.SUPABASE_DB_CA_CERT || null,
    sslCaPath: process.env.SUPABASE_DB_CA_PATH || null,
    sslRejectUnauthorized:
      process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'
  },

  // Geographic boundary configuration.
  // Strictly disabled until an approved boundary is supplied.
  enforceGeoRestriction: process.env.ENFORCE_GEO_RESTRICTION === 'true',

  // Target Geographic Area
  targetArea: {
    name: 'Bashundhara Residential Area (Bashundhara R/A)',
    city: 'Dhaka',
    country: 'Bangladesh',
    status: 'Pending (Awaiting approved boundary polygon)'
  }
};

module.exports = config;
