const express = require('express');
const router = express.Router();
const { dbRun, dbGet, dbAll } = require('../db');
const { optionalAuth, getUserById } = require('../middleware/userAuth');
const { asyncHandler } = require('../middleware/errors');
const { commentSchema, sanitizeText, sanitizeRedirectLinks, sanitizeDownloadLinks } = require('../utils/security');
const trafficAnalytics = require('../utils/trafficAnalytics');
const faceSearch = require('../utils/faceSearch');
const {
  getSubjectCardColumns,
  getSubjectSafeColumns,
  getMediaPublicColumns,
  fetchPreviewMediaMap,
  getOrSetCache,
  invalidateCache,
  getSubjectEngagementRank
} = require('../utils/queryHelpers');

// GET /api/public/csrf-token - returns CSRF token for forms
router.get('/csrf-token', (req, res) => {
  const csrfToken = require('crypto').randomBytes(32).toString('hex');
  res.json({ csrfToken });
});

// GET /api/public/ui-settings - returns public UI Settings
router.get('/ui-settings', asyncHandler(async (req, res) => {
  const defaults = {
    app_name: 'MediaShare',
    app_icon_url: '',
    grid_layout: '4x5',
    grid_columns: 4,
    profiles_per_page: 20,
    enable_pagination: 1,
    card_aspect_ratio: 'portrait',
    show_trending_banner: 1,
    show_top_notification_bar: 1,
    top_notification_message: '',
    accent_color: '#e1306c',
    footer_text: '© 2026 MediaShare',
    redirect_links: []
  };
  try {
    const merged = await getOrSetCache('public:ui_settings', 30000, async () => {
      const row = await dbGet('SELECT * FROM ui_settings WHERE id = 1');
      const next = row ? { ...defaults, ...row } : { ...defaults };
      next.redirect_links = sanitizeRedirectLinks(row?.redirect_links);
      return next;
    });
    res.json({
      success: true,
      settings: merged
    });
  } catch (err) {
    console.error('Error fetching public UI settings:', err);
    res.json({
      success: true,
      settings: defaults
    });
  }
}));

// GET /api/public/me - returns current user state
router.get('/me', optionalAuth, asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.json({ user: null });
  }

  const user = await getUserById(req.user.id);
  if (!user) {
    return res.json({ user: null });
  }

  res.json({ user });
}));

// GET /api/public/subjects/trending-banner - 20 most engaging subjects in past 24h (likes + comments + shares)
router.get('/subjects/trending-banner', asyncHandler(async (req, res) => {
  try {
    const formatted = await getOrSetCache('public:trending_banner', 15000, async () => {
      const subjects = await dbAll(`
        WITH media_counts AS (
          SELECT subject_id,
            COUNT(*) as media_count,
            COALESCE(SUM(share_count), 0) as total_shares
          FROM media
          GROUP BY subject_id
        ),
        like_stats AS (
          SELECT m.subject_id,
            COUNT(*) as total_likes,
            SUM(CASE WHEN l.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as likes_24h
          FROM likes l
          JOIN media m ON m.id = l.media_id
          GROUP BY m.subject_id
        ),
        comment_stats AS (
          SELECT m.subject_id,
            COUNT(*) as total_comments,
            SUM(CASE WHEN c.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as comments_24h
          FROM comments c
          JOIN media m ON m.id = c.media_id
          GROUP BY m.subject_id
        ),
        share_stats_24h AS (
          SELECT sh.subject_id,
            SUM(CASE WHEN sh.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as shares_24h
          FROM media_shares sh
          GROUP BY sh.subject_id
        )
        SELECT
          s.id, s.name, s.slug, s.avatar_url, s.bio, s.country, s.age,
          COALESCE(ls.likes_24h, 0) as likes_24h,
          COALESCE(cs.comments_24h, 0) as comments_24h,
          COALESCE(shs.shares_24h, 0) as shares_24h,
          (COALESCE(ls.likes_24h, 0) + COALESCE(cs.comments_24h, 0) + COALESCE(shs.shares_24h, 0)) as engagement_24h,
          COALESCE(ls.total_likes, 0) as total_likes,
          COALESCE(cs.total_comments, 0) as total_comments,
          COALESCE(mc.total_shares, 0) as total_shares,
          (COALESCE(ls.total_likes, 0) + COALESCE(cs.total_comments, 0) + COALESCE(mc.total_shares, 0)) as total_engagement,
          COALESCE(mc.media_count, 0) as media_count
        FROM subjects s
        LEFT JOIN media_counts mc ON mc.subject_id = s.id
        LEFT JOIN like_stats ls ON ls.subject_id = s.id
        LEFT JOIN comment_stats cs ON cs.subject_id = s.id
        LEFT JOIN share_stats_24h shs ON shs.subject_id = s.id
        WHERE s.is_active = 1
        ORDER BY engagement_24h DESC, total_engagement DESC, s.created_at DESC
        LIMIT 20
      `);

      return subjects.map(s => {
        const likes24h = Number(s.likes_24h || 0);
        const comments24h = Number(s.comments_24h || 0);
        const shares24h = Number(s.shares_24h || 0);
        const engagement24h = likes24h + comments24h + shares24h;
        return {
          id: s.id,
          name: s.name,
          slug: s.slug,
          avatar_url: s.avatar_url || '',
          bio: s.bio || '',
          country: s.country || '',
          age: s.age || null,
          likes_24h: likes24h,
          comments_24h: comments24h,
          shares_24h: shares24h,
          engagement_24h: engagement24h,
          trending_count_24h: engagement24h,
          total_likes: Number(s.total_likes || 0),
          total_comments: Number(s.total_comments || 0),
          total_shares: Number(s.total_shares || 0),
          total_engagement: Number(s.total_engagement || 0),
          like_count: engagement24h,
          media_count: Number(s.media_count || 0)
        };
      });
    });

    res.json({ subjects: formatted });
  } catch (err) {
    console.error('Error fetching trending banner:', err);
    res.status(500).json({ error: 'Failed to fetch trending subjects' });
  }
}));

