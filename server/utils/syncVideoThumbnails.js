const { dbAll, dbRun, dbGet } = require('../db');
const { extractVideoFirstFrame } = require('./aiService');
const cloudStorage = require('./cloudStorage');
const fs = require('fs');
const path = require('path');

async function syncAllVideoThumbnails() {
  const videos = await dbAll(`
    SELECT m.id, m.subject_id, m.type, m.original_url, m.thumb_url, m.storage_provider,
           s.name as subject_name, s.imglink_account_id, s.imglink_folder_name
    FROM media m
    LEFT JOIN subjects s ON s.id = m.subject_id
    WHERE m.type = 'video' OR m.original_url LIKE '%.mp4' OR m.original_url LIKE '%.webm'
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
    let posterAccountId = '';
    if (isCloud) {
      try {
        const frameBuf = await fs.promises.readFile(frameResult.filePath);
        const fileName = path.basename(frameResult.filePath);
        let cloudRes;
        if (video.subject_id) {
          const ctx = await cloudStorage.resolveImgLinkContextForSubject({
            id: video.subject_id,
            name: video.subject_name || '',
            imglink_account_id: video.imglink_account_id || '',
            imglink_folder_name: video.imglink_folder_name || ''
          });
          cloudRes = await cloudStorage.uploadImageToImgLink(
            frameBuf,
            fileName,
            'image/jpeg',
            ctx.apiKey,
            ctx.folderName,
            3,
            { accountId: ctx.accountId, subjectId: video.subject_id, itemType: 'video_thumb' }
          );
        } else {
          cloudRes = await cloudStorage.uploadImageToImgLink(frameBuf, fileName, 'image/jpeg');
        }
        if (cloudRes && (cloudRes.thumb_url || cloudRes.url)) {
          finalThumbUrl = cloudRes.thumb_url || cloudRes.url;
          posterAccountId = cloudRes.imglink_account_id || '';
          console.log(`Uploaded first frame to ImgLink: ${finalThumbUrl}`);
        }
      } catch (err) {
        console.warn(`Cloud upload failed for video ${video.id}, using local frame URL:`, err.message);
      } finally {
        await fs.promises.unlink(frameResult.filePath).catch(() => {});
      }
    }

    await dbRun(
      "UPDATE media SET thumb_url = ?, imglink_account_id = CASE WHEN ? != '' THEN ? ELSE imglink_account_id END WHERE id = ?",
      [finalThumbUrl, posterAccountId, posterAccountId, video.id]
    );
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
