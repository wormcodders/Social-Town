const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const config = require('../config');
const { db, dbRun, dbGet, dbAll, testSupabase, initSupabase, logSystemError } = require('../db');
const { adminAuth } = require('../middleware/adminAuth');
const { asyncHandler } = require('../middleware/errors');
const aiService = require('../utils/aiService');
const aiWorker = require('../utils/aiBackgroundWorker');
const cloudStorage = require('../utils/cloudStorage');
const trafficAnalytics = require('../utils/trafficAnalytics');
const mailer = require('../utils/mailer');
const {
  getSubjectSafeColumns,
  getMediaSafeColumns,
  invalidateCache
} = require('../utils/queryHelpers');
const {
  EMAIL_REGEX,
  adminLoginSchema: loginSchema,
  createSubjectSchema,
  updateSubjectSchema,
  sanitizeText,
  generateSafeBaseSlug,
  sanitizeRedirectLinks,
  sanitizeDownloadLinks,
} = require('../utils/security');

const router = express.Router();

function formatAdminSubject(subject) {
  if (!subject) return subject;
  const formatted = {
    ...subject,
    download_links: sanitizeDownloadLinks(subject.download_links),
  };
  if (subject.media_count !== undefined) {
    formatted.media_count = Number(subject.media_count || 0);
  }
  return formatted;
}

// POST /api/admin/login
router.post('/login', asyncHandler(async (req, res) => {
  const validation = loginSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { username, password } = validation.data;

  // Find admin (case-insensitive and trimmed)
  const cleanUsername = (username || '').trim();
  const admin = await dbGet(
    'SELECT * FROM admins WHERE LOWER(username) = LOWER(?)',
    [cleanUsername]
  );

  if (!admin) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  // Verify password
  const validPassword = await bcrypt.compare(password, admin.password_hash);
  if (!validPassword) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  // Generate JWT
  const token = jwt.sign(
    { id: admin.id, username: admin.username },
    config.ADMIN_JWT_SECRET,
    { expiresIn: config.ADMIN_JWT_EXPIRES_IN }
  );

  // Set cookie
  res.cookie('admin_token', token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 24 * 60 * 60 * 1000, // 1 day
  });

  res.json({
    admin: {
      id: admin.id,
      username: admin.username,
    },
    token,
  });
}));

// POST /api/admin/logout
router.post('/logout', (req, res) => {
  res.clearCookie('admin_token');
  res.json({ message: 'Logged out successfully' });
});

// GET /api/admin/me - Get current admin
router.get('/me', adminAuth, asyncHandler(async (req, res) => {
  const admin = await dbGet(
    'SELECT id, username, created_at FROM admins WHERE id = ?',
    [req.admin.id]
  );

  if (!admin) {
    return res.status(404).json({ error: 'Admin not found' });
  }

  res.json({ admin });
}));

// GET /api/admin/admins - List all admins
router.get('/admins', adminAuth, asyncHandler(async (req, res) => {
  const admins = await dbAll('SELECT id, username, created_at FROM admins ORDER BY id ASC');
  res.json({ admins });
}));

// POST /api/admin/create-admin - Create a new admin
router.post('/create-admin', adminAuth, asyncHandler(async (req, res) => {
  const { username, password } = req.body;
  const cleanUsername = (username || '').trim();
  if (!cleanUsername || cleanUsername.length < 3) {
    return res.status(400).json({ error: 'Username must be at least 3 characters long' });
  }
  if (!password || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long' });
  }

  const existing = await dbGet('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)', [cleanUsername]);
  if (existing) {
    return res.status(409).json({ error: 'An admin with that username already exists' });
  }

  const newHash = await bcrypt.hash(password, 10);
  const result = await dbRun('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [cleanUsername, newHash]);

  res.status(201).json({
    message: 'Admin created successfully',
    admin: { id: result.lastID, username: cleanUsername }
  });
}));

// POST /api/admin/change-password - Change current admin password
router.post('/change-password', adminAuth, asyncHandler(async (req, res) => {
  const { current_password, new_password } = req.body;
  if (!current_password || !new_password) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }
  if (new_password.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters long' });
  }

  const admin = await dbGet('SELECT * FROM admins WHERE id = ?', [req.admin.id]);
  if (!admin) {
    return res.status(404).json({ error: 'Admin not found' });
  }

  const valid = await bcrypt.compare(current_password, admin.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }

  const newHash = await bcrypt.hash(new_password, 10);
  await dbRun('UPDATE admins SET password_hash = ? WHERE id = ?', [newHash, req.admin.id]);

  res.json({ message: 'Password changed successfully' });
}));

// POST /api/admin/subjects - Create subject
router.post('/subjects', adminAuth, asyncHandler(async (req, res) => {
  const validation = createSubjectSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { name, bio, avatar_url, country, age, is_featured, is_active, imglink_account_id, download_links } = validation.data;

  // Generate slug from name
  const slug = generateSafeBaseSlug(name);

  // Check if slug exists
  const existing = await dbGet('SELECT id FROM subjects WHERE slug = ?', [slug]);
  const finalSlug = existing ? `${slug}-${Date.now()}` : slug;

  // Pin this profile permanently to one ImgLink account and lock its folder name
  const avatarAccountId = avatar_url ? await cloudStorage.lookupImgLinkAssetAccount(avatar_url) : '';
  const preferredAccountId = avatarAccountId || (imglink_account_id ? String(imglink_account_id).trim() : '') || null;
  const assignedAccount = await cloudStorage.selectImgLinkAccountForNewProfile(preferredAccountId);
  const pinnedAccountId = assignedAccount?.id || preferredAccountId || '';
  const activeFlag = (is_active === false || is_active === 0 || is_active === '0') ? 0 : 1;
  const cleanDownloadLinks = sanitizeDownloadLinks(download_links);
  const cleanAvatarUrl = avatar_url ? String(avatar_url).trim() : null;
  const hasAvatar = Boolean(cleanAvatarUrl);

  const result = await dbRun(
    `INSERT INTO subjects (name, slug, bio, avatar_url, country, age, is_featured, is_active, imglink_account_id, imglink_folder_name, download_links, uniqueness_score, duplicate_match_percent, avatar_face_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [
      name,
      finalSlug,
      bio || null,
      cleanAvatarUrl,
      country || '',
      age || null,
      is_featured ? 1 : 0,
      activeFlag,
      pinnedAccountId,
      name,
      JSON.stringify(cleanDownloadLinks),
      hasAvatar ? null : 100.0,
      hasAvatar ? null : 0,
      hasAvatar ? 'pending' : 'no_avatar'
    ]
  );

  const subject = await dbGet(`SELECT ${getSubjectSafeColumns('')} FROM subjects WHERE id = ?`, [result.lastID]);
  invalidateCache('public:countries');
  invalidateCache('public:trending_banner');

  // Pre-create folder on ImgLink for this profile on its pinned account if cloud storage is configured
  if (assignedAccount?.api_key) {
    cloudStorage.createImgLinkAlbum(name, '', assignedAccount.api_key, pinnedAccountId || null)
      .then((albumRes) => {
        if (albumRes && albumRes.id) {
          return dbRun('UPDATE subjects SET imglink_album_id = ? WHERE id = ?', [String(albumRes.id), result.lastID]);
        }
      })
      .catch(e => {
        console.warn('[Admin Create Subject] ImgLink album pre-create:', e.message);
      });
  }

  if (avatar_url) {
    aiWorker.queueAvatarDuplicationCheck(result.lastID);
  }

  res.status(201).json({ subject: formatAdminSubject(subject) });
}));

// GET /api/admin/subjects - List all subjects (including inactive)
router.get('/subjects', adminAuth, asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, search, status, featured, dateRange, hasAvatar, sort = 'created_at', order = 'desc', minimal, fields } = req.query;

  // Lightweight path for filter dropdowns (name + id only)
  if (minimal === '1' || minimal === 'true' || fields === 'options') {
    const subjects = await dbAll('SELECT id, name, slug, is_active FROM subjects ORDER BY name ASC');
    return res.json({
      subjects,
      pagination: { page: 1, limit: subjects.length, total: subjects.length, pages: 1 }
    });
  }

  const parsedLimit = Math.max(1, parseInt(limit, 10) || 20);
  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const offset = (parsedPage - 1) * parsedLimit;

  let query = `
    SELECT ${getSubjectSafeColumns('s')},
      CASE WHEN COALESCE(CAST(s.embedding AS TEXT), '') != '' THEN 1 ELSE 0 END as has_embedding,
      u.username as creator_username,
      u.avatar_url as creator_avatar_url,
      COALESCE(mc.media_count, 0) as media_count
    FROM subjects s
    LEFT JOIN users u ON u.id = s.user_id
    LEFT JOIN (
      SELECT subject_id, COUNT(*) as media_count
      FROM media
      GROUP BY subject_id
    ) mc ON mc.subject_id = s.id
  `;
  let countQuery = 'SELECT COUNT(*) as total FROM subjects s';
  const params = [];
  const countParams = [];
  const conditions = [];

  // Search filter
  if (search) {
    conditions.push('(s.name LIKE ? OR s.bio LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
    countParams.push(`%${search}%`, `%${search}%`);
  }

  // Status filter
  if (status === 'active') {
    conditions.push('s.is_active = 1');
  } else if (status === 'inactive') {
    conditions.push('s.is_active = 0');
  }

  // Featured filter
  if (featured === 'true') {
    conditions.push('s.is_featured = 1');
  } else if (featured === 'false') {
    conditions.push('s.is_featured = 0');
  }

  // Date range filter
  if (dateRange) {
    const days = { '7d': 7, '30d': 30, '90d': 90 }[dateRange];
    if (days) {
      conditions.push(`s.created_at >= datetime('now', '-${days} days')`);
    }
  }

  // Has avatar filter
  if (hasAvatar === 'true') {
    conditions.push("s.avatar_url IS NOT NULL AND s.avatar_url != ''");
  } else if (hasAvatar === 'false') {
    conditions.push("(s.avatar_url IS NULL OR s.avatar_url = '')");
  }

  // Apply conditions
  if (conditions.length > 0) {
    const whereClause = ' WHERE ' + conditions.join(' AND ');
    query += whereClause;
    countQuery += whereClause;
  }

  // Sorting
  const allowedSortFields = {
    created_at: 's.created_at',
    name: 's.name',
    updated_at: 's.updated_at',
    is_active: 's.is_active',
    is_featured: 's.is_featured',
    media_count: 'media_count'
  };
  const sortField = allowedSortFields[sort] || 's.created_at';
  const sortOrder = order === 'asc' ? 'ASC' : 'DESC';
  query += ` ORDER BY ${sortField} ${sortOrder}`;

  // Pagination
  query += ' LIMIT ? OFFSET ?';
  params.push(parsedLimit, offset);

  const [subjects, countRow] = await Promise.all([
    dbAll(query, params),
    dbGet(countQuery, countParams.length > 0 ? countParams : [])
  ]);

  const total = Number(countRow?.total || 0);

  res.json({
    subjects: subjects.map(formatAdminSubject),
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      pages: Math.ceil(total / parsedLimit) || 1,
    },
  });
}));

// GET /api/admin/subjects/:id - Get subject by ID
router.get('/subjects/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;

  const subject = await dbGet(`
    SELECT ${getSubjectSafeColumns('s')},
      CASE WHEN COALESCE(CAST(s.embedding AS TEXT), '') != '' THEN 1 ELSE 0 END as has_embedding,
      u.username as creator_username,
      u.avatar_url as creator_avatar_url,
      (SELECT COUNT(*) FROM media WHERE subject_id = s.id) as media_count
    FROM subjects s
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `, [id]);

  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  res.json({
    subject: formatAdminSubject(subject),
  });
}));

// PATCH /api/admin/subjects/:id - Update subject
router.patch('/subjects/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const validation = updateSubjectSchema.safeParse(req.body);

  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { name, bio, avatar_url, country, age, is_featured, is_active, download_links } = validation.data;

  // Check subject exists
  const existing = await dbGet('SELECT id, avatar_url, imglink_account_id, imglink_folder_name FROM subjects WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  // Build update query
  const updates = [];
  const values = [];

  if (name !== undefined) {
    updates.push('name = ?');
    values.push(name);
    // Preserve original locked ImgLink folder name if missing so future uploads stay in the existing folder
    if (!existing.imglink_folder_name) {
      updates.push('imglink_folder_name = ?');
      values.push(name);
    }
  }
  if (bio !== undefined) {
    updates.push('bio = ?');
    values.push(bio);
  }
  if (avatar_url !== undefined) {
    // If avatar is being removed or replaced, delete the old avatar from cloud/disk using its owning account
    const nextAvatarUrl = avatar_url ? String(avatar_url).trim() : null;
    const prevAvatarUrl = existing.avatar_url ? String(existing.avatar_url).trim() : null;
    if (prevAvatarUrl !== nextAvatarUrl) {
      if (prevAvatarUrl) {
        await cloudStorage.deleteAvatar(prevAvatarUrl, {
          accountId: existing.imglink_account_id || null,
          subjectId: existing.id
        }).catch(err => {
          console.warn(`[Subject PATCH] Error deleting old avatar ${prevAvatarUrl}:`, err.message);
        });
      }
      if (nextAvatarUrl) {
        // Invalidate cached face embedding so uniqueness check recomputes for the new avatar
        updates.push(
          'embedding = NULL',
          'duplicate_match_percent = NULL',
          'duplicate_match_subject_id = NULL',
          'uniqueness_score = NULL',
          "avatar_face_status = 'pending'"
        );
      } else {
        updates.push(
          'embedding = NULL',
          'duplicate_match_percent = 0',
          'duplicate_match_subject_id = NULL',
          'uniqueness_score = 100.0',
          "avatar_face_status = 'no_avatar'"
        );
      }
    }
    updates.push('avatar_url = ?');
    values.push(nextAvatarUrl);
  }
  if (country !== undefined) {
    updates.push('country = ?');
    values.push(country || '');
  }
  if (age !== undefined) {
    updates.push('age = ?');
    values.push(age);
  }
  if (is_featured !== undefined) {
    updates.push('is_featured = ?');
    values.push(is_featured ? 1 : 0);
  }
  if (is_active !== undefined) {
    updates.push('is_active = ?');
    values.push(is_active ? 1 : 0);
  }
  if (download_links !== undefined) {
    updates.push('download_links = ?');
    values.push(JSON.stringify(sanitizeDownloadLinks(download_links)));
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  values.push(id);
  await dbRun(`UPDATE subjects SET ${updates.join(', ')} WHERE id = ?`, values);

  if (avatar_url !== undefined && avatar_url) {
    aiWorker.queueAvatarDuplicationCheck(id);
  }

  const subject = await dbGet(`SELECT ${getSubjectSafeColumns('')} FROM subjects WHERE id = ?`, [id]);
  res.json({ subject: formatAdminSubject(subject) });
}));

// DELETE /api/admin/subjects/:id - Delete subject and all associated media
router.delete('/subjects/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;

  const existing = await dbGet('SELECT * FROM subjects WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  // 1. Delete all associated media files from remote cloud storage and local disk
  const mediaList = await dbAll('SELECT * FROM media WHERE subject_id = ?', [id]);
  for (const item of mediaList) {
    await cloudStorage.deleteMediaItem(item);
  }

  // 2. Delete avatar if remote or local
  if (existing.avatar_url) {
    await cloudStorage.deleteAvatar(existing.avatar_url, {
      accountId: existing.imglink_account_id || null,
      subjectId: existing.id
    });
  }

  // 3. Delete facial alert references, media records and subject
  await dbRun('DELETE FROM face_matches WHERE subject_id = ? OR matched_subject_id = ?', [id, id]).catch(() => {});
  await dbRun('DELETE FROM media WHERE subject_id = ?', [id]);
  await dbRun('DELETE FROM subjects WHERE id = ?', [id]);

  res.json({ message: 'Subject and all associated media deleted successfully' });
}));

// GET /api/admin/users - List users
router.get('/users', adminAuth, asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, search, role, status, dateRange, hasAvatar, sort = 'created_at', order = 'desc' } = req.query;
  const offset = (page - 1) * limit;

  let query = 'SELECT id, username, email, avatar_url, is_admin, is_active, created_at FROM users';
  let countQuery = 'SELECT COUNT(*) as total FROM users';
  const params = [];
  const countParams = [];
  const conditions = [];

  // Search filter
  if (search) {
    conditions.push('(username LIKE ? OR email LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
    countParams.push(`%${search}%`, `%${search}%`);
  }

  // Role filter
  if (role === 'admin') {
    conditions.push('is_admin = 1');
  } else if (role === 'user') {
    conditions.push('is_admin = 0');
  }

  // Date range filter
  if (dateRange) {
    const days = { '7d': 7, '30d': 30, '90d': 90 }[dateRange];
    if (days) {
      conditions.push(`created_at >= datetime('now', '-${days} days')`);
    }
  }

  // Has avatar filter
  if (hasAvatar === 'true') {
    conditions.push("avatar_url IS NOT NULL AND avatar_url != ''");
  } else if (hasAvatar === 'false') {
    conditions.push("(avatar_url IS NULL OR avatar_url = '')");
  }

  // Apply conditions
  if (conditions.length > 0) {
    const whereClause = ' WHERE ' + conditions.join(' AND ');
    query += whereClause;
    countQuery += whereClause;
  }

  // Sorting
  const allowedSortFields = ['created_at', 'username', 'email', 'is_admin', 'is_active'];
  const sortField = allowedSortFields.includes(sort) ? sort : 'created_at';
  const sortOrder = order === 'asc' ? 'ASC' : 'DESC';
  query += ` ORDER BY ${sortField} ${sortOrder}`;

  // Pagination
  query += ' LIMIT ? OFFSET ?';
  params.push(parseInt(limit), offset);

  const users = await dbAll(query, params);

  // Get total count
  const { total } = await dbGet(countQuery, countParams.length > 0 ? countParams : []);

  res.json({
    users,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / limit),
    },
  });
}));

// GET /api/admin/stats - Dashboard stats (single combined query)
router.get('/stats', adminAuth, asyncHandler(async (req, res) => {
  let row;
  try {
    row = await dbGet(`
      SELECT
        (SELECT COUNT(*) FROM users) as users,
        (SELECT COUNT(*) FROM subjects WHERE is_active = 1) as subjects,
        (SELECT COUNT(*) FROM media) as media,
        (SELECT COUNT(*) FROM likes) as likes,
        (SELECT COUNT(*) FROM comments) as comments,
        (SELECT COALESCE(SUM(share_count), 0) FROM media) as shares,
        (SELECT COUNT(*) FROM error_logs WHERE status = 'unresolved') as unresolved_errors
    `);
  } catch (_) {
    row = await dbGet(`
      SELECT
        (SELECT COUNT(*) FROM users) as users,
        (SELECT COUNT(*) FROM subjects WHERE is_active = 1) as subjects,
        (SELECT COUNT(*) FROM media) as media,
        (SELECT COUNT(*) FROM likes) as likes,
        (SELECT COUNT(*) FROM comments) as comments,
        (SELECT COALESCE(SUM(share_count), 0) FROM media) as shares
    `);
  }

  const likes = Number(row?.likes || 0);
  const comments = Number(row?.comments || 0);
  const shares = Number(row?.shares || 0);

  res.json({
    stats: {
      users: Number(row?.users || 0),
      subjects: Number(row?.subjects || 0),
      media: Number(row?.media || 0),
      likes,
      comments,
      shares,
      total_engagements: likes + comments + shares,
      unresolved_errors: Number(row?.unresolved_errors || 0),
    },
  });
}));

// GET /api/admin/engagement-summary - Summary of viewer engagements & favorites
router.get('/engagement-summary', adminAuth, asyncHandler(async (req, res) => {
  const [countsRow, mostLiked, mostCommented, mostShared, topOverall, recentLikes, recentComments] = await Promise.all([
    dbGet(`
      SELECT
        (SELECT COUNT(*) FROM likes) as likes,
        (SELECT COUNT(*) FROM comments) as comments,
        (SELECT COALESCE(SUM(share_count), 0) FROM media) as shares
    `),
    dbAll(`
      SELECT s.id, s.name, s.slug, s.avatar_url, s.country, COUNT(l.id) as count
      FROM subjects s
      JOIN media m ON m.subject_id = s.id
      JOIN likes l ON l.media_id = m.id
      WHERE s.is_active = 1
      GROUP BY s.id, s.name, s.slug, s.avatar_url, s.country
      ORDER BY count DESC
      LIMIT 6
    `),
    dbAll(`
      SELECT s.id, s.name, s.slug, s.avatar_url, s.country, COUNT(c.id) as count
      FROM subjects s
      JOIN media m ON m.subject_id = s.id
      JOIN comments c ON c.media_id = m.id
      WHERE s.is_active = 1
      GROUP BY s.id, s.name, s.slug, s.avatar_url, s.country
      ORDER BY count DESC
      LIMIT 6
    `),
    dbAll(`
      SELECT s.id, s.name, s.slug, s.avatar_url, s.country, COALESCE(SUM(m.share_count), 0) as count
      FROM subjects s
      JOIN media m ON m.subject_id = s.id
      WHERE s.is_active = 1
      GROUP BY s.id, s.name, s.slug, s.avatar_url, s.country
      HAVING COALESCE(SUM(m.share_count), 0) > 0
      ORDER BY count DESC
      LIMIT 6
    `),
    dbAll(`
      SELECT 
        s.id, s.name, s.slug, s.avatar_url, s.country,
        COALESCE(l.like_count, 0) as likes,
        COALESCE(c.comment_count, 0) as comments,
        COALESCE(m_shares.share_count, 0) as shares,
        (COALESCE(l.like_count, 0) + COALESCE(c.comment_count, 0) + COALESCE(m_shares.share_count, 0)) as total_score
      FROM subjects s
      LEFT JOIN (
        SELECT m.subject_id, COUNT(l2.id) as like_count
        FROM media m
        JOIN likes l2 ON l2.media_id = m.id
        GROUP BY m.subject_id
      ) l ON l.subject_id = s.id
      LEFT JOIN (
        SELECT m.subject_id, COUNT(c2.id) as comment_count
        FROM media m
        JOIN comments c2 ON c2.media_id = m.id
        GROUP BY m.subject_id
      ) c ON c.subject_id = s.id
      LEFT JOIN (
        SELECT m.subject_id, SUM(m.share_count) as share_count
        FROM media m
        GROUP BY m.subject_id
      ) m_shares ON m_shares.subject_id = s.id
      WHERE s.is_active = 1
      ORDER BY total_score DESC
      LIMIT 10
    `),
    dbAll(`
      SELECT 
        'like' as activity_type,
        l.id,
        l.created_at,
        COALESCE(u.username, 'Viewer') as user_name,
        u.avatar_url as user_avatar,
        s.id as subject_id,
        s.name as subject_name,
        s.slug as subject_slug,
        s.avatar_url as subject_avatar,
        m.id as media_id,
        m.thumb_url as media_thumb,
        m.type as media_type,
        NULL as comment_text
      FROM likes l
      LEFT JOIN users u ON u.id = l.user_id
      JOIN media m ON m.id = l.media_id
      JOIN subjects s ON s.id = m.subject_id
      ORDER BY l.created_at DESC
      LIMIT 15
    `),
    dbAll(`
      SELECT 
        'comment' as activity_type,
        c.id,
        c.created_at,
        COALESCE(u.username, c.guest_name, 'Guest') as user_name,
        u.avatar_url as user_avatar,
        s.id as subject_id,
        s.name as subject_name,
        s.slug as subject_slug,
        s.avatar_url as subject_avatar,
        m.id as media_id,
        m.thumb_url as media_thumb,
        m.type as media_type,
        c.content as comment_text
      FROM comments c
      LEFT JOIN users u ON u.id = c.user_id
      JOIN media m ON m.id = c.media_id
      JOIN subjects s ON s.id = m.subject_id
      ORDER BY c.created_at DESC
      LIMIT 15
    `)
  ]);

  const totalLikes = Number(countsRow?.likes || 0);
  const totalComments = Number(countsRow?.comments || 0);
  const totalShares = Number(countsRow?.shares || 0);
  const totalEngagements = totalLikes + totalComments + totalShares;

  const recentEngagements = [...recentLikes, ...recentComments]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 20);

  // Generate an automated insight summary string
  let summaryText = 'No engagement activity recorded yet.';
  if (topOverall.length > 0 && Number(topOverall[0].total_score) > 0) {
    const leader = topOverall[0];
    const likedLeader = mostLiked[0];
    const commentedLeader = mostCommented[0];
    const sharedLeader = mostShared[0];

    const parts = [];
    parts.push(`Top performing profile overall is ${leader.name} with ${leader.total_score} total interactions (${leader.likes} likes, ${leader.comments} comments, ${leader.shares} shares).`);
    if (likedLeader && Number(likedLeader.count) > 0) {
      parts.push(`Most popular by likes: ${likedLeader.name} (${likedLeader.count} likes).`);
    }
    if (commentedLeader && Number(commentedLeader.count) > 0) {
      parts.push(`Highest community discussion: ${commentedLeader.name} (${commentedLeader.count} comments).`);
    }
    if (sharedLeader && Number(sharedLeader.count) > 0) {
      parts.push(`Most shared virally: ${sharedLeader.name} (${sharedLeader.count} shares).`);
    }
    summaryText = parts.join(' ');
  }

  res.json({
    totals: {
      likes: totalLikes,
      comments: totalComments,
      shares: totalShares,
      engagements: totalEngagements,
    },
    favorites: {
      most_liked: mostLiked[0] || null,
      most_commented: mostCommented[0] || null,
      most_shared: mostShared[0] || null,
      top_overall: topOverall[0] || null,
    },
    rankings: {
      most_liked: mostLiked,
      most_commented: mostCommented,
      most_shared: mostShared,
      top_overall: topOverall,
    },
    recent_engagements: recentEngagements,
    summary_insight: summaryText,
  });
}));

// ============================================
// SYSTEM ERROR LOGS ENDPOINTS
// ============================================

// GET /api/admin/errors - List system error logs
router.get('/errors', adminAuth, asyncHandler(async (req, res) => {
  const { page = 1, limit = 25, type = 'all', status = 'all', search } = req.query;
  const offset = (Math.max(1, parseInt(page, 10)) - 1) * parseInt(limit, 10);
  const pageSize = Math.min(100, Math.max(1, parseInt(limit, 10)));

  const conditions = [];
  const params = [];

  if (type && type !== 'all') {
    conditions.push('type = ?');
    params.push(type);
  }

  if (status && status !== 'all') {
    conditions.push('status = ?');
    params.push(status);
  }

  if (search) {
    conditions.push('(message LIKE ? OR details LIKE ? OR path LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const totalRow = await dbGet(`SELECT COUNT(*) as count FROM error_logs ${whereClause}`, params);
  const total = Number(totalRow?.count || 0);

  const errors = await dbAll(
    `SELECT * FROM error_logs ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  const unresolvedRow = await dbGet("SELECT COUNT(*) as count FROM error_logs WHERE status = 'unresolved'");
  const unresolvedCount = Number(unresolvedRow?.count || 0);

  // Group counts by type
  const typeRows = await dbAll(`
    SELECT type, COUNT(*) as count 
    FROM error_logs 
    GROUP BY type
    ORDER BY count DESC
  `);
  const typeCounts = {};
  for (const row of typeRows) {
    typeCounts[row.type] = Number(row.count);
  }

  res.json({
    errors,
    pagination: {
      total,
      page: parseInt(page, 10),
      limit: pageSize,
      pages: Math.ceil(total / pageSize) || 1,
    },
    unresolved_count: unresolvedCount,
    type_counts: typeCounts,
  });
}));

// DELETE /api/admin/errors/:id - Delete single error log
router.delete('/errors/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await dbRun('DELETE FROM error_logs WHERE id = ?', [id]);
  res.json({ success: true, message: 'Error log deleted', id });
}));