// GET /api/public/countries - list of distinct countries
router.get('/countries', asyncHandler(async (req, res) => {
  try {
    const countries = await getOrSetCache('public:countries', 15000, async () => {
      const rows = await dbAll(`
        SELECT DISTINCT country FROM subjects 
        WHERE country IS NOT NULL AND country != '' AND is_active = 1
        ORDER BY country ASC
      `);
      return rows.map(r => r.country);
    });
    res.json({ countries });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch countries' });
  }
}));

// GET /api/public/subjects - list all subjects (with pagination & search & sort & filter)
router.get('/subjects', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 20, 
      featured, 
      sort = 'new', 
      country = '', 
      ageGroup = '' 
    } = req.query;
    const search = req.query.search || req.query.q || '';
    const limitNum = Math.max(1, Number(limit) || 20);
    const pageNum = Math.max(1, Number(page) || 1);
    const offset = (pageNum - 1) * limitNum;
    const userId = req.user?.id || 0;

    let conditions = ['s.is_active = 1'];
    let params = [];

    if (search) {
      conditions.push('(s.name LIKE ? OR s.bio LIKE ? OR s.slug LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    
    if (featured === 'true') {
      conditions.push('s.is_featured = 1');
    }

    if (country) {
      conditions.push('s.country = ?');
      params.push(country);
    }

    if (ageGroup) {
      if (ageGroup === '18-27') {
        conditions.push('s.age >= 18 AND s.age <= 27');
      } else if (ageGroup === '28-35') {
        conditions.push('s.age >= 28 AND s.age <= 35');
      } else if (ageGroup === '36-45') {
        conditions.push('s.age >= 36 AND s.age <= 45');
      } else if (ageGroup === '46+' || ageGroup === '46 and above') {
        conditions.push('s.age >= 46');
      }
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    // Determine sorting
    let orderBy = 's.created_at DESC';
    if (sort === 'most_followed') {
      orderBy = 'follower_count DESC, s.created_at DESC';
    } else if (sort === 'most_liked') {
      orderBy = 'total_likes DESC, s.created_at DESC';
    } else if (sort === 'trending') {
      orderBy = 'engagement_24h DESC, total_engagement DESC, s.created_at DESC';
    } else if (sort === 'alpha_asc' || sort === 'a-z') {
      orderBy = 's.name ASC';
    } else if (sort === 'alpha_desc' || sort === 'z-a') {
      orderBy = 's.name DESC';
    } else {
      orderBy = 's.created_at DESC';
    }

    const subjects = await dbAll(`
      WITH media_stats AS (
        SELECT subject_id,
          COUNT(*) as media_count,
          COALESCE(SUM(share_count), 0) as total_shares
        FROM media
        GROUP BY subject_id
      ),
      follow_stats AS (
        SELECT subject_id, COUNT(*) as follower_count FROM subject_follows GROUP BY subject_id
      ),
      like_stats AS (
        SELECT m.subject_id,
          COUNT(*) as total_likes,
          SUM(CASE WHEN l.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as likes_24h
        FROM likes l
        JOIN media m ON m.id = l.media_id
        GROUP BY m.subject_id
      ),
      comment_stats AS (
        SELECT m.subject_id,
          COUNT(*) as total_comments,
          SUM(CASE WHEN c.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as comments_24h
        FROM comments c
        JOIN media m ON m.id = c.media_id
        GROUP BY m.subject_id
      ),
      share_stats_24h AS (
        SELECT sh.subject_id,
          SUM(CASE WHEN sh.created_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END) as shares_24h
        FROM media_shares sh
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
        EXISTS(SELECT 1 FROM subject_follows sf WHERE sf.subject_id = s.id AND sf.user_id = ?) as is_following,
        COUNT(*) OVER() as full_count
      FROM subjects s
      LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN media_stats ms ON ms.subject_id = s.id
      LEFT JOIN follow_stats fs ON fs.subject_id = s.id
      LEFT JOIN like_stats ls ON ls.subject_id = s.id
      LEFT JOIN comment_stats cs ON cs.subject_id = s.id
      LEFT JOIN share_stats_24h shs ON shs.subject_id = s.id
      ${whereClause}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `, [userId, ...params, limitNum, offset]);

    // Determine exact total count (only query separately if requested page is past the end)
    let totalCount = 0;
    if (subjects.length > 0) {
      totalCount = Number(subjects[0].full_count || 0);
    } else if (offset > 0) {
      const countResult = await dbGet(`
        SELECT COUNT(*) as count FROM subjects s ${whereClause}
      `, params);
      totalCount = Number(countResult?.count || 0);
    }

    // Fetch strictly up to 3 recent media items per subject via bounded SQL window function
    const subjectIds = subjects.map(s => s.id);
    const rawPreviewMap = await fetchPreviewMediaMap(subjectIds, 3);
    const mediaMap = {};
    for (const sid of subjectIds) {
      mediaMap[sid] = (rawPreviewMap[sid] || []).map(m => {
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
    }

    // Format for frontend
    const formatted = subjects.map(s => ({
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
      media: mediaMap[s.id] || [],
      preview_media: mediaMap[s.id] || []
    }));

    res.json({
      subjects: formatted,
      total: totalCount,
      page: pageNum,
      limit: limitNum,
      pages: limitNum > 0 ? Math.ceil(totalCount / limitNum) : 1
    });
  } catch (err) {
    console.error('Error fetching subjects:', err);
    res.status(500).json({ error: 'Failed to fetch subjects' });
  }
}));

// POST /api/public/subjects/face-search - Search profiles by uploaded face/image (guests + users, rate-limited)
router.post('/subjects/face-search', optionalAuth, asyncHandler(async (req, res) => {
  await faceSearch.handleFaceSearchRequest(req, res, { scope: 'public' });
}));

// GET /api/public/subjects/:slug - get single subject with media
router.get('/subjects/:slug', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { slug } = req.params;
    
    const subject = await dbGet(`
      SELECT 
        ${getSubjectSafeColumns('s')},
        (SELECT COUNT(*) FROM media WHERE subject_id = s.id) as media_count,
        (SELECT COALESCE(SUM(CASE WHEN type = 'image' THEN 1 ELSE 0 END), 0) FROM media WHERE subject_id = s.id) as image_count,
        (SELECT COALESCE(SUM(CASE WHEN type = 'video' THEN 1 ELSE 0 END), 0) FROM media WHERE subject_id = s.id) as video_count,
        (SELECT COUNT(*) FROM subject_follows WHERE subject_id = s.id) as follower_count
      FROM subjects s
      WHERE s.slug = ?
    `, [slug]);

    if (!subject) {
      return res.status(404).json({ error: 'Subject not found' });
    }

    // Record profile view for traffic analytics (debounced with 15-min sliding window)
    trafficAnalytics.recordProfileView({
      subjectId: subject.id,
      req,
      userId: req.user?.id || null,
      sessionId: req.cookies?.viewer_id || ''
    }).catch(e => console.warn('[Traffic Analytics view record warning]:', e.message));

    const sessionId = req.cookies.viewer_id;
    const userId = req.user?.id;

    // Run independent profile detail queries concurrently instead of sequentially
    const [followRow, likedRows, rankRow, media, commentsRows] = await Promise.all([
      userId
        ? dbGet('SELECT 1 FROM subject_follows WHERE user_id = ? AND subject_id = ?', [userId, subject.id])
        : Promise.resolve(null),
      userId
        ? dbAll('SELECT media_id FROM likes WHERE user_id = ?', [userId])
        : (sessionId
          ? dbAll('SELECT media_id FROM likes WHERE session_id = ?', [sessionId])
          : Promise.resolve([])),
      getSubjectEngagementRank(subject.id),
      dbAll(`
        SELECT ${getMediaPublicColumns('m')},
          m.original_url as url,
          COALESCE(NULLIF(m.thumb_url, ''), m.original_url) as thumbnail_url,
          COALESCE(l.cnt, 0) as like_count,
          COALESCE(c.cnt, 0) as comment_count
        FROM media m
        LEFT JOIN (
          SELECT l.media_id, COUNT(*) as cnt
          FROM likes l
          JOIN media m2 ON m2.id = l.media_id
          WHERE m2.subject_id = ?
          GROUP BY l.media_id
        ) l ON l.media_id = m.id
        LEFT JOIN (
          SELECT c.media_id, COUNT(*) as cnt
          FROM comments c
          JOIN media m3 ON m3.id = c.media_id
          WHERE m3.subject_id = ?
          GROUP BY c.media_id
        ) c ON c.media_id = m.id
        WHERE m.subject_id = ?
        ORDER BY m.created_at DESC, m.id DESC
      `, [subject.id, subject.id, subject.id]),
      dbAll(`
        SELECT id, media_id, content, text, created_at, username, avatar_url
        FROM (
          SELECT c.id, c.media_id, c.content, c.content as text, c.created_at,
                 COALESCE(u.username, c.guest_name, 'Viewer') as username,
                 COALESCE(u.avatar_url, '/uploads/avatars/default.svg') as avatar_url,
                 ROW_NUMBER() OVER (PARTITION BY c.media_id ORDER BY c.created_at DESC) as rn
          FROM comments c
          JOIN media m ON m.id = c.media_id
          LEFT JOIN users u ON u.id = c.user_id
          WHERE m.subject_id = ?
        ) t
        WHERE rn <= 3
        ORDER BY created_at DESC
      `, [subject.id])
    ]);

    const isFollowing = Boolean(followRow);
    const likedMediaIds = new Set((likedRows || []).map(r => r.media_id));
    const profileRank = rankRow?.profile_rank && Number(rankRow.profile_rank) <= 50 ? Number(rankRow.profile_rank) : null;
    const totalEngagement = Number(rankRow?.total_engagement || 0);

    const commentsMap = {};
    for (const c of commentsRows || []) {
      if (!commentsMap[c.media_id]) commentsMap[c.media_id] = [];
      commentsMap[c.media_id].push(c);
    }

    const formattedMedia = media.map(m => {
      const isEmbed = (u) => u && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(u);
      const isVid = m.type === 'video' || /\.(mp4|webm|mov)$/i.test(m.original_url || m.url || '');
      const cleanThumb = (!isEmbed(m.thumb_url) && m.thumb_url && !/\.(mp4|webm|mov)$/i.test(m.thumb_url))
        ? m.thumb_url
        : (!isEmbed(m.thumbnail_url) && m.thumbnail_url && !/\.(mp4|webm|mov)$/i.test(m.thumbnail_url)
          ? m.thumbnail_url
          : (!isVid && !isEmbed(m.original_url) ? (m.original_url || m.url || '') : ''));

      let finalUrl = m.original_url || m.url || '';
      let finalStreamtapeUrl = m.streamtape_url || '';
      const stIdMatch = String(finalUrl).match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i) ||
                        String(finalStreamtapeUrl).match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i) ||
                        (m.streamtape_id ? [null, m.streamtape_id] : null);
      if (stIdMatch && stIdMatch[1]) {
        finalStreamtapeUrl = `https://streamta.pe/e/${stIdMatch[1]}`;
        if (finalUrl.includes('streamtape')) {
          finalUrl = `https://streamta.pe/e/${stIdMatch[1]}`;
        }
      }

      return {
        ...m,
        url: finalUrl,
        original_url: finalUrl,
        streamtape_url: finalStreamtapeUrl,
        thumb_url: cleanThumb,
        thumbnail_url: cleanThumb,
        like_count: m.like_count || 0,
        comment_count: m.comment_count || 0,
        view_count: m.view_count || 0,
        share_count: m.share_count || 0,
        is_liked: likedMediaIds.has(m.id),
        recent_comments: commentsMap[m.id] || []
      };
    });

    // Build dynamic highlights (Most Liked, Most Commented, Most Shared)
    const sortedByLikes = [...formattedMedia].sort((a, b) => (b.like_count || 0) - (a.like_count || 0));
    const sortedByComments = [...formattedMedia].sort((a, b) => (b.comment_count || 0) - (a.comment_count || 0));
    const sortedByShares = [...formattedMedia].sort((a, b) => (b.share_count || 0) - (a.share_count || 0));

    const highlights = [];
    if (sortedByLikes.length > 0) {
      const item = sortedByLikes[0];
      highlights.push({
        type: 'most_liked',
        name: 'Most Liked',
        badge: '🔥',
        count: item.like_count || 0,
        media_id: item.id,
        thumb_url: item.thumb_url || item.thumbnail_url || item.url
      });
    }
    if (sortedByComments.length > 0) {
      // Pick best comment item (prefer distinct if possible)
      let item = sortedByComments.find(m => m.id !== highlights[0]?.media_id && (m.comment_count || 0) > 0) || sortedByComments[0];
      highlights.push({
        type: 'most_commented',
        name: 'Most Commented',
        badge: '💬',
        count: item.comment_count || 0,
        media_id: item.id,
        thumb_url: item.thumb_url || item.thumbnail_url || item.url
      });
    }
    if (sortedByShares.length > 0) {
      let item = sortedByShares.find(m => m.id !== highlights[0]?.media_id && m.id !== highlights[1]?.media_id && (m.share_count || 0) > 0) || sortedByShares[0];
      highlights.push({
        type: 'most_shared',
        name: 'Most Shared',
        badge: '↗️',
        count: item.share_count || 0,
        media_id: item.id,
        thumb_url: item.thumb_url || item.thumbnail_url || item.url
      });
    }

    // New / Latest media highlight
    if (formattedMedia.length > 0) {
      const sortedByNew = [...formattedMedia].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      const item = sortedByNew[0];
      highlights.push({
        type: 'new',
        name: 'New',
        badge: '✨',
        count: 'Latest',
        media_id: item.id,
        thumb_url: item.thumb_url || item.thumbnail_url || item.url
      });
    }

    res.json({
      subject: {
        ...subject,
        download_links: sanitizeDownloadLinks(subject.download_links),
        is_following: isFollowing,
        profile_rank: profileRank,
        total_engagement: totalEngagement,
        highlights
      },
      media: formattedMedia
    });
  } catch (err) {
    console.error('Error fetching subject:', err);
    res.status(500).json({ error: 'Failed to fetch subject' });
  }
}));

