/**
 * Face & Image-Based Profile Search Service
 * - Normalizes uploaded query images via sharp (EXIF auto-rotate, resize, JPEG)
 * - Extracts 512-dim ArcFace embeddings via aiService.detectFaceEmbedding()
 * - Caches query embeddings briefly under opaque searchIds for instant Deep Search / filter toggles
 * - Searches subjects.embedding (Standard) and media.embedding (Deep Search) via pgvector HNSW or SQLite fallback
 * - Enforces sliding-window per-IP / per-user rate limits
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Busboy = require('busboy');
const { dbAll, getActiveEngine, hasPgVectorSupport, withPgClient } = require('../db');
const aiService = require('./aiService');
const { fetchHydratedSubjectCardsByIds } = require('./queryHelpers');
const { resolveClientIp } = require('./trafficAnalytics');

const MIN_MATCH_PERCENT = 45.0;
const STRONG_MATCH_PERCENT = 60.0;
const MAX_RESULTS = 40;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const FACE_SEARCH_TIMEOUT_MS = parseInt(process.env.FACE_SEARCH_TIMEOUT_MS || '25000', 10);

const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 150;
const searchEmbeddingCache = new Map();

// Sliding-window rate limit configuration
const RATE_LIMITS = {
  publicExtractPerMin: 3,
  publicExtractPerHour: 15,
  userExtractPerMin: 10,
  cachedRequeryPerMin: 40,
};
const rateBuckets = new Map();

const VALID_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/bmp',
  'image/tiff',
]);

const VALID_IMAGE_EXTS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tiff'
]);

function isValidImageMime(mimetype) {
  return VALID_IMAGE_MIMES.has(String(mimetype || '').toLowerCase());
}

function getSharp() {
  if (!process.env.VIPS_CONCURRENCY) {
    process.env.VIPS_CONCURRENCY = '1';
  }
  const sharp = require('sharp');
  if (typeof sharp.concurrency === 'function') sharp.concurrency(1);
  if (typeof sharp.cache === 'function') sharp.cache(false);
  return sharp;
}

function detectImageByMagicBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return '.gif';
  return null;
}

function pruneExpiredCache() {
  const now = Date.now();
  for (const [key, entry] of searchEmbeddingCache.entries()) {
    if (!entry || entry.expiresAt <= now) {
      searchEmbeddingCache.delete(key);
    }
  }
  while (searchEmbeddingCache.size > SEARCH_CACHE_MAX_ENTRIES) {
    const oldestKey = searchEmbeddingCache.keys().next().value;
    if (!oldestKey) break;
    searchEmbeddingCache.delete(oldestKey);
  }
}

function storeCachedSearch(embedding, faceCount = 1) {
  pruneExpiredCache();
  const searchId = crypto.randomUUID();
  searchEmbeddingCache.set(searchId, {
    embedding,
    faceCount,
    expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
  });
  return searchId;
}

function getCachedSearch(searchId) {
  if (!searchId || typeof searchId !== 'string') return null;
  const entry = searchEmbeddingCache.get(searchId.trim());
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    searchEmbeddingCache.delete(searchId.trim());
    return null;
  }
  return entry;
}

function clearFaceSearchCache() {
  searchEmbeddingCache.clear();
}

function pruneBucket(timestamps, windowMs, now) {
  const cutoff = now - windowMs;
  let idx = 0;
  while (idx < timestamps.length && timestamps[idx] <= cutoff) {
    idx++;
  }
  return idx > 0 ? timestamps.slice(idx) : timestamps;
}

function getBucket(key) {
  let b = rateBuckets.get(key);
  if (!b) {
    b = { min: [], hour: [], cachedMin: [] };
    rateBuckets.set(key, b);
  }
  return b;
}

function checkBucket(req, { scope = 'public', userId = null, isCachedQuery = false } = {}) {
  const now = Date.now();
  const isAuthed = Boolean(userId) || scope === 'user';
  const ip = resolveClientIp(req);
  const key = isAuthed && userId ? `user:${userId}` : `ip:${ip}`;
  const bucket = getBucket(key);

  if (isCachedQuery) {
    bucket.cachedMin = pruneBucket(bucket.cachedMin, 60 * 1000, now);
    if (bucket.cachedMin.length >= RATE_LIMITS.cachedRequeryPerMin) {
      const oldest = bucket.cachedMin[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + 60 * 1000 - now) / 1000));
      return { allowed: false, retryAfterSec, key };
    }
    return { allowed: true, key, mode: 'cached' };
  }

  bucket.min = pruneBucket(bucket.min, 60 * 1000, now);
  bucket.hour = pruneBucket(bucket.hour, 60 * 60 * 1000, now);

  if (isAuthed) {
    if (bucket.min.length >= RATE_LIMITS.userExtractPerMin) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.min[0] + 60 * 1000 - now) / 1000));
      return { allowed: false, retryAfterSec, key };
    }
    return { allowed: true, key, mode: 'extract' };
  }

  if (bucket.min.length >= RATE_LIMITS.publicExtractPerMin) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.min[0] + 60 * 1000 - now) / 1000));
    return { allowed: false, retryAfterSec, key };
  }
  if (bucket.hour.length >= RATE_LIMITS.publicExtractPerHour) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.hour[0] + 60 * 60 * 1000 - now) / 1000));
    return { allowed: false, retryAfterSec, key };
  }
  return { allowed: true, key, mode: 'extract' };
}

function recordBucketHit(key, mode) {
  if (!key) return;
  const now = Date.now();
  const bucket = getBucket(key);
  if (mode === 'cached') {
    bucket.cachedMin.push(now);
  } else {
    bucket.min.push(now);
    bucket.hour.push(now);
  }
  // Opportunistic cleanup of stale keys
  if (rateBuckets.size > 2000) {
    for (const [k, b] of rateBuckets.entries()) {
      const recentMin = pruneBucket(b.min, 60 * 1000, now);
      const recentHour = pruneBucket(b.hour, 60 * 60 * 1000, now);
      const recentCached = pruneBucket(b.cachedMin, 60 * 1000, now);
      if (recentMin.length === 0 && recentHour.length === 0 && recentCached.length === 0) {
        rateBuckets.delete(k);
      }
    }
  }
}

function resetFaceSearchRateLimits() {
  rateBuckets.clear();
}

function createHttpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function parseMultipartFaceRequest(req) {
  return new Promise((resolve, reject) => {
    let bb;
    try {
      bb = Busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 12 },
      });
    } catch (err) {
      return reject(createHttpError(400, 'Invalid multipart request headers.'));
    }

    const fields = {};
    let fileBuffer = null;
    let fileInfo = null;
    let fileTooLarge = false;
    let invalidFileError = null;
    let fileReadPromise = null;

    bb.on('field', (name, val) => {
      fields[name] = typeof val === 'string' ? val.trim() : val;
    });

    bb.on('file', (fieldname, file, info) => {
      const filename = info?.filename || 'query.jpg';
      const mimeType = (info?.mimeType || '').toLowerCase().split(';')[0].trim();
      const ext = path.extname(filename).toLowerCase();

      if (!isValidImageMime(mimeType) && !VALID_IMAGE_EXTS.has(ext)) {
        invalidFileError = createHttpError(400, 'Invalid image format. Please upload a JPG, PNG, WebP, GIF, or HEIC image.');
        file.resume();
        return;
      }

      fileReadPromise = new Promise((resFile, rejFile) => {
        const chunks = [];
        file.on('limit', () => {
          fileTooLarge = true;
        });
        file.on('data', (chunk) => chunks.push(chunk));
        file.on('end', () => {
          fileBuffer = Buffer.concat(chunks);
          fileInfo = { filename, mimeType };
          resFile();
        });
        file.on('error', rejFile);
      });
    });

    bb.on('filesLimit', () => {
      invalidFileError = createHttpError(400, 'Please upload only one image at a time.');
    });

    bb.on('error', (err) => {
      reject(createHttpError(400, err.message || 'Failed to parse upload.'));
    });

    bb.on('finish', async () => {
      try {
        if (fileReadPromise) await fileReadPromise;
        if (invalidFileError) return reject(invalidFileError);
        if (fileTooLarge) {
          return reject(createHttpError(400, 'Image file exceeds the 10 MB limit.'));
        }
        resolve({ fields, fileBuffer, fileInfo });
      } catch (err) {
        reject(err);
      }
    });

    req.pipe(bb);
  });
}

function parseBooleanFlag(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val === 1;
  if (typeof val === 'string') {
    const norm = val.trim().toLowerCase();
    return norm === 'true' || norm === '1' || norm === 'yes' || norm === 'on';
  }
  return false;
}

function buildFilterConditions({ country = '', ageGroup = '' } = {}, alias = 's') {
  const clauses = [];
  const params = [];

  const cleanCountry = typeof country === 'string' ? country.trim() : '';
  if (cleanCountry) {
    clauses.push(`${alias}.country = ?`);
    params.push(cleanCountry);
  }

  const cleanAge = typeof ageGroup === 'string' ? ageGroup.trim() : '';
  if (cleanAge === '18-27') {
    clauses.push(`${alias}.age >= 18 AND ${alias}.age <= 27`);
  } else if (cleanAge === '28-35') {
    clauses.push(`${alias}.age >= 28 AND ${alias}.age <= 35`);
  } else if (cleanAge === '36-45') {
    clauses.push(`${alias}.age >= 36 AND ${alias}.age <= 45`);
  } else if (cleanAge === '46+' || cleanAge === '46 and above') {
    clauses.push(`${alias}.age >= 46`);
  }

  return { clauses, params };
}

function toPgFilterSql(clauses, params, startIndex) {
  if (!clauses || clauses.length === 0) {
    return { sql: '', params: [], nextIndex: startIndex };
  }
  let idx = startIndex;
  const pgClauses = clauses.map((c) => c.replace(/\?/g, () => `$${idx++}`));
  return {
    sql: ` AND ${pgClauses.join(' AND ')}`,
    params,
    nextIndex: idx,
  };
}

function similarityToPercent(sim) {
  if (!Number.isFinite(sim)) return 0;
  return Math.max(0, Math.min(100, Math.round(sim * 1000) / 10));
}

function parseEmbeddingValue(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
    } catch (_) {
      return null;
    }
  }
  return null;
}

async function searchProfilesPg(embeddingLiteral, { deepSearch = false, country = '', ageGroup = '' } = {}) {
  const { clauses, params: filterParams } = buildFilterConditions({ country, ageGroup }, 's');
  const pgFilters = toPgFilterSql(clauses, filterParams, 2);
  const simFloor = (MIN_MATCH_PERCENT - 0.5) / 100; // allow rounding edge; exact >= MIN_MATCH_PERCENT enforced in JS
  const limitParamIndex = pgFilters.nextIndex;
  const floorParamIndex = pgFilters.nextIndex + 1;

  return withPgClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL hnsw.iterative_scan = relaxed_order');

      let sql;
      if (!deepSearch) {
        sql = `
          SELECT s.id AS subject_id,
                 (1 - (s.embedding <=> $1::vector)) AS sim,
                 'avatar'::text AS source
          FROM subjects s
          WHERE s.is_active = 1
            AND s.embedding IS NOT NULL
            ${pgFilters.sql}
            AND (1 - (s.embedding <=> $1::vector)) >= $${floorParamIndex}
          ORDER BY s.embedding <=> $1::vector
          LIMIT $${limitParamIndex}
        `;
      } else {
        sql = `
          WITH avatar_hits AS (
            SELECT s.id AS subject_id,
                   (1 - (s.embedding <=> $1::vector)) AS sim,
                   'avatar'::text AS source
            FROM subjects s
            WHERE s.is_active = 1
              AND s.embedding IS NOT NULL
              ${pgFilters.sql}
            ORDER BY s.embedding <=> $1::vector
            LIMIT 100
          ),
          media_hits AS (
            SELECT m.subject_id AS subject_id,
                   (1 - (m.embedding <=> $1::vector)) AS sim,
                   'media'::text AS source
            FROM media m
            JOIN subjects s ON s.id = m.subject_id
            WHERE s.is_active = 1
              AND m.embedding IS NOT NULL
              ${pgFilters.sql}
            ORDER BY m.embedding <=> $1::vector
            LIMIT 300
          ),
          combined AS (
            SELECT * FROM avatar_hits
            UNION ALL
            SELECT * FROM media_hits
          ),
          ranked AS (
            SELECT DISTINCT ON (subject_id)
              subject_id,
              sim,
              source
            FROM combined
            ORDER BY subject_id, sim DESC
          )
          SELECT subject_id, sim, source
          FROM ranked
          WHERE sim >= $${floorParamIndex}
          ORDER BY sim DESC
          LIMIT $${limitParamIndex}
        `;
      }

      const queryParams = [embeddingLiteral, ...pgFilters.params, MAX_RESULTS, simFloor];
      const result = await client.query(sql, queryParams);
      await client.query('COMMIT');
      return result.rows || [];
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    }
  });
}

async function searchProfilesSqlite(queryEmbedding, { deepSearch = false, country = '', ageGroup = '' } = {}) {
  const { clauses, params } = buildFilterConditions({ country, ageGroup }, 's');
  const extraWhere = clauses.length > 0 ? ` AND ${clauses.join(' AND ')}` : '';

  const subjectRows = await dbAll(
    `SELECT s.id AS subject_id, s.embedding
     FROM subjects s
     WHERE s.is_active = 1
       AND COALESCE(CAST(s.embedding AS TEXT), '') != ''${extraWhere}`,
    params
  );

  const bestBySubject = new Map();
  const considerCandidate = (subjectId, rawEmb, source) => {
    const emb = parseEmbeddingValue(rawEmb);
    if (!emb || emb.length !== queryEmbedding.length) return;
    const sim = aiService.computeCosineSimilarity(queryEmbedding, emb);
    const id = Number(subjectId);
    const prev = bestBySubject.get(id);
    if (!prev || sim > prev.sim) {
      bestBySubject.set(id, { subject_id: id, sim, source });
    }
  };

  for (const row of subjectRows || []) {
    considerCandidate(row.subject_id, row.embedding, 'avatar');
  }

  if (deepSearch) {
    const mediaRows = await dbAll(
      `SELECT m.subject_id, m.embedding
       FROM media m
       JOIN subjects s ON s.id = m.subject_id
       WHERE s.is_active = 1
         AND COALESCE(CAST(m.embedding AS TEXT), '') != ''${extraWhere}`,
      params
    );
    for (const row of mediaRows || []) {
      considerCandidate(row.subject_id, row.embedding, 'media');
    }
  }

  return Array.from(bestBySubject.values())
    .sort((a, b) => b.sim - a.sim)
    .slice(0, MAX_RESULTS);
}

async function searchProfilesByEmbedding(queryEmbedding, options = {}) {
  if (!Array.isArray(queryEmbedding) || queryEmbedding.length === 0) {
    return [];
  }

  const normalizedVec = queryEmbedding.map(Number);
  if (normalizedVec.some((n) => !Number.isFinite(n))) {
    throw createHttpError(400, 'Invalid face embedding vector.');
  }

  let rawMatches;
  if (getActiveEngine() === 'supabase' && hasPgVectorSupport()) {
    const vectorLiteral = `[${normalizedVec.join(',')}]`;
    rawMatches = await searchProfilesPg(vectorLiteral, options);
  } else {
    rawMatches = await searchProfilesSqlite(normalizedVec, options);
  }

  const filtered = [];
  for (const m of rawMatches || []) {
    const pct = similarityToPercent(Number(m.sim));
    if (pct >= MIN_MATCH_PERCENT) {
      filtered.push({
        subject_id: Number(m.subject_id),
        face_match_percent: pct,
        face_match_source: m.source === 'media' ? 'media' : 'avatar',
      });
    }
  }

  filtered.sort((a, b) => b.face_match_percent - a.face_match_percent);
  return filtered.slice(0, MAX_RESULTS);
}

async function normalizeAndExtractEmbedding(rawBuffer) {
  let normalizedBuffer;
  let ext = '.jpg';
  let sharpLib = null;
  try {
    sharpLib = getSharp();
  } catch (sharpLoadErr) {
    console.warn('[FaceSearch] sharp unavailable, falling back to magic-byte validation:', sharpLoadErr.message);
  }

  if (sharpLib) {
    try {
      const meta = await sharpLib(rawBuffer).metadata();
      if (!meta || !meta.width || !meta.height) {
        throw new Error('Unrecognized image data');
      }
      normalizedBuffer = await sharpLib(rawBuffer)
        .rotate()
        .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .jpeg({ quality: 90, mozjpeg: true })
        .toBuffer();
    } catch (err) {
      throw createHttpError(400, 'Could not read image file. Please upload a valid photo.');
    }
  } else {
    const detectedExt = detectImageByMagicBytes(rawBuffer);
    if (!detectedExt) {
      throw createHttpError(400, 'Could not read image file. Please upload a valid photo.');
    }
    normalizedBuffer = rawBuffer;
    ext = detectedExt;
  }

  const tmpPath = path.join(os.tmpdir(), `face-search-${crypto.randomUUID()}${ext}`);
  try {
    await fs.promises.writeFile(tmpPath, normalizedBuffer);
    const embRes = await aiService.detectFaceEmbedding(tmpPath, {
      bypassCooldown: true,
      timeoutMs: FACE_SEARCH_TIMEOUT_MS,
    });

    if (embRes && embRes.noFace) {
      throw createHttpError(
        422,
        'No clear face detected in the uploaded image. Try a clearer front-facing photo.',
        { noFace: true }
      );
    }

    if (!embRes || !embRes.success || !Array.isArray(embRes.embedding) || embRes.embedding.length === 0) {
      throw createHttpError(
        503,
        embRes?.error || 'Face recognition service is temporarily busy. Please try again in a moment.',
        { transientError: true }
      );
    }

    return {
      embedding: embRes.embedding,
      faceCount: embRes.faceCount || 1,
    };
  } finally {
    await fs.promises.unlink(tmpPath).catch(() => {});
  }
}

/**
 * Execute an end-to-end face search request (either multipart image upload or JSON searchId re-query).
 */