// POST /api/admin/errors/clear-all - Clear/delete multiple or all error logs
router.post('/errors/clear-all', adminAuth, asyncHandler(async (req, res) => {
  const { type = 'all', status = 'all' } = req.body || {};
  const conditions = [];
  const params = [];

  if (type && type !== 'all') {
    conditions.push('type = ?');
    params.push(type);
  }

  if (status && status !== 'all') {
    conditions.push('status = ?');
    params.push(status);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await dbRun(`DELETE FROM error_logs ${whereClause}`, params);

  res.json({
    success: true,
    message: 'Error logs cleared successfully',
    changes: result?.changes || 0,
  });
}));

// POST /api/admin/errors/:id/resolve - Mark error log as resolved
router.post('/errors/:id/resolve', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  await dbRun("UPDATE error_logs SET status = 'resolved' WHERE id = ?", [id]);
  res.json({ success: true, message: 'Error marked as resolved', id });
}));

// ============================================
// AVATAR UPLOAD ENDPOINTS
// ============================================

function handleAvatarUpload(req, folderName = null, options = {}) {
  const preserveTransparency = Boolean(options.preserveTransparency);
  const returnDetails = Boolean(options.returnDetails);
  const resolveValue = (url, accountId = '') => (returnDetails ? { url, imglink_account_id: accountId || '' } : url);

  return new Promise((resolve, reject) => {
    const Busboy = require('busboy');
    const path = require('path');
    const {
      processImage,
      processTransparentIcon,
      isValidImageType,
      convertToJpg,
      convertToTransparentPng,
    } = require('../utils/upload');
    const bb = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: 10 * 1024 * 1024 }
    });

    const filePromises = [];
    let parsingError = null;

    bb.on('file', (fieldname, file, info) => {
      const { filename, mimeType } = info;
      if (!filename) {
        file.resume();
        return;
      }

      const cleanMime = (mimeType || '').toLowerCase().split(';')[0].trim();
      const ext = path.extname(filename).toLowerCase();
      const validExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tiff'];
      if (preserveTransparency) validExts.push('.svg');
      const isImage = isValidImageType(cleanMime) || (preserveTransparency && cleanMime === 'image/svg+xml') || validExts.includes(ext);

      if (!isImage) {
        parsingError = new Error(preserveTransparency
          ? 'Invalid icon type. Only PNG, SVG, JPG, GIF, WebP allowed.'
          : 'Invalid image type. Only JPG, PNG, GIF, WebP allowed.');
        file.resume();
        return;
      }

      const filePromise = new Promise((resolveFile, rejectFile) => {
        const chunks = [];
        file.on('data', chunk => chunks.push(chunk));
        file.on('end', async () => {
          try {
            const buffer = Buffer.concat(chunks);
            if (buffer.length === 0) {
              return rejectFile(new Error('Uploaded file is empty'));
            }

            // Preserve alpha channel as PNG for UI/redirect icons; otherwise convert avatars to JPEG
            const processed = preserveTransparency
              ? await convertToTransparentPng(buffer, filename, { size: 256 })
              : await convertToJpg(buffer, filename, {
                  width: 400,
                  height: 400,
                  fit: 'cover',
                  quality: 85
                });

            const settings = await aiService.getAISettings();
            if (settings.storage_provider === 'cloud') {
              try {
                if (!options.customApiKey) {
                  const readiness = await cloudStorage.getCloudAuthReadiness();
                  if (!readiness.providers.imglink) {
                    const credErr = new Error('ImgLink API Key is required for cloud avatar uploads (anonymous uploads are disabled).');
                    credErr.statusCode = 400;
                    return rejectFile(credErr);
                  }
                }
                const cloudResult = await cloudStorage.uploadImageToImgLink(
                  processed.buffer,
                  processed.filename,
                  processed.mimeType,
                  options.customApiKey || null,
                  folderName,
                  3,
                  {
                    accountId: options.accountId || null,
                    subjectId: options.subjectId || null,
                    itemType: options.itemType || 'avatar',
                    recordAssetAccount: options.recordAssetAccount !== false,
                    preferredAccountId: options.preferredAccountId || null,
                  }
                );
                if (cloudResult && cloudResult.url) {
                  return resolveFile(resolveValue(
                    cloudResult.url,
                    cloudResult.imglink_account_id || options.accountId || ''
                  ));
                }
                throw new Error('ImgLink did not return an image URL');
              } catch (cloudErr) {
                console.error('[Avatar Upload] ImgLink upload failed:', cloudErr.message);
                logSystemError('upload', `Avatar upload failed on ImgLink: ${cloudErr.message}`, { filename, error: cloudErr.message }, req.originalUrl || '/api/admin/avatar');
                const errOut = new Error(`Avatar upload failed on ImgLink: ${cloudErr.message}`);
                if (cloudErr.isRateLimit || cloudErr.statusCode === 429) {
                  errOut.statusCode = 429;
                  errOut.isRateLimit = true;
                } else if (cloudErr.statusCode) {
                  errOut.statusCode = cloudErr.statusCode;
                }
                if (cloudErr.imglink_account_id || options.accountId) {
                  errOut.imglink_account_id = cloudErr.imglink_account_id || options.accountId;
                }
                return rejectFile(errOut);
              }
            } else {
              const result = preserveTransparency
                ? await processTransparentIcon(buffer, filename)
                : await processImage(processed.buffer, 'avatar', processed.filename);
              return resolveFile(resolveValue(result.url, ''));
            }
          } catch (err) {
            rejectFile(err);
          }
        });
        file.on('error', rejectFile);
      });

      filePromises.push(filePromise);
    });

    bb.on('error', err => reject(err));

    let isDone = false;
    async function onFinish() {
      if (isDone) return;
      isDone = true;
      try {
        if (parsingError) return reject(parsingError);
        if (filePromises.length === 0) {
          return reject(new Error('No avatar file provided'));
        }
        const results = await Promise.all(filePromises);
        if (!results[0]) {
          return reject(new Error('No avatar file provided'));
        }
        resolve(results[0]);
      } catch (err) {
        reject(err);
      }
    }

    bb.on('finish', onFinish);
    bb.on('close', onFinish);

    req.pipe(bb);
  });
}

