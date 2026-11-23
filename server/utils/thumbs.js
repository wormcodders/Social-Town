/**
 * Thumbnail generation utility using Sharp
 * Creates 480px and 1080px thumbnails with WebP conversion
 */

const sharp = require('sharp');
const path = require('path');
const fs = require('fs');
const config = require('../config');

const THUMB_SIZES = {
  small: 480,
  large: 1080,
};

const QUALITY = {
  small: 70,
  large: 80,
};

/**
 * Generate thumbnail from an image file
 * @param {string} inputPath - Path to the source image
 * @param {string} outputPath - Path for the thumbnail
 * @param {number} size - Target size (width)
 * @param {number} quality - JPEG/WebP quality (0-100)
 * @returns {Promise<{width: number, height: number, size: number}>}
 */
async function generateThumbnail(inputPath, outputPath, size, quality = 70) {
  const metadata = await sharp(inputPath).metadata();
  
  // Calculate aspect-ratio-preserving dimensions
  const width = Math.min(metadata.width, size);
  const height = Math.round(metadata.height * (width / metadata.width));

  const result = await sharp(inputPath)
    .resize(width, height, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality })
    .toFile(outputPath);

  return {
    width: result.width,
    height: result.height,
    size: result.size,
  };
}

/**
 * Process an uploaded image - generate both small and large thumbnails
 * @param {string} originalPath - Path to the original uploaded file
 * @param {string} filename - Original filename (without extension)
 * @returns {Promise<{small: string, large: string}>} - Paths to generated thumbnails
 */
async function processImage(originalPath, filename) {
  const thumbsDir = path.join(config.UPLOAD_DIR, 'thumbs');
  
  // Ensure thumbs directory exists
  if (!fs.existsSync(thumbsDir)) {
    fs.mkdirSync(thumbsDir, { recursive: true });
  }

  const baseName = path.parse(filename).name;
  
  // Generate small thumbnail (480px)
  const smallPath = path.join(thumbsDir, `${baseName}_480.webp`);
  await generateThumbnail(
    originalPath,
    smallPath,
    THUMB_SIZES.small,
    QUALITY.small
  );

  // Generate large thumbnail (1080px)
  const largePath = path.join(thumbsDir, `${baseName}_1080.webp`);
  await generateThumbnail(
    originalPath,
    largePath,
    THUMB_SIZES.large,
    QUALITY.large
  );

  return {
    small: `/uploads/thumbs/${path.basename(smallPath)}`,
    large: `/uploads/thumbs/${path.basename(largePath)}`,
  };
}

/**
 * Generate a video poster frame from the first frame
 * Uses canvas-based approach as fallback when ffmpeg is unavailable
 * @param {string} videoPath - Path to the video file
 * @param {string} outputPath - Path for the poster image
 * @returns {Promise<boolean>} - True if poster was generated
 */
async function generateVideoPoster(videoPath, outputPath) {
  // Try to use ffmpeg if available
  const { execSync } = require('child_process');
  
  try {
    // Check if ffmpeg is available
    execSync('ffmpeg -version', { stdio: 'ignore' });
    
    // ffmpeg is available - extract first frame
    const timestamp = '00:00:01'; // 1 second in
    execSync(
      `ffmpeg -y -i "${videoPath}" -ss ${timestamp} -vframes 1 -q:v 2 "${outputPath}"`,
      { stdio: 'ignore' }
    );
    
    return fs.existsSync(outputPath);
  } catch (e) {
    // ffmpeg not available - create a placeholder gradient image
    console.warn('ffmpeg not available, creating placeholder video thumbnail');
    
    try {
      // Create a gradient placeholder using sharp
      const width = 640;
      const height = 360;
      
      // Create a simple dark gradient placeholder
      const svg = `
        <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" style="stop-color:#1a1a2e;stop-opacity:1" />
              <stop offset="100%" style="stop-color:#16213e;stop-opacity:1" />
            </linearGradient>
          </defs>
          <rect width="100%" height="100%" fill="url(#grad)"/>
          <polygon points="${width/2-30},${height/2-20} ${width/2+30},${height/2} ${width/2-30},${height/2+20}" fill="white" opacity="0.9"/>
          <circle cx="${width/2}" cy="${height/2}" r="50" fill="none" stroke="white" stroke-width="3" opacity="0.5"/>
        </svg>
      `;
      
      await sharp(Buffer.from(svg))
        .jpeg({ quality: 80 })
        .toFile(outputPath);
      
      return true;
    } catch (err) {
      console.error('Failed to create video placeholder:', err);
      return false;
    }
  }
}

/**
 * Clean up generated thumbnails for a file
 * @param {string} filename - Original filename (without extension)
 */
async function cleanupThumbnails(filename) {
  const thumbsDir = path.join(config.UPLOAD_DIR, 'thumbs');
  const baseName = path.parse(filename).name;
  
  const patterns = [
    `${baseName}_480.webp`,
    `${baseName}_1080.webp`,
  ];

  for (const pattern of patterns) {
    const filePath = path.join(thumbsDir, pattern);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
}

module.exports = {
  generateThumbnail,
  processImage,
  generateVideoPoster,
  cleanupThumbnails,
  THUMB_SIZES,
  QUALITY,
};