// GET /api/public/media - list all recent media
router.get('/media', asyncHandler(async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;

    const [media, totalResult] = await Promise.all([
      dbAll(`
        SELECT ${getMediaPublicColumns('m')}, s.name as subject_name, s.slug as subject_slug,
          (SELECT COUNT(*) FROM likes WHERE media_id = m.id) as like_count,
          (SELECT COUNT(*) FROM comments WHERE media_id = m.id) as comment_count
        FROM media m
        JOIN subjects s ON s.id = m.subject_id
        ORDER BY m.created_at DESC
        LIMIT ? OFFSET ?
      `, [Number(limit), Number(offset)]),
      dbGet('SELECT COUNT(*) as count FROM media')
    ]);

    res.json({ media, total: Number(totalResult?.count || 0) });
  } catch (err) {
    console.error('Error fetching media:', err);
    res.status(500).json({ error: 'Failed to fetch media' });
  }
}));

// GET /api/public/media/count
router.get('/media/count', asyncHandler(async (req, res) => {
  try {
    const result = await dbGet('SELECT COUNT(*) as count FROM media');
    res.json({ count: Number(result?.count || 0) });
  } catch (err) {
    console.error('Error fetching media count:', err);
    res.status(500).json({ error: 'Failed to fetch media count' });
  }
}));

