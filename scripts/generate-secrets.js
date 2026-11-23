/**
 * Generate cryptographically secure random secrets for production deployment.
 * Usage: node scripts/generate-secrets.js
 */

const crypto = require('crypto');

function generateSecret(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

console.log('='.repeat(65));
console.log('🔐 PRODUCTION SECRETS GENERATOR');
console.log('='.repeat(65));
console.log('\nCopy and paste these directly into your Render.com Environment Variables:\n');

const jwtSecret = generateSecret(32);
const adminSecret = generateSecret(32);
const csrfSecret = generateSecret(32);

console.log(`JWT_SECRET=${jwtSecret}`);
console.log(`ADMIN_JWT_SECRET=${adminSecret}`);
console.log(`CSRF_SECRET=${csrfSecret}`);

console.log('\n' + '='.repeat(65));
console.log('💡 Keep these values secret and never commit them to public Git repositories!');
console.log('='.repeat(65));
