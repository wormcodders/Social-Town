const fs = require('fs');
const path = require('path');
const { dbGet, dbRun, dbAll, logSystemError } = require('../db');
const {
  getAISettings,
  compareFaces,
  extractVideoFirstFrame,
  detectFaceEmbedding,
  computeCosineSimilarity,
  isDetectFacesInCooldown
} = require('./aiService');

const AI_TASK_TIMEOUT_MS = parseInt(process.env.AI_TASK_TIMEOUT_MS || '180000', 10);
const AI_SUBJECT_TASK_TIMEOUT_MS = parseInt(
  process.env.AI_SUBJECT_TASK_TIMEOUT_MS || (process.env.AI_TASK_TIMEOUT_MS ? String(AI_TASK_TIMEOUT_MS) : '600000'),
  10
);
const ERROR_LOG_THROTTLE_MS = 5 * 60 * 1000;

// Deduplicated in-memory queue with hard task-timeout protection
const queue = [];
const queuedKeys = new Set();
const retryBackoff = new Map();
let isProcessing = false;
let currentTaskKey = null;
let currentTaskStartedAt = null;
let lastCompletedAt = null;
let lastError = null;
let lastLoggedFaceApiErrorAt = 0;
let sweeperTimer = null;
let sweeperInterval = null;
let sweeperActive = false;
let morePendingLikely = false;

function shouldSkipForBackoff(key) {
  if (!key) return false;
  const state = retryBackoff.get(key);
  return Boolean(state && Date.now() < state.nextRetryAt);
}

function recordTransientFailure(key) {
  if (!key) return;
  const prev = retryBackoff.get(key) || { attempts: 0, nextRetryAt: 0 };
  const attempts = prev.attempts + 1;
  const delayMs = Math.min(30 * 60 * 1000, Math.pow(2, Math.min(attempts - 1, 5)) * 60 * 1000);
  retryBackoff.set(key, {
    attempts,
    nextRetryAt: Date.now() + delayMs
  });
}

function clearRetryState(key) {
  if (key) retryBackoff.delete(key);
}

function logThrottledFaceError(message, details = {}, reqPath = 'aiBackgroundWorker') {
  const now = Date.now();
  if (now - lastLoggedFaceApiErrorAt < ERROR_LOG_THROTTLE_MS) return;
  lastLoggedFaceApiErrorAt = now;
  logSystemError('face_api', message, details, reqPath).catch(() => {});
}

