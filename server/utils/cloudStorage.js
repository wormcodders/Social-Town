/**
 * Cloud Storage Integration for ImgLink.cc and Catbox.moe
 * Uses native Node 18+ fetch and FormData (no external packages required)
 */
const https = require('https');
const http = require('http');
const path = require('path');
const { dbGet, dbAll, dbRun } = require('../db');
const {
  DEFAULT_IMGLINK_HOURLY_LIMIT,
  DEFAULT_IMGLINK_SAFE_LIMIT,
  PRIMARY_IMGLINK_ACCOUNT_ID,
  resolveEffectiveImgLinkAccounts,
  getPrimaryImgLinkApiKey
} = require('./imglinkAccounts');

/**
 * Helper to fetch storage settings from the database
 */
async function getStorageSettings() {
  const envFallback = {
    IMGLINK_API_KEY: process.env.IMGLINK_API_KEY || '',
    IMGLINK_API_KEYS: process.env.IMGLINK_API_KEYS || ''
  };
  try {
    const row = await dbGet('SELECT imglink_api_key, imglink_api_keys, catbox_userhash, streamtape_login, streamtape_key, storage_provider FROM ai_settings WHERE id = 1');
    if (row) {
      const accounts = resolveEffectiveImgLinkAccounts(row, envFallback);
      const primaryKey = getPrimaryImgLinkApiKey(accounts) || row.imglink_api_key || process.env.IMGLINK_API_KEY || '';
      return {
        imglink_api_key: primaryKey,
        imglink_api_keys: accounts,
        catbox_userhash: row.catbox_userhash || process.env.CATBOX_USERHASH || '',
        streamtape_login: row.streamtape_login || process.env.STREAMTAPE_LOGIN || '',
        streamtape_key: row.streamtape_key || process.env.STREAMTAPE_KEY || '',
        storage_provider: row.storage_provider || process.env.STORAGE_PROVIDER || 'cloud'
      };
    }
  } catch (err) {
    // If columns don't exist yet, return safe defaults
  }
  const defaultAccounts = resolveEffectiveImgLinkAccounts(null, envFallback);
  return {
    imglink_api_key: getPrimaryImgLinkApiKey(defaultAccounts),
    imglink_api_keys: defaultAccounts,
    catbox_userhash: process.env.CATBOX_USERHASH || '',
    streamtape_login: process.env.STREAMTAPE_LOGIN || '',
    streamtape_key: process.env.STREAMTAPE_KEY || '',
    storage_provider: process.env.STORAGE_PROVIDER || 'cloud'
  };
}

/**
 * Retrieve all configured ImgLink account entries [{ id, label, api_key, enabled }]
 */
async function getImgLinkAccounts() {
  const settings = await getStorageSettings();
  return Array.isArray(settings.imglink_api_keys) ? settings.imglink_api_keys : [];
}

/**
 * Record an ImgLink upload or rate-limit event for per-account sliding-window tracking.
 */
