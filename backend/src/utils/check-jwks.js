/**
 * CivicConnect Live JWKS Diagnostic Tool
 * Inspects the remote Supabase JWKS endpoint to determine the active signing algorithm.
 * Strictly avoids logging or exposing any private credentials or secrets.
 *
 * Usage:
 *   node backend/src/utils/check-jwks.js
 */

const config = require('../config/env');

async function runDiagnostic() {
  console.log('===============================================================');
  console.log(' CivicConnect Supabase JWKS & Asymmetric Signing Diagnostic');
  console.log('===============================================================\n');

  const supabaseUrl = config.supabase.url;
  const jwksUri = config.supabase.jwksUri;

  console.log('1. Configuration Check:');
  console.log('   - SUPABASE_URL configured :', Boolean(supabaseUrl));
  if (supabaseUrl) {
    console.log('   - Derived JWKS URI        :', jwksUri);
    console.log('   - Derived Issuer          :', config.supabase.issuer);
  } else {
    console.log('\n❌ [RESULT]: SUPABASE_URL is not set in environment or .env.');
    console.log('   Please configure SUPABASE_URL (e.g., https://your-project.supabase.co) to run live check.');
    console.log('===============================================================\n');
    return;
  }

  console.log('\n2. Fetching Remote JWKS from Supabase...');
  try {
    const startTime = Date.now();
    const res = await fetch(jwksUri, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'CivicConnect-JWKS-Diagnostic/1.0'
      }
    });

    const elapsed = Date.now() - startTime;
    console.log(`   - HTTP Status             : ${res.status} ${res.statusText} (${elapsed}ms)`);
    console.log(`   - Content-Type            : ${res.headers.get('content-type')}`);

    if (!res.ok) {
      console.log(`\n❌ [ERROR]: Server returned non-200 status code: ${res.status}`);
      return;
    }

    const jwks = await res.json();

    console.log('\n3. JWKS Payload Analysis:');
    if (!jwks || !Array.isArray(jwks.keys)) {
      console.log('   - Structure               : Malformed (Missing "keys" array)');
      return;
    }

    console.log(`   - Keys Detected           : ${jwks.keys.length}`);

    if (jwks.keys.length === 0) {
      console.log('\n⚠️  [DIAGNOSTIC FINDING: EMPTY KEY SET]');
      console.log('   The remote JWKS endpoint returned 0 keys: {"keys": []}.');
      console.log('   Technical Explanation:');
      console.log('   This indicates your Supabase project may currently be configured with Legacy Symmetric Signing (HS256).');
      console.log('   Symmetric HMAC secrets cannot be published publicly over JWKS.');
      console.log('   Action Required: Check your Supabase Project Settings -> Auth -> JWT Settings to confirm');
      console.log('   whether Asymmetric signing (RS256 / ECC) is enabled or if HS256 is active.');
    } else {
      console.log('\n✅ [DIAGNOSTIC FINDING: ASYMMETRIC SIGNING ACTIVE]');
      console.log('   The remote JWKS endpoint is actively publishing public signing keys:');
      jwks.keys.forEach((key, idx) => {
        console.log(`   Key #${idx + 1}:`);
        console.log(`     - Key ID (kid)          : ${key.kid || 'Not specified'}`);
        console.log(`     - Key Type (kty)        : ${key.kty || 'Not specified'}`);
        console.log(`     - Algorithm (alg)       : ${key.alg || 'Unspecified (Permits JWKS-declared algorithms)'}`);
        console.log(`     - Intended Use (use)    : ${key.use || 'sig'}`);
      });
      console.log('\n   Confirmation:');
      console.log('   Your project is compatible with CivicConnect asymmetric verification using jose.createRemoteJWKSet().');
    }
  } catch (err) {
    console.error('\n❌ [FETCH ERROR]: Failed to connect to JWKS endpoint:', err.message);
  }

  console.log('\n===============================================================');
}

runDiagnostic().catch((err) => {
  console.error('[DIAGNOSTIC FATAL]:', err);
  process.exit(1);
});
