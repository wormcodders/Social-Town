/**
 * File upload utilities
 * Handles image resizing with Sharp and file storage
 */
if (!process.env.VIPS_CONCURRENCY) {
  process.env.VIPS_CONCURRENCY = '1';
}
const sharp = require('sharp');
if (typeof sharp.concurrency === 'function') sharp.concurrency(1);
if (typeof sharp.cache === 'function') sharp.cache(false);
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const config = require('../config');

// Ensure directories exist
const dirs = ['uploads/originals', 'uploads/thumbs', 'uploads/avatars'];
dirs.forEach(dir => {
  const fullPath = path.join(config.UPLOADS_DIR, dir.replace('uploads/', ''));
  if (!fs.existsSync(fullPath)) {
    fs.mkdirSync(fullPath, { recursive: true });
  }
});

/**
 * Generate unique filename with optional forced extension
 */
function generateFilename(originalName, prefix = '', forceExt = null) {
  const ext = forceExt || path.extname(originalName).toLowerCase() || '.jpg';
  const timestamp = Date.now();
  const random = crypto.randomBytes(8).toString('hex');
  return `${prefix}${timestamp}-${random}${ext}`;
}

/**
 * Automatically convert any image buffer (PNG, WebP, GIF, HEIC, TIFF, BMP, etc.)
 * into an optimized JPEG (.jpg) buffer in memory.
 * Handles transparency by flattening onto a clean white background.
 *
 * @param {Buffer} buffer - Raw image buffer
 * @param {string} originalName - Original filename
 * @param {object} options - Options: { quality, width, height, fit }
 * @returns {Promise<{ buffer: Buffer, filename: string, mimeType: string, width: number, height: number }>}
 */
async function convertToJpg(buffer, originalName = 'image.jpg', options = {}) {
  const quality = options.quality || 88;
  let pipeline = sharp(buffer);

  if (options.width || options.height) {
    pipeline = pipeline.resize(options.width, options.height, {
      fit: options.fit || 'inside',
      withoutEnlargement: options.withoutEnlargement !== undefined ? options.withoutEnlargement : true,
    });
  }

  // Handle transparent PNG/WebP/GIF by flattening onto white background
  pipeline = pipeline.flatten({ background: { r: 255, g: 255, b: 255 } });

  const convertedBuffer = await pipeline
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();

  const metadata = await sharp(convertedBuffer).metadata();
  const baseName = path.basename(originalName, path.extname(originalName)) || 'image';
  const jpgFilename = `${baseName}.jpg`;

  return {
    buffer: convertedBuffer,
    filename: jpgFilename,
    mimeType: 'image/jpeg',
    width: metadata.width,
    height: metadata.height,
  };
}

/**
 * Remove a connected outer plain-white background from an opaque RGBA pixel buffer
 * using border flood-fill, leaving interior white shapes untouched.
 */
function stripConnectedWhiteBackground(raw, width, height) {
  const isNearWhite = (idx) => {
    const r = raw[idx];
    const g = raw[idx + 1];
    const b = raw[idx + 2];
    const a = raw[idx + 3];
    return a > 200 && r >= 240 && g >= 240 && b >= 240;
  };

  // Skip if image already uses transparency at any corner
  const cornerCoords = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  let transparentCorners = 0;
  let whiteCorners = 0;
  for (const [cx, cy] of cornerCoords) {
    const idx = (cy * width + cx) * 4;
    if (raw[idx + 3] < 200) transparentCorners++;
    else if (isNearWhite(idx)) whiteCorners++;
  }
  if (transparentCorners > 0 || whiteCorners < 2) {
    return false;
  }

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const tryEnqueue = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const pos = y * width + x;
    if (visited[pos]) return;
    const idx = pos * 4;
    if (isNearWhite(idx)) {
      visited[pos] = 1;
      queue[tail++] = pos;
    }
  };

  // Seed flood-fill from all four outer borders
  for (let x = 0; x < width; x++) {
    tryEnqueue(x, 0);
    tryEnqueue(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    tryEnqueue(0, y);
    tryEnqueue(width - 1, y);
  }

  while (head < tail) {
    const pos = queue[head++];
    const idx = pos * 4;
    raw[idx + 3] = 0;

    const x = pos % width;
    const y = (pos - x) / width;
    tryEnqueue(x + 1, y);
    tryEnqueue(x - 1, y);
    tryEnqueue(x, y + 1);
    tryEnqueue(x, y - 1);
  }

  return tail > 0;
}

/**
 * Convert an uploaded icon (PNG, WebP, GIF, SVG, etc.) into a crisp transparent PNG (.png) buffer
 * without flattening onto a white background.
 */