function runWithTaskTimeout(fn, timeoutMs, key) {
  let timer = null;
  const taskPromise = Promise.resolve().then(fn);
  taskPromise.catch(() => {});

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`AI worker task ${key || 'unnamed'} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });

  return Promise.race([taskPromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function enqueue(task, key = null, { force = false, timeoutMs = AI_TASK_TIMEOUT_MS } = {}) {
  if (key) {
    if (queuedKeys.has(key) || currentTaskKey === key) {
      return false;
    }
    if (!force && shouldSkipForBackoff(key)) {
      return false;
    }
    if (force) {
      clearRetryState(key);
    }
    queuedKeys.add(key);
  }
  queue.push({ fn: task, key, timeoutMs });
  processQueue();
  return true;
}

async function processQueue() {
  if (isProcessing || queue.length === 0) return;
  isProcessing = true;

  try {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) continue;
      const { fn, key, timeoutMs } = item;
      currentTaskKey = key || 'task';
      currentTaskStartedAt = Date.now();

      try {
        await runWithTaskTimeout(fn, timeoutMs || AI_TASK_TIMEOUT_MS, currentTaskKey);
        lastCompletedAt = new Date().toISOString();
      } catch (err) {
        lastError = err.message;
        console.error(`[AI Background Worker] Task ${currentTaskKey} failed:`, err.message);
        logThrottledFaceError(`Background face worker task failed: ${err.message}`, { key: currentTaskKey }, 'aiBackgroundWorker');
      } finally {
        if (key) queuedKeys.delete(key);
        currentTaskKey = null;
        currentTaskStartedAt = null;
      }
    }
  } finally {
    isProcessing = false;
    currentTaskKey = null;
    currentTaskStartedAt = null;
    if (sweeperActive && morePendingLikely && queue.length === 0) {
      morePendingLikely = false;
      const nextTimer = setTimeout(() => {
        recoverPendingFaceChecks().catch(err => {
          console.warn('[AI Worker Sweeper] Next-batch recovery failed:', err.message);
        });
      }, 1500);
      if (typeof nextTimer.unref === 'function') nextTimer.unref();
    }
  }
}

function getWorkerStatus() {
  return {
    isProcessing,
    queueLength: queue.length,
    currentTaskKey,
    currentTaskAgeMs: currentTaskStartedAt ? Date.now() - currentTaskStartedAt : 0,
    detectFacesInCooldown: isDetectFacesInCooldown(),
    backoffCount: retryBackoff.size,
    lastCompletedAt,
    lastError
  };
}

/**
 * Stage 1: Subject Profile Uniqueness Check (Avatar vs All Other Avatars).
 * - Extracts 512-dim embedding from avatar via /detect_faces when available.
 * - Falls back to /compare_faces when /detect_faces is unavailable or timed out.
 * - Never overwrites uniqueness_score / duplicate_match_percent with fake 100%/0% on transient API failure.
 */
async function runSubjectUniquenessCheck(subjectId, options = {}) {
  const taskKey = `subject:${subjectId}`;
  const settings = await getAISettings();
  const subject = await dbGet('SELECT id, name, avatar_url, embedding FROM subjects WHERE id = ?', [subjectId]);
  if (!subject || !subject.avatar_url) {
    console.log(`[AI Worker Stage 1] Subject ${subjectId} has no avatar, setting uniqueness to 100%`);
    await dbRun(
      'UPDATE subjects SET uniqueness_score = 100.0, duplicate_match_percent = 0, duplicate_match_subject_id = NULL WHERE id = ?',
      [subjectId]
    );
    clearRetryState(taskKey);
    return { subjectEmbedding: null, uniqueness_score: 100.0, maxMatch: 0 };
  }

  // 1. Ensure subject has cached 512-dim embedding (skip if force-refreshed without embedding)
  let subjectEmbedding = null;
  if (subject.embedding && !options.ignoreCachedEmbedding) {
    try {
      const parsed = typeof subject.embedding === 'string' ? JSON.parse(subject.embedding) : subject.embedding;
      if (Array.isArray(parsed) && parsed.length > 0) {
        subjectEmbedding = parsed;
      }
    } catch (_) {
      subjectEmbedding = null;
    }
  }

  let avatarNoFace = false;
  if (!subjectEmbedding) {
    console.log(`[AI Worker Stage 1] Extracting 512-dim face embedding for subject "${subject.name}" (ID ${subjectId})...`);
    const embRes = await detectFaceEmbedding(subject.avatar_url);
    if (embRes && embRes.success && Array.isArray(embRes.embedding) && embRes.embedding.length > 0) {
      subjectEmbedding = embRes.embedding;
      await dbRun('UPDATE subjects SET embedding = ? WHERE id = ?', [JSON.stringify(subjectEmbedding), subjectId]);
      console.log(`[AI Worker Stage 1] Saved 512-dim embedding for subject "${subject.name}" (det_score: ${embRes.score})`);
    } else if (embRes && embRes.noFace) {
      avatarNoFace = true;
      console.warn(`[AI Worker Stage 1] No face detected in avatar of "${subject.name}":`, embRes.error);
    } else {
      console.warn(`[AI Worker Stage 1] Embedding extraction skipped/failed for "${subject.name}":`, embRes?.error);
    }
  }

  if (avatarNoFace) {
    await dbRun(
      'UPDATE subjects SET uniqueness_score = 100.0, duplicate_match_percent = 0, duplicate_match_subject_id = NULL WHERE id = ?',
      [subjectId]
    );
    clearRetryState(taskKey);
    return { subjectEmbedding: null, uniqueness_score: 100.0, maxMatch: 0, matchedSubject: null, noFace: true };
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
    clearRetryState(taskKey);
    console.log(`[AI Worker Stage 1] Subject "${subject.name}" is the only active profile. Uniqueness Score: 100%`);
    return { subjectEmbedding, uniqueness_score: 100.0, maxMatch: 0, matchedSubject: null };
  }

  console.log(`[AI Worker Stage 1] Comparing subject "${subject.name}" avatar against ${others.length} other profile(s)...`);

  let maxMatch = 0;
  let matchedSubject = null;
  let successfulComparisons = 0;
  let consecutiveTransientErrors = 0;
  let abortedDueToErrors = false;

  for (const other of others) {
    let matchPercent = null;
    let otherEmbedding = null;
    if (other.embedding) {
      try {
        const parsedOther = typeof other.embedding === 'string' ? JSON.parse(other.embedding) : other.embedding;
        if (Array.isArray(parsedOther) && parsedOther.length > 0) {
          otherEmbedding = parsedOther;
        }
      } catch (_) {
        otherEmbedding = null;
      }
    }

    if (subjectEmbedding) {
      let otherNoFace = false;
      if (!otherEmbedding) {
        const otherEmbRes = await detectFaceEmbedding(other.avatar_url);
        if (otherEmbRes && otherEmbRes.success && Array.isArray(otherEmbRes.embedding) && otherEmbRes.embedding.length > 0) {
          otherEmbedding = otherEmbRes.embedding;
          await dbRun('UPDATE subjects SET embedding = ? WHERE id = ?', [JSON.stringify(otherEmbedding), other.id]);
        } else if (otherEmbRes && otherEmbRes.noFace) {
          otherNoFace = true;
        }
      }

      if (otherEmbedding) {
        const sim = computeCosineSimilarity(subjectEmbedding, otherEmbedding);
        matchPercent = Math.max(0, Math.min(100, Math.round(sim * 1000) / 10));
        successfulComparisons++;
        consecutiveTransientErrors = 0;
      } else if (otherNoFace) {
        matchPercent = 0;
        successfulComparisons++;
        consecutiveTransientErrors = 0;
      }
    }

    // Fallback to pairwise /compare_faces when embeddings aren't available (e.g. /detect_faces is in cooldown)
    if (matchPercent === null) {
      const result = await compareFaces(subject.avatar_url, other.avatar_url);
      if (result.success) {
        matchPercent = result.percent;
        successfulComparisons++;
        consecutiveTransientErrors = 0;
      } else if (result.noFace) {
        if (result.referenceNoFace) {
          // Reference avatar has no detectable face — no need to check remaining profiles
          await dbRun(
            'UPDATE subjects SET uniqueness_score = 100.0, duplicate_match_percent = 0, duplicate_match_subject_id = NULL WHERE id = ?',
            [subjectId]
          );
          clearRetryState(taskKey);
          return { subjectEmbedding: null, uniqueness_score: 100.0, maxMatch: 0, matchedSubject: null, noFace: true };
        }
        matchPercent = 0;
        successfulComparisons++;
        consecutiveTransientErrors = 0;
      } else if (result.transientError === false) {
        console.warn(`[AI Worker Stage 1] Skipping comparison with subject ${other.id} (unreadable image): ${result.error}`);
      } else {
        consecutiveTransientErrors++;
        if (consecutiveTransientErrors >= 3) {
          abortedDueToErrors = true;
          console.warn(`[AI Worker Stage 1] Aborting uniqueness check for subject ${subjectId} after ${consecutiveTransientErrors} consecutive API errors: ${result.error}`);
          logThrottledFaceError(`Subject uniqueness check paused due to Face API error: ${result.error}`, { subjectId }, 'runSubjectUniquenessCheck');
          break;
        }
      }
    }

    if (matchPercent !== null && matchPercent > maxMatch) {
      maxMatch = matchPercent;
      matchedSubject = other;
    }
  }

  if (abortedDueToErrors || successfulComparisons === 0) {
    recordTransientFailure(taskKey);
    return {
      subjectEmbedding,
      transientError: true
    };
  }

  clearRetryState(taskKey);

  // Calculate Uniqueness Score: uniqueness = 100 - maxMatch%
  const uniquenessScore = Math.max(0, Math.min(100, Math.round((100 - maxMatch) * 10) / 10));
  const threshold = settings.face_duplicate_threshold ?? 75.0;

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
 * - Extracts 512-dim embedding from media image or video keyframe via /detect_faces when available.
 * - Falls back to /compare_faces when /detect_faces fails transiently or is in cooldown.
 * - Never marks transient API outages as 'no_face' or '0% mismatch'; leaves 'pending' with retry backoff.
 */
async function runMediaConsistencyCheck(mediaId, preloadedAvatarEmbedding = null) {
  const taskKey = `media:${mediaId}`;
  const settings = await getAISettings();
  const media = await dbGet('SELECT * FROM media WHERE id = ?', [mediaId]);
  if (!media) {
    clearRetryState(taskKey);
    return;
  }

  const subject = await dbGet('SELECT id, name, avatar_url, embedding, imglink_account_id, imglink_folder_name FROM subjects WHERE id = ?', [media.subject_id]);
  if (!subject || !subject.avatar_url) {
    await dbRun(
      "UPDATE media SET face_match_status = 'no_avatar', face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?",
      [mediaId]
    );
    clearRetryState(taskKey);
    return;
  }

  // Get subject avatar embedding if cached or if /detect_faces is healthy
  let subjectEmb = Array.isArray(preloadedAvatarEmbedding) && preloadedAvatarEmbedding.length > 0
    ? preloadedAvatarEmbedding
    : null;
  if (!subjectEmb && subject.embedding) {
    try {
      const parsed = typeof subject.embedding === 'string' ? JSON.parse(subject.embedding) : subject.embedding;
      if (Array.isArray(parsed) && parsed.length > 0) {
        subjectEmb = parsed;
      }
    } catch (_) {
      subjectEmb = null;
    }
  }

  if (!subjectEmb) {
    const embRes = await detectFaceEmbedding(subject.avatar_url);
    if (embRes && embRes.success && Array.isArray(embRes.embedding) && embRes.embedding.length > 0) {
      subjectEmb = embRes.embedding;
      await dbRun('UPDATE subjects SET embedding = ? WHERE id = ?', [JSON.stringify(subjectEmb), subject.id]);
    } else if (embRes && embRes.noFace) {
      console.log(`[AI Worker Stage 2] Subject avatar has no detectable face for media ID ${mediaId}`);
      await dbRun(
        "UPDATE media SET face_match_percent = 0, face_match_status = 'no_face', face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?",
        [mediaId]
      );
      clearRetryState(taskKey);
      return;
    }
  }

  let mediaImagePath = media.original_url;

  // If video, check existing poster or extract keyframe
  if (media.type === 'video') {
    if (media.thumb_url && media.thumb_url.trim().length > 0) {
      mediaImagePath = media.thumb_url;
    } else {
      const isStreamtapeEmbed = media.original_url && /streamtape\.(?:com|to|net)\/(?:e|v)\//i.test(media.original_url);
      const targetVideo = (isStreamtapeEmbed && media.backup_url) ? media.backup_url : (media.original_url || media.backup_url);
      const isCloud = settings.storage_provider === 'cloud';
      const tempOutputDir = isCloud ? require('os').tmpdir() : null;
      const frameResult = extractVideoFirstFrame(targetVideo, tempOutputDir);

      if (frameResult && frameResult.filePath) {
        mediaImagePath = frameResult.filePath;

        try {
          let updatedThumbUrl = frameResult.url || '';
          let posterAccountId = '';
          const cloudStorage = require('./cloudStorage');
          if (isCloud) {
            const frameBuf = await fs.promises.readFile(frameResult.filePath);
            const frameFileName = path.basename(frameResult.filePath);
            const ctx = await cloudStorage.resolveImgLinkContextForSubject(subject);
            const cloudPoster = await cloudStorage.uploadImageToImgLink(
              frameBuf,
              frameFileName,
              'image/jpeg',
              ctx.apiKey,
              ctx.folderName,
              3,
              { accountId: ctx.accountId, subjectId: subject.id, itemType: 'video_thumb' }
            );
            if (cloudPoster && (cloudPoster.thumb_url || cloudPoster.url)) {
              updatedThumbUrl = cloudPoster.thumb_url || cloudPoster.url;
              posterAccountId = cloudPoster.imglink_account_id || ctx.accountId || '';
            }
            await fs.promises.unlink(frameResult.filePath).catch(() => {});
          }
          if (updatedThumbUrl) {
            await dbRun(
              'UPDATE media SET thumb_url = ?, imglink_account_id = CASE WHEN ? != \'\' THEN ? ELSE imglink_account_id END WHERE id = ?',
              [updatedThumbUrl, posterAccountId, posterAccountId, mediaId]
            );
            media.thumb_url = updatedThumbUrl;
            mediaImagePath = updatedThumbUrl;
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
        clearRetryState(taskKey);
        return;
      }
    }
  }

  console.log(`[AI Worker Stage 2] Checking media ID ${mediaId} (${media.type}) against subject "${subject.name}" avatar...`);

  // Extract 512-dim embedding from media only if we also have subjectEmb to compare locally
  let mediaEmbedding = null;
  if (media.embedding) {
    try {
      const parsedMedia = typeof media.embedding === 'string' ? JSON.parse(media.embedding) : media.embedding;
      if (Array.isArray(parsedMedia) && parsedMedia.length > 0) {
        mediaEmbedding = parsedMedia;
      }
    } catch (_) {
      mediaEmbedding = null;
    }
  }

  if (subjectEmb && !mediaEmbedding) {
    const mediaEmbRes = await detectFaceEmbedding(mediaImagePath);
    if (mediaEmbRes && mediaEmbRes.success && Array.isArray(mediaEmbRes.embedding) && mediaEmbRes.embedding.length > 0) {
      mediaEmbedding = mediaEmbRes.embedding;
      await dbRun('UPDATE media SET embedding = ? WHERE id = ?', [JSON.stringify(mediaEmbedding), mediaId]);
      console.log(`[AI Worker Stage 2] Saved 512-dim embedding for media ID ${mediaId} (det_score: ${mediaEmbRes.score})`);
    } else if (mediaEmbRes && mediaEmbRes.noFace) {
      console.log(`[AI Worker Stage 2] No face detected in media ID ${mediaId}`);
      await dbRun(
        "UPDATE media SET face_match_percent = 0, face_match_status = 'no_face', face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?",
        [mediaId]
      );
      clearRetryState(taskKey);
      return;
    } else {
      console.warn(`[AI Worker Stage 2] detect_faces failed transiently for media ID ${mediaId}, falling back to /compare_faces: ${mediaEmbRes?.error}`);
    }
  }

  let percent = null;
  if (subjectEmb && mediaEmbedding) {
    const sim = computeCosineSimilarity(subjectEmb, mediaEmbedding);
    percent = Math.max(0, Math.min(100, Math.round(sim * 1000) / 10));
  } else {
    const result = await compareFaces(mediaImagePath, subject.avatar_url);
    if (result.success) {
      percent = result.percent;
    } else if (result.noFace) {
      console.log(`[AI Worker Stage 2] No face detected via compareFaces for media ID ${mediaId}: ${result.error}`);
      await dbRun(
        "UPDATE media SET face_match_percent = 0, face_match_status = 'no_face', face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?",
        [mediaId]
      );
      clearRetryState(taskKey);
      return;
    } else {
      console.warn(`[AI Worker Stage 2] Transient face API error for media ID ${mediaId} (keeping status pending for retry): ${result.error}`);
      logThrottledFaceError(`Media consistency check failed transiently for media #${mediaId}: ${result.error}`, { mediaId }, 'runMediaConsistencyCheck');
      recordTransientFailure(taskKey);
      return { transientError: true };
    }
  }

  clearRetryState(taskKey);

  const threshold = settings.face_consistency_threshold ?? 60.0;
  const status = percent >= threshold ? 'matched' : 'mismatch';

  await dbRun(
    'UPDATE media SET face_match_percent = ?, face_match_status = ?, face_match_checked_at = CURRENT_TIMESTAMP WHERE id = ?',
    [percent, status, mediaId]
  );

  console.log(`[AI Worker Stage 2] Media ID ${mediaId} face match: ${percent}% (${status})`);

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
  } else {
    // Clean up any unreviewed inconsistency alert if re-check now passes
    await dbRun(
      "DELETE FROM face_matches WHERE type = 'media_inconsistency' AND subject_id = ? AND media_id = ? AND status != 'dismissed'",
      [subject.id, mediaId]
    ).catch(() => {});
  }

  return { percent, status };
}