// Upload avatar for an existing subject
router.post('/subjects/:id/avatar', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ?', [id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  const settings = await aiService.getAISettings();
  let ctx = null;
  if (settings.storage_provider === 'cloud') {
    try {
      ctx = await cloudStorage.resolveImgLinkContextForSubject(subject);
    } catch (ctxErr) {
      return res.status(ctxErr.statusCode || 400).json({
        error: ctxErr.message,
        imglink_account_id: ctxErr.imglink_account_id || subject.imglink_account_id || ''
      });
    }
  }

  let uploadRes;
  try {
    uploadRes = await handleAvatarUpload(req, ctx?.folderName || subject.imglink_folder_name || subject.name, {
      accountId: ctx?.accountId || subject.imglink_account_id || null,
      customApiKey: ctx?.apiKey || null,
      subjectId: subject.id,
      itemType: 'avatar',
      recordAssetAccount: true,
      returnDetails: true
    });
  } catch (uploadErr) {
    const status = uploadErr.statusCode || (uploadErr.isRateLimit ? 429 : 400);
    return res.status(status).json({
      error: uploadErr.message || 'Avatar upload failed',
      rate_limited: Boolean(uploadErr.isRateLimit || status === 429),
      imglink_account_id: uploadErr.imglink_account_id || ctx?.accountId || subject.imglink_account_id || ''
    });
  }

  const avatarUrl = uploadRes.url;
  const resolvedAccountId = uploadRes.imglink_account_id || ctx?.accountId || subject.imglink_account_id || '';
  const lockedFolder = subject.imglink_folder_name || ctx?.folderName || subject.name || '';
  const activateFlag = req.query.activate === '1' || req.query.activate === 'true';

  if (subject.avatar_url && subject.avatar_url !== avatarUrl) {
    await cloudStorage.deleteAvatar(subject.avatar_url, {
      accountId: subject.imglink_account_id || null,
      subjectId: subject.id
    }).catch(err => {
      console.warn(`[Avatar Upload] Error deleting previous avatar ${subject.avatar_url}:`, err.message);
    });
  }

  await dbRun(
    `UPDATE subjects
     SET avatar_url = ?,
         imglink_account_id = CASE WHEN COALESCE(imglink_account_id, '') = '' THEN ? ELSE imglink_account_id END,
         imglink_folder_name = CASE WHEN COALESCE(imglink_folder_name, '') = '' THEN ? ELSE imglink_folder_name END,
         is_active = CASE WHEN ? = 1 THEN 1 ELSE is_active END,
         embedding = NULL,
         duplicate_match_percent = NULL,
         duplicate_match_subject_id = NULL,
         uniqueness_score = NULL,
         avatar_face_status = 'pending',
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [avatarUrl, resolvedAccountId, lockedFolder, activateFlag ? 1 : 0, id]
  );
  aiWorker.queueAvatarDuplicationCheck(id);
  res.json({
    success: true,
    avatar_url: avatarUrl,
    imglink_account_id: resolvedAccountId,
    activated: activateFlag || Boolean(subject.is_active)
  });
}));

// Delete avatar for an existing subject
router.delete('/subjects/:id/avatar', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT id, avatar_url, imglink_account_id FROM subjects WHERE id = ?', [id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  if (subject.avatar_url) {
    await cloudStorage.deleteAvatar(subject.avatar_url, {
      accountId: subject.imglink_account_id || null,
      subjectId: subject.id
    }).catch(err => {
      console.warn(`[Avatar Delete] Error deleting avatar ${subject.avatar_url}:`, err.message);
    });
  }
  await dbRun(
    "UPDATE subjects SET avatar_url = NULL, embedding = NULL, duplicate_match_percent = 0, duplicate_match_subject_id = NULL, uniqueness_score = 100.0, avatar_face_status = 'no_avatar', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [id]
  );
  res.json({ success: true, message: 'Avatar deleted successfully' });
}));

// Upload avatar standalone (before subject is saved)
router.post('/upload-avatar', adminAuth, asyncHandler(async (req, res) => {
  const preferredAccountId = req.query.account_id ? String(req.query.account_id).trim() : null;
  const uploadRes = await handleAvatarUpload(req, null, {
    returnDetails: true,
    recordAssetAccount: true,
    preferredAccountId
  });
  res.json({
    success: true,
    avatar_url: uploadRes.url,
    imglink_account_id: uploadRes.imglink_account_id || ''
  });
}));

// Delete standalone avatar (e.g. before subject is saved)
router.post('/delete-avatar', adminAuth, asyncHandler(async (req, res) => {
  const { avatar_url } = req.body;
  if (!avatar_url) {
    return res.status(400).json({ error: 'avatar_url is required' });
  }
  await cloudStorage.deleteAvatar(avatar_url).catch(err => {
    console.warn(`[Standalone Avatar Delete] Error deleting avatar ${avatar_url}:`, err.message);
  });
  res.json({ success: true, message: 'Avatar deleted successfully' });
}));

// ============================================
// MEDIA MANAGEMENT ENDPOINTS
// ============================================

// Upload media to a subject
router.post('/subjects/:id/media', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { processImage, isValidImageType, isValidVideoType, generateFilename, convertToJpg } = require('../utils/upload');
  
  // Verify subject exists (fetch full row including imglink_account_id & locked imglink_folder_name)
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ?', [id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  // Resolve pinned ImgLink account + locked folder BEFORE accepting files
  const cloudReadiness = await cloudStorage.getCloudAuthReadiness();
  let imglinkCtx = null;
  if (cloudReadiness.storage_provider === 'cloud') {
    try {
      imglinkCtx = await cloudStorage.resolveImgLinkContextForSubject(subject);
      if (imglinkCtx && imglinkCtx.accountId && !subject.imglink_account_id) {
        await dbRun(
          `UPDATE subjects
           SET imglink_account_id = ?,
               imglink_folder_name = CASE WHEN COALESCE(imglink_folder_name, '') = '' THEN ? ELSE imglink_folder_name END
           WHERE id = ?`,
          [imglinkCtx.accountId, imglinkCtx.folderName, id]
        );
        subject.imglink_account_id = imglinkCtx.accountId;
        if (!subject.imglink_folder_name) subject.imglink_folder_name = imglinkCtx.folderName;
      }
    } catch (ctxErr) {
      return res.status(ctxErr.statusCode || 400).json({
        error: ctxErr.message,
        imglink_account_id: ctxErr.imglink_account_id || subject.imglink_account_id || ''
      });
    }

    // Allow already-pinned disabled accounts with valid keys to satisfy the ImgLink credential requirement
    const missingCreds = (cloudReadiness.missing_credentials || []).filter(
      cred => !(imglinkCtx?.apiKey && cred.toLowerCase().includes('imglink'))
    );
    if (missingCreds.length > 0) {
      return res.status(400).json({
        error: `Authenticated cloud credentials required (missing: ${missingCreds.join(', ')}). Anonymous uploads are disabled.`,
        missing_credentials: missingCreds
      });
    }
  }

  const skipCatbox = req.query.skip_catbox === '1' || req.query.skip_catbox === 'true';

  // Handle multipart form data
  const Busboy = require('busboy');
  const path = require('path');
  const fs = require('fs');
  
  return new Promise((resolve, reject) => {
    const bb = Busboy({ 
      headers: req.headers,
      limits: { files: 20, fileSize: 100 * 1024 * 1024 } // 100MB max per file
    });
    
    const files = [];
    const filePromises = [];
    const fields = {};
    let fileCount = 0;
    const maxFiles = 20;

    bb.on('file', (fieldname, file, info) => {
      const { filename, mimeType } = info;
      
      if (fileCount >= maxFiles) {
        file.resume(); // Discard excess files
        return;
      }

      const chunks = [];
      file.on('data', chunk => chunks.push(chunk));
      
      const filePromise = new Promise(resolveFile => {
        file.on('end', async () => {
          const buffer = Buffer.concat(chunks);
        
        // Validate file type
        const isImage = isValidImageType(mimeType);
        const isVideo = isValidVideoType(mimeType);
        
        if (!isImage && !isVideo) {
          files.push({ error: `Invalid file type: ${filename}` });
          resolveFile();
          return;
        }

        const type = isImage ? 'image' : 'video';
        
        try {
          let originalUrl = '';
          let backupUrl = '';
          let streamtapeId = '';
          let catboxId = '';
          let streamtapeUrl = '';
          let thumbUrl = '';
          let storageProvider = 'local';
          let externalId = '';
          let imglinkAccountId = '';
          let fileSize = buffer.length;

          const useCloud = cloudReadiness.storage_provider === 'cloud';
          let localPath = '';
          let streamtapeStatus = '';
          let catboxStatus = '';
          let warning = null;

          if (isImage) {
            // Automatically convert any uploaded image to optimized JPEG in memory
            const { buffer: jpgBuffer, filename: jpgFilename, mimeType: jpgMime } = await convertToJpg(buffer, filename, {
              quality: 90
            });

            if (useCloud) {
              try {
                // Cloud image upload: ImgLink.cc pinned to profile's account & locked folder
                const cloudResult = await cloudStorage.uploadImageToImgLink(
                  jpgBuffer,
                  jpgFilename,
                  jpgMime,
                  imglinkCtx?.apiKey || null,
                  imglinkCtx?.folderName || subject.name,
                  3,
                  {
                    accountId: imglinkCtx?.accountId || subject.imglink_account_id || null,
                    subjectId: subject.id,
                    itemType: 'media',
                    recordAssetAccount: false
                  }
                );
                originalUrl = cloudResult.url;
                thumbUrl = cloudResult.thumb_url;
                externalId = cloudResult.id || '';
                storageProvider = 'imglink';
                imglinkAccountId = cloudResult.imglink_account_id || imglinkCtx?.accountId || subject.imglink_account_id || '';
              } catch (cloudErr) {
                const errMsg = `Image upload failed for "${filename}" on ImgLink: ${cloudErr.message}`;
                console.error(`[Media Upload] ${errMsg}`);
                logSystemError('upload', errMsg, { filename, error: cloudErr.message }, `/api/admin/subjects/${id}/media`);
                files.push({
                  error: errMsg,
                  filename,
                  isRateLimit: Boolean(cloudErr.isRateLimit || cloudErr.statusCode === 429),
                  statusCode: cloudErr.statusCode || 400,
                  imglink_account_id: cloudErr.imglink_account_id || imglinkCtx?.accountId || subject.imglink_account_id || ''
                });
                fileCount++;
                resolveFile();
                return;
              }
            } else {
              // Local storage - saves as .jpg
              const original = await processImage(jpgBuffer, 'original', jpgFilename);
              const thumb = await processImage(jpgBuffer, 'thumb', jpgFilename);
              originalUrl = original.url;
              thumbUrl = thumb.url;
              storageProvider = 'local';
            }
          } else {
            // For video: Dual upload to Streamtape (primary) + Catbox (secondary dump) with ImgLink first frame poster
            if (useCloud) {
              const dualRes = await cloudStorage.uploadVideoDual(
                buffer,
                filename,
                mimeType || 'video/mp4',
                imglinkCtx?.folderName || subject.name,
                {
                  skipCatbox,
                  imglinkAccountId: imglinkCtx?.accountId || subject.imglink_account_id || null,
                  imglinkFolderName: imglinkCtx?.folderName || subject.name,
                  subjectId: subject.id
                }
              );
              originalUrl = dualRes.original_url;
              backupUrl = dualRes.catbox_status === 'ready' ? dualRes.backup_url : '';
              streamtapeId = dualRes.streamtape_id;
              catboxId = dualRes.catbox_status === 'ready' ? dualRes.catbox_id : '';
              streamtapeUrl = dualRes.streamtape_url;
              thumbUrl = dualRes.thumb_url;
              storageProvider = dualRes.storage_provider;
              externalId = streamtapeId || catboxId || '';
              imglinkAccountId = dualRes.thumb_url ? (dualRes.imglink_account_id || imglinkCtx?.accountId || subject.imglink_account_id || '') : '';
              fileSize = dualRes.file_size || buffer.length;
              streamtapeStatus = dualRes.streamtape_status;
              catboxStatus = dualRes.catbox_status;

              // Never create any local copy (video or thumbnail) when cloud storage is enabled
              if (streamtapeStatus === 'failed' && catboxStatus === 'failed') {
                const errMsg = `Video upload failed for "${filename}" on both Streamtape & Catbox.moe after 3 retries.`;
                console.error(`[Media Upload] ${errMsg}`);
                logSystemError('upload', errMsg, { filename, streamtapeError: dualRes.streamtape_error, catboxError: dualRes.catbox_error }, `/api/admin/subjects/${id}/media`);
                files.push({ error: errMsg, filename });
                fileCount++;
                resolveFile();
                return;
              }

              if (streamtapeStatus === 'ready' && catboxStatus === 'failed') {
                // Keep Streamtape upload; user can upload local file to Catbox via Retry Catbox dialog
                warning = skipCatbox
                  ? `Video uploaded to Streamtape; Catbox.moe skipped (on 30-minute hold). Open Media Preview to upload to Catbox from your computer when ready.`
                  : `Video uploaded to Streamtape, but Catbox.moe failed (${dualRes.catbox_error || 'Upload error'}). Broken Catbox link discarded — open Media Preview and click Upload to Catbox from PC to retry.`;
                logSystemError('upload', warning, { filename, streamtapeId, catboxError: dualRes.catbox_error }, `/api/admin/subjects/${id}/media`);
              }

              if (streamtapeStatus === 'failed' && catboxStatus === 'ready') {
                warning = `Video uploaded to Catbox.moe, but Streamtape failed after 3 retries (${dualRes.streamtape_error || 'Upload error'}). You can retry Streamtape from Media Preview (replicates directly from Catbox.moe).`;
                logSystemError('upload', warning, { filename, streamtapeError: dualRes.streamtape_error, catboxUrl: backupUrl }, `/api/admin/subjects/${id}/media`);
              }
            } else {
              // Local fallback for video
              const ext = path.extname(filename).toLowerCase();
              const newFilename = generateFilename(filename, 'video-');
              const videoPath = path.join(config.UPLOADS_DIR, 'videos', newFilename);
              
              const videosDir = path.join(config.UPLOADS_DIR, 'videos');
              if (!fs.existsSync(videosDir)) {
                fs.mkdirSync(videosDir, { recursive: true });
              }
              
              await fs.promises.writeFile(videoPath, buffer);
              originalUrl = `/uploads/videos/${newFilename}`;
              localPath = originalUrl;
              storageProvider = 'local';
              streamtapeStatus = 'none';
              catboxStatus = 'none';
              
              // Generate video thumbnail/poster
              const { generateVideoPoster } = require('../utils/thumbs');
              const posterFilename = newFilename.replace(ext, '.jpg');
              const posterPath = path.join(config.UPLOADS_DIR, 'thumbs', posterFilename);
              
              const posterGenerated = await generateVideoPoster(videoPath, posterPath);
              thumbUrl = posterGenerated ? `/uploads/thumbs/${posterFilename}` : '';
            }
          }
          
          // Get current max sort_order for this subject
          const maxOrder = await dbGet(
            'SELECT MAX(sort_order) as max_order FROM media WHERE subject_id = ?',
            [id]
          );
          const sortOrder = (maxOrder?.max_order || 0) + 1 + fileCount;
          
          // Insert into database with local_path, provider status, and pinned ImgLink account tracking
          const result = await dbRun(
            `INSERT INTO media (subject_id, type, original_url, backup_url, streamtape_id, catbox_id, streamtape_url, thumb_url, caption, sort_order, storage_provider, external_id, imglink_account_id, file_size, local_path, streamtape_status, catbox_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
            [id, type, originalUrl, backupUrl, streamtapeId, catboxId, streamtapeUrl, thumbUrl, '', sortOrder, storageProvider, externalId, imglinkAccountId, fileSize, localPath || '', streamtapeStatus || '', catboxStatus || '']
          );
          
          const media = await dbGet('SELECT * FROM media WHERE id = ?', [result.lastID]);
          files.push({ success: true, media, warning });
          
        } catch (err) {
          console.error('Media processing error:', err);
          logSystemError('upload', `Media processing error for "${filename}": ${err.message}`, { filename, error: err.message, stack: err.stack }, `/api/admin/subjects/${id}/media`);
          files.push({ error: `Failed to process "${filename}": ${err.message}` });
        }
        
        fileCount++;
        resolveFile();
      });
    });
    filePromises.push(filePromise);
  });

    bb.on('field', (fieldname, value) => {
      fields[fieldname] = value;
    });

    bb.on('finish', async () => {
      try {
        // Wait for all files to be processed
        await Promise.all(filePromises);
        
        const successes = files.filter(f => f.success);
        const errors = files.filter(f => f.error);

        // Queue automated sequential 2-stage check: Stage 1 (Subject Uniqueness) then Stage 2 (Media Consistency)
        const mediaIds = successes.map(f => f.media?.id).filter(Boolean);
        if (mediaIds.length > 0) {
          aiWorker.queueTwoStageUploadCheck(id, mediaIds);
        }

        if (successes.length === 0 && errors.length > 0) {
          const isRateLimited = errors.some(e => e.isRateLimit || e.statusCode === 429);
          const errAccountId = errors.find(e => e.imglink_account_id)?.imglink_account_id || imglinkCtx?.accountId || subject.imglink_account_id || '';
          return res.status(isRateLimited ? 429 : 400).json({
            error: errors[0].error,
            rate_limited: isRateLimited,
            imglink_account_id: errAccountId,
            errors,
            uploaded: [],
            total: 0
          });
        }
        
        res.json({
          uploaded: successes.map(f => ({ ...f.media, warning: f.warning })),
          warnings: successes.filter(f => f.warning).map(f => f.warning),
          errors,
          imglink_account_id: imglinkCtx?.accountId || subject.imglink_account_id || '',
          total: successes.length,
        });
      } catch (err) {
        reject(err);
      }
    });

    bb.on('error', reject);
    req.pipe(bb);
  });
}));