async function recordImgLinkEvent({ accountId, subjectId = null, itemType = 'image', status = 'ok', cooldownMs = 0 } = {}) {
  if (!accountId) return;
  const nowMs = Date.now();
  const cooldownUntilMs = status === 'rate_limited' && cooldownMs > 0 ? nowMs + cooldownMs : 0;
  try {
    if (status === 'ok') {
      await dbRun(
        "DELETE FROM imglink_upload_events WHERE account_id = ? AND status = 'rate_limited'",
        [accountId]
      ).catch(() => {});
    }
    await dbRun(
      `INSERT INTO imglink_upload_events (account_id, subject_id, item_type, status, cooldown_until_ms, created_at_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
      [accountId, subjectId, itemType, status, cooldownUntilMs, nowMs]
    );
    const cutoffMs = nowMs - 60 * 60 * 1000;
    await dbRun(
      'DELETE FROM imglink_upload_events WHERE created_at_ms < ? AND cooldown_until_ms <= ?',
      [cutoffMs, nowMs]
    ).catch(() => {});
  } catch (err) {
    console.warn('[recordImgLinkEvent] Notice:', err.message);
  }
}

/**
 * Persist standalone ImgLink asset URL -> account_id mapping (for pre-save avatars, user avatars, UI icons).
 */
async function recordImgLinkAssetAccount(assetUrl, accountId, externalId = '') {
  if (!assetUrl || !accountId) return;
  try {
    const existing = await dbGet('SELECT id FROM imglink_asset_accounts WHERE asset_url = ?', [assetUrl]);
    if (existing) {
      await dbRun(
        'UPDATE imglink_asset_accounts SET account_id = ?, external_id = ? WHERE id = ?',
        [accountId, externalId || '', existing.id]
      );
    } else {
      await dbRun(
        "INSERT INTO imglink_asset_accounts (asset_url, external_id, account_id, created_at) VALUES (?, ?, ?, datetime('now'))",
        [assetUrl, externalId || '', accountId]
      );
    }
  } catch (err) {
    console.warn('[recordImgLinkAssetAccount] Notice:', err.message);
  }
}

async function lookupImgLinkAssetAccount(assetUrl) {
  if (!assetUrl) return '';
  try {
    const row = await dbGet('SELECT account_id FROM imglink_asset_accounts WHERE asset_url = ?', [assetUrl]);
    return row?.account_id || '';
  } catch (_) {
    return '';
  }
}

/**
 * Compute per-account 1-hour sliding-window quota and pinned subject counts.
 */
async function getImgLinkPoolStatus(includeSecrets = false) {
  const accounts = await getImgLinkAccounts();
  const nowMs = Date.now();
  const windowStartMs = nowMs - 60 * 60 * 1000;

  let events = [];
  let subjectCounts = [];
  try {
    await dbRun(
      'DELETE FROM imglink_upload_events WHERE created_at_ms < ? AND cooldown_until_ms <= ?',
      [windowStartMs, nowMs]
    ).catch(() => {});
    events = await dbAll(
      `SELECT account_id, status, cooldown_until_ms, created_at_ms
       FROM imglink_upload_events
       WHERE created_at_ms >= ? OR cooldown_until_ms > ?
       ORDER BY created_at_ms ASC`,
      [windowStartMs, nowMs]
    );
  } catch (_) {
    events = [];
  }

  try {
    subjectCounts = await dbAll(
      "SELECT imglink_account_id, COUNT(*) as cnt FROM subjects WHERE imglink_account_id != '' AND imglink_account_id IS NOT NULL GROUP BY imglink_account_id"
    );
  } catch (_) {
    subjectCounts = [];
  }

  const subjectCountMap = new Map();
  for (const row of subjectCounts || []) {
    subjectCountMap.set(row.imglink_account_id, Number(row.cnt || 0));
  }

  return accounts.map((acct) => {
    const okEvents = (events || []).filter(
      e => e.account_id === acct.id && e.status === 'ok' && Number(e.created_at_ms) >= windowStartMs
    );
    const cooldownMax = (events || [])
      .filter(e => e.account_id === acct.id && Number(e.cooldown_until_ms) > nowMs)
      .reduce((max, e) => Math.max(max, Number(e.cooldown_until_ms)), 0);

    const usedLastHour = okEvents.length;
    const oldestMs = okEvents.length > 0 ? Number(okEvents[0].created_at_ms) : null;
    const nextReplenishAt = oldestMs ? new Date(oldestMs + 60 * 60 * 1000).toISOString() : null;
    const cooldownUntil = cooldownMax > nowMs ? new Date(cooldownMax).toISOString() : null;
    const remainingSafe = cooldownUntil ? 0 : Math.max(0, DEFAULT_IMGLINK_SAFE_LIMIT - usedLastHour);

    return {
      id: acct.id,
      label: acct.label,
      enabled: Boolean(acct.enabled && acct.api_key),
      has_key: Boolean(acct.api_key),
      ...(acct.account_identity ? { account_identity: acct.account_identity } : {}),
      ...(includeSecrets ? { api_key: acct.api_key } : {}),
      hourly_limit: DEFAULT_IMGLINK_HOURLY_LIMIT,
      safe_limit: DEFAULT_IMGLINK_SAFE_LIMIT,
      used_last_hour: usedLastHour,
      remaining_safe: remainingSafe,
      next_replenish_at: nextReplenishAt,
      cooldown_until: cooldownUntil,
      cooldown_until_ms: cooldownMax,
      subject_count: subjectCountMap.get(acct.id) || 0
    };
  });
}

/**
 * Select the best enabled ImgLink account for a newly created profile/upload:
 * - Honors preferredAccountId if explicitly provided and enabled
 * - Skips accounts in 429 cooldown or exhausted when healthy alternatives exist
 * - Picks the account with the most remaining safe 1h quota (tie-broken by fewest pinned profiles)
 */
async function selectImgLinkAccountForNewProfile(preferredAccountId = null) {
  const pool = await getImgLinkPoolStatus(true);
  const enabledPool = pool.filter(a => a.enabled && a.api_key);
  if (enabledPool.length === 0) return null;

  if (preferredAccountId) {
    const match = enabledPool.find(a => a.id === preferredAccountId);
    if (match) return match;
  }

  const ranked = [...enabledPool].sort((a, b) => {
    const aCooling = a.cooldown_until_ms > Date.now() ? 1 : 0;
    const bCooling = b.cooldown_until_ms > Date.now() ? 1 : 0;
    if (aCooling !== bCooling) return aCooling - bCooling;

    const aHasSafe = a.remaining_safe > 0 ? 0 : 1;
    const bHasSafe = b.remaining_safe > 0 ? 0 : 1;
    if (aHasSafe !== bHasSafe) return aHasSafe - bHasSafe;

    if (a.used_last_hour !== b.used_last_hour) {
      return a.used_last_hour - b.used_last_hour;
    }
    if (a.subject_count !== b.subject_count) {
      return a.subject_count - b.subject_count;
    }
    return 0;
  });

  return ranked[0];
}

/**
 * Resolve (and permanently pin if not yet pinned) the exact ImgLink account + folder for a subject.
 * Guarantees all images, avatars, and video posters for a profile stay in one ImgLink account & folder.
 */
async function resolveImgLinkContextForSubject(subjectOrId, options = {}) {
  let subject = typeof subjectOrId === 'object' && subjectOrId !== null
    ? subjectOrId
    : null;
  const subjectId = subject ? subject.id : subjectOrId;

  if (subjectId && (!subject || subject.imglink_account_id === undefined || subject.imglink_folder_name === undefined)) {
    const fresh = await dbGet(
      'SELECT id, name, imglink_account_id, imglink_folder_name, imglink_album_id FROM subjects WHERE id = ?',
      [subjectId]
    );
    if (fresh) subject = fresh;
  }

  if (!subject) {
    const err = new Error('Subject not found for ImgLink upload');
    err.statusCode = 404;
    throw err;
  }

  const accounts = await getImgLinkAccounts();
  let pinnedAccountId = (subject.imglink_account_id || '').trim();
  let folderName = (subject.imglink_folder_name || subject.name || '').trim();
  let albumId = (subject.imglink_album_id || '').trim();

  if (pinnedAccountId) {
    const bound = accounts.find(a => a.id === pinnedAccountId);
    if (!bound || !bound.api_key) {
      const err = new Error(
        `Pinned ImgLink account "${pinnedAccountId}" is missing or removed. Restore its API key in AI & Cloud Configuration to upload to "${folderName || subject.name}" without splitting the profile across accounts.`
      );
      err.statusCode = 400;
      err.imglink_account_id = pinnedAccountId;
      throw err;
    }
    if (subject.id && !subject.imglink_folder_name && folderName) {
      await dbRun(
        "UPDATE subjects SET imglink_folder_name = ? WHERE id = ? AND (imglink_folder_name = '' OR imglink_folder_name IS NULL)",
        [folderName, subject.id]
      ).catch(() => {});
    }
    return {
      accountId: bound.id,
      accountLabel: bound.label,
      apiKey: bound.api_key,
      folderName,
      albumId
    };
  }

  // Legacy or directly-inserted subject without imglink_account_id yet
  let chosen = null;
  if (subject.id) {
    const existingMedia = await dbGet(
      "SELECT id FROM media WHERE subject_id = ? AND (storage_provider = 'imglink' OR original_url LIKE '%imglink.cc%' OR thumb_url LIKE '%imglink.cc%') LIMIT 1",
      [subject.id]
    ).catch(() => null);
    if (existingMedia) {
      chosen = accounts.find(a => a.id === PRIMARY_IMGLINK_ACCOUNT_ID && a.api_key) || accounts.find(a => a.api_key) || null;
    }
  }
  if (!chosen) {
    chosen = await selectImgLinkAccountForNewProfile(options.preferredAccountId || null);
  }
  if (!chosen || !chosen.api_key) {
    const err = new Error('ImgLink API Key is required. Anonymous uploads are disabled.');
    err.statusCode = 400;
    throw err;
  }

  if (subject.id) {
    await dbRun(
      `UPDATE subjects SET
        imglink_account_id = CASE WHEN imglink_account_id = '' OR imglink_account_id IS NULL THEN ? ELSE imglink_account_id END,
        imglink_folder_name = CASE WHEN imglink_folder_name = '' OR imglink_folder_name IS NULL THEN ? ELSE imglink_folder_name END
       WHERE id = ?`,
      [chosen.id, folderName, subject.id]
    ).catch(() => {});

    const verified = await dbGet(
      'SELECT imglink_account_id, imglink_folder_name, imglink_album_id FROM subjects WHERE id = ?',
      [subject.id]
    ).catch(() => null);
    if (verified && verified.imglink_account_id) {
      pinnedAccountId = verified.imglink_account_id;
      folderName = (verified.imglink_folder_name || folderName).trim();
      albumId = (verified.imglink_album_id || albumId).trim();
      const verifiedAcct = accounts.find(a => a.id === pinnedAccountId);
      if (verifiedAcct && verifiedAcct.api_key) {
        return {
          accountId: verifiedAcct.id,
          accountLabel: verifiedAcct.label,
          apiKey: verifiedAcct.api_key,
          folderName,
          albumId
        };
      }
    }
  }

  return {
    accountId: chosen.id,
    accountLabel: chosen.label,
    apiKey: chosen.api_key,
    folderName,
    albumId
  };
}

/**
 * Helper to fetch Streamtape specific credentials
 */
async function getStreamtapeSettings() {
  const settings = await getStorageSettings();
  return {
    login: (settings.streamtape_login || '').trim(),
    key: (settings.streamtape_key || '').trim()
  };
}

/**
 * Helper to verify authenticated cloud credentials (no anonymous uploads allowed)
 */
async function getCloudAuthReadiness() {
  const settings = await getStorageSettings();
  const storageProvider = (settings.storage_provider || 'cloud').trim();
  const accounts = Array.isArray(settings.imglink_api_keys) ? settings.imglink_api_keys : [];
  const enabledAccounts = accounts.filter(a => a && a.enabled && a.api_key);
  const hasImgLink = enabledAccounts.length > 0 || Boolean((settings.imglink_api_key || '').trim());
  const hasStreamtape = Boolean((settings.streamtape_login || '').trim() && (settings.streamtape_key || '').trim());
  const hasCatbox = Boolean((settings.catbox_userhash || '').trim());

  const missing_credentials = [];
  if (storageProvider === 'cloud') {
    if (!hasImgLink) missing_credentials.push('imglink_api_key');
    if (!hasStreamtape) missing_credentials.push('streamtape_login/streamtape_key');
    if (!hasCatbox) missing_credentials.push('catbox_userhash');
  }

  return {
    storage_provider: storageProvider,
    authenticated_ready: storageProvider !== 'cloud' || (hasImgLink && hasStreamtape && hasCatbox),
    providers: {
      imglink: hasImgLink,
      streamtape: hasStreamtape,
      catbox: hasCatbox
    },
    imglink_account_count: accounts.length,
    imglink_active_count: enabledAccounts.length,
    missing_credentials
  };
}

/**
 * Upload an image to ImgLink.cc with 3-attempt automatic retry (Authenticated mode only)
 *
 * @param {Buffer} buffer - Image file buffer
 * @param {string} filename - Filename (e.g. photo.jpg)
 * @param {string} mimetype - MIME type (e.g. image/jpeg)
 * @param {string} [customApiKey] - Optional API key override
 * @param {string} [folder] - Target folder/album name on ImgLink (auto-created on first use)
 * @param {number} [maxRetries=3] - Number of retries on failure before throwing error
 * @param {object} [options] - Optional account/subject routing context { accountId, subjectId, itemType, recordAssetAccount }
 * @returns {Promise<{success: boolean, url: string, thumb_url: string, id: string, viewer_url: string, imglink_account_id?: string}>}
 */
async function uploadImageToImgLink(buffer, filename = 'image.jpg', mimetype = 'image/jpeg', customApiKey = null, folder = null, maxRetries = 3, options = {}) {
  const accounts = await getImgLinkAccounts();
  let apiKey = '';
  let accountId = options?.accountId || '';
  let effectiveFolder = folder;

  if (customApiKey !== null) {
    apiKey = String(customApiKey || '').trim();
    if (!accountId && apiKey) {
      accountId = accounts.find(a => a.api_key === apiKey)?.id || '';
    }
  } else if (options?.subjectId) {
    const ctx = await resolveImgLinkContextForSubject(options.subjectId, options);
    apiKey = ctx.apiKey;
    accountId = ctx.accountId;
    if (!effectiveFolder && ctx.folderName) effectiveFolder = ctx.folderName;
  } else if (accountId) {
    const found = accounts.find(a => a.id === accountId && a.api_key);
    if (!found) {
      const err = new Error(`ImgLink account "${accountId}" is not configured or was removed.`);
      err.statusCode = 400;
      err.imglink_account_id = accountId;
      throw err;
    }
    apiKey = found.api_key;
  } else {
    const chosen = await selectImgLinkAccountForNewProfile(options?.preferredAccountId || null);
    apiKey = chosen?.api_key || '';
    accountId = chosen?.id || '';
  }

  if (!apiKey) {
    const err = new Error('ImgLink API Key is required. Anonymous uploads are disabled.');
    err.statusCode = 400;
    throw err;
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000); // 20s timeout per attempt so 524 doesn't hang 100s

    try {
      const formData = new FormData();
      formData.append('file', new Blob([buffer], { type: mimetype }), filename);
      if (effectiveFolder && effectiveFolder.trim()) {
        formData.append('folder', effectiveFolder.trim());
        formData.append('album', effectiveFolder.trim());
      }

      const headers = {
        'User-Agent': 'MediaShare/1.0',
        'X-API-Key': apiKey
      };

      const response = await fetch('https://imglink.cc/api/v1/upload', {
        method: 'POST',
        headers,
        body: formData,
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        let errDetail = '';
        if (response.status === 429) {
          const raw = await response.text().catch(() => '');
          errDetail = raw.slice(0, 150) || 'Rate limit exceeded (100 uploads/hr)';
          const rateErr = new Error(`ImgLink API returned 429 Rate Limit Exceeded: ${errDetail}`);
          rateErr.statusCode = 429;
          rateErr.isRateLimit = true;
          rateErr.imglink_account_id = accountId;
          throw rateErr;
        } else if (response.status === 524) {
          errDetail = 'Cloudflare Origin Timeout 524 (ImgLink origin server timed out)';
        } else if (response.status === 502) {
          errDetail = 'Bad Gateway 502 (ImgLink origin unreachable)';
        } else if (response.status === 503) {
          errDetail = 'Service Unavailable 503';
        } else if (response.status === 504) {
          errDetail = 'Gateway Timeout 504';
        } else {
          const raw = await response.text().catch(() => '');
          errDetail = raw.includes('<html') || raw.includes('<!DOCTYPE') ? 'HTML error page' : raw.slice(0, 150);
          if (/rate\s*limit|limit\s*exceed|too\s*many\s*requests/i.test(errDetail)) {
            const rateErr = new Error(`ImgLink API rate limit exceeded (${response.status}): ${errDetail}`);
            rateErr.statusCode = 429;
            rateErr.isRateLimit = true;
            rateErr.imglink_account_id = accountId;
            throw rateErr;
          }
        }
        throw new Error(`ImgLink API returned ${response.status} ${response.statusText || ''}: ${errDetail}`);
      }

      const data = await response.json();
      if (accountId) {
        await recordImgLinkEvent({
          accountId,
          subjectId: options?.subjectId || null,
          itemType: options?.itemType || 'image',
          status: 'ok'
        });
        if (options?.recordAssetAccount && data.url) {
          await recordImgLinkAssetAccount(data.url, accountId, data.id || '');
        }
      }
      return {
        success: true,
        id: data.id,
        url: data.url,
        thumb_url: data.thumbnail || data.url,
        viewer_url: data.viewer || data.url,
        delete_url: data.delete || null,
        storage_provider: 'imglink',
        imglink_account_id: accountId,
        folder: effectiveFolder ? effectiveFolder.trim() : ''
      };
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.isRateLimit || err.statusCode === 429) {
        if (accountId) {
          err.imglink_account_id = accountId;
          await recordImgLinkEvent({
            accountId,
            subjectId: options?.subjectId || null,
            itemType: options?.itemType || 'image',
            status: 'rate_limited',
            cooldownMs: 30 * 60 * 1000
          });
        }
        throw err; // Do not hammer ImgLink with rapid retries on 429 rate-limit
      }
      const errMsg = err.name === 'AbortError' ? 'Request timed out after 20s' : err.message;
      lastError = new Error(errMsg);
      console.warn(`[uploadImageToImgLink] Attempt ${attempt}/${maxRetries + 1} failed: ${errMsg}`);

      if (attempt <= maxRetries) {
        await new Promise(r => setTimeout(r, Math.min(attempt * 1000, 3000)));
      }
    }
  }

  throw new Error(`ImgLink upload failed after ${maxRetries} retries: ${lastError?.message || 'Unknown error'}`);
}

/**
 * Post a binary multipart upload directly to Catbox.moe with explicit Content-Length and browser headers.
 */
function uploadBufferToCatbox(buffer, filename = 'video.mp4', userhash = '', mimetype = 'video/mp4') {
  return new Promise((resolve, reject) => {
    const boundary = '----CatboxFormBoundary' + Math.random().toString(36).substring(2) + Date.now().toString(36);
    const cleanFilename = path.basename(filename || 'video.mp4').replace(/["\r\n]/g, '') || 'video.mp4';
    const cleanMime = mimetype || 'video/mp4';

    const parts = [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="reqtype"\r\n\r\nfileupload\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="userhash"\r\n\r\n${userhash}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="fileToUpload"; filename="${cleanFilename}"\r\nContent-Type: ${cleanMime}\r\n\r\n`),
      buffer,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ];

    const contentLength = parts.reduce((sum, p) => sum + p.length, 0);

    const req = https.request({
      hostname: 'catbox.moe',
      port: 443,
      path: '/user/api.php',
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': contentLength,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Origin': 'https://catbox.moe',
        'Referer': 'https://catbox.moe/',
        'Accept': '*/*',
        'Connection': 'close'
      },
      timeout: 300000 // 5 minutes
    }, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        const trimmed = body.trim();
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`Catbox API returned ${res.statusCode}: ${trimmed.slice(0, 250)}`));
        }
        if (!trimmed.startsWith('http')) {
          return reject(new Error(`Catbox upload failed with response: ${trimmed.slice(0, 200)}`));
        }
        resolve(trimmed);
      });
    });

    req.on('error', err => reject(new Error(`Catbox network error: ${err.message}`)));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Catbox upload timed out'));
    });

    for (const part of parts) {
      req.write(part);
    }
    req.end();
  });
}