/**
 * Queue the automated two-stage upload check:
 * - When /detect_faces is healthy, runs Stage 1 first to extract & cache subject embedding, then Stage 2.
 * - When /detect_faces is in cooldown, queues Stage 2 media consistency checks first (fast single /compare_faces call)
 *   and Stage 1 subject uniqueness check afterward so media badges update immediately.
 */
function queueTwoStageUploadCheck(subjectId, mediaIds = []) {
  const cleanMediaIds = (Array.isArray(mediaIds) ? mediaIds : []).filter(Boolean);

  if (isDetectFacesInCooldown()) {
    for (const mediaId of cleanMediaIds) {
      queueMediaConsistencyCheck(mediaId);
    }
    queueAvatarDuplicationCheck(subjectId);
    return;
  }

  enqueue(async () => {
    const settings = await getAISettings();
    if (!settings.auto_check_enabled && !settings.force) {
      console.log(`[AI Worker] Auto-check disabled, skipping upload check for subject ${subjectId}`);
      return;
    }

    console.log(`[AI Worker] Starting Automated 2-Stage Upload Check for subject ID ${subjectId} (${cleanMediaIds.length} media items)...`);
    const stage1Result = await runSubjectUniquenessCheck(subjectId);

    for (const mediaId of cleanMediaIds) {
      try {
        await runMediaConsistencyCheck(mediaId, stage1Result?.subjectEmbedding || null);
      } catch (err) {
        console.error(`[AI Worker] Stage 2 consistency check failed for media ${mediaId}:`, err.message);
      }
    }

    console.log(`[AI Worker] Completed Automated 2-Stage Upload Check for subject ID ${subjectId}`);
  }, `upload:${subjectId}:${cleanMediaIds.join(',')}`);
}