// GET /api/public/media/:id - get single media with comments
router.get('/media/:id', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    const sessionId = req.cookies.viewer_id;
    const userId = req.user?.id;

    const media = await dbGet(`
      SELECT ${getMediaPublicColumns('m')}, s.name as subject_name, s.slug as subject_slug,
        (SELECT COUNT(*) FROM likes WHERE media_id = m.id) as like_count,
        (SELECT COUNT(*) FROM comments WHERE media_id = m.id) as comment_count
      FROM media m
      JOIN subjects s ON s.id = m.subject_id
      WHERE m.id = ?
    `, [id]);

    if (!media) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const [likedRow, comments] = await Promise.all([
      userId
        ? dbGet('SELECT 1 FROM likes WHERE user_id = ? AND media_id = ?', [userId, id])
        : (sessionId
          ? dbGet('SELECT 1 FROM likes WHERE session_id = ? AND media_id = ?', [sessionId, id])
          : Promise.resolve(null)),
      dbAll(`
        SELECT c.*,
          c.content as text,
          COALESCE(u.username, c.guest_name, 'Viewer') as username,
          COALESCE(u.avatar_url, '/uploads/avatars/default.svg') as avatar_url
        FROM comments c
        LEFT JOIN users u ON u.id = c.user_id
        WHERE c.media_id = ?
        ORDER BY c.created_at DESC
      `, [id])
    ]);

    res.json({
      media: {
        ...media,
        is_liked: Boolean(likedRow),
        like_count: Number(media.like_count || 0),
        comment_count: Number(media.comment_count || 0)
      },
      comments
    });
  } catch (err) {
    console.error('Error fetching media:', err);
    res.status(500).json({ error: 'Failed to fetch media' });
  }
}));

