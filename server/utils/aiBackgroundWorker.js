const fs = require('fs');
const path = require('path');
const { dbGet, dbRun, dbAll } = require('../db');
const { getAISettings, compareFaces, extractVideoFirstFrame, detectFaceEmbedding, computeCosineSimilarity } = require('./aiService');

// In-memory queue with concurrency control
const queue = [];
let isProcessing = false;

function enqueue(task) {
  queue.push(task);
  processQueue();
}

async function processQueue() {
  if (isProcessing || queue.length === 0) return;
  isProcessing = true;

  while (queue.length > 0) {
    const task = queue.shift();
    try {
      await task();
    } catch (err) {
      console.error('[AI Background Worker] Task execution failed:', err);
    }
  }

  isProcessing = false;
}

/**
 * Stage 1: Subject Profile Uniqueness Check (Avatar vs All Other Avatars).
 * - Extracts 512-dim embedding from avatar via Hugging Face (/detect_faces).
 * - Saves embedding to subjects.embedding in the DB for ultra-fast local cosine calculations.
 * - Compares with all other active subjects' avatars.
 * - Computes uniqueness_score = Math.max(0, Math.min(100, 100 - maxMatch%)).
 * - Updates subjects table with uniqueness_score, duplicate_match_percent, and duplicate_match_subject_id.
 * - If maxMatch >= threshold, records alert in face_matches.
 */