/**
 * Queue a background check to detect if a subject's avatar duplicates another profile.
 */
function queueAvatarDuplicationCheck(subjectId, options = {}) {
  const force = Boolean(options.force);
  return enqueue(async () => {
    const settings = await getAISettings();
    if (!settings.auto_check_enabled && !force) {
      console.log(`[AI Worker] Auto-check disabled, skipping duplicate check for subject ${subjectId}`);
      return;
    }
    await runSubjectUniquenessCheck(subjectId, options);
  }, `subject:${subjectId}`, { force, timeoutMs: AI_SUBJECT_TASK_TIMEOUT_MS });
}

/**
 * Queue a background check to verify consistency between an uploaded media item and the subject's avatar.
 */
function queueMediaConsistencyCheck(mediaId, options = {}) {
  const force = Boolean(options.force);
  return enqueue(async () => {
    const settings = await getAISettings();
    if (!settings.auto_check_enabled && !force) {
      console.log(`[AI Worker] Auto-check disabled, skipping media check for media ${mediaId}`);
      return;
    }
    await runMediaConsistencyCheck(mediaId);
  }, `media:${mediaId}`, { force });
}

/**
 * Recover pending media consistency checks and unchecked subject profiles from the database.
 * Ensures server restarts or transient Face API outages do not leave items permanently stuck at "Analyzing face...".
 */