// GET /api/public/media/:id/comments - get comments only
router.get('/media/:id/comments', asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    const comments = await dbAll(`
      SELECT c.*,
        c.content as text,
        COALESCE(u.username, c.guest_name, 'Viewer') as username,
        COALESCE(u.avatar_url, '/uploads/avatars/default.svg') as avatar_url
      FROM comments c
      LEFT JOIN users u ON u.id = c.user_id
      WHERE c.media_id = ?
      ORDER BY c.created_at DESC
    `, [id]);
    res.json({ comments });
  } catch (err) {
    console.error('Error fetching comments:', err);
    res.status(500).json({ error: 'Failed to fetch comments' });
  }
}));

// POST /api/public/media/:id/like - Like or toggle like (viewer or user)
router.post('/media/:id/like', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    const media = await dbGet('SELECT id FROM media WHERE id = ?', [id]);
    if (!media) {
      return res.status(404).json({ error: 'Media not found' });
    }

    let sessionId = req.cookies.viewer_id;
    if (!sessionId && !req.user?.id) {
      sessionId = 'v_' + Math.random().toString(36).substring(2, 12) + Date.now().toString(36);
      res.cookie('viewer_id', sessionId, { maxAge: 365 * 24 * 60 * 60 * 1000, httpOnly: true, sameSite: 'lax' });
    }

    const userId = req.user?.id || null;

    let existing;
    if (userId) {
      existing = await dbGet('SELECT id FROM likes WHERE user_id = ? AND media_id = ?', [userId, id]);
    } else {
      existing = await dbGet('SELECT id FROM likes WHERE session_id = ? AND media_id = ?', [sessionId, id]);
    }

    let liked;
    if (existing) {
      // Toggle off / unlike
      await dbRun('DELETE FROM likes WHERE id = ?', [existing.id]);
      liked = false;
    } else {
      // Like
      await dbRun('INSERT INTO likes (user_id, session_id, media_id) VALUES (?, ?, ?)', [userId, sessionId, id]);
      liked = true;
    }

    invalidateCache('public:trending_banner');
    const countRow = await dbGet('SELECT COUNT(*) as count FROM likes WHERE media_id = ?', [id]);
    res.json({
      success: true,
      liked,
      like_count: countRow?.count || 0
    });
  } catch (err) {
    console.error('Error toggling like:', err);
    res.status(500).json({ error: 'Failed to toggle like' });
  }
}));