async function runSubjectUniquenessCheck(subjectId) {
  const settings = await getAISettings();
  const subject = await dbGet('SELECT id, name, avatar_url, embedding FROM subjects WHERE id = ?', [subjectId]);
  if (!subject || !subject.avatar_url) {
    console.log(`[AI Worker Stage 1] Subject ${subjectId} has no avatar, setting uniqueness to 100%`);
    await dbRun('UPDATE subjects SET uniqueness_score = 100.0, duplicate_match_percent = 0 WHERE id = ?', [subjectId]);
    return { subjectEmbedding: null, uniqueness_score: 100.0, maxMatch: 0 };
  }

  // 1. Ensure subject has cached 512-dim embedding
  let subjectEmbedding = null;
  if (subject.embedding) {
    try {
      subjectEmbedding = typeof subject.embedding === 'string' ? JSON.parse(subject.embedding) : subject.embedding;
    } catch (_) {
      subjectEmbedding = null;
    }
  }

  if (!subjectEmbedding || !Array.isArray(subjectEmbedding)) {
    console.log(`[AI Worker Stage 1] Extracting 512-dim face embedding for subject "${subject.name}" (ID ${subjectId})...`);
    const embRes = await detectFaceEmbedding(subject.avatar_url);
    if (embRes && embRes.success && embRes.embedding) {
      subjectEmbedding = embRes.embedding;
      await dbRun('UPDATE subjects SET embedding = ? WHERE id = ?', [JSON.stringify(subjectEmbedding), subjectId]);
      console.log(`[AI Worker Stage 1] Saved 512-dim embedding for subject "${subject.name}" (det_score: ${embRes.score})`);
    } else {
      console.warn(`[AI Worker Stage 1] No face detected or extraction failed for avatar of "${subject.name}":`, embRes?.error);
    }
  }

  // 2. Query all other active subjects with avatars
  const others = await dbAll(
    "SELECT id, name, avatar_url, embedding FROM subjects WHERE id != ? AND avatar_url IS NOT NULL AND avatar_url != '' AND is_active = 1",
    [subjectId]
  );

  if (!others || others.length === 0) {
    await dbRun(
      'UPDATE subjects SET uniqueness_score = 100.0, duplicate_match_percent = 0, duplicate_match_subject_id = NULL WHERE id = ?',
      [subjectId]
    );
    console.log(`[AI Worker Stage 1] Subject "${subject.name}" is the only active profile. Uniqueness Score: 100%`);
    return { subjectEmbedding, uniqueness_score: 100.0, maxMatch: 0, matchedSubject: null };
  }

  console.log(`[AI Worker Stage 1] Comparing subject "${subject.name}" avatar against ${others.length} other profile(s)...`);

  let maxMatch = 0;
  let matchedSubject = null;

  for (const other of others) {
    let matchPercent = 0;
    let otherEmbedding = null;
    if (other.embedding) {
      try {
        otherEmbedding = typeof other.embedding === 'string' ? JSON.parse(other.embedding) : other.embedding;
      } catch (_) {
        otherEmbedding = null;
      }
    }

    if (subjectEmbedding && Array.isArray(subjectEmbedding)) {
      if (!otherEmbedding || !Array.isArray(otherEmbedding)) {
        // Cache other subject's embedding as well
        const otherEmbRes = await detectFaceEmbedding(other.avatar_url);
        if (otherEmbRes && otherEmbRes.success && otherEmbRes.embedding) {
          otherEmbedding = otherEmbRes.embedding;
          await dbRun('UPDATE subjects SET embedding = ? WHERE id = ?', [JSON.stringify(otherEmbedding), other.id]);
        }
      }

      if (otherEmbedding && Array.isArray(otherEmbedding)) {
        const sim = computeCosineSimilarity(subjectEmbedding, otherEmbedding);
        matchPercent = Math.max(0, Math.min(100, Math.round(sim * 1000) / 10));
      }
    } else {
      const result = await compareFaces(subject.avatar_url, other.avatar_url);
      if (result.success) {
        matchPercent = result.percent;
      }
    }

    if (matchPercent > maxMatch) {
      maxMatch = matchPercent;
      matchedSubject = other;
    }
  }

  // Calculate Uniqueness Score: uniqueness = 100 - maxMatch%
  const uniquenessScore = Math.max(0, Math.min(100, Math.round((100 - maxMatch) * 10) / 10));
  const threshold = settings.face_duplicate_threshold || 70.0;

  console.log(`[AI Worker Stage 1] Subject "${subject.name}" (ID ${subjectId}): Max Avatar Match = ${maxMatch}% -> Uniqueness Score = ${uniquenessScore}%`);

  await dbRun(
    'UPDATE subjects SET uniqueness_score = ?, duplicate_match_percent = ?, duplicate_match_subject_id = ? WHERE id = ?',
    [uniquenessScore, maxMatch, matchedSubject ? matchedSubject.id : null, subjectId]
  );

  // If match exceeds duplicate threshold, record alert in face_matches under duplicate profile
  if (maxMatch >= threshold && matchedSubject) {
    const existing = await dbGet(
      "SELECT id FROM face_matches WHERE type = 'duplicate_profile' AND ((subject_id = ? AND matched_subject_id = ?) OR (subject_id = ? AND matched_subject_id = ?))",
      [subjectId, matchedSubject.id, matchedSubject.id, subjectId]
    );
    if (!existing) {
      await dbRun(
        `INSERT INTO face_matches (type, subject_id, matched_subject_id, similarity_percent, status, created_at)
         VALUES ('duplicate_profile', ?, ?, ?, 'unreviewed', CURRENT_TIMESTAMP)`,
        [subjectId, matchedSubject.id, maxMatch]
      );
    } else {
      await dbRun(
        "UPDATE face_matches SET similarity_percent = ?, status = 'unreviewed' WHERE id = ?",
        [maxMatch, existing.id]
      );
    }
  }

  return {
    subjectEmbedding,
    uniqueness_score: uniquenessScore,
    maxMatch,
    matchedSubject
  };
}

/**
 * Stage 2: Media Consistency Check (Uploaded Media Item vs Subject Avatar).
 * - Extracts 512-dim embedding from media image or video keyframe via Hugging Face (/detect_faces).
 * - Saves embedding to media.embedding in the DB for ultra-fast queries and comparisons.
 * - Computes cosine similarity with subject avatar embedding.
 * - Updates media table: face_match_percent, face_match_status ('matched', 'mismatch', 'no_face').
 * - If status === 'mismatch', logs alert in face_matches.
 */