async function recoverPendingFaceChecks({ maxMedia = 100, maxSubjects = 25 } = {}) {
  const settings = await getAISettings();
  if (!settings.auto_check_enabled) {
    return { enqueuedMedia: 0, enqueuedSubjects: 0, skipped: 'auto_check_disabled' };
  }

  const pendingMedia = await dbAll(
    "SELECT id FROM media WHERE face_match_status = 'pending' ORDER BY id DESC LIMIT ?",
    [maxMedia]
  );

  const uncheckedSubjects = await dbAll(
    "SELECT id FROM subjects WHERE avatar_url IS NOT NULL AND avatar_url != '' AND is_active = 1 AND COALESCE(CAST(embedding AS TEXT), '') = '' AND duplicate_match_percent IS NULL ORDER BY id DESC LIMIT ?",
    [maxSubjects]
  );

  let enqueuedMedia = 0;
  for (const m of pendingMedia || []) {
    if (queueMediaConsistencyCheck(m.id)) {
      enqueuedMedia++;
    }
  }

  let enqueuedSubjects = 0;
  for (const s of uncheckedSubjects || []) {
    if (queueAvatarDuplicationCheck(s.id)) {
      enqueuedSubjects++;
    }
  }

  morePendingLikely = (enqueuedMedia > 0 && pendingMedia.length >= maxMedia) ||
                      (enqueuedSubjects > 0 && uncheckedSubjects.length >= maxSubjects);

  if (enqueuedMedia > 0 || enqueuedSubjects > 0) {
    console.log(`[AI Worker Recovery] Enqueued ${enqueuedMedia} pending media item(s) and ${enqueuedSubjects} unchecked profile(s).`);
  }

  return { enqueuedMedia, enqueuedSubjects };
}