// DELETE /api/public/media/:id/like - Unlike
router.delete('/media/:id/like', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    const sessionId = req.cookies.viewer_id;
    const userId = req.user?.id || null;

    if (userId) {
      await dbRun('DELETE FROM likes WHERE user_id = ? AND media_id = ?', [userId, id]);
    } else if (sessionId) {
      await dbRun('DELETE FROM likes WHERE session_id = ? AND media_id = ?', [sessionId, id]);
    }

    invalidateCache('public:trending_banner');
    const countRow = await dbGet('SELECT COUNT(*) as count FROM likes WHERE media_id = ?', [id]);
    res.json({
      success: true,
      liked: false,
      like_count: countRow?.count || 0
    });
  } catch (err) {
    console.error('Error unliking:', err);
    res.status(500).json({ error: 'Failed to unlike' });
  }
}));

function generateRandomGuestName() {
  const adjectives = [
    'Cool', 'Neon', 'Cosmic', 'Golden', 'Mystic', 'Sunny', 'Velvet', 'Urban',
    'Silver', 'Happy', 'Wandering', 'Silent', 'Electric', 'Starlight', 'Breezy',
    'Ocean', 'Amber', 'Shadow', 'Ruby', 'Frosty', 'Solar', 'Lucky', 'Swift', 'Crystal'
  ];
  const nouns = [
    'Explorer', 'Voyager', 'Fan', 'Admirer', 'Photophile', 'Dreamer',
    'Wanderer', 'Vibe', 'Chaser', 'Observer', 'Creator', 'Nomad', 'Seeker', 'Spark', 'Echo'
  ];
  const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
  const noun = nouns[Math.floor(Math.random() * nouns.length)];
  const num = Math.floor(10 + Math.random() * 90);
  return `${adj}${noun}${num}`;
}

