/**
 * Script to create or update an Admin user with a strong/difficult password.
 * 
 * Usage:
 *   node scripts/create-admin.js <username> <password>
 *   node scripts/create-admin.js <username> --generate
 *   node scripts/create-admin.js
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../server/db');

function generateDifficultPassword(length = 20) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*()-_=+[]{}|;:,.<>?';
  const all = upper + lower + digits + symbols;

  // Ensure at least one character from each set
  let pwd = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)],
  ];

  for (let i = 4; i < length; i++) {
    pwd.push(all[crypto.randomInt(all.length)]);
  }

  // Shuffle securely
  for (let i = pwd.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [pwd[i], pwd[j]] = [pwd[j], pwd[i]];
  }

  return pwd.join('');
}

async function main() {
  const args = process.argv.slice(2);
  let username = args[0] ? args[0].trim() : 'admin';
  let password = args[1] ? args[1].trim() : null;

  if (!password || password === '--generate' || password === '-g') {
    password = generateDifficultPassword(20);
    console.log('⚡ Generated a secure difficult password.');
  }

  if (password.length < 8) {
    console.error('❌ Error: Password must be at least 8 characters long for strong security.');
    process.exit(1);
  }

  // Wait for database connection to be fully ready
  await db.waitForBoot();
  const engine = db.getActiveEngine();

  console.log('='.repeat(65));
  console.log('👑 ADMIN ACCOUNT MANAGER');
  console.log('='.repeat(65));
  console.log(`📡 Database Engine: ${engine.toUpperCase()}`);

  const hashedPassword = await bcrypt.hash(password, 10);

  // Check if admin already exists
  const existing = await db.dbGet(
    'SELECT id, username FROM admins WHERE LOWER(username) = LOWER(?)',
    [username]
  );

  if (existing) {
    await db.dbRun(
      'UPDATE admins SET password_hash = ?, username = ? WHERE id = ?',
      [hashedPassword, username, existing.id]
    );
    console.log(`\n✅ Successfully updated existing admin: "${username}" (ID: ${existing.id})`);
  } else {
    await db.dbRun(
      'INSERT INTO admins (username, password_hash) VALUES (?, ?)',
      [username, hashedPassword]
    );
    console.log(`\n✅ Successfully created new admin: "${username}"`);
  }

  console.log('\n' + '-'.repeat(65));
  console.log('📋 ADMIN CREDENTIALS:');
  console.log(`   Username: ${username}`);
  console.log(`   Password: ${password}`);
  console.log('-'.repeat(65));
  console.log('\n💡 Tip for Render.com deployment:');
  console.log('   Add these environment variables to your Render dashboard to keep them synced:');
  console.log(`   ADMIN_USER=${username}`);
  console.log(`   ADMIN_PASSWORD=${password}`);
  console.log('='.repeat(65));

  process.exit(0);
}

main().catch(err => {
  console.error('❌ Error creating admin:', err);
  process.exit(1);
});