/**
 * Start automatic startup recovery and periodic background sweep for pending face checks.
 */
function startBackgroundSweeper({ initialDelayMs = 8000, intervalMs = 180000 } = {}) {
  sweeperActive = true;
  if (sweeperTimer || sweeperInterval) return;

  sweeperTimer = setTimeout(() => {
    sweeperTimer = null;
    recoverPendingFaceChecks().catch(err => {
      console.warn('[AI Worker Sweeper] Startup recovery failed:', err.message);
    });
  }, initialDelayMs);
  if (typeof sweeperTimer.unref === 'function') sweeperTimer.unref();

  sweeperInterval = setInterval(() => {
    if (queue.length < 25) {
      recoverPendingFaceChecks().catch(err => {
        console.warn('[AI Worker Sweeper] Periodic recovery failed:', err.message);
      });
    }
  }, intervalMs);
  if (typeof sweeperInterval.unref === 'function') sweeperInterval.unref();
}

function stopBackgroundSweeper() {
  sweeperActive = false;
  morePendingLikely = false;
  if (sweeperTimer) {
    clearTimeout(sweeperTimer);
    sweeperTimer = null;
  }
  if (sweeperInterval) {
    clearInterval(sweeperInterval);
    sweeperInterval = null;
  }
}

/**
 * Trigger a full duplication scan across all active subjects (unchecked profiles prioritized first).
 */