// Helper for posting comment
async function handlePublicAddComment(req, res) {
  try {
    const { id } = req.params;
    const rawContent = (req.body.text || req.body.content || '').trim();
    const validation = commentSchema.safeParse({ content: rawContent });
    if (!validation.success) {
      const errorMsg = validation.error.errors[0]?.message || 'Invalid comment content';
      return res.status(400).json({ error: errorMsg, details: validation.error.errors });
    }
    const text = validation.data.content;

    const media = await dbGet('SELECT id FROM media WHERE id = ?', [id]);
    if (!media) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const userId = req.user?.id || null;
    let authorUsername = '';
    let authorAvatar = '/uploads/avatars/default.svg';

    if (userId) {
      const u = await getUserById(userId);
      if (u) {
        authorUsername = u.username;
        authorAvatar = u.avatar_url || '/uploads/avatars/default.svg';
      }
    } else {
      let guestName = req.cookies?.guest_name;
      if (!guestName || guestName === 'Viewer' || guestName === 'admin') {
        guestName = generateRandomGuestName();
        res.cookie('guest_name', guestName, {
          maxAge: 30 * 24 * 60 * 60 * 1000,
          path: '/',
          httpOnly: false,
          sameSite: 'lax'
        });
      } else {
        guestName = sanitizeText(guestName, 50);
      }
      authorUsername = guestName;
    }

    const result = await dbRun(
      'INSERT INTO comments (media_id, user_id, guest_name, content) VALUES (?, ?, ?, ?)',
      [id, userId, userId ? null : authorUsername, text]
    );

    const commentId = result.lastID;
    invalidateCache('public:trending_banner');
    const countRow = await dbGet('SELECT COUNT(*) as count FROM comments WHERE media_id = ?', [id]);

    const createdComment = {
      id: commentId,
      media_id: parseInt(id),
      user_id: userId,
      username: authorUsername,
      avatar_url: authorAvatar,
      content: text,
      text: text,
      created_at: new Date().toISOString()
    };

    res.status(201).json({
      success: true,
      comment: createdComment,
      comment_count: countRow?.count || 1
    });
  } catch (err) {
    console.error('Error posting comment:', err);
    res.status(500).json({ error: 'Failed to post comment' });
  }
}

router.post('/media/:id/comment', optionalAuth, asyncHandler(handlePublicAddComment));
router.post('/media/:id/comments', optionalAuth, asyncHandler(handlePublicAddComment));

// POST /api/public/media/:id/view - increment view count
router.post('/media/:id/view', asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    await dbRun('UPDATE media SET view_count = view_count + 1 WHERE id = ?', [id]);
    const row = await dbGet('SELECT view_count FROM media WHERE id = ?', [id]);
    res.json({ success: true, view_count: row?.view_count || 1 });
  } catch (err) {
    console.error('Error recording view:', err);
    res.status(500).json({ error: 'Failed to record view' });
  }
}));

// POST /api/public/subjects/:id/view - record profile view for traffic analytics
router.post('/subjects/:id/view', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    const result = await trafficAnalytics.recordProfileView({
      subjectId: id,
      req,
      userId: req.user?.id || null,
      sessionId: req.cookies?.viewer_id || ''
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Error recording subject view:', err);
    res.status(500).json({ error: 'Failed to record subject view' });
  }
}));

// POST /api/public/media/:id/share - increment share count and log 24h share event
router.post('/media/:id/share', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    const media = await dbGet('SELECT id, subject_id FROM media WHERE id = ?', [id]);
    if (!media) {
      return res.status(404).json({ error: 'Media not found' });
    }
    await dbRun('UPDATE media SET share_count = share_count + 1 WHERE id = ?', [id]);
    await dbRun(
      'INSERT INTO media_shares (subject_id, media_id, user_id, session_id) VALUES (?, ?, ?, ?)',
      [media.subject_id, media.id, req.user?.id || null, req.cookies?.viewer_id || '']
    );
    invalidateCache('public:trending_banner');
    const row = await dbGet('SELECT share_count FROM media WHERE id = ?', [id]);
    res.json({ success: true, share_count: Number(row?.share_count || 1) });
  } catch (err) {
    console.error('Error recording share:', err);
    res.status(500).json({ error: 'Failed to record share' });
  }
}));

