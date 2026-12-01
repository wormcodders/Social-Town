const express = require('express');
const router = express.Router();
const { dbRun, dbGet, dbAll } = require('../db');
const { optionalAuth, getUserById } = require('../middleware/userAuth');
const { asyncHandler } = require('../middleware/errors');
const { commentSchema, sanitizeText, sanitizeRedirectLinks } = require('../utils/security');
const trafficAnalytics = require('../utils/trafficAnalytics');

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
    accent_color: '#e1306c',
    footer_text: '© 2026 MediaShare',
    redirect_links: []
  };
  try {
    const row = await dbGet('SELECT * FROM ui_settings WHERE id = 1');
    const merged = row ? { ...defaults, ...row } : { ...defaults };
    merged.redirect_links = sanitizeRedirectLinks(row?.redirect_links);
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

// GET /api/public/subjects/trending-banner - 20 most liked subjects in past 24h
router.get('/subjects/trending-banner', asyncHandler(async (req, res) => {
  try {
    const subjects = await dbAll(`
      SELECT 
        s.id, s.name, s.slug, s.avatar_url, s.bio, s.country, s.age,
        COUNT(DISTINCT l.id) as likes_24h,
        (SELECT COUNT(*) FROM likes l2 JOIN media m2 ON m2.id = l2.media_id WHERE m2.subject_id = s.id) as total_likes,
        (SELECT COUNT(*) FROM media WHERE subject_id = s.id) as media_count
      FROM subjects s
      LEFT JOIN media m ON m.subject_id = s.id
      LEFT JOIN likes l ON l.media_id = m.id AND l.created_at >= datetime('now', '-24 hours')
      WHERE s.is_active = 1
      GROUP BY s.id
      ORDER BY likes_24h DESC, total_likes DESC, s.created_at DESC
      LIMIT 20
    `);

    const formatted = subjects.map(s => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      avatar_url: s.avatar_url || '',
      bio: s.bio || '',
      country: s.country || '',
      age: s.age || null,
      like_count: s.likes_24h > 0 ? s.likes_24h : (s.total_likes || 0),
      media_count: s.media_count || 0
    }));

    res.json({ subjects: formatted });
  } catch (err) {
    console.error('Error fetching trending banner:', err);
    res.status(500).json({ error: 'Failed to fetch trending subjects' });
  }
}));