async function convertToTransparentPng(buffer, originalName = 'icon.png', options = {}) {
  const size = options.size || 256;
  const ext = path.extname(originalName).toLowerCase();
  const inputOptions = ext === '.svg' ? { density: 300 } : {};

  const { data: raw, info } = await sharp(buffer, inputOptions)
    .ensureAlpha()
    .resize(size, size, {
      fit: options.fit || 'inside',
      withoutEnlargement: ext === '.svg' ? false : true,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  stripConnectedWhiteBackground(raw, info.width, info.height);

  const convertedBuffer = await sharp(raw, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();

  const baseName = path.basename(originalName, path.extname(originalName)) || 'icon';
  const pngFilename = `${baseName}.png`;

  return {
    buffer: convertedBuffer,
    filename: pngFilename,
    mimeType: 'image/png',
    width: info.width,
    height: info.height,
  };
}

/**
 * Save a transparent PNG icon directly to local uploads/avatars/ without white background flattening.
 */
async function processTransparentIcon(buffer, originalName = 'icon.png') {
  const finalFilename = generateFilename(originalName, 'icon-', '.png');
  const dir = path.join(config.UPLOADS_DIR, 'avatars');
  const { buffer: pngBuffer, width, height } = await convertToTransparentPng(buffer, originalName, { size: 256 });

  await fs.promises.writeFile(path.join(dir, finalFilename), pngBuffer);
  return {
    filename: finalFilename,
    url: `/uploads/avatars/${finalFilename}`,
    width,
    height,
  };
}

/**
 * Process and save image to local memory/disk in JPG format only
 * @param {Buffer} buffer - Image buffer
 * @param {string} type - 'original', 'thumb', 'avatar'
 * @param {string} originalName - Original filename
 * @returns {Promise<{filename: string, url: string, width: number, height: number}>}
 */
async function processImage(buffer, type = 'original', originalName = 'image.jpg') {
  const finalFilename = generateFilename(originalName, `${type}-`, '.jpg');
  const subdir = type === 'thumb' ? 'thumbs' : type === 'avatar' ? 'avatars' : 'originals';
  const dir = path.join(config.UPLOADS_DIR, subdir);

  let processedBuffer;

  // Process based on type - ALL images are converted and saved as .jpg
  if (type === 'thumb') {
    // Resize to thumb dimensions (400px max, maintain aspect)
    processedBuffer = await sharp(buffer)
      .resize(400, 400, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer();

  } else if (type === 'avatar') {
    // Resize and crop to square avatar (200x200)
    processedBuffer = await sharp(buffer)
      .resize(200, 200, {
        fit: 'cover',
        position: 'center',
      })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();

  } else {
    // Original photo: convert to high quality JPEG format (.jpg)
    processedBuffer = await sharp(buffer)
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer();
  }

  // Always get final metadata for width/height
  const metadata = await sharp(processedBuffer).metadata();

  // Write file as .jpg
  await fs.promises.writeFile(
    path.join(dir, finalFilename),
    processedBuffer
  );

  // Generate URL path
  const url = `/uploads/${subdir}/${finalFilename}`;

  return {
    filename: finalFilename,
    url,
    width: metadata?.width,
    height: metadata?.height,
  };
}

/**
 * Delete uploaded file
 */
async function deleteFile(url) {
  if (!url) return;

  // Extract path from URL
  const relativePath = url.replace('/uploads/', '');
  const filepath = path.join(config.UPLOADS_DIR, relativePath);

  try {
    if (fs.existsSync(filepath)) {
      await fs.promises.unlink(filepath);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('Failed to delete file:', filepath, err.message);
    }
  }
}

/**
 * Get image info without saving
 */
async function getImageInfo(buffer) {
  try {
    const metadata = await sharp(buffer).metadata();
    return {
      width: metadata.width,
      height: metadata.height,
      format: metadata.format,
      size: buffer.length,
    };
  } catch (err) {
    return null;
  }
}

/**
 * Validate file type
 */
function isValidImageType(mimetype) {
  const validTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/heic',
    'image/heif',
    'image/bmp',
    'image/tiff',
  ];
  return validTypes.includes(mimetype);
}

/**
 * Validate video type
 */
function isValidVideoType(mimetype) {
  const validTypes = [
    'video/mp4',
    'video/webm',
    'video/quicktime',
  ];
  return validTypes.includes(mimetype);
}

module.exports = {
  convertToJpg,
  convertToTransparentPng,
  processImage,
  processTransparentIcon,
  deleteFile,
  getImageInfo,
  isValidImageType,
  isValidVideoType,
  generateFilename,
};