// POST /api/public/subjects/:id/share - log 24h profile share event
router.post('/subjects/:id/share', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    const subject = await dbGet('SELECT id FROM subjects WHERE id = ?', [id]);
    if (!subject) {
      return res.status(404).json({ error: 'Subject not found' });
    }
    await dbRun(
      'INSERT INTO media_shares (subject_id, media_id, user_id, session_id) VALUES (?, NULL, ?, ?)',
      [subject.id, req.user?.id || null, req.cookies?.viewer_id || '']
    );
    invalidateCache('public:trending_banner');
    res.json({ success: true });
  } catch (err) {
    console.error('Error recording subject share:', err);
    res.status(500).json({ error: 'Failed to record subject share' });
  }
}));

// ─── Get User Profile ───────────────────────────────────────────
router.get('/profile/:username', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { username } = req.params;

    const user = await dbGet(`
      SELECT id, username, display_name, bio, avatar_url, created_at
      FROM users WHERE username = ?
    `, [username]);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const [followerCountResult, followingCountResult, mediaCountResult, followRow, media] = await Promise.all([
      dbGet('SELECT COUNT(*) as count FROM follows WHERE following_id = ?', [user.id]),
      dbGet('SELECT COUNT(*) as count FROM follows WHERE follower_id = ?', [user.id]),
      dbGet('SELECT COUNT(*) as count FROM media WHERE user_id = ?', [user.id]),
      req.user?.id
        ? dbGet('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?', [req.user.id, user.id])
        : Promise.resolve(null),
      dbAll(`
        SELECT ${getMediaPublicColumns('m')}, s.name as subject_name, s.slug as subject_slug,
          (SELECT COUNT(*) FROM likes WHERE media_id = m.id) as like_count
        FROM media m
        JOIN subjects s ON s.id = m.subject_id
        WHERE m.user_id = ?
        ORDER BY m.created_at DESC
      `, [user.id])
    ]);

    res.json({
      user: {
        ...user,
        follower_count: Number(followerCountResult?.count || 0),
        following_count: Number(followingCountResult?.count || 0),
        media_count: Number(mediaCountResult?.count || 0),
        is_following: Boolean(followRow)
      },
      media
    });
  } catch (err) {
    console.error('Error fetching profile:', err);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
}));

// ─── Follow User ─────────────────────────────────────────────────
router.post('/profile/:username/follow', optionalAuth, asyncHandler(async (req, res) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const { username } = req.params;
  const targetUser = await dbGet(`SELECT id FROM users WHERE username = ?`, [username]);

  if (!targetUser) {
    return res.status(404).json({ error: 'User not found' });
  }

  if (targetUser.id === req.user.id) {
    return res.status(400).json({ error: 'Cannot follow yourself' });
  }

  // Check if already following
  const existing = await dbGet(`
    SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?
  `, [req.user.id, targetUser.id]);

  if (existing) {
    return res.status(400).json({ error: 'Already following this user' });
  }

  await dbRun(`
    INSERT INTO follows (follower_id, following_id, created_at)
    VALUES (?, ?, datetime('now'))
  `, [req.user.id, targetUser.id]);

  res.json({ success: true, following: true });
}));

// ─── Unfollow User ───────────────────────────────────────────────
router.delete('/profile/:username/follow', optionalAuth, asyncHandler(async (req, res) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const { username } = req.params;
  const targetUser = await dbGet(`SELECT id FROM users WHERE username = ?`, [username]);

  if (!targetUser) {
    return res.status(404).json({ error: 'User not found' });
  }

  await dbRun(`
    DELETE FROM follows WHERE follower_id = ? AND following_id = ?
  `, [req.user.id, targetUser.id]);

  res.json({ success: true, following: false });
}));

// ─── Admin Stats Endpoints ─────────────────────────────────────
router.get('/stats', asyncHandler(async (req, res) => {
  try {
    const [subjectsCount, usersCount, mediaCount, likesCount] = await Promise.all([
      dbGet('SELECT COUNT(*) as count FROM subjects'),
      dbGet('SELECT COUNT(*) as count FROM users'),
      dbGet('SELECT COUNT(*) as count FROM media'),
      dbGet('SELECT COUNT(*) as count FROM likes')
    ]);

    res.json({
      subjects: subjectsCount?.count || 0,
      users: usersCount?.count || 0,
      media: mediaCount?.count || 0,
      likes: likesCount?.count || 0
    });
  } catch (err) {
    console.error('Error fetching stats:', err);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
}));

// GET /api/public/likes/count
router.get('/likes/count', asyncHandler(async (req, res) => {
  try {
    const result = await dbGet('SELECT COUNT(*) as count FROM likes');
    res.json({ count: result?.count || 0 });
  } catch (err) {
    console.error('Error fetching likes count:', err);
    res.status(500).json({ error: 'Failed to fetch likes count' });
  }
}));

module.exports = router;