/**
 * Shared SQL column projections, batch preview loaders, and short-lived caches.
 * Ensures large 512-dim AI embedding columns are never transferred on UI queries
 * and eliminates N+1 per-profile query loops.
 */

const { dbAll, dbGet } = require('../db');

const SUBJECT_CARD_FIELDS = [
  'id', 'slug', 'name', 'bio', 'avatar_url', 'country', 'age',
  'is_featured', 'is_active', 'status', 'view_count', 'user_id',
  'created_at', 'updated_at'
];

const SUBJECT_SAFE_FIELDS = [
  ...SUBJECT_CARD_FIELDS,
  'duplicate_match_percent', 'duplicate_match_subject_id', 'uniqueness_score',
  'imglink_account_id', 'imglink_folder_name', 'imglink_album_id', 'download_links'
];

const MEDIA_PUBLIC_FIELDS = [
  'id', 'subject_id', 'type', 'original_url', 'backup_url',
  'streamtape_id', 'catbox_id', 'streamtape_url', 'thumb_url', 'caption',
  'sort_order', 'view_count', 'share_count', 'status',
  'face_match_percent', 'face_match_status', 'face_match_checked_at',
  'user_id', 'storage_provider', 'external_id', 'imglink_account_id',
  'file_size', 'streamtape_status', 'catbox_status', 'created_at'
];

const MEDIA_SAFE_FIELDS = [
  ...MEDIA_PUBLIC_FIELDS,
  'local_path'
];

function formatColumns(fields, alias = '') {
  if (!alias) return fields.join(', ');
  return fields.map(col => `${alias}.${col}`).join(', ');
}

const getSubjectCardColumns = (alias = 's') => formatColumns(SUBJECT_CARD_FIELDS, alias);
const getSubjectSafeColumns = (alias = 's') => formatColumns(SUBJECT_SAFE_FIELDS, alias);
const getMediaPublicColumns = (alias = 'm') => formatColumns(MEDIA_PUBLIC_FIELDS, alias);
const getMediaSafeColumns = (alias = 'm') => formatColumns(MEDIA_SAFE_FIELDS, alias);

/**
 * Fetch up to `perSubject` most recent media items for a list of subject IDs
 * using a single SQL window query instead of N+1 loops or unbounded fetches.
 */
async function fetchPreviewMediaMap(subjectIds = [], perSubject = 3, options = {}) {
  const cleanIds = Array.from(new Set(
    (Array.isArray(subjectIds) ? subjectIds : []).map(id => Number(id)).filter(Number.isFinite)
  ));
  const map = {};
  if (cleanIds.length === 0) return map;

  const limitPerSubject = Math.max(1, parseInt(perSubject, 10) || 3);
  const includeBackup = options.includeBackup !== false;
  const includeCreatedAt = Boolean(options.includeCreatedAt);

  const selectFields = [
    'id', 'subject_id', 'type', 'original_url', 'thumb_url', 'caption'
  ];
  if (includeBackup) selectFields.push('backup_url');
  if (includeCreatedAt) selectFields.push('created_at');

  const colsSql = selectFields.join(', ');
  const placeholders = cleanIds.map(() => '?').join(',');

  const rows = await dbAll(`
    SELECT ${colsSql}
    FROM (
      SELECT ${colsSql},
        ROW_NUMBER() OVER (PARTITION BY subject_id ORDER BY created_at DESC, id DESC) as rn
      FROM media
      WHERE subject_id IN (${placeholders})
    ) t
    WHERE rn <= ?
    ORDER BY subject_id ASC, rn ASC
  `, [...cleanIds, limitPerSubject]);

  for (const m of rows || []) {
    if (!map[m.subject_id]) map[m.subject_id] = [];
    map[m.subject_id].push(m);
  }
  return map;
}

/**
 * Simple in-memory TTL cache for frequently read global metadata.
 * Bypassed automatically when NODE_ENV === 'test' so unit/integration tests always hit live DB.
 */
const ttlStore = new Map();

async function getOrSetCache(key, ttlMs, loader) {
  if (process.env.NODE_ENV === 'test') {
    return loader();
  }
  const now = Date.now();
  const hit = ttlStore.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.value;
  }
  const value = await loader();
  ttlStore.set(key, { value, expiresAt: now + ttlMs });
  return value;
}

function invalidateCache(prefixOrKey) {
  if (!prefixOrKey) {
    ttlStore.clear();
    return;
  }
  for (const k of ttlStore.keys()) {
    if (k === prefixOrKey || k.startsWith(prefixOrKey)) {
      ttlStore.delete(k);
    }
  }
}

/**
 * Compute aggregated engagement rank for a subject using pre-aggregated CTEs.
 */
async function getSubjectEngagementRank(subjectId) {
  return dbGet(`
    WITH like_totals AS (
      SELECT m.subject_id, COUNT(*) as cnt
      FROM likes l
      JOIN media m ON m.id = l.media_id
      GROUP BY m.subject_id
    ),
    comment_totals AS (
      SELECT m.subject_id, COUNT(*) as cnt
      FROM comments c
      JOIN media m ON m.id = c.media_id
      GROUP BY m.subject_id
    ),
    share_totals AS (
      SELECT subject_id, COALESCE(SUM(share_count), 0) as cnt
      FROM media
      GROUP BY subject_id
    ),
    ranked_subjects AS (
      SELECT s.id,
        (COALESCE(lt.cnt, 0) + COALESCE(ct.cnt, 0) + COALESCE(st.cnt, 0)) as total_engagement,
        RANK() OVER (
          ORDER BY (COALESCE(lt.cnt, 0) + COALESCE(ct.cnt, 0) + COALESCE(st.cnt, 0)) DESC, s.created_at ASC
        ) as profile_rank
      FROM subjects s
      LEFT JOIN like_totals lt ON lt.subject_id = s.id
      LEFT JOIN comment_totals ct ON ct.subject_id = s.id
      LEFT JOIN share_totals st ON st.subject_id = s.id
      WHERE s.is_active = 1
    )
    SELECT profile_rank, total_engagement FROM ranked_subjects WHERE id = ?
  `, [subjectId]);
}

module.exports = {
  getSubjectCardColumns,
  getSubjectSafeColumns,
  getMediaPublicColumns,
  getMediaSafeColumns,
  fetchPreviewMediaMap,
  getOrSetCache,
  invalidateCache,
  getSubjectEngagementRank
};
