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
  'duplicate_match_percent', 'duplicate_match_subject_id', 'uniqueness_score', 'avatar_face_status',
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

/**
 * Hydrate full profile cards (stats, following flag, top 3 preview media)
 * for a bounded list of subject IDs while preserving the caller's ordering.
 */
async function fetchHydratedSubjectCardsByIds(orderedIds = [], currentUserId = 0) {
  const cleanIds = [];
  const seen = new Set();
  for (const rawId of Array.isArray(orderedIds) ? orderedIds : []) {
    const id = Number(rawId);
    if (Number.isFinite(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      cleanIds.push(id);
    }
  }
  if (cleanIds.length === 0) return [];

  const placeholders = cleanIds.map(() => '?').join(',');
  const uid = Number(currentUserId) || 0;

  const rows = await dbAll(`
    WITH media_stats AS (
      SELECT subject_id,
        COUNT(*) as media_count,
        COALESCE(SUM(share_count), 0) as total_shares
      FROM media
      WHERE subject_id IN (${placeholders})
      GROUP BY subject_id
    ),
    follow_stats AS (
      SELECT subject_id, COUNT(*) as follower_count
      FROM subject_follows
      WHERE subject_id IN (${placeholders})
      GROUP BY subject_id
    ),
    like_stats AS (
      SELECT m.subject_id,
        COUNT(*) as total_likes,
        SUM(CASE WHEN l.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as likes_24h
      FROM likes l
      JOIN media m ON m.id = l.media_id
      WHERE m.subject_id IN (${placeholders})
      GROUP BY m.subject_id
    ),
    comment_stats AS (
      SELECT m.subject_id,
        COUNT(*) as total_comments,
        SUM(CASE WHEN c.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as comments_24h
      FROM comments c
      JOIN media m ON m.id = c.media_id
      WHERE m.subject_id IN (${placeholders})
      GROUP BY m.subject_id
    ),
    share_stats_24h AS (
      SELECT sh.subject_id,
        SUM(CASE WHEN sh.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as shares_24h
      FROM media_shares sh
      WHERE sh.subject_id IN (${placeholders})
      GROUP BY sh.subject_id
    )
    SELECT
      ${getSubjectCardColumns('s')},
      u.username as creator_username,
      COALESCE(ms.media_count, 0) as media_count,
      COALESCE(fs.follower_count, 0) as follower_count,
      COALESCE(ls.total_likes, 0) as total_likes,
      COALESCE(ls.likes_24h, 0) as likes_24h,
      COALESCE(cs.comments_24h, 0) as comments_24h,
      COALESCE(shs.shares_24h, 0) as shares_24h,
      (COALESCE(ls.likes_24h, 0) + COALESCE(cs.comments_24h, 0) + COALESCE(shs.shares_24h, 0)) as engagement_24h,
      (COALESCE(ls.total_likes, 0) + COALESCE(cs.total_comments, 0) + COALESCE(ms.total_shares, 0)) as total_engagement,
      EXISTS(SELECT 1 FROM subject_follows sf WHERE sf.subject_id = s.id AND sf.user_id = ?) as is_following
    FROM subjects s
    LEFT JOIN users u ON u.id = s.user_id
    LEFT JOIN media_stats ms ON ms.subject_id = s.id
    LEFT JOIN follow_stats fs ON fs.subject_id = s.id
    LEFT JOIN like_stats ls ON ls.subject_id = s.id
    LEFT JOIN comment_stats cs ON cs.subject_id = s.id
    LEFT JOIN share_stats_24h shs ON shs.subject_id = s.id
    WHERE s.id IN (${placeholders}) AND s.is_active = 1
  `, [
    ...cleanIds,
    ...cleanIds,
    ...cleanIds,
    ...cleanIds,
    ...cleanIds,
    uid,
    ...cleanIds
  ]);

  const rawPreviewMap = await fetchPreviewMediaMap(cleanIds, 3);
  const byId = new Map();

  for (const s of rows || []) {
    const cleanedMedia = (rawPreviewMap[s.id] || []).map(m => {
      const isEmbed = m.thumb_url && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(m.thumb_url);
      const cleanThumb = (!isEmbed && m.thumb_url) ? m.thumb_url : (m.type === 'image' ? m.original_url : '');
      return {
        id: m.id,
        type: m.type,
        thumb_url: cleanThumb,
        thumbnail_url: cleanThumb,
        backup_url: m.backup_url || '',
        original_url: m.original_url,
        url: m.original_url,
        caption: m.caption || ''
      };
    });

    byId.set(Number(s.id), {
      id: s.id,
      name: s.name,
      slug: s.slug,
      bio: s.bio || '',
      country: s.country || '',
      age: s.age || null,
      creator_username: s.creator_username || null,
      is_following: Boolean(s.is_following),
      media_count: Number(s.media_count || 0),
      follower_count: Number(s.follower_count || 0),
      like_count: Number(s.total_likes || 0),
      total_likes: Number(s.total_likes || 0),
      likes_24h: Number(s.likes_24h || 0),
      comments_24h: Number(s.comments_24h || 0),
      shares_24h: Number(s.shares_24h || 0),
      engagement_24h: Number(s.engagement_24h || 0),
      avatar_url: s.avatar_url || '',
      is_featured: s.is_featured,
      is_active: s.is_active,
      created_at: s.created_at,
      media: cleanedMedia,
      preview_media: cleanedMedia
    });
  }

  return cleanIds.map(id => byId.get(id)).filter(Boolean);
}

module.exports = {
  getSubjectCardColumns,
  getSubjectSafeColumns,
  getMediaPublicColumns,
  getMediaSafeColumns,
  fetchPreviewMediaMap,
  getOrSetCache,
  invalidateCache,
  getSubjectEngagementRank,
  fetchHydratedSubjectCardsByIds
};
