require('dotenv').config();
const bcrypt = require('bcryptjs');
const { dbAll, dbRun, dbGet } = require('./db');

async function seed() {
  console.log('🌱 Seeding database...');

  // Clear existing data (in correct order for foreign keys)
  await dbRun('DELETE FROM comments');
  await dbRun('DELETE FROM likes');
  await dbRun('DELETE FROM media');
  await dbRun('DELETE FROM subjects');
  await dbRun('DELETE FROM users');
  await dbRun('DELETE FROM admins');

  // Reset auto-increment
  await dbRun('DELETE FROM sqlite_sequence');

  // Create default admin
  const adminPassword = bcrypt.hashSync('admin123', 10);
  await dbRun(
    'INSERT INTO admins (username, password_hash) VALUES (?, ?)',
    ['admin', adminPassword]
  );
  console.log('✅ Admin created: admin / admin123');

  // Create sample users
  const userPassword = bcrypt.hashSync('user123', 10);
  const users = [
    { username: 'sarah_photos', email: 'sarah@example.com', bio: 'Photography enthusiast' },
    { username: 'mike_captures', email: 'mike@example.com', bio: 'Capturing moments' },
    { username: 'emma_art', email: 'emma@example.com', bio: 'Digital artist' },
  ];

  for (const user of users) {
    await dbRun(
      'INSERT INTO users (username, email, password_hash, bio) VALUES (?, ?, ?, ?)',
      [user.username, user.email, userPassword, user.bio]
    );
    console.log(`✅ User created: ${user.username}`);
  }

  // Create sample subjects
  const subjects = [
    { slug: 'nature-walk', name: 'Nature Walk', bio: 'Exploring nature through my lens' },
    { slug: 'urban-explore', name: 'Urban Explorer', bio: 'City streets and architectural marvels' },
    { slug: 'portrait-series', name: 'Portrait Series', bio: 'Faces and stories' },
  ];

  for (const subject of subjects) {
    await dbRun(
      'INSERT INTO subjects (slug, name, bio) VALUES (?, ?, ?)',
      [subject.slug, subject.name, subject.bio]
    );
    console.log(`✅ Subject created: ${subject.name}`);
  }

  console.log(`
╔══════════════════════════════════════════════════════════╗
║  🎬 Database seeded successfully!                         ║
║                                                          ║
║  Admin credentials:                                      ║
║    Username: admin                                       ║
║    Password: admin123                                    ║
║                                                          ║
║  User credentials (any of these):                        ║
║    Username: sarah_photos / Password: user123            ║
║    Username: mike_captures / Password: user123           ║
║    Username: emma_art / Password: user123                ║
╚══════════════════════════════════════════════════════════╝
  `);
}

seed().catch((err) => {
  console.error('❌ Seeding failed:', err);
  process.exit(1);
});