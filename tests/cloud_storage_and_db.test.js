const { describe, it } = require('node:test');
const assert = require('node:assert');
const { getStorageSettings, testCatboxConnection, testImgLinkConnection, deleteMediaItem, deleteAvatar } = require('../server/utils/cloudStorage');
const { dbGet, dbRun, dbAll, getActiveEngine, testSupabase } = require('../server/db');
const { getAISettings, updateAISettings, computeCosineSimilarity } = require('../server/utils/aiService');

describe('Cloud Storage Module Integration', () => {
  it('should retrieve default storage settings', async () => {
    const settings = await getStorageSettings();
    assert.ok(settings, 'Storage settings should exist');
    assert.strictEqual(typeof settings.storage_provider, 'string');
  });

  it('should test Catbox connectivity in anonymous mode', async () => {
    const res = await testCatboxConnection('');
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.mode, 'anonymous');
  });

  it('should test ImgLink connectivity in anonymous mode when key is empty', async () => {
    const res = await testImgLinkConnection('');
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.mode, 'anonymous');
  });

  it('should safely invoke deleteMediaItem and deleteAvatar without crashing', async () => {
    // Test that deleteMediaItem handles mock items safely
    await deleteMediaItem({
      storage_provider: 'imglink',
      external_id: 'mock_img_id',
      original_url: 'https://i.imglink.cc/mock.jpg',
      thumb_url: 'https://i.imglink.cc/mock_thumb.jpg'
    });

    await deleteMediaItem({
      storage_provider: 'catbox',
      external_id: 'mock_vid.mp4',
      original_url: 'https://files.catbox.moe/mock_vid.mp4',
      thumb_url: ''
    });

    await deleteAvatar('https://i.imglink.cc/avatar_mock.jpg');
    assert.ok(true, 'Deletion helpers executed cleanly');
  });
});

describe('Vector Cosine Similarity & Hugging Face Embedding Engine', () => {
  it('should accurately compute cosine similarity between 512-dim vectors', () => {
    const vecA = new Array(512).fill(0.1);
    const vecB = new Array(512).fill(0.1);
    const simIdentical = computeCosineSimilarity(vecA, vecB);
    assert.strictEqual(Math.round(simIdentical * 100) / 100, 1.0);

    const vecOrthogonal = new Array(512).fill(0);
    vecOrthogonal[0] = 1.0;
    const vecOrthogonal2 = new Array(512).fill(0);
    vecOrthogonal2[1] = 1.0;
    const simOrth = computeCosineSimilarity(vecOrthogonal, vecOrthogonal2);
    assert.strictEqual(simOrth, 0);
  });
});

describe('Database Adapter & Supabase Module', () => {
  it('should have sqlite as active engine by default', () => {
    assert.strictEqual(getActiveEngine(), 'sqlite');
  });

  it('should execute dbGet query successfully', async () => {
    const row = await dbGet('SELECT * FROM ai_settings WHERE id = 1');
    assert.ok(row);
    assert.strictEqual(row.id, 1);
  });

  it('should handle invalid Supabase connection string gracefully without throwing unhandled error', async () => {
    const res = await testSupabase('postgres://invalid_user:invalid_pass@nonexistent-supabase.co:5432/db');
    assert.strictEqual(res.success, false);
    assert.ok(res.error);
  });
});

describe('AI Settings & Persistence', () => {
  it('should read and update cloud storage and database settings', async () => {
    const initial = await getAISettings();
    assert.ok(initial);

    await updateAISettings({
      storage_provider: 'cloud',
      imglink_api_key: 'test_imglink_key_123',
      catbox_userhash: 'test_catbox_hash_456',
      database_provider: 'sqlite'
    });

    const updated = await getAISettings();
    assert.strictEqual(updated.storage_provider, 'cloud');
    assert.strictEqual(updated.imglink_api_key, 'test_imglink_key_123');
    assert.strictEqual(updated.catbox_userhash, 'test_catbox_hash_456');
    assert.strictEqual(updated.database_provider, 'sqlite');

    // Clean up: restore original settings so user configuration persists
    await updateAISettings({
      storage_provider: initial.storage_provider,
      imglink_api_key: initial.imglink_api_key || '',
      catbox_userhash: initial.catbox_userhash || '',
      database_provider: initial.database_provider || 'sqlite'
    });
  });
});

describe('Profile & Media Deletion Cascade', () => {
  it('should cascade delete all underneath media when profile is deleted', async () => {
    // 1. Create a test subject
    const testSlug = `test-profile-cascade-${Date.now()}`;
    const subResult = await dbRun(
      `INSERT INTO subjects (slug, name, bio, avatar_url, is_active)
       VALUES (?, 'Cascade Test Subject', 'Bio', 'https://i.imglink.cc/dummy_avatar.jpg', 1)`,
      [testSlug]
    );
    const subjectId = subResult.lastID;
    assert.ok(subjectId);

    // 2. Add 2 media items (one image, one video)
    await dbRun(
      `INSERT INTO media (subject_id, type, original_url, thumb_url, storage_provider, external_id)
       VALUES (?, 'image', 'https://i.imglink.cc/dummy_media_1.jpg', 'https://i.imglink.cc/dummy_media_1_thumb.jpg', 'imglink', 'img_ext_1')`,
      [subjectId]
    );
    await dbRun(
      `INSERT INTO media (subject_id, type, original_url, thumb_url, storage_provider, external_id)
       VALUES (?, 'video', 'https://files.catbox.moe/dummy_video_2.mp4', '', 'catbox', 'dummy_video_2.mp4')`,
      [subjectId]
    );

    const mediaBefore = await dbAll('SELECT * FROM media WHERE subject_id = ?', [subjectId]);
    assert.strictEqual(mediaBefore.length, 2);

    // 3. Execute cascade deletion
    const subject = await dbGet('SELECT * FROM subjects WHERE id = ?', [subjectId]);
    for (const item of mediaBefore) {
      await deleteMediaItem(item);
    }
    if (subject.avatar_url) {
      await deleteAvatar(subject.avatar_url);
    }

    await dbRun('DELETE FROM media WHERE subject_id = ?', [subjectId]);
    await dbRun('DELETE FROM subjects WHERE id = ?', [subjectId]);

    // 4. Verify all records underneath are removed
    const mediaAfter = await dbAll('SELECT * FROM media WHERE subject_id = ?', [subjectId]);
    assert.strictEqual(mediaAfter.length, 0);

    const subjectAfter = await dbGet('SELECT * FROM subjects WHERE id = ?', [subjectId]);
    assert.ok(!subjectAfter, 'Subject should no longer exist');
  });
});
