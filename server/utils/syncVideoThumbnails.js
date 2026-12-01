const { dbAll, dbRun, dbGet } = require('../db');
const { extractVideoFirstFrame } = require('./aiService');
const cloudStorage = require('./cloudStorage');
const fs = require('fs');
const path = require('path');

async function syncAllVideoThumbnails() {
  const videos = await dbAll(`
    SELECT id, subject_id, type, original_url, thumb_url, storage_provider
    FROM media
    WHERE type = 'video' OR original_url LIKE '%.mp4' OR original_url LIKE '%.webm'
  `);

  console.log(`[syncVideoThumbnails] Found ${videos.length} videos to verify...`);

  const settings = await dbGet('SELECT storage_provider, imglink_api_key FROM ai_settings WHERE id = 1');
  const isCloud = settings?.storage_provider === 'cloud';

  for (const video of videos) {
    console.log(`\nProcessing video ID ${video.id}: ${video.original_url}`);
    const tempOutputDir = isCloud ? require('os').tmpdir() : null;
    const frameResult = extractVideoFirstFrame(video.original_url, tempOutputDir);
    if (!frameResult || !frameResult.filePath || !fs.existsSync(frameResult.filePath)) {
      console.warn(`Could not extract first frame for video ${video.id}`);
      continue;
    }

    let finalThumbUrl = frameResult.url;
    if (isCloud) {
      try {
        const frameBuf = await fs.promises.readFile(frameResult.filePath);
        const fileName = path.basename(frameResult.filePath);
        const cloudRes = await cloudStorage.uploadImageToImgLink(frameBuf, fileName, 'image/jpeg');
        if (cloudRes && (cloudRes.thumb_url || cloudRes.url)) {
          finalThumbUrl = cloudRes.thumb_url || cloudRes.url;
          console.log(`Uploaded first frame to ImgLink: ${finalThumbUrl}`);
        }
      } catch (err) {
        console.warn(`Cloud upload failed for video ${video.id}, using local frame URL:`, err.message);
      } finally {
        await fs.promises.unlink(frameResult.filePath).catch(() => {});
      }
    }

    await dbRun('UPDATE media SET thumb_url = ? WHERE id = ?', [finalThumbUrl, video.id]);
    console.log(`Updated video ${video.id} thumb_url -> ${finalThumbUrl}`);
  }

  console.log('\n[syncVideoThumbnails] Complete!');
}

if (require.main === module) {
  syncAllVideoThumbnails().then(() => process.exit(0)).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { syncAllVideoThumbnails };