async function scanAllSubjectsForDuplicates() {
  const subjects = await dbAll(
    `SELECT id FROM subjects
     WHERE avatar_url IS NOT NULL AND avatar_url != '' AND is_active = 1
     ORDER BY CASE WHEN COALESCE(CAST(embedding AS TEXT), '') = '' OR duplicate_match_percent IS NULL THEN 0 ELSE 1 END, id DESC`
  );
  let enqueued = 0;
  for (const s of subjects) {
    if (queueAvatarDuplicationCheck(s.id, { force: true })) {
      enqueued++;
    }
  }
  return { enqueued, total: subjects.length };
}

/**
 * Trigger a full consistency scan across all media items (pending items prioritized first).
 */
async function scanAllMediaForConsistency({ onlyPending = false } = {}) {
  const sql = onlyPending
    ? "SELECT id FROM media WHERE face_match_status = 'pending' OR face_match_checked_at IS NULL ORDER BY id DESC"
    : `SELECT id FROM media
       ORDER BY CASE WHEN face_match_status = 'pending' OR face_match_checked_at IS NULL THEN 0 ELSE 1 END, id DESC`;
  const mediaList = await dbAll(sql);
  let enqueued = 0;
  for (const m of mediaList) {
    if (queueMediaConsistencyCheck(m.id, { force: true })) {
      enqueued++;
    }
  }
  return { enqueued, total: mediaList.length };
}

module.exports = {
  runSubjectUniquenessCheck,
  runMediaConsistencyCheck,
  queueTwoStageUploadCheck,
  queueAvatarDuplicationCheck,
  queueMediaConsistencyCheck,
  recoverPendingFaceChecks,
  startBackgroundSweeper,
  stopBackgroundSweeper,
  getWorkerStatus,
  scanAllSubjectsForDuplicates,
  scanAllMediaForConsistency
};