/**
 * Verify that an uploaded Catbox URL actually has non-zero content matching expected size.
 * Uses GET with Range: bytes=0-0 (since Catbox HEAD requests return Content-Length: 0 even for valid files).
 */
async function verifyCatboxUploadedFile(fileUrl, expectedBytes = null) {
  if (!fileUrl || !/^https?:\/\//i.test(String(fileUrl))) {
    const err = new Error('Invalid Catbox URL returned');
    err.isCorruptFile = true;
    throw err;
  }

  let lastErr = null;
  for (let checkAttempt = 1; checkAttempt <= 2; checkAttempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    try {
      const resp = await fetch(fileUrl, {
        method: 'GET',
        headers: {
          'Range': 'bytes=0-0',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
        },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      // HTTP 416 on bytes=0-0 means remote file has 0 bytes
      if (resp.status === 416) {
        await resp.body?.cancel?.().catch(() => {});
        const cr = resp.headers?.get?.('content-range') || '';
        const err = new Error(`Catbox stored 0-byte empty file (HTTP 416 ${cr})`);
        err.isCorruptFile = true;
        throw err;
      }

      if (resp.status === 404 && checkAttempt === 1) {
        await resp.body?.cancel?.().catch(() => {});
        await new Promise(r => setTimeout(r, 500));
        continue;
      }

      if (!resp.ok && resp.status !== 206) {
        await resp.body?.cancel?.().catch(() => {});
        const err = new Error(`Catbox verification returned HTTP ${resp.status}`);
        err.isCorruptFile = true;
        throw err;
      }

      let remoteTotalSize = null;
      const clHeader = resp.headers?.get?.('content-length');
      const crHeader = resp.headers?.get?.('content-range') || '';

      if (resp.status === 206) {
        const match = crHeader.match(/bytes\s+\d+-\d+\/(\d+)/i);
        if (match) {
          remoteTotalSize = parseInt(match[1], 10);
        } else if (clHeader !== null && clHeader !== undefined && clHeader !== '') {
          remoteTotalSize = parseInt(clHeader, 10);
        }
        await resp.body?.cancel?.().catch(() => {});
      } else {
        if (clHeader !== null && clHeader !== undefined && clHeader !== '') {
          remoteTotalSize = parseInt(clHeader, 10);
          await resp.body?.cancel?.().catch(() => {});
        } else if (resp.body?.getReader) {
          const reader = resp.body.getReader();
          const { value } = await reader.read();
          remoteTotalSize = value ? value.length : 0;
          await reader.cancel().catch(() => {});
        }
      }

      if (remoteTotalSize === null || Number.isNaN(remoteTotalSize) || remoteTotalSize <= 0) {
        const err = new Error(`Catbox stored 0-byte empty file (${fileUrl})`);
        err.isCorruptFile = true;
        throw err;
      }

      if (expectedBytes && expectedBytes > 0 && resp.status === 206 && remoteTotalSize !== expectedBytes) {
        const err = new Error(`Catbox file size mismatch: stored ${remoteTotalSize} bytes, expected ${expectedBytes} bytes`);
        err.isCorruptFile = true;
        throw err;
      }
      if (expectedBytes && expectedBytes > 0 && resp.status === 200 && clHeader && remoteTotalSize !== expectedBytes) {
        const err = new Error(`Catbox file size mismatch: stored ${remoteTotalSize} bytes, expected ${expectedBytes} bytes`);
        err.isCorruptFile = true;
        throw err;
      }

      return { verified: true, remoteSize: remoteTotalSize };
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.isCorruptFile) throw err;
      lastErr = err;
      if (checkAttempt === 1) {
        await new Promise(r => setTimeout(r, 500));
      }
    }
  }

  throw new Error(`Failed to verify Catbox uploaded file: ${lastErr?.message || 'Unknown error'}`);
}

/**
 * Upload a video to Catbox.moe with 3-attempt automatic retry (Authenticated userhash required).
 * Verifies non-zero remote file size after upload and deletes any corrupt/0-byte Catbox stub before retrying.
 * 
 * @param {Buffer} buffer - Video file buffer
 * @param {string} filename - Filename (e.g. video.mp4)
 * @param {string} [customUserhash] - Optional userhash override
 * @param {number} [maxRetries=3] - Number of retries on failure before throwing error
 * @param {string} [mimetype='video/mp4'] - Video MIME type
 * @returns {Promise<{success: boolean, url: string, filename: string, size?: number}>}
 */
async function uploadVideoToCatbox(buffer, filename = 'video.mp4', customUserhash = null, maxRetries = 3, mimetype = 'video/mp4') {
  const settings = await getStorageSettings();
  const userhash = (customUserhash !== null ? customUserhash : settings.catbox_userhash || '').trim();

  if (!userhash) {
    const err = new Error('Catbox userhash is required. Anonymous uploads are disabled.');
    err.statusCode = 400;
    throw err;
  }

  const uploadFn = module.exports.uploadBufferToCatbox || uploadBufferToCatbox;
  const verifyFn = module.exports.verifyCatboxUploadedFile || verifyCatboxUploadedFile;
  const deleteFn = module.exports.deleteFromCatbox || deleteFromCatbox;

  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    let uploadedUrl = null;
    try {
      const resultUrl = await uploadFn(buffer, filename, userhash, mimetype);
      uploadedUrl = resultUrl;
      const baseFilename = resultUrl.split('/').pop();

      const verifyRes = await verifyFn(resultUrl, buffer.length);

      return {
        success: true,
        url: resultUrl,
        filename: baseFilename,
        size: verifyRes?.remoteSize || buffer.length
      };
    } catch (err) {
      if (uploadedUrl) {
        const badFilename = uploadedUrl.split('/').pop();
        console.warn(`[uploadVideoToCatbox] Verification failed for ${uploadedUrl} (${err.message}); deleting corrupt file from Catbox...`);
        await deleteFn(badFilename, userhash).catch(() => {});
      }
      lastError = err;
      console.warn(`[uploadVideoToCatbox] Attempt ${attempt}/${maxRetries + 1} failed: ${err.message}`);
      if (attempt <= maxRetries) {
        await new Promise(r => setTimeout(r, Math.min(attempt * 800, 3000)));
      }
    }
  }

  throw new Error(`Catbox upload failed after ${maxRetries} retries: ${lastError?.message || 'Unknown error'}`);
}