// Get media for a subject
router.get('/subjects/:id/media', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { page = 1, limit = 50 } = req.query;
  const parsedLimit = Math.max(1, parseInt(limit, 10) || 50);
  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const offset = (parsedPage - 1) * parsedLimit;

  const [subject, media, countRow] = await Promise.all([
    dbGet('SELECT id, name FROM subjects WHERE id = ?', [id]),
    dbAll(
      `SELECT ${getMediaSafeColumns('')} FROM media WHERE subject_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [id, parsedLimit, offset]
    ),
    dbGet('SELECT COUNT(*) as total FROM media WHERE subject_id = ?', [id])
  ]);

  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  const total = Number(countRow?.total || 0);

  res.json({
    media,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      pages: Math.ceil(total / parsedLimit) || 1,
    },
  });
}));

// POST /api/admin/media/bulk-delete - Bulk delete media
router.post('/media/bulk-delete', adminAuth, asyncHandler(async (req, res) => {
  const { ids } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  // Get media files to delete from disk
  const placeholders = ids.map(() => '?').join(',');
  const mediaItems = await dbAll(`SELECT * FROM media WHERE id IN (${placeholders})`, ids);

  // Delete files from remote cloud storages (ImgLink/Catbox) and local disk
  for (const item of mediaItems) {
    try {
      await cloudStorage.deleteMediaItem(item);
    } catch (e) {
      console.error('Error deleting file:', e);
    }
  }

  // Clean up facial alert records and delete media from database
  await dbRun(`DELETE FROM face_matches WHERE media_id IN (${placeholders})`, ids).catch(() => {});
  const result = await dbRun(`DELETE FROM media WHERE id IN (${placeholders})`, ids);

  res.json({ message: 'Media deleted successfully', affected: result.changes });
}));

// PATCH /api/admin/media/bulk-move - Bulk move media to subject
router.patch('/media/bulk-move', adminAuth, asyncHandler(async (req, res) => {
  const { ids, subject_id } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  if (!subject_id) {
    return res.status(400).json({ error: 'subject_id is required' });
  }

  // Verify subject exists
  const subject = await dbGet('SELECT id FROM subjects WHERE id = ?', [subject_id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  const placeholders = ids.map(() => '?').join(',');
  const result = await dbRun(
    `UPDATE media SET subject_id = ? WHERE id IN (${placeholders})`,
    [subject_id, ...ids]
  );

  res.json({ message: 'Media moved successfully', affected: result.changes });
}));

// Update media caption
router.patch('/media/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const caption = sanitizeText(req.body.caption, 1000);

  const media = await dbGet('SELECT id FROM media WHERE id = ?', [id]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  await dbRun('UPDATE media SET caption = ? WHERE id = ?', [caption || '', id]);
  
  const updated = await dbGet('SELECT * FROM media WHERE id = ?', [id]);
  res.json({ media: updated });
}));

// Delete media
router.delete('/media/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;

  const media = await dbGet('SELECT * FROM media WHERE id = ?', [id]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  // Delete from remote cloud storages (ImgLink/Catbox) and local disk
  const delResult = await cloudStorage.deleteMediaItem(media).catch(err => {
    return { success: false, cloud_deleted: false, warning: err.message };
  });

  // Clean up facial alert records and delete from database
  await dbRun('DELETE FROM face_matches WHERE media_id = ?', [id]).catch(() => {});
  await dbRun('DELETE FROM media WHERE id = ?', [id]);

  let message = 'Media deleted successfully';
  if (delResult && !delResult.cloud_deleted && delResult.warning) {
    message = `Media deleted from platform. Note: ${delResult.warning}`;
  }

  res.json({ message, cloud_deleted: delResult ? delResult.cloud_deleted : true });
}));

/**
 * Parse multipart/form-data video retry upload directly into memory (never writes to disk).
 */
function parseMultipartVideoRetry(req) {
  return new Promise((resolve, reject) => {
    const Busboy = require('busboy');
    const { isValidVideoType } = require('../utils/upload');
    const bb = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: 100 * 1024 * 1024 }
    });

    let provider = 'catbox';
    let fileBuffer = null;
    let filename = 'video.mp4';
    let mimeType = 'video/mp4';
    let invalidError = null;
    const filePromises = [];

    bb.on('field', (name, val) => {
      if (name === 'provider' && val) {
        provider = String(val).trim().toLowerCase();
      }
    });

    bb.on('file', (fieldname, file, info) => {
      filename = info.filename || 'video.mp4';
      mimeType = info.mimeType || 'video/mp4';
      const path = require('path');
      const ext = path.extname(filename).toLowerCase();
      const videoExts = ['.mp4', '.mov', '.webm', '.m4v', '.mkv', '.avi'];
      if (!isValidVideoType(mimeType) && !videoExts.includes(ext)) {
        invalidError = new Error('Invalid video file type');
        file.resume();
        return;
      }
      const chunks = [];
      file.on('data', c => chunks.push(c));
      filePromises.push(new Promise(resFile => {
        file.on('end', () => {
          fileBuffer = Buffer.concat(chunks);
          resFile();
        });
      }));
    });

    bb.on('error', reject);
    let done = false;
    async function onDone() {
      if (done) return;
      done = true;
      await Promise.all(filePromises);
      if (invalidError) return reject(invalidError);
      resolve({ provider, fileBuffer, filename, mimeType });
    }
    bb.on('finish', onDone);
    bb.on('close', onDone);
    req.pipe(bb);
  });
}

// Retry upload for a failed cloud video provider:
// - Streamtape retry: replicates directly from Catbox.moe URL
// - Catbox retry: accepts direct local-computer file upload (multipart/form-data) in memory without saving to server disk
router.post('/media/:id/retry-upload', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const isMultipart = Boolean(req.headers['content-type'] && req.headers['content-type'].includes('multipart/form-data'));

  let provider = (req.body && req.body.provider) || 'streamtape';
  let uploadedBuffer = null;
  let uploadedFilename = null;
  let uploadedMime = 'video/mp4';

  if (isMultipart) {
    const parsed = await parseMultipartVideoRetry(req);
    provider = parsed.provider || 'catbox';
    uploadedBuffer = parsed.fileBuffer;
    uploadedFilename = parsed.filename;
    uploadedMime = parsed.mimeType;
  }

  const media = await dbGet('SELECT * FROM media WHERE id = ?', [id]);
  if (!media) {
    return res.status(404).json({ success: false, error: 'Media item not found' });
  }

  if (media.type !== 'video') {
    return res.status(400).json({ success: false, error: 'Retry upload is only supported for video media' });
  }

  const settings = await aiService.getAISettings();
  const useCloud = settings.storage_provider === 'cloud';
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ?', [media.subject_id]);
  const subjectName = subject?.imglink_folder_name || subject?.name || '';

  const catboxDirect = media.backup_url || (media.original_url && media.original_url.includes('catbox') ? media.original_url : '');
  let filename = uploadedFilename || (catboxDirect ? catboxDirect.split('/').pop() : null) || 'video.mp4';

  // In local storage mode only, allow reading existing local disk copy if present and no multipart file was sent
  let localBuffer = null;
  if (!useCloud && !uploadedBuffer) {
    const fs = require('fs');
    const path = require('path');
    const config = require('../config');
    const candidatePaths = [
      media.local_path,
      media.original_url && media.original_url.startsWith('/uploads/') ? media.original_url : null
    ].filter(Boolean);

    for (const cand of candidatePaths) {
      const cleanCand = cand.replace(/^\//, '');
      const absPath = path.isAbsolute(cand) ? cand : path.join(config.UPLOADS_DIR, '..', cleanCand);
      if (fs.existsSync(absPath)) {
        try {
          localBuffer = await fs.promises.readFile(absPath);
          filename = path.basename(absPath);
          break;
        } catch (err) {
          console.warn('[retry-upload] Error reading local path:', absPath, err.message);
        }
      }
    }
  }

  // Validate source availability without saving anything to server disk
  if (provider === 'catbox' && !uploadedBuffer && !localBuffer) {
    return res.status(400).json({
      success: false,
      requiresFileUpload: true,
      error: 'Streamtape does not provide a direct download link. Please select the video file from your computer to upload to Catbox.moe.'
    });
  }

  if (provider === 'streamtape' && !catboxDirect && !uploadedBuffer && !localBuffer) {
    return res.status(400).json({
      success: false,
      error: 'No Catbox.moe file URL found to replicate to Streamtape. Please upload the video again.'
    });
  }

  const results = {};
  let newStreamtapeId = media.streamtape_id || '';
  let newStreamtapeUrl = media.streamtape_url || '';
  let newCatboxId = media.catbox_id || '';
  let newBackupUrl = media.backup_url || '';
  let newThumbUrl = media.thumb_url || '';
  let newImglinkAccountId = media.imglink_account_id || '';
  let stStatus = media.streamtape_status || (media.streamtape_id ? 'ready' : 'failed');
  let cbStatus = media.catbox_status || (media.catbox_id ? 'ready' : 'failed');

  // Retry Streamtape: replicate directly from Catbox.moe URL when available (no local copy)
  if (provider === 'streamtape' || provider === 'all') {
    try {
      let stRes = null;
      if (catboxDirect) {
        stRes = await cloudStorage.replicateCatboxToStreamtape(catboxDirect, filename);
      } else if (uploadedBuffer || localBuffer) {
        stRes = await cloudStorage.uploadVideoToStreamtape(uploadedBuffer || localBuffer, filename, uploadedMime, null, null, 3);
      }

      if (stRes && stRes.id) {
        newStreamtapeId = stRes.id;
        newStreamtapeUrl = stRes.embed_url;
        stStatus = 'ready';
        results.streamtape = { success: true, url: stRes.embed_url, method: stRes.method || 'direct' };
      }
    } catch (stErr) {
      stStatus = 'failed';
      results.streamtape = { success: false, error: stErr.message };
      logSystemError('upload', `Streamtape retry failed for media #${id}: ${stErr.message}`, { mediaId: id, catboxDirect }, `/api/admin/media/${id}/retry-upload`);
    }
  }

  // Retry Catbox using uploaded multipart file from user's computer (or legacy localBuffer in non-cloud mode)
  const catboxSourceBuffer = uploadedBuffer || localBuffer;
  if ((provider === 'catbox' || provider === 'all') && catboxSourceBuffer) {
    try {
      const cbRes = await cloudStorage.uploadVideoToCatbox(catboxSourceBuffer, filename, null, 3, uploadedMime);
      if (cbRes && cbRes.url) {
        newCatboxId = cbRes.filename;
        newBackupUrl = cbRes.url;
        cbStatus = 'ready';
        results.catbox = { success: true, url: cbRes.url };
      }
    } catch (cbErr) {
      newCatboxId = '';
      newBackupUrl = '';
      cbStatus = 'failed';
      results.catbox = { success: false, error: cbErr.message };
      logSystemError('upload', `Catbox retry failed for media #${id}: ${cbErr.message}`, { mediaId: id, filename }, `/api/admin/media/${id}/retry-upload`);
    }
  }

  // Ensure cloud poster exists if missing (only via in-memory buffer or Catbox URL; never saved locally)
  const thumbSource = uploadedBuffer || localBuffer;
  if (!newThumbUrl && (thumbSource || catboxDirect)) {
    try {
      let thumbBuf = thumbSource;
      if (!thumbBuf && catboxDirect) {
        const resp = await fetch(catboxDirect);
        if (resp.ok) thumbBuf = Buffer.from(await resp.arrayBuffer());
      }
      if (thumbBuf && thumbBuf.length > 0) {
        const ctx = (useCloud && subject)
          ? await cloudStorage.resolveImgLinkContextForSubject(subject).catch(() => null)
          : null;
        newThumbUrl = await cloudStorage.extractAndUploadVideoPoster(thumbBuf, filename, ctx?.folderName || subjectName, {
          imglinkAccountId: ctx?.accountId || subject?.imglink_account_id || null,
          imglinkFolderName: ctx?.folderName || subjectName,
          subjectId: subject?.id || null,
          customApiKey: ctx?.apiKey || null
        });
        if (newThumbUrl && ctx?.accountId) {
          newImglinkAccountId = ctx.accountId;
        }
      }
    } catch (_) {}
  }

  // Resolve original_url (never leave a failed/discarded Catbox URL in original_url)
  let originalUrl = media.original_url;
  if (stStatus === 'ready' && newStreamtapeUrl) {
    originalUrl = newStreamtapeUrl;
  } else if (cbStatus === 'ready' && newBackupUrl) {
    originalUrl = newBackupUrl;
  } else if (originalUrl && originalUrl.includes('catbox') && cbStatus !== 'ready') {
    originalUrl = '';
  }

  // Resolve storage_provider
  let storageProvider = 'failed';
  if (stStatus === 'ready' && cbStatus === 'ready') {
    storageProvider = 'streamtape+catbox';
  } else if (stStatus === 'ready') {
    storageProvider = 'streamtape';
  } else if (cbStatus === 'ready') {
    storageProvider = 'catbox';
  }

  await dbRun(
    `UPDATE media 
     SET original_url = ?, backup_url = ?, streamtape_id = ?, catbox_id = ?, 
         streamtape_url = ?, thumb_url = ?, storage_provider = ?, 
         imglink_account_id = ?, streamtape_status = ?, catbox_status = ?
     WHERE id = ?`,
    [originalUrl, newBackupUrl, newStreamtapeId, newCatboxId, newStreamtapeUrl, newThumbUrl, storageProvider, newImglinkAccountId, stStatus, cbStatus, id]
  );

  const updatedMedia = await dbGet('SELECT * FROM media WHERE id = ?', [id]);

  const anySuccess = (provider === 'streamtape' && results.streamtape?.success) ||
                     (provider === 'catbox' && results.catbox?.success) ||
                     (provider === 'all' && (results.streamtape?.success || results.catbox?.success));

  if (anySuccess) {
    const successNames = [];
    if (results.streamtape?.success) successNames.push('Streamtape');
    if (results.catbox?.success) successNames.push('Catbox.moe');

    res.json({
      success: true,
      message: `Upload succeeded for ${successNames.join(' & ')}!`,
      media: updatedMedia,
      results
    });
  } else {
    const errorMsg = results.streamtape?.error || results.catbox?.error || 'Retry upload failed after 3 attempts';
    res.status(502).json({
      success: false,
      error: `Retry failed after 3 attempts: ${errorMsg}`,
      media: updatedMedia,
      results
    });
  }
}));

// Reorder media (bulk update sort_order)
router.post('/media/reorder', adminAuth, asyncHandler(async (req, res) => {
  const { items } = req.body;

  if (!Array.isArray(items)) {
    return res.status(400).json({ error: 'items must be an array' });
  }

  // Validate all IDs exist
  for (const item of items) {
    if (!item.id || typeof item.sort_order !== 'number') {
      return res.status(400).json({ error: 'Each item must have id and sort_order' });
    }
  }

  // Update sort orders in a transaction-like manner
  for (const item of items) {
    await dbRun('UPDATE media SET sort_order = ? WHERE id = ?', [item.sort_order, item.id]);
  }
  res.json({ message: 'Media reordered successfully' });
}));

