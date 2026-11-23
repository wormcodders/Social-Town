const { describe, it } = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const { convertToJpg, processImage, isValidImageType } = require('../server/utils/upload');
const config = require('../server/config');

describe('Automatic JPG Image Conversion in Memory', () => {
  it('should validate image mime types including JPG, PNG, WebP, GIF, BMP, TIFF', () => {
    assert.strictEqual(isValidImageType('image/jpeg'), true);
    assert.strictEqual(isValidImageType('image/jpg'), true);
    assert.strictEqual(isValidImageType('image/png'), true);
    assert.strictEqual(isValidImageType('image/webp'), true);
    assert.strictEqual(isValidImageType('image/gif'), true);
    assert.strictEqual(isValidImageType('image/bmp'), true);
    assert.strictEqual(isValidImageType('image/tiff'), true);
    assert.strictEqual(isValidImageType('application/pdf'), false);
    assert.strictEqual(isValidImageType('text/plain'), false);
  });

  it('should convert a PNG buffer with transparency to an optimized JPEG buffer in memory', async () => {
    // Generate a test PNG buffer with alpha channel
    const pngBuffer = await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 0.5 }
      }
    }).png().toBuffer();

    const result = await convertToJpg(pngBuffer, 'test_avatar.png', { width: 200, height: 200, fit: 'cover' });
    assert.ok(result.buffer);
    assert.strictEqual(result.mimeType, 'image/jpeg');
    assert.strictEqual(result.filename.endsWith('.jpg'), true);

    const meta = await sharp(result.buffer).metadata();
    assert.strictEqual(meta.format, 'jpeg');
    assert.strictEqual(meta.channels, 3); // RGBA flattened to RGB
  });

  it('should convert a WebP buffer to JPEG buffer in memory', async () => {
    const webpBuffer = await sharp({
      create: {
        width: 50,
        height: 50,
        channels: 3,
        background: { r: 0, g: 128, b: 255 }
      }
    }).webp().toBuffer();

    const result = await convertToJpg(webpBuffer, 'sample_photo.webp');
    assert.ok(result.buffer);
    assert.strictEqual(result.filename, 'sample_photo.jpg');
    assert.strictEqual(result.mimeType, 'image/jpeg');

    const meta = await sharp(result.buffer).metadata();
    assert.strictEqual(meta.format, 'jpeg');
  });

  it('should save original and thumb uploads strictly as .jpg files on disk', async () => {
    const pngBuffer = await sharp({
      create: {
        width: 300,
        height: 200,
        channels: 4,
        background: { r: 50, g: 200, b: 50, alpha: 1 }
      }
    }).png().toBuffer();

    const orig = await processImage(pngBuffer, 'original', 'user_photo.png');
    const thumb = await processImage(pngBuffer, 'thumb', 'user_photo.png');
    const avatar = await processImage(pngBuffer, 'avatar', 'user_avatar.png');

    assert.strictEqual(orig.filename.endsWith('.jpg'), true);
    assert.strictEqual(thumb.filename.endsWith('.jpg'), true);
    assert.strictEqual(avatar.filename.endsWith('.jpg'), true);

    assert.strictEqual(orig.url.endsWith('.jpg'), true);
    assert.strictEqual(thumb.url.endsWith('.jpg'), true);
    assert.strictEqual(avatar.url.endsWith('.jpg'), true);

    // Verify files on disk are valid JPEGs
    const origPath = path.join(config.UPLOADS_DIR, 'originals', orig.filename);
    const thumbPath = path.join(config.UPLOADS_DIR, 'thumbs', thumb.filename);
    const avatarPath = path.join(config.UPLOADS_DIR, 'avatars', avatar.filename);

    assert.strictEqual(fs.existsSync(origPath), true);
    assert.strictEqual(fs.existsSync(thumbPath), true);
    assert.strictEqual(fs.existsSync(avatarPath), true);

    const origMeta = await sharp(origPath).metadata();
    assert.strictEqual(origMeta.format, 'jpeg');

    // Clean up test files
    try { await fs.promises.unlink(origPath); } catch (_) {}
    try { await fs.promises.unlink(thumbPath); } catch (_) {}
    try { await fs.promises.unlink(avatarPath); } catch (_) {}
  });
});