/**
 * Delete an image from ImgLink.cc using the owning account's API key
 */
async function deleteFromImgLink(imageId, customApiKey = null, options = {}) {
  if (!imageId) return { success: false, error: 'No image ID provided' };

  const accounts = await getImgLinkAccounts();
  let candidateKeys = [];

  if (customApiKey !== null) {
    const trimmed = String(customApiKey || '').trim();
    if (trimmed) candidateKeys.push(trimmed);
  } else {
    let accountId = (options?.accountId || '').trim();
    if (!accountId && options?.assetUrl) {
      accountId = await lookupImgLinkAssetAccount(options.assetUrl);
    }
    if (!accountId && options?.subjectId) {
      const subj = await dbGet('SELECT imglink_account_id FROM subjects WHERE id = ?', [options.subjectId]).catch(() => null);
      accountId = (subj?.imglink_account_id || '').trim();
    }

    if (accountId) {
      const match = accounts.find(a => a.id === accountId && a.api_key);
      if (!match) {
        return {
          success: false,
          error: `ImgLink account "${accountId}" key is missing; cannot delete image remotely from CDN.`
        };
      }
      candidateKeys.push(match.api_key);
    } else {
      // Legacy unpinned asset: try all configured account keys (primary first)
      candidateKeys = accounts.map(a => a.api_key).filter(Boolean);
    }
  }

  if (candidateKeys.length === 0) {
    return { 
      success: false, 
      error: 'ImgLink API Key is not configured. An API Key is required by ImgLink to delete images from their CDN (anonymous uploads cannot be deleted via API).' 
    };
  }

  let lastError = null;
  for (const apiKey of candidateKeys) {
    try {
      const response = await fetch(`https://imglink.cc/api/v1/image/${imageId}`, {
        method: 'DELETE',
        headers: {
          'X-API-Key': apiKey,
          'User-Agent': 'MediaShare/1.0'
        }
      });

      if (response.ok) {
        if (options?.assetUrl) {
          await dbRun('DELETE FROM imglink_asset_accounts WHERE asset_url = ?', [options.assetUrl]).catch(() => {});
        }
        return { success: true };
      }
      const errText = await response.text().catch(() => '');
      lastError = `ImgLink delete returned ${response.status}: ${errText.slice(0, 200)}`;
    } catch (err) {
      lastError = err.message;
    }
  }
  return { success: false, error: lastError || 'ImgLink delete failed' };
}