// GET /api/admin/media - Global media library
router.get('/media', adminAuth, asyncHandler(async (req, res) => {
  const { 
    page = 1, 
    limit = 50, 
    subject_id,
    subject,
    type, 
    date_from,
    dateFrom,
    date_to,
    dateTo,
    size_min, 
    size_max,
    search,
    sort = 'created_at', 
    order = 'desc' 
  } = req.query;

  const targetSubjectId = subject_id || subject;
  const targetDateFrom = date_from || dateFrom;
  const targetDateTo = date_to || dateTo;
  const parsedLimit = Math.max(1, parseInt(limit, 10) || 50);
  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const offset = (parsedPage - 1) * parsedLimit;

  // Base query with subject info (explicit columns without embedding vector)
  let query = `
    SELECT ${getMediaSafeColumns('m')}, s.name as subject_name, s.slug as subject_slug 
    FROM media m 
    LEFT JOIN subjects s ON m.subject_id = s.id
  `;
  let countQuery = targetSubjectId || (search && search.trim())
    ? 'SELECT COUNT(*) as total FROM media m LEFT JOIN subjects s ON m.subject_id = s.id'
    : 'SELECT COUNT(*) as total FROM media m';
  const params = [];
  const countParams = [];
  const conditions = [];

  // Subject filter
  if (targetSubjectId) {
    conditions.push('m.subject_id = ?');
    params.push(targetSubjectId);
    countParams.push(targetSubjectId);
  }

  // Type filter (image/video)
  if (type === 'image' || type === 'video') {
    conditions.push('m.type = ?');
    params.push(type);
    countParams.push(type);
  }

  // Date range filters
  if (targetDateFrom) {
    conditions.push('m.created_at >= ?');
    const fromStr = targetDateFrom.includes(' ') ? targetDateFrom : `${targetDateFrom} 00:00:00`;
    params.push(fromStr);
    countParams.push(fromStr);
  }
  if (targetDateTo) {
    conditions.push('m.created_at <= ?');
    const toStr = targetDateTo.includes(' ') ? targetDateTo : `${targetDateTo} 23:59:59`;
    params.push(toStr);
    countParams.push(toStr);
  }

  // File size filters (in bytes)
  if (size_min) {
    conditions.push('m.file_size >= ?');
    params.push(parseInt(size_min, 10));
    countParams.push(parseInt(size_min, 10));
  }
  if (size_max) {
    conditions.push('m.file_size <= ?');
    params.push(parseInt(size_max, 10));
    countParams.push(parseInt(size_max, 10));
  }

  // Filename or subject search
  if (search && search.trim()) {
    conditions.push('(m.original_url LIKE ? OR m.caption LIKE ? OR s.name LIKE ?)');
    const searchPattern = `%${search.trim()}%`;
    params.push(searchPattern, searchPattern, searchPattern);
    countParams.push(searchPattern, searchPattern, searchPattern);
  }

  // Apply conditions
  if (conditions.length > 0) {
    const whereClause = ' WHERE ' + conditions.join(' AND ');
    query += whereClause;
    countQuery += whereClause;
  }

  // Sorting
  let sortField = 'm.created_at';
  if (sort === 'subject_name') {
    sortField = 's.name';
  } else if (sort === 'original_url') {
    sortField = 'm.original_url';
  } else if (sort === 'type') {
    sortField = 'm.type';
  } else if (sort === 'file_size') {
    sortField = 'm.file_size';
  } else if (sort === 'sort_order') {
    sortField = 'm.sort_order';
  } else if (sort === 'created_at' || sort === 'updated_at') {
    sortField = `m.${sort}`;
  }

  const sortOrder = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  query += ` ORDER BY ${sortField} ${sortOrder}`;

  // Pagination
  query += ' LIMIT ? OFFSET ?';
  params.push(parsedLimit, offset);

  const [media, countRow] = await Promise.all([
    dbAll(query, params),
    dbGet(countQuery, countParams.length > 0 ? countParams : [])
  ]);

  const total = Number(countRow?.total || 0);
  const totalPages = Math.ceil(total / parsedLimit) || 1;

  res.json({
    media,
    total,
    pages: totalPages,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      pages: totalPages,
    },
  });
}));

// ─── Bulk Actions ─────────────────────────────────────────

// POST /api/admin/subjects/bulk-delete - Bulk delete subjects
router.post('/subjects/bulk-delete', adminAuth, asyncHandler(async (req, res) => {
  const { ids } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  // Get subjects to delete their media files
  const placeholders = ids.map(() => '?').join(',');
  const subjects = await dbAll(`SELECT * FROM subjects WHERE id IN (${placeholders})`, ids);

  // Delete associated media files and avatars from remote cloud storage & disk
  for (const subject of subjects) {
    const media = await dbAll('SELECT * FROM media WHERE subject_id = ?', [subject.id]);
    for (const item of media) {
      await cloudStorage.deleteMediaItem(item);
    }
    if (subject.avatar_url) {
      await cloudStorage.deleteAvatar(subject.avatar_url, {
        accountId: subject.imglink_account_id || null,
        subjectId: subject.id
      });
    }
  }

  // Delete facial alert references, media records, and subjects
  await dbRun(`DELETE FROM face_matches WHERE subject_id IN (${placeholders}) OR matched_subject_id IN (${placeholders})`, [...ids, ...ids]).catch(() => {});
  await dbRun(`DELETE FROM media WHERE subject_id IN (${placeholders})`, ids);

  // Delete subjects
  const result = await dbRun(`DELETE FROM subjects WHERE id IN (${placeholders})`, ids);

  res.json({ message: 'Subjects deleted successfully', affected: result.changes });
}));

// POST /api/admin/users/bulk-delete - Bulk delete users
router.post('/users/bulk-delete', adminAuth, asyncHandler(async (req, res) => {
  const { ids } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  // Prevent deleting yourself if your admin username exists among the targeted users in users table
  const adminUsername = (req.admin?.username || '').toLowerCase();
  if (adminUsername) {
    const placeholders = ids.map(() => '?').join(',');
    const matchingAdminUser = await dbGet(
      `SELECT id FROM users WHERE LOWER(username) = ? AND id IN (${placeholders})`,
      [adminUsername, ...ids]
    );
    if (matchingAdminUser) {
      return res.status(400).json({ error: 'Cannot delete your own admin account' });
    }
  }

  // Clean up avatars, user-created subjects & media, and user messages for deleted users
  for (const uid of ids) {
    const u = await dbGet('SELECT avatar_url FROM users WHERE id = ?', [uid]);
    if (u && u.avatar_url) {
      await cloudStorage.deleteAvatar(u.avatar_url).catch(() => {});
    }
    const userSubjects = await dbAll('SELECT id, avatar_url, imglink_account_id FROM subjects WHERE user_id = ?', [uid]);
    for (const s of userSubjects) {
      const mediaList = await dbAll('SELECT * FROM media WHERE subject_id = ?', [s.id]);
      for (const m of mediaList) {
        await cloudStorage.deleteMediaItem(m).catch(() => {});
      }
      if (s.avatar_url) {
        await cloudStorage.deleteAvatar(s.avatar_url, {
          accountId: s.imglink_account_id || null,
          subjectId: s.id
        }).catch(() => {});
      }
      await dbRun('DELETE FROM face_matches WHERE subject_id = ? OR matched_subject_id = ?', [s.id, s.id]).catch(() => {});
      await dbRun('DELETE FROM media WHERE subject_id = ?', [s.id]);
      await dbRun('DELETE FROM subjects WHERE id = ?', [s.id]);
    }
    await dbRun('DELETE FROM user_messages WHERE user_id = ?', [uid]);
  }

  const placeholders = ids.map(() => '?').join(',');
  const result = await dbRun(`DELETE FROM users WHERE id IN (${placeholders})`, ids);

  res.json({ message: 'Users deleted successfully', affected: result.changes });
}));

// PATCH /api/admin/subjects/bulk-update - Bulk update subjects
router.patch('/subjects/bulk-update', adminAuth, asyncHandler(async (req, res) => {
  const { ids, updates } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  if (!updates || typeof updates !== 'object') {
    return res.status(400).json({ error: 'updates must be an object' });
  }

  // Build update fields
  const allowedFields = ['is_active', 'is_featured'];
  const setFields = [];
  const values = [];

  for (const [key, value] of Object.entries(updates)) {
    if (allowedFields.includes(key)) {
      setFields.push(`${key} = ?`);
      values.push(value ? 1 : 0);
    }
  }

  if (setFields.length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' });
  }

  const placeholders = ids.map(() => '?').join(',');
  values.push(...ids);

  const result = await dbRun(
    `UPDATE subjects SET ${setFields.join(', ')} WHERE id IN (${placeholders})`,
    values
  );

  res.json({ message: 'Subjects updated successfully', affected: result.changes });
}));

// PATCH /api/admin/users/bulk-update - Bulk update users
router.patch('/users/bulk-update', adminAuth, asyncHandler(async (req, res) => {
  const { ids, updates } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  if (!updates || typeof updates !== 'object') {
    return res.status(400).json({ error: 'updates must be an object' });
  }

  // Build update fields
  const allowedFields = ['is_active', 'is_admin'];
  const setFields = [];
  const values = [];

  for (const [key, value] of Object.entries(updates)) {
    if (allowedFields.includes(key)) {
      setFields.push(`${key} = ?`);
      values.push(value ? 1 : 0);
    }
  }

  if (setFields.length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' });
  }

  const placeholders = ids.map(() => '?').join(',');
  values.push(...ids);

  const result = await dbRun(
    `UPDATE users SET ${setFields.join(', ')} WHERE id IN (${placeholders})`,
    values
  );

  res.json({ message: 'Users updated successfully', affected: result.changes });
}));

// ─── User Detail Endpoints ─────────────────────────────────

// GET /api/admin/users/:id/detail - Get detailed user info
router.get('/users/:id/detail', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;

  const user = await dbGet(`
    SELECT 
      u.*,
      (SELECT COUNT(*) FROM media WHERE user_id = u.id) as media_count,
      (SELECT COUNT(*) FROM subjects WHERE user_id = u.id) as subjects_count
    FROM users u
    WHERE u.id = ?
  `, [userId]);

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json(user);
}));

function parseActivityTimestampMs(value) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime() || 0;
  const raw = String(value).trim();
  if (!raw) return 0;
  // SQLite CURRENT_TIMESTAMP / datetime('now') omits timezone; treat it as UTC
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

function summarizeUserAgent(ua) {
  const raw = String(ua || '').trim();
  if (!raw) return '';
  let browser = 'Browser';
  if (/Edg\//i.test(raw)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(raw)) browser = 'Opera';
  else if (/Chrome\//i.test(raw) && !/Chromium/i.test(raw)) browser = 'Chrome';
  else if (/Firefox\//i.test(raw)) browser = 'Firefox';
  else if (/Safari\//i.test(raw) && !/Chrome\//i.test(raw)) browser = 'Safari';
  else if (/curl/i.test(raw)) browser = 'curl';

  let os = '';
  if (/iPhone|iPad|iPod/i.test(raw)) os = 'iOS';
  else if (/Android/i.test(raw)) os = 'Android';
  else if (/Windows/i.test(raw)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(raw)) os = 'macOS';
  else if (/Linux/i.test(raw)) os = 'Linux';

  return os ? `${browser} on ${os}` : browser;
}

function formatActivitySnippet(text, maxLen = 80) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

// GET /api/admin/users/:id/activity - Get comprehensive user activity log using existing tables only
router.get('/users/:id/activity', adminAuth, asyncHandler(async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!userId || Number.isNaN(userId)) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 50));
  const offset = Math.max(0, Math.min(5000, parseInt(req.query.offset, 10) || 0));
  const allowedFilters = new Set(['all', 'auth', 'subjects', 'media', 'engagement', 'alerts']);
  const rawFilter = String(req.query.filter || 'all').trim().toLowerCase();
  const filter = allowedFilters.has(rawFilter) ? rawFilter : 'all';
  const fetchWindow = Math.min(offset + limit, 500);

  const safeCount = async (sql, params) => {
    try {
      const row = await dbGet(sql, params);
      return Number(row?.cnt || 0);
    } catch (_) {
      return 0;
    }
  };
  const safeAll = async (sql, params) => {
    try {
      return await dbAll(sql, params);
    } catch (_) {
      return [];
    }
  };

  const userRow = await dbGet(
    'SELECT id, username, created_at, updated_at FROM users WHERE id = ?',
    [userId]
  );
  if (!userRow) {
    return res.status(404).json({ error: 'User not found' });
  }
  const userCreatedMs = parseActivityTimestampMs(userRow.created_at);

  const needAuth = filter === 'all' || filter === 'auth';
  const needSubjects = filter === 'all' || filter === 'subjects';
  const needMedia = filter === 'all' || filter === 'media';
  const needEngagement = filter === 'all' || filter === 'engagement';
  const needAlerts = filter === 'all' || filter === 'alerts';

  const [
    firstSessionRow,
    sessionCount,
    resetReqCount,
    resetUsedCount,
    subjectCount,
    mediaCount,
    commentCount,
    likeCount,
    subjectFollowCount,
    userFollowCount,
    shareCount,
    alertCount,
    sessions,
    resets,
    subjects,
    mediaRows,
    comments,
    likes,
    subjectFollows,
    userFollows,
    shares,
    faceAlerts,
  ] = await Promise.all([
    needAuth
      ? dbGet('SELECT MIN(id) as first_id FROM user_sessions WHERE user_id = ?', [userId]).catch(() => null)
      : null,
    safeCount('SELECT COUNT(*) as cnt FROM user_sessions WHERE user_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM password_reset_tokens WHERE user_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM password_reset_tokens WHERE user_id = ? AND used_at IS NOT NULL', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM subjects WHERE user_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM media WHERE user_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM comments WHERE user_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM likes WHERE user_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM subject_follows WHERE user_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM follows WHERE follower_id = ?', [userId]),
    safeCount('SELECT COUNT(*) as cnt FROM media_shares WHERE user_id = ?', [userId]),
    safeCount(
      `SELECT COUNT(*) as cnt
       FROM face_matches fm
       LEFT JOIN subjects s ON s.id = fm.subject_id
       LEFT JOIN media m ON m.id = fm.media_id
       WHERE s.user_id = ? OR m.user_id = ?`,
      [userId, userId]
    ),
    needAuth
      ? safeAll(
          `SELECT id, ip_address, user_agent, created_at
           FROM user_sessions
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needAuth
      ? safeAll(
          `SELECT id, requested_ip, used_at, created_at
           FROM password_reset_tokens
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needSubjects
      ? safeAll(
          `SELECT id, name, slug, is_active, avatar_face_status, duplicate_match_percent, created_at
           FROM subjects
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needMedia
      ? safeAll(
          `SELECT m.id, m.type, m.status, m.face_match_status, m.face_match_percent, m.created_at,
                  s.name as subject_name, s.slug as subject_slug
           FROM media m
           LEFT JOIN subjects s ON m.subject_id = s.id
           WHERE m.user_id = ?
           ORDER BY m.created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needEngagement
      ? safeAll(
          `SELECT c.id, c.content, c.media_id, c.created_at,
                  s.name as subject_name, s.slug as subject_slug
           FROM comments c
           LEFT JOIN media m ON m.id = c.media_id
           LEFT JOIN subjects s ON s.id = m.subject_id
           WHERE c.user_id = ?
           ORDER BY c.created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needEngagement
      ? safeAll(
          `SELECT l.id, l.media_id, l.created_at,
                  m.type as media_type, s.name as subject_name, s.slug as subject_slug
           FROM likes l
           LEFT JOIN media m ON m.id = l.media_id
           LEFT JOIN subjects s ON s.id = m.subject_id
           WHERE l.user_id = ?
           ORDER BY l.created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needEngagement
      ? safeAll(
          `SELECT sf.id, sf.created_at, s.name as subject_name, s.slug as subject_slug
           FROM subject_follows sf
           JOIN subjects s ON s.id = sf.subject_id
           WHERE sf.user_id = ?
           ORDER BY sf.created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needEngagement
      ? safeAll(
          `SELECT f.id, f.created_at, u.username as target_username
           FROM follows f
           JOIN users u ON u.id = f.following_id
           WHERE f.follower_id = ?
           ORDER BY f.created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needEngagement
      ? safeAll(
          `SELECT sh.id, sh.media_id, sh.created_at,
                  s.name as subject_name, s.slug as subject_slug
           FROM media_shares sh
           LEFT JOIN subjects s ON s.id = sh.subject_id
           WHERE sh.user_id = ?
           ORDER BY sh.created_at DESC
           LIMIT ?`,
          [userId, fetchWindow]
        )
      : [],
    needAlerts
      ? safeAll(
          `SELECT fm.id, fm.type, fm.similarity_percent, fm.status, fm.created_at,
                  s.name as subject_name, s.slug as subject_slug
           FROM face_matches fm
           LEFT JOIN subjects s ON s.id = fm.subject_id
           LEFT JOIN media m ON m.id = fm.media_id
           WHERE s.user_id = ? OR m.user_id = ?
           ORDER BY fm.created_at DESC
           LIMIT ?`,
          [userId, userId, fetchWindow]
        )
      : [],
  ]);

  const counts = {
    auth: sessionCount + resetReqCount + resetUsedCount,
    subjects: subjectCount,
    media: mediaCount,
    engagement: commentCount + likeCount + subjectFollowCount + userFollowCount + shareCount,
    alerts: alertCount,
  };
  counts.all = counts.auth + counts.subjects + counts.media + counts.engagement + counts.alerts;

  const events = [];

  const firstSessionId = firstSessionRow?.first_id ?? null;

  for (const s of sessions) {
    const tsMs = parseActivityTimestampMs(s.created_at);
    const isFirstSession = firstSessionId !== null && String(s.id) === String(firstSessionId);
    const isSignup = isFirstSession && userCreatedMs > 0 && tsMs > 0 && Math.abs(tsMs - userCreatedMs) <= 15000;
    events.push({
      type: isSignup ? 'signup' : 'login',
      category: 'auth',
      description: isSignup ? 'Signed up and started first session' : 'Logged in',
      created_at: s.created_at,
      ts_ms: tsMs,
      meta: {
        ip_address: s.ip_address || '',
        device: summarizeUserAgent(s.user_agent),
      },
    });
  }

  for (const r of resets) {
    events.push({
      type: 'password_reset_request',
      category: 'auth',
      description: 'Requested a password reset link',
      created_at: r.created_at,
      ts_ms: parseActivityTimestampMs(r.created_at),
      meta: {
        ip_address: r.requested_ip || '',
      },
    });
    if (r.used_at) {
      events.push({
        type: 'password_reset_used',
        category: 'auth',
        description: 'Reset link used (password updated or superseded)',
        created_at: r.used_at,
        ts_ms: parseActivityTimestampMs(r.used_at),
        meta: {
          ip_address: r.requested_ip || '',
        },
      });
    }
  }

  for (const subj of subjects) {
    events.push({
      type: 'subject_create',
      category: 'subjects',
      description: `Created subject "${subj.name || 'Untitled'}"`,
      created_at: subj.created_at,
      ts_ms: parseActivityTimestampMs(subj.created_at),
      meta: {
        slug: subj.slug || '',
        status: Number(subj.is_active) === 0 ? 'hidden' : 'active',
        face_status: subj.avatar_face_status || '',
        similarity_percent: subj.duplicate_match_percent != null ? Math.round(Number(subj.duplicate_match_percent)) : null,
      },
    });
  }

  for (const m of mediaRows) {
    const kind = String(m.type || 'media').toLowerCase() === 'video' ? 'video' : 'photo';
    events.push({
      type: 'media_upload',
      category: 'media',
      description: `Uploaded ${kind} to "${m.subject_name || 'Unknown'}"`,
      created_at: m.created_at,
      ts_ms: parseActivityTimestampMs(m.created_at),
      meta: {
        slug: m.subject_slug || '',
        media_type: kind,
        status: m.status || '',
        face_status: m.face_match_status || '',
        similarity_percent: m.face_match_percent != null ? Math.round(Number(m.face_match_percent)) : null,
      },
    });
  }

  for (const c of comments) {
    const snippet = formatActivitySnippet(c.content);
    const target = c.subject_name ? ` on "${c.subject_name}"` : '';
    events.push({
      type: 'comment',
      category: 'engagement',
      description: `Commented${target}${snippet ? `: "${snippet}"` : ''}`,
      created_at: c.created_at,
      ts_ms: parseActivityTimestampMs(c.created_at),
      meta: {
        slug: c.subject_slug || '',
      },
    });
  }

  for (const l of likes) {
    const kind = String(l.media_type || 'media').toLowerCase() === 'video' ? 'video' : 'photo';
    events.push({
      type: 'like',
      category: 'engagement',
      description: `Liked a ${kind} on "${l.subject_name || 'Unknown'}"`,
      created_at: l.created_at,
      ts_ms: parseActivityTimestampMs(l.created_at),
      meta: {
        slug: l.subject_slug || '',
      },
    });
  }

  for (const sf of subjectFollows) {
    events.push({
      type: 'subject_follow',
      category: 'engagement',
      description: `Followed subject "${sf.subject_name || 'Unknown'}"`,
      created_at: sf.created_at,
      ts_ms: parseActivityTimestampMs(sf.created_at),
      meta: {
        slug: sf.subject_slug || '',
      },
    });
  }

  for (const f of userFollows) {
    events.push({
      type: 'user_follow',
      category: 'engagement',
      description: `Followed user @${f.target_username || 'unknown'}`,
      created_at: f.created_at,
      ts_ms: parseActivityTimestampMs(f.created_at),
      meta: {},
    });
  }

  for (const sh of shares) {
    events.push({
      type: 'share',
      category: 'engagement',
      description: `Shared "${sh.subject_name || 'Unknown'}"`,
      created_at: sh.created_at,
      ts_ms: parseActivityTimestampMs(sh.created_at),
      meta: {
        slug: sh.subject_slug || '',
      },
    });
  }

  for (const fm of faceAlerts) {
    const pct = fm.similarity_percent != null ? `${Math.round(Number(fm.similarity_percent))}%` : '';
    const label = fm.type === 'duplicate_profile' ? 'Duplicate profile alert' : 'Face consistency alert';
    events.push({
      type: 'face_alert',
      category: 'alerts',
      description: `${label} on "${fm.subject_name || 'Unknown'}"${pct ? ` (${pct})` : ''}`,
      created_at: fm.created_at,
      ts_ms: parseActivityTimestampMs(fm.created_at),
      meta: {
        slug: fm.subject_slug || '',
        status: fm.status || 'unreviewed',
        similarity_percent: fm.similarity_percent != null ? Math.round(Number(fm.similarity_percent)) : null,
      },
    });
  }

  events.sort((a, b) => b.ts_ms - a.ts_ms);
  const sliced = events.slice(offset, offset + limit).map(({ ts_ms, ...rest }) => rest);
  const total = counts[filter] ?? counts.all;

  res.json({
    activities: sliced,
    total,
    counts,
    filter,
    limit,
    offset,
    has_more: offset + sliced.length < Math.min(total, 500),
  });
}));

// GET /api/admin/users/:id/media - Get user's media
router.get('/users/:id/media', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const offset = (page - 1) * limit;

  const [media, countResult] = await Promise.all([
    dbAll(`
      SELECT 
        ${getMediaSafeColumns('m')},
        s.name as subject_name,
        s.slug as subject_slug
      FROM media m
      LEFT JOIN subjects s ON m.subject_id = s.id
      WHERE m.user_id = ?
      ORDER BY m.created_at DESC
      LIMIT ? OFFSET ?
    `, [userId, limit, offset]),
    dbGet('SELECT COUNT(*) as total FROM media WHERE user_id = ?', [userId])
  ]);

  const total = Number(countResult?.total || 0);

  res.json({
    media: media.map(m => ({
      ...m,
      url: m.original_url,
      thumb_url: m.thumb_url || m.original_url
    })),
    total,
    page,
    pages: Math.ceil(total / limit)
  });
}));

// GET /api/admin/users/:id/subjects - Get user's subjects
router.get('/users/:id/subjects', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;

  const subjects = await dbAll(`
    SELECT 
      ${getSubjectSafeColumns('s')},
      (SELECT COUNT(*) FROM media WHERE subject_id = s.id) as media_count
    FROM subjects s
    WHERE s.user_id = ?
    ORDER BY s.created_at DESC
  `, [userId]);

  res.json({ subjects });
}));

// PATCH /api/admin/users/:id/role - Change user role
router.patch('/users/:id/role', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const { is_admin } = req.body;

  if (typeof is_admin !== 'boolean') {
    return res.status(400).json({ error: 'is_admin must be a boolean' });
  }

  const result = await dbRun(
    'UPDATE users SET is_admin = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [is_admin ? 1 : 0, userId]
  );

  if (result.changes === 0) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json({ message: 'User role updated successfully', is_admin });
}));

