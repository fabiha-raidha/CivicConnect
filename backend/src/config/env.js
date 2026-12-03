const path = require('path');
const dotenv = require('dotenv');

// Load environment variables from .env file (checking both backend and root directories)
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// Clean Supabase Base URL (ensures trailing slashes are safely stripped)
const rawSupabaseUrl = process.env.SUPABASE_URL || '';
const cleanSupabaseUrl = rawSupabaseUrl.trim().replace(/\/+$/, '');

// Support modern SUPABASE_PUBLISHABLE_KEY with fallback to SUPABASE_ANON_KEY
const supabasePublishableKey = (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();

/**
 * Centralized Configuration Object
 */
const config = {
  port: parseInt(process.env.PORT || '5000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  clientUrl: process.env.CLIENT_URL || '*',

  // Supabase Configuration
  supabase: {
    url: cleanSupabaseUrl,
    publishableKey: supabasePublishableKey,
    // Asymmetric JWKS endpoint for cryptographic token verification (guaranteed single slash)
    jwksUri: cleanSupabaseUrl ? `${cleanSupabaseUrl}/auth/v1/.well-known/jwks.json` : null,
    // Expected token issuer
    issuer: cleanSupabaseUrl ? `${cleanSupabaseUrl}/auth/v1` : null
  },

  // Direct PostgreSQL Database Connection & SSL Settings
  database: {
    url: (process.env.DATABASE_URL || '').trim(),
    // CA Certificate string (PEM) or path to CA certificate file for strict server verification
    sslCaCert: process.env.SUPABASE_DB_CA_CERT || null,
    sslCaPath: process.env.SUPABASE_DB_CA_PATH || null,
    // Explicit opt-in override for early local development if CA cert is not yet downloaded
    // Must default to true in production or when CA is provided.
    sslRejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'
  },

  // Geographic boundary configuration (Strictly disabled until approved boundary is supplied)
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