// GET /api/public/countries - list of distinct countries
router.get('/countries', asyncHandler(async (req, res) => {
  try {
    const rows = await dbAll(`
      SELECT DISTINCT country FROM subjects 
      WHERE country IS NOT NULL AND country != '' AND is_active = 1
      ORDER BY country ASC
    `);
    const countries = rows.map(r => r.country);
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
    const offset = (Number(page) - 1) * Number(limit);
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
      orderBy = 'likes_24h DESC, total_likes DESC, s.created_at DESC';
    } else if (sort === 'alpha_asc' || sort === 'a-z') {
      orderBy = 's.name ASC';
    } else if (sort === 'alpha_desc' || sort === 'z-a') {
      orderBy = 's.name DESC';
    } else {
      orderBy = 's.created_at DESC';
    }

    const subjects = await dbAll(`
      SELECT
        s.*,
        u.username as creator_username,
        COUNT(DISTINCT m.id) as media_count,
        (SELECT COUNT(*) FROM subject_follows WHERE subject_id = s.id) as follower_count,
        (SELECT COUNT(*) FROM likes l JOIN media m2 ON m2.id = l.media_id WHERE m2.subject_id = s.id) as total_likes,
        (SELECT COUNT(*) FROM likes l3 JOIN media m3 ON m3.id = l3.media_id WHERE m3.subject_id = s.id AND l3.created_at >= datetime('now', '-24 hours')) as likes_24h,
        EXISTS(SELECT 1 FROM subject_follows sf WHERE sf.subject_id = s.id AND sf.user_id = ?) as is_following
      FROM subjects s
      LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN media m ON m.subject_id = s.id
      ${whereClause}
      GROUP BY s.id, u.username
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `, [userId, ...params, Number(limit), Number(offset)]);

    // Get total count
    const countResult = await dbGet(`
      SELECT COUNT(*) as count FROM subjects s ${whereClause}
    `, params);

    // Fetch up to 3 recent media items for each subject
    const subjectIds = subjects.map(s => s.id);
    let mediaMap = {};
    if (subjectIds.length > 0) {
      const placeholders = subjectIds.map(() => '?').join(',');
      const recentMedia = await dbAll(`
        SELECT id, subject_id, type, original_url, thumb_url, backup_url, caption
        FROM media
        WHERE subject_id IN (${placeholders})
        ORDER BY created_at DESC
      `, subjectIds);
      recentMedia.forEach(m => {
        if (!mediaMap[m.subject_id]) mediaMap[m.subject_id] = [];
        if (mediaMap[m.subject_id].length < 3) {
          const isEmbed = m.thumb_url && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(m.thumb_url);
          const cleanThumb = (!isEmbed && m.thumb_url) ? m.thumb_url : (m.type === 'image' ? m.original_url : '');
          mediaMap[m.subject_id].push({
            id: m.id,
            type: m.type,
            thumb_url: cleanThumb,
            thumbnail_url: cleanThumb,
            backup_url: m.backup_url || '',
            original_url: m.original_url,
            url: m.original_url,
            caption: m.caption || ''
          });
        }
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
      media_count: s.media_count || 0,
      follower_count: s.follower_count || 0,
      like_count: s.total_likes || 0,
      total_likes: s.total_likes || 0,
      likes_24h: s.likes_24h || 0,
      avatar_url: s.avatar_url || '',
      is_featured: s.is_featured,
      is_active: s.is_active,
      created_at: s.created_at,
      media: mediaMap[s.id] || [],
      preview_media: mediaMap[s.id] || []
    }));

    const totalCount = countResult?.count || 0;
    const pageNum = Number(page) || 1;
    const limitNum = Number(limit) || 20;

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

// GET /api/public/subjects/:slug - get single subject with media
router.get('/subjects/:slug', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { slug } = req.params;
    
    const subject = await dbGet(`
      SELECT 
        s.*,
        COUNT(DISTINCT m.id) as media_count,
        SUM(CASE WHEN m.type = 'image' THEN 1 ELSE 0 END) as image_count,
        SUM(CASE WHEN m.type = 'video' THEN 1 ELSE 0 END) as video_count,
        (SELECT COUNT(*) FROM subject_follows WHERE subject_id = s.id) as follower_count
      FROM subjects s
      LEFT JOIN media m ON m.subject_id = s.id
      WHERE s.slug = ?
      GROUP BY s.id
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

    // Check if current user follows this subject
    let isFollowing = false;
    if (req.user?.id) {
      const follow = await dbGet(`
        SELECT 1 FROM subject_follows 
        WHERE user_id = ? AND subject_id = ?
      `, [req.user.id, subject.id]);
      isFollowing = !!follow;
    }

    // Check which media items are liked by current session or user
    const sessionId = req.cookies.viewer_id;
    const userId = req.user?.id;
    let likedMediaIds = new Set();
    if (userId) {
      const likedRows = await dbAll('SELECT media_id FROM likes WHERE user_id = ?', [userId]);
      likedRows.forEach(r => likedMediaIds.add(r.media_id));
    } else if (sessionId) {
      const likedRows = await dbAll('SELECT media_id FROM likes WHERE session_id = ?', [sessionId]);
      likedRows.forEach(r => likedMediaIds.add(r.media_id));
    }

    // Calculate profile rank based on total likes, comments, and shares
    const rankRow = await dbGet(`
      WITH ranked_subjects AS (
        SELECT s.id,
          (
            (SELECT COUNT(*) FROM likes l JOIN media m ON m.id = l.media_id WHERE m.subject_id = s.id) +
            (SELECT COUNT(*) FROM comments c JOIN media m2 ON m2.id = c.media_id WHERE m2.subject_id = s.id) +
            (SELECT COALESCE(SUM(m3.share_count), 0) FROM media m3 WHERE m3.subject_id = s.id)
          ) as total_engagement,
          RANK() OVER (ORDER BY (
            (SELECT COUNT(*) FROM likes l JOIN media m ON m.id = l.media_id WHERE m.subject_id = s.id) +
            (SELECT COUNT(*) FROM comments c JOIN media m2 ON m2.id = c.media_id WHERE m2.subject_id = s.id) +
            (SELECT COALESCE(SUM(m3.share_count), 0) FROM media m3 WHERE m3.subject_id = s.id)
          ) DESC, s.created_at ASC) as profile_rank
        FROM subjects s
        WHERE s.is_active = 1
      )
      SELECT profile_rank, total_engagement FROM ranked_subjects WHERE id = ?
    `, [subject.id]);

    const profileRank = rankRow?.profile_rank && rankRow.profile_rank <= 50 ? rankRow.profile_rank : null;
    const totalEngagement = rankRow?.total_engagement || 0;

    const media = await dbAll(`
      SELECT m.*,
        m.original_url as url,
        COALESCE(NULLIF(m.thumb_url, ''), m.original_url) as thumbnail_url,
        (SELECT COUNT(*) FROM likes WHERE media_id = m.id) as like_count,
        (SELECT COUNT(*) FROM comments WHERE media_id = m.id) as comment_count
      FROM media m
      WHERE m.subject_id = ?
      ORDER BY m.created_at DESC, m.id DESC
    `, [subject.id]);

    // Fetch top 2 recent comments for each media item for the feed view
    const mediaIds = media.map(m => m.id);
    let commentsMap = {};
    if (mediaIds.length > 0) {
      const placeholders = mediaIds.map(() => '?').join(',');
      const commentsRows = await dbAll(`
        SELECT c.id, c.media_id, c.content, c.content as text, c.created_at,
               COALESCE(u.username, c.guest_name, 'Viewer') as username,
               COALESCE(u.avatar_url, '/uploads/avatars/default.svg') as avatar_url
        FROM comments c
        LEFT JOIN users u ON u.id = c.user_id
        WHERE c.media_id IN (${placeholders})
        ORDER BY c.created_at DESC
      `, mediaIds);
      
      commentsRows.forEach(c => {
        if (!commentsMap[c.media_id]) commentsMap[c.media_id] = [];
        if (commentsMap[c.media_id].length < 3) {
          commentsMap[c.media_id].push(c);
        }
      });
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

    const media = await dbAll(`
      SELECT m.*, s.name as subject_name, s.slug as subject_slug,
        (SELECT COUNT(*) FROM likes WHERE media_id = m.id) as like_count,
        (SELECT COUNT(*) FROM comments WHERE media_id = m.id) as comment_count
      FROM media m
      JOIN subjects s ON s.id = m.subject_id
      ORDER BY m.created_at DESC
      LIMIT ? OFFSET ?
    `, [Number(limit), Number(offset)]);

    const totalResult = await dbGet(`
      SELECT COUNT(*) as count FROM media
    `);

    res.json({ media, total: totalResult?.count || 0 });
  } catch (err) {
    console.error('Error fetching media:', err);
    res.status(500).json({ error: 'Failed to fetch media' });
  }
}));

// GET /api/public/media/count
router.get('/media/count', asyncHandler(async (req, res) => {
  try {
    const result = await dbGet('SELECT COUNT(*) as count FROM media');
    res.json({ count: result?.count || 0 });
  } catch (err) {
    console.error('Error fetching media count:', err);
    res.status(500).json({ error: 'Failed to fetch media count' });
  }
}));

// GET /api/public/media/:id - get single media with comments
router.get('/media/:id', optionalAuth, asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;

    const media = await dbGet(`
      SELECT m.*, s.name as subject_name, s.slug as subject_slug,
        (SELECT COUNT(*) FROM likes WHERE media_id = m.id) as like_count,
        (SELECT COUNT(*) FROM comments WHERE media_id = m.id) as comment_count
      FROM media m
      JOIN subjects s ON s.id = m.subject_id
      WHERE m.id = ?
    `, [id]);

    if (!media) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const sessionId = req.cookies.viewer_id;
    const userId = req.user?.id;
    let isLiked = false;
    if (userId) {
      const l = await dbGet('SELECT 1 FROM likes WHERE user_id = ? AND media_id = ?', [userId, id]);
      isLiked = !!l;
    } else if (sessionId) {
      const l = await dbGet('SELECT 1 FROM likes WHERE session_id = ? AND media_id = ?', [sessionId, id]);
      isLiked = !!l;
    }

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

    res.json({
      media: {
        ...media,
        is_liked: isLiked,
        like_count: media.like_count || 0,
        comment_count: media.comment_count || 0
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

// POST /api/public/media/:id/share - increment share count
router.post('/media/:id/share', asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;
    await dbRun('UPDATE media SET share_count = share_count + 1 WHERE id = ?', [id]);
    const row = await dbGet('SELECT share_count FROM media WHERE id = ?', [id]);
    res.json({ success: true, share_count: row?.share_count || 1 });
  } catch (err) {
    console.error('Error recording share:', err);
    res.status(500).json({ error: 'Failed to record share' });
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

    // Get follower/following counts
    const followerCountResult = await dbGet(`
      SELECT COUNT(*) as count FROM follows WHERE following_id = ?
    `, [user.id]);

    const followingCountResult = await dbGet(`
      SELECT COUNT(*) as count FROM follows WHERE follower_id = ?
    `, [user.id]);

    const mediaCountResult = await dbGet(`
      SELECT COUNT(*) as count FROM media WHERE user_id = ?
    `, [user.id]);

    const followerCount = followerCountResult?.count || 0;
    const followingCount = followingCountResult?.count || 0;
    const mediaCount = mediaCountResult?.count || 0;

    // Check if current user follows this profile
    let isFollowing = false;
    if (req.user?.id) {
      const follow = await dbGet(`
        SELECT 1 FROM follows 
        WHERE follower_id = ? AND following_id = ?
      `, [req.user.id, user.id]);
      isFollowing = !!follow;
    }

    // Get user's media
    const media = await dbAll(`
      SELECT m.*, s.name as subject_name, s.slug as subject_slug,
        (SELECT COUNT(*) FROM likes WHERE media_id = m.id) as like_count
      FROM media m
      JOIN subjects s ON s.id = m.subject_id
      WHERE m.user_id = ?
      ORDER BY m.created_at DESC
    `, [user.id]);

    res.json({
      user: {
        ...user,
        follower_count: followerCount,
        following_count: followingCount,
        media_count: mediaCount,
        is_following: isFollowing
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