async function executeFaceSearch(req, { currentUserId = 0, scope = 'public' } = {}) {
  const isMultipart = Boolean(req.is('multipart/form-data'));
  const isJson = Boolean(req.is('application/json'));

  if (!isMultipart && !isJson) {
    throw createHttpError(400, 'Expected multipart/form-data image upload or application/json searchId query.');
  }

  const rateCheck = checkBucket(req, {
    scope,
    userId: currentUserId || null,
    isCachedQuery: isJson,
  });

  if (!rateCheck.allowed) {
    throw createHttpError(
      429,
      `Too many face searches. Please wait ${rateCheck.retryAfterSec}s before trying again.`,
      { retryAfterSec: rateCheck.retryAfterSec }
    );
  }

  let searchId = '';
  let deepSearch = false;
  let country = '';
  let ageGroup = '';
  let queryEmbedding = null;
  let faceCount = 1;

  if (isJson) {
    const body = req.body || {};
    searchId = typeof body.searchId === 'string' ? body.searchId.trim() : '';
    deepSearch = parseBooleanFlag(body.deepSearch);
    country = typeof body.country === 'string' ? body.country.trim() : '';
    ageGroup = typeof body.ageGroup === 'string' ? body.ageGroup.trim() : '';

    const cached = getCachedSearch(searchId);
    if (!cached) {
      throw createHttpError(
        400,
        'Your face search session expired. Please upload or paste the image again.',
        { code: 'SEARCH_SESSION_EXPIRED' }
      );
    }
    recordBucketHit(rateCheck.key, 'cached');
    queryEmbedding = cached.embedding;
    faceCount = cached.faceCount || 1;
  } else {
    const { fields, fileBuffer } = await parseMultipartFaceRequest(req);
    deepSearch = parseBooleanFlag(fields.deepSearch);
    country = typeof fields.country === 'string' ? fields.country.trim() : '';
    ageGroup = typeof fields.ageGroup === 'string' ? fields.ageGroup.trim() : '';

    // Allow re-querying cached searchId even via FormData if provided without a file
    if ((!fileBuffer || fileBuffer.length === 0) && fields.searchId) {
      const cached = getCachedSearch(fields.searchId);
      if (!cached) {
        throw createHttpError(
          400,
          'Your face search session expired. Please upload or paste the image again.',
          { code: 'SEARCH_SESSION_EXPIRED' }
        );
      }
      searchId = fields.searchId.trim();
      queryEmbedding = cached.embedding;
      faceCount = cached.faceCount || 1;
    } else {
      if (!fileBuffer || fileBuffer.length === 0) {
        throw createHttpError(400, 'Please choose, drop, or paste an image to search.');
      }
      recordBucketHit(rateCheck.key, 'extract');
      const extracted = await normalizeAndExtractEmbedding(fileBuffer);
      queryEmbedding = extracted.embedding;
      faceCount = extracted.faceCount;
      searchId = storeCachedSearch(queryEmbedding, faceCount);
    }
  }

  const rankedMatches = await searchProfilesByEmbedding(queryEmbedding, {
    deepSearch,
    country,
    ageGroup,
  });

  const matchMetaById = new Map();
  const orderedIds = [];
  for (const m of rankedMatches) {
    matchMetaById.set(m.subject_id, m);
    orderedIds.push(m.subject_id);
  }

  const cards = await fetchHydratedSubjectCardsByIds(orderedIds, currentUserId);
  const subjects = cards.map((card) => {
    const meta = matchMetaById.get(Number(card.id));
    return {
      ...card,
      face_match_percent: meta ? meta.face_match_percent : 0,
      face_match_source: meta ? meta.face_match_source : 'avatar',
    };
  });

  const hasStrongMatch = subjects.some((s) => Number(s.face_match_percent) >= STRONG_MATCH_PERCENT);
  const suggestDeepSearch = !deepSearch && !hasStrongMatch;

  return {
    success: true,
    searchId,
    deepSearch,
    faceCount,
    hasStrongMatch,
    suggestDeepSearch,
    minThreshold: MIN_MATCH_PERCENT,
    strongThreshold: STRONG_MATCH_PERCENT,
    total: subjects.length,
    subjects,
  };
}

/**
 * Shared Express route handler for public and dashboard face search endpoints.
 */
async function handleFaceSearchRequest(req, res, { scope = 'public' } = {}) {
  try {
    const result = await executeFaceSearch(req, {
      currentUserId: req.user?.id || 0,
      scope,
    });
    return res.json(result);
  } catch (err) {
    const status = err.status || 500;
    if (status === 429 && err.retryAfterSec) {
      res.set('Retry-After', String(err.retryAfterSec));
    }
    if (status >= 500 && !err.transientError) {
      console.error('[FaceSearch] Unexpected error:', err);
    }
    return res.status(status).json({
      success: false,
      error: err.message || 'Face search failed.',
      code: err.code || undefined,
      noFace: Boolean(err.noFace) || undefined,
      transientError: Boolean(err.transientError) || undefined,
      retryAfterSec: err.retryAfterSec || undefined,
    });
  }
}

module.exports = {
  MIN_MATCH_PERCENT,
  STRONG_MATCH_PERCENT,
  MAX_RESULTS,
  RATE_LIMITS,
  executeFaceSearch,
  handleFaceSearchRequest,
  searchProfilesByEmbedding,
  clearFaceSearchCache,
  resetFaceSearchRateLimits,
};
