const { dbRun } = require('./db');
async function seedMedia() {
  await dbRun("INSERT INTO media (subject_id, type, original_url, thumb_url, caption) VALUES (1, 'image', 'test1.jpg', 'test-thumb1.jpg', 'Test Image 1')");
  await dbRun("INSERT INTO media (subject_id, type, original_url, thumb_url, caption) VALUES (1, 'image', 'test2.jpg', 'test-thumb2.jpg', 'Test Image 2')");
  console.log('Dummy media inserted');
}
seedMedia().catch(console.error);