// PATCH /api/admin/users/:id/ban - Ban/unban user
router.patch('/users/:id/ban', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const { banned } = req.body;

  if (typeof banned !== 'boolean') {
    return res.status(400).json({ error: 'banned must be a boolean' });
  }

  const status = banned ? 'banned' : 'active';
  const isActive = banned ? 0 : 1;
  const result = await dbRun(
    'UPDATE users SET status = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [status, isActive, userId]
  );

  if (result.changes === 0) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json({ message: banned ? 'User banned' : 'User unbanned', status });
}));

// POST /api/admin/users/:id/impersonate - Impersonate user (dev only)
router.post('/users/:id/impersonate', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;

  // Get user
  const user = await dbGet('SELECT id, username, email, is_admin FROM users WHERE id = ?', [userId]);

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Generate impersonation token
  const token = jwt.sign(
    { id: user.id, username: user.username, impersonated: true },
    config.JWT_SECRET,
    { expiresIn: '1h' }
  );

  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      email: user.email
    },
    message: 'Impersonation token generated'
  });
}));

// DELETE /api/admin/users/:id - Delete single user
router.delete('/users/:id', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;

  const targetUser = await dbGet('SELECT * FROM users WHERE id = ?', [userId]);
  if (!targetUser) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Prevent deleting yourself if user account matches logged-in admin username
  if (req.admin?.username && targetUser.username.toLowerCase() === req.admin.username.toLowerCase()) {
    return res.status(400).json({ error: 'Cannot delete yourself' });
  }

  // 1. Delete user's avatar from cloud storage / disk
  if (targetUser.avatar_url) {
    await cloudStorage.deleteAvatar(targetUser.avatar_url).catch(err => {
      console.warn(`[User Delete] Error deleting avatar ${targetUser.avatar_url}:`, err.message);
    });
  }

  // 2. Clean up user's created subjects and media
  const userSubjects = await dbAll('SELECT id, avatar_url, imglink_account_id FROM subjects WHERE user_id = ?', [userId]);
  for (const s of userSubjects) {
    const mediaList = await dbAll('SELECT * FROM media WHERE subject_id = ?', [s.id]);
    for (const m of mediaList) {
      await cloudStorage.deleteMediaItem(m).catch(() => {});
    }
    if (s.avatar_url) {
      await cloudStorage.deleteAvatar(s.avatar_url, {
        accountId: s.imglink_account_id || null,
        subjectId: s.id
      }).catch(() => {});
    }
    await dbRun('DELETE FROM face_matches WHERE subject_id = ? OR matched_subject_id = ?', [s.id, s.id]).catch(() => {});
    await dbRun('DELETE FROM media WHERE subject_id = ?', [s.id]);
    await dbRun('DELETE FROM subjects WHERE id = ?', [s.id]);
  }

  // 3. Clean up user messages
  await dbRun('DELETE FROM user_messages WHERE user_id = ?', [userId]);

  // 4. Delete user record
  const result = await dbRun('DELETE FROM users WHERE id = ?', [userId]);

  if (result.changes === 0) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json({ message: 'User deleted successfully' });
}));

// ─── User Messaging Endpoints (Admin -> User) ─────────────────

// GET /api/admin/users/:id/messages - Get messages sent to this user
router.get('/users/:id/messages', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const messages = await dbAll(
    'SELECT * FROM user_messages WHERE user_id = ? ORDER BY created_at DESC',
    [userId]
  );
  res.json({ messages });
}));

// POST /api/admin/users/:id/message - Send one-way message/notification to user
router.post('/users/:id/message', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const { title, message } = req.body;

  if (!message || !message.trim()) {
    return res.status(400).json({ error: 'Message content is required' });
  }

  // Check if user exists
  const user = await dbGet('SELECT id, username FROM users WHERE id = ?', [userId]);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const cleanTitle = sanitizeText(title || 'Admin Notification', 150);
  const cleanMessage = sanitizeText(message, 2000);
  const adminId = req.admin?.id || 1;

  const result = await dbRun(
    'INSERT INTO user_messages (user_id, sender_admin_id, title, message, is_read, created_at) VALUES (?, ?, ?, ?, 0, CURRENT_TIMESTAMP)',
    [userId, adminId, cleanTitle, cleanMessage]
  );

  const insertedMessage = await dbGet('SELECT * FROM user_messages WHERE id = ?', [result.lastID || result.insertId]);

  res.json({
    success: true,
    message: `Notification sent to ${user.username}`,
    data: insertedMessage
  });
}));

// DELETE /api/admin/users/:id/messages/:messageId - Delete a sent message
router.delete('/users/:id/messages/:messageId', adminAuth, asyncHandler(async (req, res) => {
  const { id, messageId } = req.params;
  const result = await dbRun(
    'DELETE FROM user_messages WHERE id = ? AND user_id = ?',
    [messageId, id]
  );
  if (result.changes === 0) {
    return res.status(404).json({ error: 'Message not found' });
  }
  res.json({ success: true, message: 'Message deleted' });
}));

// ============================================
// AI CONFIGURATION & INTELLIGENCE ENDPOINTS
// ============================================

function detectRequestBaseUrl(req) {
  const host = req.get('host');
  const rawProto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const proto = String(rawProto).split(',')[0].trim();
  return host ? `${proto}://${host}`.replace(/\/+$/, '') : config.BASE_URL;
}

async function enrichAISettingsResponse(req, settings) {
  const detectedBaseUrl = detectRequestBaseUrl(req);
  const effectiveBaseUrl = await mailer.resolveEffectiveBaseUrl({
    emailBaseUrl: settings?.email_base_url || '',
  });
  return {
    ...settings,
    email_provider: String(config.EMAIL_PROVIDER || 'mailjet').trim().toLowerCase(),
    mailjet_api_key_configured: !mailer.isPlaceholderOrEmpty(config.MAILJET_API_KEY),
    mailjet_secret_key_configured: !mailer.isPlaceholderOrEmpty(config.MAILJET_SECRET_KEY),
    detected_base_url: detectedBaseUrl,
    effective_base_url: effectiveBaseUrl,
  };
}

// GET /api/admin/ai/settings - Get current AI configuration
router.get('/ai/settings', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  res.json({ settings: await enrichAISettingsResponse(req, settings) });
}));

// POST /api/admin/ai/settings - Update AI configuration
router.post('/ai/settings', adminAuth, asyncHandler(async (req, res) => {
  const body = { ...(req.body || {}) };
  // Never accept provider or API secrets via Admin UI — keep strictly in .env
  delete body.email_provider;
  delete body.mailjet_api_key;
  delete body.mailjet_secret_key;

  if (body.mailjet_sender_email !== undefined) {
    const cleanSender = String(body.mailjet_sender_email || '').trim();
    if (cleanSender && !EMAIL_REGEX.test(cleanSender)) {
      return res.status(400).json({ error: 'Sender email must be a valid email address.' });
    }
    body.mailjet_sender_email = cleanSender;
  }

  if (body.mailjet_api_base_url !== undefined) {
    const cleanApiUrl = String(body.mailjet_api_base_url || '').trim().replace(/\/+$/, '');
    if (cleanApiUrl && !mailer.isValidHttpBaseUrl(cleanApiUrl)) {
      return res.status(400).json({ error: 'Mailjet API Base URL must start with http:// or https://.' });
    }
    body.mailjet_api_base_url = cleanApiUrl;
  }

  if (body.email_base_url !== undefined) {
    const cleanBaseUrl = String(body.email_base_url || '').trim().replace(/\/+$/, '');
    if (cleanBaseUrl && !mailer.isValidHttpBaseUrl(cleanBaseUrl)) {
      return res.status(400).json({ error: 'Site Base URL must start with http:// or https://.' });
    }
    body.email_base_url = cleanBaseUrl;
  }

  const updated = await aiService.updateAISettings(body);
  res.json({ success: true, settings: await enrichAISettingsResponse(req, updated) });
}));

// POST /api/admin/email/test - Send a test transactional email using .env provider/keys + UI sender settings
router.post('/email/test', adminAuth, asyncHandler(async (req, res) => {
  const to = String(req.body?.to || '').trim().toLowerCase();
  if (!to || !EMAIL_REGEX.test(to)) {
    return res.status(400).json({ success: false, error: 'Please enter a valid recipient email address.' });
  }

  if (
    mailer.isPlaceholderOrEmpty(config.MAILJET_API_KEY) ||
    mailer.isPlaceholderOrEmpty(config.MAILJET_SECRET_KEY)
  ) {
    return res.status(400).json({
      success: false,
      error: 'MAILJET_API_KEY and MAILJET_SECRET_KEY must be set in .env before sending a test email.',
    });
  }

  const dbSettings = await mailer.getEffectiveEmailSettings();
  const senderEmail = req.body?.sender_email !== undefined
    ? String(req.body.sender_email || '').trim()
    : dbSettings.senderEmail;
  if (!senderEmail || !EMAIL_REGEX.test(senderEmail)) {
    return res.status(400).json({ success: false, error: 'Please configure a valid Sender Email address first.' });
  }

  const senderName = req.body?.sender_name !== undefined
    ? String(req.body.sender_name || '').trim()
    : dbSettings.senderName;
  const apiBaseUrl = req.body?.api_base_url !== undefined
    ? String(req.body.api_base_url || '').trim().replace(/\/+$/, '')
    : dbSettings.apiBaseUrl;
  if (apiBaseUrl && !mailer.isValidHttpBaseUrl(apiBaseUrl)) {
    return res.status(400).json({ success: false, error: 'Mailjet API Base URL must start with http:// or https://.' });
  }

  const detectedBaseUrl = detectRequestBaseUrl(req);
  const candidateBaseUrl = String(req.body?.base_url || '').trim().replace(/\/+$/, '');
  const baseUrl = (candidateBaseUrl && mailer.isValidHttpBaseUrl(candidateBaseUrl))
    ? candidateBaseUrl
    : (dbSettings.emailBaseUrl || detectedBaseUrl);

  const result = await mailer.sendTestEmail(
    { to, baseUrl, appName: senderName || undefined },
    {
      senderEmail,
      senderName,
      apiBaseUrl: apiBaseUrl || 'https://api.mailjet.com',
      forceSend: true,
    }
  );

  if (!result.sent) {
    return res.status(502).json({
      success: false,
      error: result.error || result.reason || 'Failed to send test email.',
      errorCode: result.errorCode || null,
      statusCode: result.statusCode || null,
    });
  }

  res.json({
    success: true,
    provider: result.provider,
    messageId: result.messageId,
    message: `Test email sent to ${to}!`,
  });
}));