async function runMediaConsistencyCheck(mediaId, preloadedAvatarEmbedding = null) {
  const settings = await getAISettings();
  const media = await dbGet('SELECT * FROM media WHERE id = ?', [mediaId]);
  if (!media) return;

  const subject = await dbGet('SELECT id, name, avatar_url, embedding FROM subjects WHERE id = ?', [media.subject_id]);
  if (!subject || !subject.avatar_url) {
    await dbRun(
      "UPDATE media SET face_match_status = 'no_avatar', face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?",
      [mediaId]
    );
    return;
  }

  // Get subject avatar embedding
  let subjectEmb = preloadedAvatarEmbedding;
  if (!subjectEmb && subject.embedding) {
    try {
      subjectEmb = typeof subject.embedding === 'string' ? JSON.parse(subject.embedding) : subject.embedding;
    } catch (_) {
      subjectEmb = null;
    }
  }

  if (!subjectEmb || !Array.isArray(subjectEmb)) {
    const embRes = await detectFaceEmbedding(subject.avatar_url);
    if (embRes && embRes.success && embRes.embedding) {
      subjectEmb = embRes.embedding;
      await dbRun('UPDATE subjects SET embedding = ? WHERE id = ?', [JSON.stringify(subjectEmb), subject.id]);
    }
  }

  let mediaImagePath = media.original_url;

  // If video, check existing poster or extract keyframe
  if (media.type === 'video') {
    if (media.thumb_url && media.thumb_url.trim().length > 0) {
      // High-resolution video poster already exists (e.g. from uploadVideoDual)
      mediaImagePath = media.thumb_url;
    } else {
      // If no thumbnail, extract from direct backup URL (e.g. Catbox direct mp4) or original URL
      const isStreamtapeEmbed = media.original_url && /streamtape\.(?:com|to|net)\/(?:e|v)\//i.test(media.original_url);
      const targetVideo = (isStreamtapeEmbed && media.backup_url) ? media.backup_url : (media.original_url || media.backup_url);
      const isCloud = settings.storage_provider === 'cloud';
      const tempOutputDir = isCloud ? require('os').tmpdir() : null;
      const frameResult = extractVideoFirstFrame(targetVideo, tempOutputDir);

      if (frameResult && frameResult.filePath) {
        mediaImagePath = frameResult.filePath;

        // Update thumbnail URL if not already set
        try {
          let updatedThumbUrl = frameResult.url || '';
          const cloudStorage = require('./cloudStorage');
          if (isCloud) {
            const frameBuf = await fs.promises.readFile(frameResult.filePath);
            const frameFileName = path.basename(frameResult.filePath);
            const cloudPoster = await cloudStorage.uploadImageToImgLink(frameBuf, frameFileName, 'image/jpeg');
            if (cloudPoster && (cloudPoster.thumb_url || cloudPoster.url)) {
              updatedThumbUrl = cloudPoster.thumb_url || cloudPoster.url;
            }
            // Clean up temporary local frame immediately after cloud upload
            await fs.promises.unlink(frameResult.filePath).catch(() => {});
          }
          if (updatedThumbUrl) {
            await dbRun('UPDATE media SET thumb_url = ? WHERE id = ?', [updatedThumbUrl, mediaId]);
            media.thumb_url = updatedThumbUrl;
          }
        } catch (thumbErr) {
          if (frameResult.url) {
            await dbRun('UPDATE media SET thumb_url = ? WHERE id = ?', [frameResult.url, mediaId]).catch(() => {});
          }
        }
      } else {
        await dbRun(
          "UPDATE media SET face_match_status = 'frame_extract_failed', face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?",
          [mediaId]
        );
        return;
      }
    }
  }

  console.log(`[AI Worker Stage 2] Checking media ID ${mediaId} (${media.type}) against subject "${subject.name}" avatar...`);

  // Extract 512-dim embedding from media
  let mediaEmbedding = null;
  if (media.embedding) {
    try {
      mediaEmbedding = typeof media.embedding === 'string' ? JSON.parse(media.embedding) : media.embedding;
    } catch (_) {
      mediaEmbedding = null;
    }
  }

  if (!mediaEmbedding || !Array.isArray(mediaEmbedding)) {
    const mediaEmbRes = await detectFaceEmbedding(mediaImagePath);
    if (mediaEmbRes && mediaEmbRes.success && mediaEmbRes.embedding) {
      mediaEmbedding = mediaEmbRes.embedding;
      // Save 512-dim embedding to database!
      await dbRun('UPDATE media SET embedding = ? WHERE id = ?', [JSON.stringify(mediaEmbedding), mediaId]);
      console.log(`[AI Worker Stage 2] Saved 512-dim embedding for media ID ${mediaId} (det_score: ${mediaEmbRes.score})`);
    } else {
      console.log(`[AI Worker Stage 2] No face detected in media ID ${mediaId}`);
      await dbRun(
        "UPDATE media SET face_match_percent = 0, face_match_status = 'no_face', face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?",
        [mediaId]
      );
      return;
    }
  }

  let percent = 0;
  if (subjectEmb && mediaEmbedding) {
    const sim = computeCosineSimilarity(subjectEmb, mediaEmbedding);
    percent = Math.max(0, Math.min(100, Math.round(sim * 1000) / 10));
  } else {
    const result = await compareFaces(mediaImagePath, subject.avatar_url);
    if (result.success) {
      percent = result.percent;
    }
  }

  const threshold = settings.face_consistency_threshold || 60.0;
  const status = percent >= threshold ? 'matched' : 'mismatch';

  await dbRun(
    'UPDATE media SET face_match_percent = ?, face_match_status = ?, face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?',
    [percent, status, mediaId]
  );

  console.log(`[AI Worker Stage 2] Media ID ${mediaId} face match: ${percent}% (${status})`);

  // If mismatch, record alert in face_matches
  if (status === 'mismatch') {
    const existing = await dbGet(
      "SELECT id FROM face_matches WHERE type = 'media_inconsistency' AND subject_id = ? AND media_id = ?",
      [subject.id, mediaId]
    );
    if (!existing) {
      await dbRun(
        `INSERT INTO face_matches (type, subject_id, media_id, similarity_percent, status, created_at)
         VALUES ('media_inconsistency', ?, ?, ?, 'unreviewed', CURRENT_TIMESTAMP)`,
        [subject.id, mediaId, percent]
      );
    }
  }
}