/**
 * Delete a video from Catbox.moe
 */
async function deleteFromCatbox(filenameOrUrl, customUserhash = null) {
  if (!filenameOrUrl) return { success: false, error: 'No file provided' };
  const settings = await getStorageSettings();
  const userhash = (customUserhash !== null ? customUserhash : settings.catbox_userhash || '').trim();

  if (!userhash) {
    return { 
      success: false, 
      error: 'Catbox userhash is not configured. A userhash is required by Catbox to delete files (anonymous uploads cannot be deleted via API).' 
    };
  }

  const filename = filenameOrUrl.split('/').pop().trim();
  const formData = new FormData();
  formData.append('reqtype', 'deletefiles');
  formData.append('userhash', userhash);
  formData.append('files', filename);

  try {
    const response = await fetch('https://catbox.moe/user/api.php', {
      method: 'POST',
      body: formData
    });

    const text = (await response.text()).trim();
    const lower = text.toLowerCase();
    const ok = response.ok &&
      !lower.includes("doesn't exist") &&
      !lower.includes('does not exist') &&
      !lower.includes('invalid userhash') &&
      !lower.includes('not signed in') &&
      !lower.includes('error');
    return { success: ok, message: text };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Test ImgLink API Key connection
 */
async function testImgLinkConnection(apiKey) {
  const key = (apiKey || '').trim();
  if (!key) {
    // If empty, verify anonymous reachability
    try {
      const resp = await fetch('https://imglink.cc/api/upload', {
        method: 'OPTIONS',
        headers: { 'User-Agent': 'MediaShare/1.0' }
      });
      return {
        success: true,
        mode: 'anonymous',
        message: 'ImgLink is reachable (Anonymous mode: uploads work without key, limited to 10/10min per IP).'
      };
    } catch (err) {
      return { success: false, error: `Could not reach ImgLink.cc: ${err.message}` };
    }
  }

  try {
    const resp = await fetch('https://imglink.cc/api/v1/me', {
      method: 'GET',
      headers: {
        'X-API-Key': key,
        'User-Agent': 'MediaShare/1.0'
      }
    });

    if (resp.ok) {
      const data = await resp.json().catch(() => ({}));
      const identity =
        data?.user?.email ||
        data?.email ||
        data?.user?.username ||
        data?.username ||
        data?.user?.id ||
        data?.id ||
        '';
      return {
        success: true,
        mode: 'authenticated',
        account_identity: identity ? String(identity) : '',
        message: identity
          ? `ImgLink API key verified (${identity})! Authenticated uploads enabled (100 uploads/hr).`
          : 'ImgLink API key verified successfully! Authenticated uploads enabled (100 uploads/hr).',
        details: data
      };
    }

    if (resp.status === 401 || resp.status === 403) {
      return {
        success: false,
        error: 'Invalid ImgLink API Key. Please check the key in your ImgLink dashboard.'
      };
    }

    const err = await resp.text().catch(() => '');
    return {
      success: false,
      error: `ImgLink returned HTTP ${resp.status}: ${err.slice(0, 200)}`
    };
  } catch (err) {
    return { success: false, error: `Failed to connect to ImgLink.cc: ${err.message}` };
  }
}

/**
 * Test Catbox.moe userhash connection
 */
async function testCatboxConnection(userhash) {
  const hash = (userhash || '').trim();
  try {
    // Catbox API responds to POST
    const formData = new FormData();
    formData.append('reqtype', 'fileupload');
    if (hash) {
      formData.append('userhash', hash);
    }
    // Ping with an empty test to check connectivity & hash
    const resp = await fetch('https://catbox.moe/user/api.php', {
      method: 'POST',
      body: formData
    });

    const text = await resp.text();
    // Catbox returns error messages in text
    if (text.toLowerCase().includes('userhash does not exist') || text.toLowerCase().includes('invalid userhash')) {
      return {
        success: false,
        error: 'Catbox userhash is invalid. Please verify your account userhash from catbox.moe.'
      };
    }

    return {
      success: true,
      mode: hash ? 'authenticated' : 'anonymous',
      message: hash 
        ? 'Catbox.moe is connected! Uploads will be linked to your userhash with file deletion capability.' 
        : 'Catbox.moe is reachable! (Anonymous mode enabled: videos upload freely, cannot be deleted via API).'
    };
  } catch (err) {
    return { success: false, error: `Failed to reach Catbox.moe: ${err.message}` };
  }
}

/**
 * Robust HTTP/HTTPS GET request for Streamtape API with multi-host fallback
 * Streamtape CDN frequently drops connections via api.streamtape.com in certain regions,
 * so we fallback across api.streamtape.to, api.streamtape.com, and api.streamtape.net.
 */
function streamtapeApiRequest(pathAndQuery) {
  const hosts = ['api.streamtape.to', 'api.streamtape.com', 'api.streamtape.net'];
  const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

  return new Promise((resolve, reject) => {
    let lastErr = null;

    function tryHost(index) {
      if (index >= hosts.length) {
        return reject(lastErr || new Error('All Streamtape API hosts failed'));
      }
      const host = hosts[index];
      const url = `https://${host}${pathAndQuery.startsWith('/') ? pathAndQuery : '/' + pathAndQuery}`;

      const req = https.get(url, {
        headers: {
          'User-Agent': userAgent,
          'Accept': 'application/json',
          'Connection': 'close'
        },
        timeout: 15000
      }, res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            resolve({ host, status: res.statusCode, data });
          } catch (jsonErr) {
            lastErr = new Error(`Streamtape API non-JSON response from ${host} (${res.statusCode}): ${body.slice(0, 150)}`);
            tryHost(index + 1);
          }
        });
      });

      req.on('error', err => {
        lastErr = new Error(`Streamtape ${host} failed: ${err.message}`);
        tryHost(index + 1);
      });

      req.on('timeout', () => {
        req.destroy();
        lastErr = new Error(`Streamtape ${host} request timed out`);
        tryHost(index + 1);
      });
    }

    tryHost(0);
  });
}

/**
 * Upload binary video buffer to Streamtape upload ticket URL using native multipart request
 */
function uploadBufferToStreamtapeUrl(uploadUrl, buffer, filename = 'video.mp4', mimetype = 'video/mp4') {
  return new Promise((resolve, reject) => {
    const { URL } = require('url');
    const parsedUrl = new URL(uploadUrl);
    const boundary = '----StreamtapeFormBoundary' + Math.random().toString(36).substring(2) + Date.now().toString(36);

    const cleanFilename = path.basename(filename || 'video.mp4').replace(/"/g, '');
    const cleanMime = mimetype || 'video/mp4';

    const header = Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${cleanFilename}"\r\n` +
      `Content-Type: ${cleanMime}\r\n\r\n`
    );
    const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
    const contentLength = header.length + buffer.length + footer.length;

    const options = {
      method: 'POST',
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': contentLength,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Connection': 'close'
      },
      timeout: 300000 // 5 minutes
    };

    const protocol = parsedUrl.protocol === 'https:' ? https : http;
    const req = protocol.request(options, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (data.status === 200 && data.result?.id) {
            return resolve(data.result);
          }
          reject(new Error(`Streamtape upload response error (${res.statusCode}): ${data.msg || body}`));
        } catch (e) {
          reject(new Error(`Streamtape upload non-JSON response (${res.statusCode}): ${body.slice(0, 200)}`));
        }
      });
    });

    req.on('error', err => reject(new Error(`Streamtape upload network error: ${err.message}`)));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Streamtape upload timed out'));
    });

    req.write(header);
    req.write(buffer);
    req.write(footer);
    req.end();
  });
}