// POST /api/admin/ai/test-llm - Test LLM connectivity & vision capability
router.post('/ai/test-llm', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const endpoint = (req.body.endpoint || settings.llm_endpoint || '').trim();
  const apiKey = req.body.api_key !== undefined ? req.body.api_key : settings.llm_api_key;
  const model = req.body.model || settings.llm_model || 'llama3.2-vision';

  if (!endpoint) {
    return res.status(400).json({ success: false, error: 'Endpoint URL is required' });
  }

  let testUrl = endpoint;
  if (testUrl.endsWith('/')) testUrl = testUrl.slice(0, -1);
  if (!testUrl.endsWith('/chat/completions')) {
    testUrl = `${testUrl}/chat/completions`;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey && apiKey.trim().length > 0) {
    headers['Authorization'] = `Bearer ${apiKey.trim()}`;
  }
  if (testUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'http://localhost:3000';
    headers['X-Title'] = 'MediaShare';
  }

  const isNvidia = testUrl.includes('nvidia.com');
  const isReasoning = model.toLowerCase().includes('reasoning') ||
                      model.toLowerCase().includes('step-5') ||
                      model.toLowerCase().includes('deepseek-r1') ||
                      model.toLowerCase().includes('qwq');

  try {
    const payload = {
      model,
      messages: [
        { role: 'user', content: 'Respond with the single word "OK" to verify API connection.' }
      ],
      max_tokens: isReasoning || isNvidia ? 500 : 50
    };

    if (isNvidia && isReasoning) {
      payload.chat_template_kwargs = { enable_thinking: false };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000); // 20s timeout

    const resp = await fetch(testUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const errMsg = `LLM responded with HTTP ${resp.status} ${resp.statusText}: ${errText.slice(0, 250)}`;
      logSystemError('llm', errMsg, { status: resp.status, endpoint: testUrl }, req.originalUrl || req.path);
      return res.status(400).json({
        success: false,
        error: errMsg
      });
    }

    const json = await resp.json();
    const reply = json.choices?.[0]?.message?.content ||
                  json.choices?.[0]?.message?.reasoning_content ||
                  json.choices?.[0]?.text ||
                  'Connected successfully!';
    res.json({ success: true, message: `Connected to LLM successfully! Model reply: "${String(reply).trim().slice(0, 150)}"` });
  } catch (err) {
    logSystemError('llm', `Failed to connect to LLM at ${testUrl}: ${err.message}`, { error: err.message, testUrl }, req.originalUrl || req.path);
    res.status(500).json({
      success: false,
      error: `Failed to connect to LLM at ${testUrl}: ${err.message}`
    });
  }
}));

// POST /api/admin/ai/test-face - Test Face API connectivity & live endpoint responsiveness
router.post('/ai/test-face', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const endpoint = (req.body.endpoint !== undefined ? req.body.endpoint : settings.face_api_endpoint || 'oxrynajtae/FaceComparision').trim();
  const apiKey = req.body.api_key !== undefined ? req.body.api_key : settings.face_api_key;

  const isHF = aiService.isHuggingFaceEndpoint(endpoint);

  if (isHF) {
    try {
      aiService.resetGradioFaceClient(true);
      const probe = await aiService.probeGradioFaceHealth({ endpoint, apiKey, timeoutMs: 8000 });
      if (!probe.compareHealthy && !probe.detectHealthy) {
        const errMsg = `Hugging Face Space "${probe.space}" queue is not responding (/compare_faces: ${probe.compareError}, /detect_faces: ${probe.detectError})`;
        logSystemError('face_api', errMsg, probe, req.originalUrl || req.path);
        return res.status(502).json({ success: false, error: errMsg, probe });
      }
      if (!probe.detectHealthy) {
        return res.json({
          success: true,
          warning: true,
          message: `Connected to "${probe.space}": /compare_faces is healthy, but /detect_faces is stalled/busy (${probe.detectError}). Face checks will automatically use /compare_faces fallback.`,
          space: probe.space,
          endpoints: ['/compare_faces', '/detect_faces'],
          probe
        });
      }
      return res.json({
        success: true,
        message: `Connected to Hugging Face Space "${probe.space}" successfully! Endpoints ready & responsive: /compare_faces, /detect_faces`,
        space: probe.space,
        endpoints: ['/compare_faces', '/detect_faces'],
        probe
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: `Could not connect to Hugging Face Space: ${err.message}`
      });
    }
  }

  // Custom HTTP endpoint test
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey && apiKey.trim().length > 0) {
    headers['Authorization'] = `Bearer ${apiKey.trim()}`;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const resp = await fetch(endpoint, {
      method: 'GET',
      headers,
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (resp.ok) {
      const data = await resp.json().catch(() => ({ status: 'online' }));
      return res.json({ success: true, message: 'Connected to Face API successfully!', details: data });
    }

    return res.json({
      success: true,
      message: `Face API reached (HTTP ${resp.status} ${resp.statusText})`
    });
  } catch (err) {
    logSystemError('face_api', `Could not reach Face API at ${endpoint}: ${err.message}`, { error: err.message, endpoint }, req.originalUrl || req.path);
    res.status(500).json({
      success: false,
      error: `Could not reach Face API at ${endpoint}: ${err.message}`
    });
  }
}));

function parseAvatarBufferForAnalysis(req) {
  return new Promise((resolve, reject) => {
    const Busboy = require('busboy');
    const path = require('path');
    const { isValidImageType, convertToJpg } = require('../utils/upload');
    const bb = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: 10 * 1024 * 1024 }
    });

    const filePromises = [];
    let parsingError = null;

    bb.on('file', (fieldname, file, info) => {
      const { filename, mimeType } = info;
      if (!filename) {
        file.resume();
        return;
      }

      const cleanMime = (mimeType || '').toLowerCase().split(';')[0].trim();
      const ext = path.extname(filename).toLowerCase();
      const validExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tiff'];
      if (!isValidImageType(cleanMime) && !validExts.includes(ext)) {
        parsingError = new Error('Invalid image type. Only JPG, PNG, GIF, WebP allowed.');
        file.resume();
        return;
      }

      const chunks = [];
      file.on('data', chunk => chunks.push(chunk));
      filePromises.push(new Promise((resolveFile, rejectFile) => {
        file.on('end', async () => {
          try {
            const buffer = Buffer.concat(chunks);
            if (!buffer.length) {
              return rejectFile(new Error('Uploaded file is empty'));
            }
            const processed = await convertToJpg(buffer, filename, {
              width: 800,
              height: 800,
              fit: 'inside',
              quality: 88
            });
            const dataUrl = `data:${processed.mimeType};base64,${processed.buffer.toString('base64')}`;
            resolveFile(dataUrl);
          } catch (err) {
            rejectFile(err);
          }
        });
        file.on('error', rejectFile);
      }));
    });

    bb.on('error', reject);
    let isDone = false;
    async function onFinish() {
      if (isDone) return;
      isDone = true;
      try {
        if (parsingError) return reject(parsingError);
        if (filePromises.length === 0) {
          return reject(new Error('No avatar file provided'));
        }
        const results = await Promise.all(filePromises);
        if (!results[0]) {
          return reject(new Error('No avatar file provided'));
        }
        resolve(results[0]);
      } catch (err) {
        reject(err);
      }
    }

    bb.on('finish', onFinish);
    bb.on('close', onFinish);
    req.pipe(bb);
  });
}

// POST /api/admin/ai/analyze-avatar - Analyze avatar image with LLM to extract profile details
router.post('/ai/analyze-avatar', adminAuth, asyncHandler(async (req, res) => {
  let avatarInput = req.body.avatar_url || req.body.data_url;
  const analyzeOnly = req.query.analyze_only === '1' || req.query.analyze_only === 'true';

  // Support direct multipart upload if provided (in-memory only when analyze_only=1)
  const contentType = req.headers['content-type'] || '';
  if (contentType.includes('multipart/form-data')) {
    avatarInput = analyzeOnly
      ? await parseAvatarBufferForAnalysis(req)
      : await handleAvatarUpload(req);
  }

  if (!avatarInput) {
    return res.status(400).json({ error: 'Avatar image URL or file is required for analysis.' });
  }

  try {
    const analysis = await aiService.analyzeAvatarWithLLM(avatarInput);
    const isDataUrl = typeof avatarInput === 'string' && avatarInput.startsWith('data:');
    res.json({
      success: true,
      from_llm: analysis.from_llm !== false,
      model_used: analysis.model_used || null,
      warning: analysis.warning || null,
      avatar_url: (analyzeOnly || isDataUrl) ? null : avatarInput,
      analyzed_in_memory: Boolean(analyzeOnly || isDataUrl),
      data: analysis
    });
  } catch (err) {
    console.error('Avatar analysis error:', err);
    const safeUrl = (typeof avatarInput === 'string' && avatarInput.startsWith('data:')) ? '[in-memory-data-url]' : avatarInput;
    logSystemError('llm', `Avatar analysis failed: ${err.message}`, { error: err.message, stack: err.stack, avatarUrl: safeUrl }, req.originalUrl || req.path);
    res.status(500).json({
      success: false,
      error: err.message || 'Failed to analyze avatar with LLM'
    });
  }
}));

// GET /api/admin/ai/alerts - Get paginated duplicate profile and media consistency alerts with true counts
router.get('/ai/alerts', adminAuth, asyncHandler(async (req, res) => {
  const { page = 1, limit = 100, type = 'all' } = req.query;
  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const parsedLimit = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
  const offset = (parsedPage - 1) * parsedLimit;

  const baseFrom = `
    FROM face_matches fm
    INNER JOIN subjects s ON fm.subject_id = s.id
    LEFT JOIN subjects ms ON fm.matched_subject_id = ms.id
    LEFT JOIN media m ON fm.media_id = m.id
  `;
  const activeValidWhere = `
    fm.status != 'dismissed'
    AND (fm.type != 'media_inconsistency' OR m.id IS NOT NULL)
    AND (fm.type != 'duplicate_profile' OR ms.id IS NOT NULL)
  `;

  const normalizedType = type === 'duplicate' ? 'duplicate_profile'
    : (type === 'inconsistency' ? 'media_inconsistency' : type);

  let typeCondition = '';
  const queryParams = [];
  if (normalizedType === 'duplicate_profile' || normalizedType === 'media_inconsistency') {
    typeCondition = ' AND fm.type = ?';
    queryParams.push(normalizedType);
  }

  // Compute exact un-truncated active counts and paginated rows concurrently
  const [countRows, alerts] = await Promise.all([
    dbAll(`
      SELECT fm.type, COUNT(*) as cnt
      ${baseFrom}
      WHERE ${activeValidWhere}
      GROUP BY fm.type
    `),
    dbAll(`
      SELECT fm.*,
        s.name as subject_name, s.avatar_url as subject_avatar, s.uniqueness_score as subject_uniqueness,
        ms.name as matched_subject_name, ms.avatar_url as matched_subject_avatar, ms.uniqueness_score as matched_uniqueness,
        m.type as media_type, m.original_url as media_url, m.thumb_url as media_thumb
      ${baseFrom}
      WHERE ${activeValidWhere}${typeCondition}
      ORDER BY fm.created_at DESC, fm.id DESC
      LIMIT ? OFFSET ?
    `, [...queryParams, parsedLimit, offset])
  ]);

  let duplicateCount = 0;
  let inconsistencyCount = 0;
  for (const r of countRows || []) {
    if (r.type === 'duplicate_profile') duplicateCount = Number(r.cnt || 0);
    else if (r.type === 'media_inconsistency') inconsistencyCount = Number(r.cnt || 0);
  }
  const total = duplicateCount + inconsistencyCount;

  const filteredTotal = normalizedType === 'duplicate_profile'
    ? duplicateCount
    : (normalizedType === 'media_inconsistency' ? inconsistencyCount : total);

  const duplicates = alerts.filter(a => a.type === 'duplicate_profile');
  const mediaInconsistencies = alerts.filter(a => a.type === 'media_inconsistency');

  res.json({
    alerts,
    duplicates,
    mediaInconsistencies,
    total,
    duplicateCount,
    inconsistencyCount,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total: filteredTotal,
      pages: Math.ceil(filteredTotal / parsedLimit) || 1
    }
  });
}));

// POST /api/admin/ai/alerts/dismiss-all - Dismiss all active alerts (optionally filtered by type)
router.post('/ai/alerts/dismiss-all', adminAuth, asyncHandler(async (req, res) => {
  const { type = 'all' } = req.body || {};
  const normalizedType = type === 'duplicate' ? 'duplicate_profile'
    : (type === 'inconsistency' ? 'media_inconsistency' : type);

  let result;
  if (normalizedType === 'duplicate_profile' || normalizedType === 'media_inconsistency') {
    result = await dbRun(
      "UPDATE face_matches SET status = 'dismissed' WHERE status != 'dismissed' AND type = ?",
      [normalizedType]
    );
  } else {
    result = await dbRun("UPDATE face_matches SET status = 'dismissed' WHERE status != 'dismissed'");
  }
  res.json({ success: true, message: 'Alerts dismissed', changes: result?.changes || 0 });
}));

// POST /api/admin/ai/alerts/:id/dismiss - Dismiss an alert
router.post('/ai/alerts/:id/dismiss', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  await dbRun("UPDATE face_matches SET status = 'dismissed' WHERE id = ?", [id]);
  res.json({ success: true, message: 'Alert dismissed' });
}));

// GET /api/admin/ai/worker-status - Inspect background face worker queue and pending backlog
router.get('/ai/worker-status', adminAuth, asyncHandler(async (req, res) => {
  const pendingRow = await dbGet("SELECT COUNT(*) as cnt FROM media WHERE face_match_status = 'pending'");
  const uncheckedSubjectsRow = await dbGet(
    "SELECT COUNT(*) as cnt FROM subjects WHERE avatar_url IS NOT NULL AND avatar_url != '' AND is_active = 1 AND COALESCE(CAST(embedding AS TEXT), '') = '' AND COALESCE(avatar_face_status, 'pending') NOT IN ('no_face', 'no_avatar')"
  );
  const missingMediaEmbRow = await dbGet(
    "SELECT COUNT(*) as cnt FROM media WHERE face_match_status IN ('matched', 'mismatch') AND COALESCE(CAST(embedding AS TEXT), '') = ''"
  );
  const uncheckedSubjectsCount = Number(uncheckedSubjectsRow?.cnt || 0);
  res.json({
    success: true,
    worker: aiWorker.getWorkerStatus(),
    pending_media: Number(pendingRow?.cnt || 0),
    unchecked_subjects: uncheckedSubjectsCount,
    missing_embedding_subjects: uncheckedSubjectsCount,
    missing_embedding_media: Number(missingMediaEmbRow?.cnt || 0)
  });
}));

// POST /api/admin/ai/scan-duplicates - Trigger full duplication scan
router.post('/ai/scan-duplicates', adminAuth, asyncHandler(async (req, res) => {
  const result = await aiWorker.scanAllSubjectsForDuplicates();
  res.json({
    success: true,
    message: `Started duplication check for ${result.enqueued} profile(s) (${result.total} total) in the background.`,
    ...result,
    worker: aiWorker.getWorkerStatus()
  });
}));

// POST /api/admin/ai/scan-consistency - Trigger consistency scan (pending items prioritized first)
router.post('/ai/scan-consistency', adminAuth, asyncHandler(async (req, res) => {
  const onlyPending = Boolean(req.body?.onlyPending || req.query?.onlyPending === '1');
  const result = await aiWorker.scanAllMediaForConsistency({ onlyPending });
  res.json({
    success: true,
    message: `Started consistency check for ${result.enqueued} media item(s) in the background.`,
    ...result,
    worker: aiWorker.getWorkerStatus()
  });
}));

// GET /api/admin/ai/embedding-stats - Detailed embedding coverage, no-face breakdown, and face_api errors
router.get('/ai/embedding-stats', adminAuth, asyncHandler(async (req, res) => {
  const stats = await aiWorker.getEmbeddingStats();
  res.json({
    success: true,
    stats,
    worker: aiWorker.getWorkerStatus(),
    backfill: aiWorker.getEmbeddingBackfillStatus()
  });
}));

// POST /api/admin/ai/recalculate-embeddings - Recalculate missing embeddings for items with faces
router.post('/ai/recalculate-embeddings', adminAuth, asyncHandler(async (req, res) => {
  const {
    includeNoFace = false,
    includePending = true,
    includeSubjects = true,
    includeMedia = true,
    limit = 0
  } = req.body || {};

  const result = await aiWorker.recalculateMissingEmbeddings({
    includeNoFace: Boolean(includeNoFace),
    includePending: Boolean(includePending),
    includeSubjects: Boolean(includeSubjects),
    includeMedia: Boolean(includeMedia),
    limit: parseInt(limit, 10) || 0
  });

  if (result.alreadyRunning) {
    return res.status(409).json({
      success: false,
      error: 'Embedding recalculation is already running.',
      ...result
    });
  }

  const msg = result.started
    ? `Started embedding recalculation for ${result.totalQueued} item(s) (${result.subjectTotal} profile(s), ${result.mediaTotal} media).`
    : 'No missing face-present embeddings found to recalculate.';

  res.json({
    success: true,
    message: msg,
    ...result
  });
}));

// POST /api/admin/ai/recalculate-embeddings/stop - Request graceful stop of active backfill
router.post('/ai/recalculate-embeddings/stop', adminAuth, asyncHandler(async (req, res) => {
  const result = aiWorker.stopEmbeddingRecalculation();
  res.json({
    success: true,
    ...result
  });
}));