/**
 * Queue the automated two-stage upload check:
 * Runs Stage 1 (Subject Uniqueness via Avatar Embeddings) first,
 * then sequentially runs Stage 2 (Media Consistency for each media item).
 */
function queueTwoStageUploadCheck(subjectId, mediaIds = []) {
  enqueue(async () => {
    const settings = await getAISettings();
    if (!settings.auto_check_enabled && !settings.force) {
      console.log(`[AI Worker] Auto-check disabled, skipping upload check for subject ${subjectId}`);
      return;
    }

    console.log(`[AI Worker] Starting Automated 2-Stage Upload Check for subject ID ${subjectId} (${mediaIds.length} media items)...`);

    // Stage 1: Avatar vs other avatars (Uniqueness Score)
    const stage1Result = await runSubjectUniquenessCheck(subjectId);

    // Stage 2: Each media item vs avatar (Media Consistency)
    for (const mediaId of mediaIds) {
      try {
        await runMediaConsistencyCheck(mediaId, stage1Result?.subjectEmbedding);
      } catch (err) {
        console.error(`[AI Worker] Stage 2 consistency check failed for media ${mediaId}:`, err.message);
      }
    }

    console.log(`[AI Worker] Completed Automated 2-Stage Upload Check for subject ID ${subjectId}`);
  });
}

/**
 * Queue a background check to detect if a subject's avatar duplicates another profile.
 */
function queueAvatarDuplicationCheck(subjectId) {
  enqueue(async () => {
    const settings = await getAISettings();
    if (!settings.auto_check_enabled && !settings.force) {
      console.log(`[AI Worker] Auto-check disabled, skipping duplicate check for subject ${subjectId}`);
      return;
    }
    await runSubjectUniquenessCheck(subjectId);
  });
}

/**
 * Queue a background check to verify consistency between an uploaded media item and the subject's avatar.
 */
function queueMediaConsistencyCheck(mediaId) {
  enqueue(async () => {
    const settings = await getAISettings();
    if (!settings.auto_check_enabled && !settings.force) {
      console.log(`[AI Worker] Auto-check disabled, skipping media check for media ${mediaId}`);
      return;
    }
    await runMediaConsistencyCheck(mediaId);
  });
}

/**
 * Trigger a full duplication scan across all active subjects.
 */
async function scanAllSubjectsForDuplicates() {
  const subjects = await dbAll("SELECT id FROM subjects WHERE avatar_url IS NOT NULL AND avatar_url != '' AND is_active = 1");
  for (const s of subjects) {
    queueAvatarDuplicationCheck(s.id);
  }
  return { enqueued: subjects.length };
}

/**
 * Trigger a full consistency scan across all media items.
 */
async function scanAllMediaForConsistency() {
  const mediaList = await dbAll('SELECT id FROM media');
  for (const m of mediaList) {
    queueMediaConsistencyCheck(m.id);
  }
  return { enqueued: mediaList.length };
}

module.exports = {
  runSubjectUniquenessCheck,
  runMediaConsistencyCheck,
  queueTwoStageUploadCheck,
  queueAvatarDuplicationCheck,
  queueMediaConsistencyCheck,
  scanAllSubjectsForDuplicates,
  scanAllMediaForConsistency
};