/**
 * Test Streamtape API connection
 */
async function testStreamtapeConnection(customLogin = null, customKey = null) {
  const credentials = await getStreamtapeSettings();
  const login = (customLogin !== null ? customLogin : credentials.login || '').trim();
  const key = (customKey !== null ? customKey : credentials.key || '').trim();

  if (!login || !key) {
    return {
      success: false,
      error: 'Streamtape API login and key are required. Please configure them in AI Configuration / Cloud Storage.'
    };
  }

  try {
    const res = await streamtapeApiRequest(`/account/info?login=${encodeURIComponent(login)}&key=${encodeURIComponent(key)}`);
    const data = res.data;

    if (data.status === 200 && data.msg === 'OK') {
      const info = data.result || {};
      const storageMb = info.storage_used ? Math.round(info.storage_used / 1024 / 1024) : 0;
      return {
        success: true,
        message: `Streamtape API connected successfully! (Account: ${info.email || login}, Storage Used: ${storageMb} MB via ${res.host})`,
        account: info
      };
    }

    return {
      success: false,
      error: data.msg || 'Streamtape API returned non-OK status. Please verify your login and key.'
    };
  } catch (err) {
    return {
      success: false,
      error: `Failed to connect to Streamtape: ${err.message}`
    };
  }
}

/**
 * Upload a video to Streamtape.com with 3-attempt automatic retry
 * Step 1: Request an upload URL from Streamtape API
 * Step 2: POST the binary video file via native multipart request
 *
 * @param {Buffer} buffer - Video file buffer
 * @param {string} filename - Filename (e.g. video.mp4)
 * @param {string} mimetype - MIME type (e.g. video/mp4)
 * @param {string} [customLogin] - Optional login override
 * @param {string} [customKey] - Optional key override
 * @param {number} [maxRetries=3] - Number of retries on failure before throwing error
 * @returns {Promise<{success: boolean, id: string, url: string, embed_url: string, name: string, size: number}>}
 */
async function uploadVideoToStreamtape(buffer, filename = 'video.mp4', mimetype = 'video/mp4', customLogin = null, customKey = null, maxRetries = 3) {
  const credentials = await getStreamtapeSettings();
  const login = (customLogin !== null ? customLogin : credentials.login || '').trim();
  const key = (customKey !== null ? customKey : credentials.key || '').trim();

  if (!login || !key) {
    throw new Error('Streamtape login or key is not configured');
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      // Step 1: Get dynamic upload URL with resilient multi-host fallback
      const ticketRes = await streamtapeApiRequest(`/file/ul?login=${encodeURIComponent(login)}&key=${encodeURIComponent(key)}`);
      const ticketData = ticketRes.data;

      if (ticketData.status !== 200 || !ticketData.result?.url) {
        throw new Error(`Streamtape rejected upload ticket: ${ticketData.msg || 'No upload URL received'}`);
      }

      const uploadUrl = ticketData.result.url;

      // Step 2: Upload file via native multipart request
      const result = await uploadBufferToStreamtapeUrl(uploadUrl, buffer, filename, mimetype);
      const fileId = result.id;

      return {
        success: true,
        id: fileId,
        url: result.url ? String(result.url).replace('streamtape.com', 'streamta.pe') : `https://streamta.pe/v/${fileId}`,
        embed_url: `https://streamta.pe/e/${fileId}`,
        name: result.name || filename,
        size: result.size || buffer.length
      };
    } catch (err) {
      lastError = err;
      console.warn(`[uploadVideoToStreamtape] Attempt ${attempt}/${maxRetries + 1} failed: ${err.message}`);
      if (attempt <= maxRetries) {
        await new Promise(r => setTimeout(r, Math.min(attempt * 800, 3000)));
      }
    }
  }

  throw new Error(`Streamtape upload failed after ${maxRetries} retries: ${lastError?.message || 'Unknown error'}`);
}

/**
 * Replicate an already-uploaded Catbox.moe video onto Streamtape without creating any local copy.
 * Step A: Try Streamtape server-to-server remote download (/remotedl/add + /remotedl/status) directly from Catbox URL.
 * Step B: If remote download is slow/fails, stream Catbox file directly into memory and upload to Streamtape.
 */
async function replicateCatboxToStreamtape(catboxUrl, filename = 'video.mp4', customLogin = null, customKey = null) {
  if (!catboxUrl || !/^https?:\/\//i.test(catboxUrl)) {
    throw new Error('Valid Catbox.moe URL is required to replicate to Streamtape');
  }

  const credentials = await getStreamtapeSettings();
  const login = (customLogin !== null ? customLogin : credentials.login || '').trim();
  const key = (customKey !== null ? customKey : credentials.key || '').trim();
  if (!login || !key) {
    throw new Error('Streamtape login or key is not configured');
  }

  // Step A: Attempt Streamtape direct server-to-server Remote Upload from Catbox URL
  try {
    const addRes = await streamtapeApiRequest(
      `/remotedl/add?login=${encodeURIComponent(login)}&key=${encodeURIComponent(key)}&url=${encodeURIComponent(catboxUrl)}&name=${encodeURIComponent(filename)}`
    );
    const remoteId = addRes?.data?.status === 200 ? addRes?.data?.result?.id : null;

    if (remoteId) {
      // Poll status up to 10 times (~20s) for fast server-to-server completion
      for (let poll = 0; poll < 10; poll++) {
        await new Promise(r => setTimeout(r, 2000));
        const stRes = await streamtapeApiRequest(
          `/remotedl/status?login=${encodeURIComponent(login)}&key=${encodeURIComponent(key)}&id=${encodeURIComponent(remoteId)}`
        );
        const resultMap = stRes?.data?.result || {};
        const item = resultMap[remoteId] || Object.values(resultMap)[0];
        if (!item) continue;

        if (item.status === 'finished') {
          const fileId =
            (item.url && extractStreamtapeId(String(item.url))) ||
            (item.linkid && extractStreamtapeId(String(item.linkid))) ||
            (item.extid && item.extid !== false ? String(item.extid) : null);
          if (fileId) {
            return {
              success: true,
              id: fileId,
              url: `https://streamta.pe/v/${fileId}`,
              embed_url: `https://streamta.pe/e/${fileId}`,
              name: filename,
              method: 'remotedl'
            };
          }
        } else if (item.status === 'error' || item.status === 'failed') {
          console.warn(`[replicateCatboxToStreamtape] RemoteDL status=${item.status}, falling back to direct transfer`);
          break;
        }
      }

      // Best-effort cleanup if remote task did not finish within quick poll window
      await streamtapeApiRequest(
        `/remotedl/remove?login=${encodeURIComponent(login)}&key=${encodeURIComponent(key)}&id=${encodeURIComponent(remoteId)}`
      ).catch(() => {});
    }
  } catch (remoteErr) {
    console.warn('[replicateCatboxToStreamtape] RemoteDL attempt failed, transferring directly from Catbox URL:', remoteErr.message);
  }

  // Step B: Direct in-memory transfer from Catbox URL -> Streamtape upload (no local disk writes)
  const resp = await fetch(catboxUrl);
  if (!resp.ok) {
    throw new Error(`Failed to fetch video from Catbox backup (HTTP ${resp.status})`);
  }
  const ab = await resp.arrayBuffer();
  const videoBuffer = Buffer.from(ab);
  if (!videoBuffer.length) {
    throw new Error('Catbox backup returned an empty video file');
  }

  const uploadFn = module.exports.uploadVideoToStreamtape || uploadVideoToStreamtape;
  const uploaded = await uploadFn(videoBuffer, filename, 'video/mp4', login, key, 3);
  return {
    ...uploaded,
    method: 'catbox-fetch'
  };
}