// POST /api/admin/ai/test-imglink - Test ImgLink API Key (supports specific key or saved account_id)
router.post('/ai/test-imglink', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const requestedKey = typeof req.body.api_key === 'string' ? req.body.api_key.trim() : '';
  const accountId = typeof req.body.account_id === 'string' ? req.body.account_id.trim() : '';

  let apiKey = '';
  if (requestedKey && requestedKey !== '********') {
    apiKey = requestedKey;
  } else if (accountId) {
    const accounts = await cloudStorage.getImgLinkAccounts();
    const matched = accounts.find(a => a.id === accountId);
    apiKey = matched?.api_key || '';
  } else {
    apiKey = settings.imglink_api_key;
  }

  const result = await cloudStorage.testImgLinkConnection(apiKey);

  // Persist detected account identity onto saved account metadata if available
  if (result.success && accountId && result.account_identity) {
    try {
      const currentAccounts = Array.isArray(settings.imglink_api_keys) ? settings.imglink_api_keys : [];
      const nextAccounts = currentAccounts.map(a =>
        a && a.id === accountId ? { ...a, account_identity: result.account_identity } : a
      );
      if (nextAccounts.length > 0) {
        await aiService.updateAISettings({ imglink_api_keys: nextAccounts });
      }
    } catch (_) {}
  }

  res.json({ ...result, account_id: accountId || null });
}));

// POST /api/admin/ai/test-catbox - Test Catbox userhash
router.post('/ai/test-catbox', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const userhash = req.body.userhash !== undefined ? req.body.userhash : settings.catbox_userhash;
  const result = await cloudStorage.testCatboxConnection(userhash);
  res.json(result);
}));

// POST /api/admin/ai/test-streamtape - Test Streamtape credentials
router.post('/ai/test-streamtape', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const login = req.body.login !== undefined ? req.body.login : settings.streamtape_login;
  const key = req.body.key !== undefined ? req.body.key : settings.streamtape_key;
  const result = await cloudStorage.testStreamtapeConnection(login, key);
  res.json(result);
}));

// POST /api/admin/ai/test-supabase - Test Supabase connection
router.post('/ai/test-supabase', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const connStr = req.body.connection_string !== undefined ? req.body.connection_string : settings.supabase_connection_string;
  const result = await testSupabase(connStr);
  res.json(result);
}));

// POST /api/admin/ai/sync-supabase - Run schema migrations on Supabase and activate it
router.post('/ai/sync-supabase', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const connStr = req.body.connection_string !== undefined ? req.body.connection_string : settings.supabase_connection_string;
  if (!connStr || !connStr.trim()) {
    return res.status(400).json({ success: false, error: 'Supabase connection string is required' });
  }

  try {
    const result = await initSupabase(connStr.trim());
    await aiService.updateAISettings({
      supabase_connection_string: connStr.trim(),
      database_provider: 'cloud'
    });
    res.json({
      success: true,
      message: 'Cloud PostgreSQL schema successfully synchronized and active as primary database!',
      version: result.version
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: `Failed to sync Supabase schema: ${err.message}`
    });
  }
}));

// ─── UI Settings Endpoints ────────────────────────────────────

// GET /api/admin/ui-settings - Get UI Settings
router.get('/ui-settings', adminAuth, asyncHandler(async (req, res) => {
  const row = await dbGet('SELECT * FROM ui_settings WHERE id = 1');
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
  const merged = row ? { ...defaults, ...row } : defaults;
  merged.redirect_links = sanitizeRedirectLinks(row?.redirect_links);
  res.json({
    success: true,
    settings: merged
  });
}));

// POST /api/admin/ui-settings - Update UI Settings
router.post('/ui-settings', adminAuth, asyncHandler(async (req, res) => {
  const {
    app_name,
    app_icon_url,
    grid_layout,
    grid_columns,
    profiles_per_page,
    enable_pagination,
    card_aspect_ratio,
    show_trending_banner,
    show_top_notification_bar,
    top_notification_message,
    accent_color,
    footer_text,
    redirect_links
  } = req.body;

  const current = await dbGet('SELECT * FROM ui_settings WHERE id = 1');

  const newAppName = app_name !== undefined ? String(app_name).trim() || 'MediaShare' : (current?.app_name || 'MediaShare');
  const newIconUrl = app_icon_url !== undefined ? String(app_icon_url).trim() : (current?.app_icon_url || '');
  const newGridLayout = grid_layout !== undefined ? String(grid_layout).trim() : (current?.grid_layout || '4x5');
  const newGridColumns = grid_columns !== undefined ? Math.max(1, Math.min(8, Number(grid_columns) || 4)) : (current?.grid_columns || 4);
  const newProfilesPerPage = profiles_per_page !== undefined ? Math.max(1, Math.min(100, Number(profiles_per_page) || 20)) : (current?.profiles_per_page || 20);
  const newEnablePagination = enable_pagination !== undefined ? (enable_pagination ? 1 : 0) : (current?.enable_pagination ?? 1);
  const newCardAspect = card_aspect_ratio !== undefined ? String(card_aspect_ratio).trim() : (current?.card_aspect_ratio || 'portrait');
  const newShowTrending = show_trending_banner !== undefined ? (show_trending_banner ? 1 : 0) : (current?.show_trending_banner ?? 1);
  const newShowTopNotif = show_top_notification_bar !== undefined
    ? (show_top_notification_bar === true || show_top_notification_bar === 1 || show_top_notification_bar === '1' ? 1 : 0)
    : (current?.show_top_notification_bar ?? 1);
  const newTopNotifMsg = top_notification_message !== undefined
    ? String(top_notification_message).replace(/[\r\n]+/g, ' ').trim().slice(0, 300)
    : (current?.top_notification_message || '');
  const newAccentColor = accent_color !== undefined ? String(accent_color).trim() : (current?.accent_color || '#e1306c');
  const newFooterText = footer_text !== undefined ? String(footer_text).trim() || '© 2026 MediaShare' : (current?.footer_text || '© 2026 MediaShare');
  const newRedirectLinks = redirect_links !== undefined
    ? sanitizeRedirectLinks(redirect_links)
    : sanitizeRedirectLinks(current?.redirect_links);

  await dbRun(`
    UPDATE ui_settings SET
      app_name = ?,
      app_icon_url = ?,
      grid_layout = ?,
      grid_columns = ?,
      profiles_per_page = ?,
      enable_pagination = ?,
      card_aspect_ratio = ?,
      show_trending_banner = ?,
      show_top_notification_bar = ?,
      top_notification_message = ?,
      accent_color = ?,
      footer_text = ?,
      redirect_links = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = 1
  `, [
    newAppName,
    newIconUrl,
    newGridLayout,
    newGridColumns,
    newProfilesPerPage,
    newEnablePagination,
    newCardAspect,
    newShowTrending,
    newShowTopNotif,
    newTopNotifMsg,
    newAccentColor,
    newFooterText,
    JSON.stringify(newRedirectLinks)
  ]);

  invalidateCache('public:ui_settings');
  const updated = await dbGet('SELECT * FROM ui_settings WHERE id = 1');
  if (updated) {
    updated.redirect_links = sanitizeRedirectLinks(updated.redirect_links);
  }
  res.json({
    success: true,
    message: 'UI Settings updated successfully',
    settings: updated
  });
}));

// POST /api/admin/ui-settings/redirect-icon - Upload custom icon for a navbar redirect link
router.post('/ui-settings/redirect-icon', adminAuth, asyncHandler(async (req, res) => {
  const iconUrl = await handleAvatarUpload(req, 'RedirectIcons', { preserveTransparency: true });
  if (!iconUrl) {
    return res.status(400).json({ error: 'Redirect icon image file is required' });
  }
  res.json({
    success: true,
    icon_url: iconUrl
  });
}));

// POST /api/admin/ui-settings/icon - Upload App Icon
router.post('/ui-settings/icon', adminAuth, asyncHandler(async (req, res) => {
  let iconUrl = '';
  if (req.headers['content-type'] && req.headers['content-type'].includes('multipart/form-data')) {
    iconUrl = await handleAvatarUpload(req, 'AppIcons', { preserveTransparency: true });
  } else if (req.body && req.body.icon_url) {
    iconUrl = req.body.icon_url;
  }

  if (!iconUrl) {
    return res.status(400).json({ error: 'App icon image file or URL is required' });
  }

  await dbRun('UPDATE ui_settings SET app_icon_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [iconUrl]);
  invalidateCache('public:ui_settings');

  res.json({
    success: true,
    message: 'App icon updated successfully',
    app_icon_url: iconUrl
  });
}));

// POST /api/admin/ui-settings/reset-icon - Reset App Icon to Default
router.post('/ui-settings/reset-icon', adminAuth, asyncHandler(async (req, res) => {
  await dbRun("UPDATE ui_settings SET app_icon_url = '', updated_at = CURRENT_TIMESTAMP WHERE id = 1");
  invalidateCache('public:ui_settings');
  res.json({
    success: true,
    message: 'App icon reset to default successfully',
    app_icon_url: ''
  });
}));

// ─── Traffic Analytics Endpoints ──────────────────────────────

// GET /api/admin/traffic/summary - Overall stats
router.get('/traffic/summary', adminAuth, asyncHandler(async (req, res) => {
  const { period, subject_id, country, ip } = req.query;
  const summary = await trafficAnalytics.getTrafficSummary({
    period: period || '7d',
    subjectId: subject_id ? Number(subject_id) : null,
    country: country || null,
    ip: ip || null
  });
  res.json({ success: true, summary });
}));

// GET /api/admin/traffic/countries - Country traffic distribution
router.get('/traffic/countries', adminAuth, asyncHandler(async (req, res) => {
  const { period, subject_id } = req.query;
  const countries = await trafficAnalytics.getCountryDistribution({
    period: period || '7d',
    subjectId: subject_id ? Number(subject_id) : null
  });
  res.json({ success: true, countries });
}));

// GET /api/admin/traffic/referrers - Referral websites traffic distribution
router.get('/traffic/referrers', adminAuth, asyncHandler(async (req, res) => {
  const { period, subject_id } = req.query;
  const referrers = await trafficAnalytics.getReferrerDistribution({
    period: period || '7d',
    subjectId: subject_id ? Number(subject_id) : null
  });
  res.json({ success: true, referrers });
}));

// GET /api/admin/traffic/profiles - Per-profile views & country bifurcation
router.get('/traffic/profiles', adminAuth, asyncHandler(async (req, res) => {
  const { period, country } = req.query;
  const profiles = await trafficAnalytics.getProfileBifurcation({
    period: period || '7d',
    country: country || null
  });
  res.json({ success: true, profiles });
}));

// GET /api/admin/traffic/logs - Paginated visitor logs
router.get('/traffic/logs', adminAuth, asyncHandler(async (req, res) => {
  const { page, limit, subject_id, country, ip, referrer, search, period } = req.query;
  const data = await trafficAnalytics.getTrafficLogs({
    page: page ? Number(page) : 1,
    limit: limit ? Number(limit) : 25,
    subjectId: subject_id ? Number(subject_id) : null,
    country: country || null,
    ip: ip || null,
    referrer: referrer || null,
    search: search || null,
    period: period || 'all'
  });
  res.json({ success: true, ...data });
}));

// ─── Remote Upload Scheduler Pairing Endpoints ─────────────────

async function buildSchedulerRulesPayload() {
  const readiness = await cloudStorage.getCloudAuthReadiness();
  const pool = await cloudStorage.getImgLinkPoolStatus(false);
  const activePool = pool.filter(a => a.enabled && a.has_key);

  return {
    storage_provider: readiness.storage_provider,
    authenticated_ready: readiness.authenticated_ready,
    providers: readiness.providers,
    missing_credentials: readiness.missing_credentials,
    imglink: {
      hourly_limit: 100,
      recommended_safe_limit: 85,
      anonymous_allowed: false,
      account_count: activePool.length,
      total_hourly_limit: activePool.length * 100,
      total_safe_limit: activePool.length * 85,
      accounts: pool
    },
    limits: {
      max_avatar_bytes: 10 * 1024 * 1024,
      max_media_bytes: 100 * 1024 * 1024,
      max_name_length: 100,
      max_bio_length: 500
    },
    allowed_types: {
      images: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tiff'],
      videos: ['.mp4', '.webm', '.mov']
    }
  };
}

// GET /api/admin/imglink/pool-status - Live ImgLink multi-account pool metrics (non-secret)
router.get('/imglink/pool-status', adminAuth, asyncHandler(async (req, res) => {
  const pool = await cloudStorage.getImgLinkPoolStatus(false);
  const activeAccounts = pool.filter(a => a.enabled && a.has_key);
  res.json({
    success: true,
    active_account_count: activeAccounts.length,
    total_hourly_limit: activeAccounts.length * 100,
    total_safe_limit: activeAccounts.length * 85,
    accounts: pool
  });
}));

// GET /api/admin/scheduler-pair/settings - Read remote scheduler pairing configuration
router.get('/scheduler-pair/settings', adminAuth, asyncHandler(async (req, res) => {
  const row = await dbGet(
    'SELECT scheduler_pair_enabled, scheduler_pair_password_hash, scheduler_last_connected_at FROM ai_settings WHERE id = 1'
  );
  const rules = await buildSchedulerRulesPayload();
  const host = req.get('host');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const serverUrl = host ? `${proto}://${host}` : config.BASE_URL;

  res.json({
    success: true,
    settings: {
      enabled: Boolean(row?.scheduler_pair_enabled),
      has_password: Boolean(row?.scheduler_pair_password_hash && row.scheduler_pair_password_hash.length > 0),
      last_connected_at: row?.scheduler_last_connected_at || null,
      server_url: serverUrl
    },
    rules
  });
}));

// POST /api/admin/scheduler-pair/settings - Update remote scheduler pairing configuration
router.post('/scheduler-pair/settings', adminAuth, asyncHandler(async (req, res) => {
  const { enabled, password } = req.body || {};
  const row = await dbGet(
    'SELECT scheduler_pair_enabled, scheduler_pair_password_hash, scheduler_last_connected_at FROM ai_settings WHERE id = 1'
  );

  const nextEnabled = enabled !== undefined ? (enabled ? 1 : 0) : (row?.scheduler_pair_enabled ? 1 : 0);
  let nextHash = row?.scheduler_pair_password_hash || '';

  if (typeof password === 'string' && password.trim().length > 0) {
    if (password.trim().length < 6) {
      return res.status(400).json({ error: 'Connection password must be at least 6 characters long.' });
    }
    nextHash = await bcrypt.hash(password.trim(), 10);
  }

  if (nextEnabled === 1 && !nextHash) {
    return res.status(400).json({ error: 'Please set a connection password before enabling remote scheduler access.' });
  }

  await dbRun(
    `UPDATE ai_settings SET
      scheduler_pair_enabled = ?,
      scheduler_pair_password_hash = ?,
      updated_at = CURRENT_TIMESTAMP
     WHERE id = 1`,
    [nextEnabled, nextHash]
  );

  const rules = await buildSchedulerRulesPayload();
  res.json({
    success: true,
    message: 'Remote scheduler pairing settings saved.',
    settings: {
      enabled: Boolean(nextEnabled),
      has_password: Boolean(nextHash),
      last_connected_at: row?.scheduler_last_connected_at || null
    },
    rules
  });
}));

// POST /api/admin/scheduler-pair/login - Authenticate standalone scheduler using pairing password
router.post('/scheduler-pair/login', asyncHandler(async (req, res) => {
  const { password } = req.body || {};
  if (!password || typeof password !== 'string') {
    return res.status(400).json({ error: 'Connection password is required.' });
  }

  const row = await dbGet(
    'SELECT scheduler_pair_enabled, scheduler_pair_password_hash FROM ai_settings WHERE id = 1'
  );

  if (!row || !row.scheduler_pair_enabled) {
    return res.status(403).json({ error: 'Remote scheduler pairing is disabled on this Content Share server.' });
  }

  if (!row.scheduler_pair_password_hash) {
    return res.status(403).json({ error: 'Remote scheduler pairing password has not been configured.' });
  }

  const valid = await bcrypt.compare(password.trim(), row.scheduler_pair_password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid scheduler connection password.' });
  }

  await dbRun('UPDATE ai_settings SET scheduler_last_connected_at = CURRENT_TIMESTAMP WHERE id = 1');

  const token = jwt.sign(
    { id: 0, username: 'remote-scheduler', role: 'scheduler' },
    config.ADMIN_JWT_SECRET,
    { expiresIn: '24h' }
  );

  const rules = await buildSchedulerRulesPayload();
  res.json({
    success: true,
    token,
    expiresIn: '24h',
    rules
  });
}));

// GET /api/admin/scheduler-pair/rules - Fetch live storage rules & credential readiness
router.get('/scheduler-pair/rules', adminAuth, asyncHandler(async (req, res) => {
  if (req.admin && req.admin.role === 'scheduler') {
    await dbRun('UPDATE ai_settings SET scheduler_last_connected_at = CURRENT_TIMESTAMP WHERE id = 1').catch(() => {});
  }
  const rules = await buildSchedulerRulesPayload();
  res.json({ success: true, pair_enabled: true, rules });
}));

module.exports = router;