/**
 * Delete a file from Streamtape.com
 */
async function deleteFromStreamtape(fileId, customLogin = null, customKey = null) {
  if (!fileId) return { success: false, error: 'No file ID provided' };
  const credentials = await getStreamtapeSettings();
  const login = (customLogin !== null ? customLogin : credentials.login || '').trim();
  const key = (customKey !== null ? customKey : credentials.key || '').trim();

  if (!login || !key) {
    return { success: false, error: 'Streamtape credentials not configured' };
  }

  try {
    const res = await streamtapeApiRequest(`/file/delete?login=${encodeURIComponent(login)}&key=${encodeURIComponent(key)}&file=${encodeURIComponent(fileId)}`);
    const data = res.data;
    if (data.status === 200) {
      return { success: true, message: 'Deleted from Streamtape' };
    }
    return { success: false, error: data.msg || 'Streamtape delete returned non-200 status' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Extract Streamtape file ID from URL or bare ID
 */
function extractStreamtapeId(urlOrId) {
  if (!urlOrId) return null;
  const str = String(urlOrId).trim();
  if (/^[a-zA-Z0-9_-]{8,32}$/.test(str)) {
    return str;
  }
  const match = str.match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i);
  if (match) return match[1];
  return null;
}

/**
 * Extract first frame of video buffer and upload poster to ImgLink under profile album
 */
async function extractAndUploadVideoPoster(buffer, filename, subjectName = '', options = {}) {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  const { extractVideoFirstFrame } = require('./aiService');

  let tempVideoPath = null;
  let extractedFramePath = null;
  try {
    const tempDir = os.tmpdir();
    const ext = path.extname(filename).toLowerCase() || '.mp4';
    tempVideoPath = path.join(tempDir, `vid_${Date.now()}_${Math.random().toString(36).substring(2, 7)}${ext}`);
    await fs.promises.writeFile(tempVideoPath, buffer);

    // Extract frame directly into OS temp directory (so local uploads/thumbs stays completely clean)
    const frameRes = extractVideoFirstFrame(tempVideoPath, tempDir);
    if (frameRes && frameRes.filePath && fs.existsSync(frameRes.filePath)) {
      extractedFramePath = frameRes.filePath;
      const frameBuf = await fs.promises.readFile(frameRes.filePath);
      const targetFolder = options?.imglinkFolderName || subjectName || '';
      const posterRes = await uploadImageToImgLink(
        frameBuf,
        `poster_${path.basename(frameRes.filePath)}`,
        'image/jpeg',
        options?.customApiKey !== undefined ? options.customApiKey : null,
        targetFolder,
        3,
        {
          accountId: options?.imglinkAccountId || options?.accountId || '',
          subjectId: options?.subjectId || null,
          itemType: 'video_thumb'
        }
      );
      // Clean up the temporary extracted frame from OS temp immediately
      await fs.promises.unlink(extractedFramePath).catch(() => {});
      extractedFramePath = null;
      return posterRes.thumb_url || posterRes.url || '';
    }
  } catch (err) {
    console.warn('[extractAndUploadVideoPoster] Poster extraction notice:', err.message);
  } finally {
    if (tempVideoPath && fs.existsSync(tempVideoPath)) {
      await fs.promises.unlink(tempVideoPath).catch(() => {});
    }
    if (extractedFramePath && fs.existsSync(extractedFramePath)) {
      await fs.promises.unlink(extractedFramePath).catch(() => {});
    }
  }
  return '';
}

/**
 * Dual Video Upload: Streamtape (primary) + Catbox (secondary backup dump)
 * Extracts first frame and uploads poster to ImgLink (with subjectName folder/album).
 *
 * @param {Buffer} buffer - Video buffer
 * @param {string} filename - Filename
 * @param {string} mimetype - MIME type
 * @param {string} subjectName - Name of subject/profile for folder grouping
 * @returns {Promise<{
 *   original_url: string,
 *   backup_url: string,
 *   streamtape_id: string,
 *   catbox_id: string,
 *   streamtape_url: string,
 *   thumb_url: string,
 *   storage_provider: string,
 *   file_size: number
 * }>}
 */
/**
 * Dual Video Upload: Streamtape (primary) + Catbox (secondary backup dump)
 * Extracts first frame and uploads poster to ImgLink (with subjectName folder/album).
 * Retries up to 3 times for each provider on failure.
 * If both providers fail after retries, preserves the first frame poster and returns failure status.
 *
 * @param {Buffer} buffer - Video buffer
 * @param {string} filename - Filename
 * @param {string} mimetype - MIME type
 * @param {string} subjectName - Name of subject/profile for folder grouping
 * @returns {Promise<{
 *   original_url: string,
 *   backup_url: string,
 *   streamtape_id: string,
 *   catbox_id: string,
 *   streamtape_url: string,
 *   thumb_url: string,
 *   storage_provider: string,
 *   streamtape_status: string,
 *   catbox_status: string,
 *   streamtape_error: string|null,
 *   catbox_error: string|null,
 *   file_size: number
 * }>}
 */
async function uploadVideoDual(buffer, filename = 'video.mp4', mimetype = 'video/mp4', subjectName = '', options = {}) {
  const skipCatbox = Boolean(options && options.skipCatbox);
  const effectiveFolder = options?.imglinkFolderName || subjectName || '';
  // 1. Poster thumbnail upload to ImgLink (with automatic 3-attempt retry)
  const posterFn = module.exports.extractAndUploadVideoPoster || extractAndUploadVideoPoster;
  const posterPromise = posterFn(buffer, filename, effectiveFolder, {
    imglinkAccountId: options?.imglinkAccountId || '',
    subjectId: options?.subjectId || null,
    imglinkFolderName: effectiveFolder
  }).catch(() => '');

  // 2. Concurrently upload to Streamtape (primary) and Catbox (secondary dump), each with 3-attempt retry
  let stError = null;
  let cbError = skipCatbox ? 'Skipped (Catbox uploads on 30-minute cooldown hold)' : null;

  const streamtapeFn = module.exports.uploadVideoToStreamtape || uploadVideoToStreamtape;
  const catboxFn = module.exports.uploadVideoToCatbox || uploadVideoToCatbox;

  const streamtapePromise = streamtapeFn(buffer, filename, mimetype, null, null, 3).catch(err => {
    stError = err.message;
    console.warn('[uploadVideoDual] Streamtape upload failed after 3 retries:', err.message);
    return null;
  });

  const catboxPromise = skipCatbox
    ? Promise.resolve(null)
    : catboxFn(buffer, filename, null, 3, mimetype).catch(err => {
        cbError = err.message;
        console.warn('[uploadVideoDual] Catbox upload failed after 3 retries:', err.message);
        return null;
      });

  const [posterUrl, stResult, cbResult] = await Promise.all([
    posterPromise,
    streamtapePromise,
    catboxPromise
  ]);

  let original_url = '';
  let backup_url = '';
  let streamtape_id = '';
  let catbox_id = '';
  let streamtape_url = '';
  let storage_provider = 'failed';
  const streamtape_status = stResult ? 'ready' : 'failed';
  const catbox_status = cbResult ? 'ready' : 'failed';

  if (stResult) {
    streamtape_id = stResult.id;
    streamtape_url = stResult.embed_url;
    original_url = stResult.embed_url;
  }

  if (cbResult) {
    catbox_id = cbResult.filename;
    backup_url = cbResult.url;
    if (!original_url) {
      original_url = cbResult.url;
    }
  }

  if (stResult && cbResult) {
    storage_provider = 'streamtape+catbox';
  } else if (stResult) {
    storage_provider = 'streamtape';
  } else if (cbResult) {
    storage_provider = 'catbox';
  } else {
    storage_provider = 'failed';
  }

  return {
    original_url,
    backup_url,
    streamtape_id,
    catbox_id,
    streamtape_url,
    thumb_url: posterUrl || '',
    storage_provider,
    streamtape_status,
    catbox_status,
    streamtape_error: stError,
    catbox_error: cbError,
    file_size: buffer.length
  };
}

/**
 * Extract image ID from an ImgLink URL
 */
function extractImgLinkId(url) {
  if (!url) return null;
  const trimmed = url.trim();
  // If it's already a bare ID (alphanumeric, -, _)
  if (/^[a-zA-Z0-9_-]{4,32}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return null;
    const last = segments[segments.length - 1];
    const id = last.replace(/\.[a-zA-Z0-9]+$/, '');
    if (/^[a-zA-Z0-9_-]+$/.test(id)) {
      return id;
    }
  } catch (e) {
    const base = trimmed.split('/').pop().split('?')[0].split('.')[0];
    if (/^[a-zA-Z0-9_-]+$/.test(base)) return base;
  }
  return null;
}

/**
 * Unified deletion helper for a media item across all storage providers
 */
async function deleteMediaItem(item) {
  if (!item) return { success: false, cloud_deleted: false };
  const { original_url, backup_url, thumb_url, storage_provider, external_id, streamtape_id, catbox_id, streamtape_url } = item;
  let cloud_deleted = true;
  let warning = null;

  // 1. If item has Streamtape file
  const stId = streamtape_id || extractStreamtapeId(original_url) || extractStreamtapeId(streamtape_url);
  if (stId || storage_provider === 'streamtape' || storage_provider === 'streamtape+catbox') {
    if (stId) {
      const res = await deleteFromStreamtape(stId).catch(e => ({ success: false, error: e.message }));
      if (res && !res.success) {
        cloud_deleted = false;
        warning = res.error || 'Streamtape delete failed';
      }
    }
  }

  // 2. If item has Catbox file (either as backup_url, original_url, or catbox_id)
  const cbFile = catbox_id || (backup_url && backup_url.includes('catbox') ? backup_url : null) || (original_url && original_url.includes('catbox') ? original_url : null);
  if (cbFile || storage_provider === 'catbox' || storage_provider === 'streamtape+catbox') {
    if (cbFile) {
      const res = await deleteFromCatbox(cbFile).catch(e => ({ success: false, error: e.message }));
      if (res && !res.success) {
        cloud_deleted = false;
        if (!warning) warning = res.error || 'Catbox userhash required for remote deletion';
      }
    }
  }

  // 3. If original was on ImgLink
  if (storage_provider === 'imglink' || (original_url && original_url.includes('imglink.cc'))) {
    const id = external_id || extractImgLinkId(original_url);
    if (id) {
      const res = await deleteFromImgLink(id, null, {
        accountId: item.imglink_account_id || '',
        subjectId: item.subject_id || null,
        assetUrl: original_url
      }).catch(e => ({ success: false, error: e.message }));
      if (res && !res.success) {
        cloud_deleted = false;
        if (!warning) warning = res.error || 'ImgLink API key required for remote deletion';
      }
    }
  }

  // 4. If thumb_url was on ImgLink (e.g. video poster or thumbnail)
  if (thumb_url && thumb_url.includes('imglink.cc')) {
    const thumbId = extractImgLinkId(thumb_url);
    if (thumbId && thumbId !== external_id) {
      await deleteFromImgLink(thumbId, null, {
        accountId: item.imglink_account_id || '',
        subjectId: item.subject_id || null,
        assetUrl: thumb_url
      }).catch(() => {});
    }
  }

  // 5. Local disk cleanup fallback
  if (original_url && original_url.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(original_url).catch(() => {});
  }
  if (backup_url && backup_url.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(backup_url).catch(() => {});
  }
  if (thumb_url && thumb_url.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(thumb_url).catch(() => {});
  }
  if (item.local_path && item.local_path.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(item.local_path).catch(() => {});
  }

  return { success: true, cloud_deleted, warning };
}

/**
 * Delete an avatar from ImgLink or local disk
 */
async function deleteAvatar(avatarUrl, options = {}) {
  if (!avatarUrl || avatarUrl === '/uploads/avatars/default.svg') return { success: true };
  if (avatarUrl.includes('imglink.cc')) {
    const id = extractImgLinkId(avatarUrl);
    if (id) {
      console.log(`[deleteAvatar] Deleting avatar from ImgLink with ID: ${id} (URL: ${avatarUrl})`);
      const res = await deleteFromImgLink(id, null, {
        accountId: options?.accountId || '',
        subjectId: options?.subjectId || null,
        assetUrl: avatarUrl
      }).catch(e => {
        console.warn('[deleteAvatar] ImgLink delete error:', e.message);
        return { success: false, error: e.message };
      });
      return res;
    }
  } else if (avatarUrl.startsWith('/uploads/')) {
    const { deleteFile } = require('./upload');
    await deleteFile(avatarUrl).catch(() => {});
    return { success: true };
  }
  return { success: true };
}

/**
 * Create a folder / album on ImgLink.cc
 * 
 * @param {string} title - Folder / Album title (e.g. subject profile name)
 * @param {string} [description] - Optional description
 * @param {string} [customApiKey] - Optional API key override
 * @param {string} [accountId] - Optional ImgLink account ID
 * @returns {Promise<{success: boolean, id?: string, title?: string, error?: string}>}
 */
async function createImgLinkAlbum(title, description = '', customApiKey = null, accountId = null) {
  if (!title || !title.trim()) return { success: false, error: 'Album title required' };
  const accounts = await getImgLinkAccounts();
  let apiKey = '';
  if (customApiKey !== null) {
    apiKey = String(customApiKey || '').trim();
  } else if (accountId) {
    apiKey = accounts.find(a => a.id === accountId)?.api_key || '';
  } else {
    const settings = await getStorageSettings();
    apiKey = (settings.imglink_api_key || '').trim();
  }
  if (!apiKey) {
    return { success: false, error: 'ImgLink API key not configured' };
  }

  try {
    const response = await fetch('https://imglink.cc/api/albums', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        'User-Agent': 'MediaShare/1.0'
      },
      body: JSON.stringify({
        title: title.trim(),
        description: description || `Subject profile folder for ${title.trim()}`,
        isPublic: true
      })
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.warn(`[ImgLink Album] create failed (${response.status}): ${errText.slice(0, 200)}`);
      return { success: false, error: `ImgLink returned ${response.status}` };
    }

    const data = await response.json();
    return { success: true, id: data.id || data.albumId, title: data.title || title };
  } catch (err) {
    console.warn('[ImgLink Album] Exception creating album:', err.message);
    return { success: false, error: err.message };
  }
}

module.exports = {
  getStorageSettings,
  getImgLinkAccounts,
  getImgLinkPoolStatus,
  selectImgLinkAccountForNewProfile,
  resolveImgLinkContextForSubject,
  recordImgLinkEvent,
  recordImgLinkAssetAccount,
  lookupImgLinkAssetAccount,
  getCloudAuthReadiness,
  getStreamtapeSettings,
  uploadImageToImgLink,
  uploadBufferToCatbox,
  verifyCatboxUploadedFile,
  uploadVideoToCatbox,
  uploadVideoToStreamtape,
  replicateCatboxToStreamtape,
  uploadVideoDual,
  extractAndUploadVideoPoster,
  deleteFromImgLink,
  deleteFromCatbox,
  deleteFromStreamtape,
  deleteMediaItem,
  deleteAvatar,
  extractImgLinkId,
  extractStreamtapeId,
  testImgLinkConnection,
  testCatboxConnection,
  testStreamtapeConnection,
  createImgLinkAlbum
};
