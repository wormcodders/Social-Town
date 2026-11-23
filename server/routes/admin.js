const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const config = require('../config');
const { db, dbRun, dbGet, dbAll, testSupabase, initSupabase } = require('../db');
const { adminAuth } = require('../middleware/adminAuth');
const { asyncHandler } = require('../middleware/errors');
const aiService = require('../utils/aiService');
const aiWorker = require('../utils/aiBackgroundWorker');
const cloudStorage = require('../utils/cloudStorage');
const {
  adminLoginSchema: loginSchema,
  createSubjectSchema,
  updateSubjectSchema,
  sanitizeText,
  generateSafeBaseSlug,
} = require('../utils/security');

const router = express.Router();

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

  const { name, bio, avatar_url, country, age, is_featured } = validation.data;

  // Generate slug from name
  const slug = generateSafeBaseSlug(name);

  // Check if slug exists
  const existing = await dbGet('SELECT id FROM subjects WHERE slug = ?', [slug]);
  const finalSlug = existing ? `${slug}-${Date.now()}` : slug;

  const result = await dbRun(
    `INSERT INTO subjects (name, slug, bio, avatar_url, country, age, is_featured, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))`,
    [name, finalSlug, bio || null, avatar_url || null, country || '', age || null, is_featured ? 1 : 0]
  );

  const subject = await dbGet('SELECT * FROM subjects WHERE id = ?', [result.lastID]);

  // Pre-create folder on ImgLink for this profile if cloud storage is configured
  cloudStorage.createImgLinkAlbum(name).catch(e => {
    console.warn('[Admin Create Subject] ImgLink album pre-create:', e.message);
  });

  if (avatar_url) {
    aiWorker.queueAvatarDuplicationCheck(result.lastID);
  }

  res.status(201).json({ subject });
}));

// GET /api/admin/subjects - List all subjects (including inactive)
router.get('/subjects', adminAuth, asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, search, status, featured, dateRange, hasAvatar, sort = 'created_at', order = 'desc' } = req.query;
  const offset = (page - 1) * limit;

  let query = `
    SELECT s.*,
      u.username as creator_username,
      u.avatar_url as creator_avatar_url,
      (SELECT COUNT(*) FROM media WHERE subject_id = s.id) as media_count
    FROM subjects s
    LEFT JOIN users u ON u.id = s.user_id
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
  const allowedSortFields = ['created_at', 'name', 'updated_at', 'is_active', 'is_featured', 'media_count'];
  const sortField = allowedSortFields.includes(sort) ? sort : 'created_at';
  const sortOrder = order === 'asc' ? 'ASC' : 'DESC';
  query += ` ORDER BY ${sortField} ${sortOrder}`;

  // Pagination
  query += ' LIMIT ? OFFSET ?';
  params.push(parseInt(limit), offset);

  const subjects = await dbAll(query, params);

  // Get total count
  const { total } = await dbGet(countQuery, countParams.length > 0 ? countParams : []);

  res.json({
    subjects,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / limit),
    },
  });
}));

// GET /api/admin/subjects/:id - Get subject by ID
router.get('/subjects/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;

  const subject = await dbGet(`
    SELECT s.*,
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
    subject,
  });
}));

// PATCH /api/admin/subjects/:id - Update subject
router.patch('/subjects/:id', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const validation = updateSubjectSchema.safeParse(req.body);

  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { name, bio, avatar_url, country, age, is_featured, is_active } = validation.data;

  // Check subject exists
  const existing = await dbGet('SELECT id, avatar_url FROM subjects WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  // Build update query
  const updates = [];
  const values = [];

  if (name !== undefined) {
    updates.push('name = ?');
    values.push(name);
  }
  if (bio !== undefined) {
    updates.push('bio = ?');
    values.push(bio);
  }
  if (avatar_url !== undefined) {
    // If avatar is being removed or replaced, delete the old avatar from cloud/disk
    if (existing.avatar_url && existing.avatar_url !== avatar_url) {
      await cloudStorage.deleteAvatar(existing.avatar_url).catch(err => {
        console.warn(`[Subject PATCH] Error deleting old avatar ${existing.avatar_url}:`, err.message);
      });
    }
    updates.push('avatar_url = ?');
    values.push(avatar_url || null);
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

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  values.push(id);
  await dbRun(`UPDATE subjects SET ${updates.join(', ')} WHERE id = ?`, values);

  if (avatar_url !== undefined && avatar_url) {
    aiWorker.queueAvatarDuplicationCheck(id);
  }

  const subject = await dbGet('SELECT * FROM subjects WHERE id = ?', [id]);
  res.json({ subject });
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
    await cloudStorage.deleteAvatar(existing.avatar_url);
  }

  // 3. Delete media records and subject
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

// GET /api/admin/stats - Dashboard stats
router.get('/stats', adminAuth, asyncHandler(async (req, res) => {
  const usersCount = await dbGet('SELECT COUNT(*) as count FROM users');
  const subjectsCount = await dbGet('SELECT COUNT(*) as count FROM subjects WHERE is_active = 1');
  const mediaCount = await dbGet('SELECT COUNT(*) as count FROM media');
  const likesCount = await dbGet('SELECT COUNT(*) as count FROM likes');
  const commentsCount = await dbGet('SELECT COUNT(*) as count FROM comments');

  res.json({
    stats: {
      users: usersCount?.count || 0,
      subjects: subjectsCount?.count || 0,
      media: mediaCount?.count || 0,
      likes: likesCount?.count || 0,
      comments: commentsCount?.count || 0,
    },
  });
}));

// ============================================
// AVATAR UPLOAD ENDPOINTS
// ============================================

function handleAvatarUpload(req, folderName = null) {
  return new Promise((resolve, reject) => {
    const Busboy = require('busboy');
    const path = require('path');
    const { processImage, isValidImageType, convertToJpg } = require('../utils/upload');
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
      const isImage = isValidImageType(cleanMime) || validExts.includes(ext);

      if (!isImage) {
        parsingError = new Error('Invalid image type. Only JPG, PNG, GIF, WebP allowed.');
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

            // Automatically convert any image format to JPEG in memory first
            const { buffer: jpgBuffer, filename: jpgFilename, mimeType: jpgMime } = await convertToJpg(buffer, filename, {
              width: 400,
              height: 400,
              fit: 'cover',
              quality: 85
            });

            const settings = await aiService.getAISettings();
            if (settings.storage_provider === 'cloud') {
              try {
                const cloudResult = await cloudStorage.uploadImageToImgLink(jpgBuffer, jpgFilename, jpgMime, null, folderName);
                if (cloudResult && cloudResult.url) {
                  return resolveFile(cloudResult.url);
                }
              } catch (cloudErr) {
                console.warn('[Avatar Upload] ImgLink upload failed, falling back to local:', cloudErr.message);
              }
            }

            const result = await processImage(jpgBuffer, 'avatar', jpgFilename);
            resolveFile(result.url);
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
        const urls = await Promise.all(filePromises);
        if (!urls[0]) {
          return reject(new Error('No avatar file provided'));
        }
        resolve(urls[0]);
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
  const subject = await dbGet('SELECT id, name, avatar_url FROM subjects WHERE id = ?', [id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  const avatarUrl = await handleAvatarUpload(req, subject.name);
  if (subject.avatar_url && subject.avatar_url !== avatarUrl) {
    await cloudStorage.deleteAvatar(subject.avatar_url).catch(err => {
      console.warn(`[Avatar Upload] Error deleting previous avatar ${subject.avatar_url}:`, err.message);
    });
  }
  await dbRun('UPDATE subjects SET avatar_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [avatarUrl, id]);
  aiWorker.queueAvatarDuplicationCheck(id);
  res.json({ success: true, avatar_url: avatarUrl });
}));

// Delete avatar for an existing subject
router.delete('/subjects/:id/avatar', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT id, avatar_url FROM subjects WHERE id = ?', [id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  if (subject.avatar_url) {
    await cloudStorage.deleteAvatar(subject.avatar_url).catch(err => {
      console.warn(`[Avatar Delete] Error deleting avatar ${subject.avatar_url}:`, err.message);
    });
  }
  await dbRun('UPDATE subjects SET avatar_url = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);
  res.json({ success: true, message: 'Avatar deleted successfully' });
}));

// Upload avatar standalone (before subject is saved)
router.post('/upload-avatar', adminAuth, asyncHandler(async (req, res) => {
  const avatarUrl = await handleAvatarUpload(req);
  res.json({ success: true, avatar_url: avatarUrl });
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
  
  // Verify subject exists
  const subject = await dbGet('SELECT id, name FROM subjects WHERE id = ?', [id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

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
          let thumbUrl = '';
          let storageProvider = 'local';
          let externalId = '';

          const settings = await aiService.getAISettings();
          const useCloud = settings.storage_provider === 'cloud';

          if (isImage) {
            // Automatically convert any uploaded image to optimized JPEG in memory
            const { buffer: jpgBuffer, filename: jpgFilename, mimeType: jpgMime } = await convertToJpg(buffer, filename, {
              quality: 90
            });

            if (useCloud) {
              try {
                const cloudResult = await cloudStorage.uploadImageToImgLink(jpgBuffer, jpgFilename, jpgMime, null, subject?.name);
                originalUrl = cloudResult.url;
                thumbUrl = cloudResult.thumb_url;
                externalId = cloudResult.id || '';
                storageProvider = 'imglink';
              } catch (cloudErr) {
                console.warn('[Media Upload] ImgLink failed, falling back to local:', cloudErr.message);
              }
            }

            if (!originalUrl) {
              // Local fallback for images - saves as .jpg
              const original = await processImage(jpgBuffer, 'original', jpgFilename);
              const thumb = await processImage(jpgBuffer, 'thumb', jpgFilename);
              originalUrl = original.url;
              thumbUrl = thumb.url;
            }
          } else {
            // For video
            if (useCloud) {
              try {
                const catboxResult = await cloudStorage.uploadVideoToCatbox(buffer, filename);
                originalUrl = catboxResult.url;
                storageProvider = 'catbox';
                externalId = catboxResult.filename || '';

                // Generate poster thumbnail from first frame for video and upload to ImgLink
                try {
                  const { extractVideoFirstFrame } = require('../utils/aiService');
                  const thumbsDir = path.join(config.UPLOADS_DIR, 'thumbs');
                  if (!fs.existsSync(thumbsDir)) fs.mkdirSync(thumbsDir, { recursive: true });

                  const tempExt = path.extname(filename).toLowerCase() || '.mp4';
                  const tempVideoName = `upload_tmp_${Date.now()}${tempExt}`;
                  const tempVideoPath = path.join(thumbsDir, tempVideoName);
                  await fs.promises.writeFile(tempVideoPath, buffer);

                  const frameRes = extractVideoFirstFrame(tempVideoPath);
                  await fs.promises.unlink(tempVideoPath).catch(() => {});

                  if (frameRes && frameRes.filePath && fs.existsSync(frameRes.filePath)) {
                    const frameBuf = await fs.promises.readFile(frameRes.filePath);
                    const posterCloud = await cloudStorage.uploadImageToImgLink(frameBuf, path.basename(frameRes.filePath), 'image/jpeg', null, subject?.name);
                    thumbUrl = posterCloud.thumb_url || posterCloud.url || frameRes.url;
                  }
                } catch (pErr) {
                  console.warn('Video poster cloud upload error:', pErr.message);
                }
              } catch (catboxErr) {
                console.warn('[Media Upload] Catbox failed, falling back to local:', catboxErr.message);
              }
            }

            if (!originalUrl) {
              // Local fallback for video
              const ext = path.extname(filename).toLowerCase();
              const newFilename = generateFilename(filename, 'video-');
              const videoPath = path.join(config.UPLOADS_DIR, 'videos', newFilename);
              
              // Ensure videos directory exists
              const videosDir = path.join(config.UPLOADS_DIR, 'videos');
              if (!fs.existsSync(videosDir)) {
                fs.mkdirSync(videosDir, { recursive: true });
              }
              
              await fs.promises.writeFile(videoPath, buffer);
              originalUrl = `/uploads/videos/${newFilename}`;
              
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
          
          // Insert into database
          const result = await dbRun(
            `INSERT INTO media (subject_id, type, original_url, thumb_url, caption, sort_order, storage_provider, external_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
            [id, type, originalUrl, thumbUrl, '', sortOrder, storageProvider, externalId]
          );
          
          const media = await dbGet('SELECT * FROM media WHERE id = ?', [result.lastID]);
          files.push({ success: true, media });
          
        } catch (err) {
          console.error('Media processing error:', err);
          files.push({ error: `Failed to process: ${filename}` });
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
        
        res.json({
          uploaded: successes.map(f => f.media),
          errors,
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
  const offset = (page - 1) * limit;

  // Verify subject exists
  const subject = await dbGet('SELECT id, name FROM subjects WHERE id = ?', [id]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  const media = await dbAll(
    'SELECT * FROM media WHERE subject_id = ? ORDER BY sort_order ASC, created_at DESC LIMIT ? OFFSET ?',
    [id, parseInt(limit), offset]
  );

  const { total } = await dbGet('SELECT COUNT(*) as total FROM media WHERE subject_id = ?', [id]);

  res.json({
    media,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / limit),
    },
  });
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

  // Delete from database
  await dbRun('DELETE FROM media WHERE id = ?', [id]);

  let message = 'Media deleted successfully';
  if (delResult && !delResult.cloud_deleted && delResult.warning) {
    message = `Media deleted from platform. Note: ${delResult.warning}`;
  }

  res.json({ message, cloud_deleted: delResult ? delResult.cloud_deleted : true });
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

  // Base query with subject info
  let query = `
    SELECT m.*, s.name as subject_name, s.slug as subject_slug 
    FROM media m 
    LEFT JOIN subjects s ON m.subject_id = s.id
  `;
  let countQuery = 'SELECT COUNT(*) as total FROM media m LEFT JOIN subjects s ON m.subject_id = s.id';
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

  const media = await dbAll(query, params);

  // Get total count
  const countRow = await dbGet(countQuery, countParams.length > 0 ? countParams : []);
  const total = countRow?.total || 0;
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

  // Delete from database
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
      await cloudStorage.deleteAvatar(subject.avatar_url);
    }
  }

  // Delete media records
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
    const userSubjects = await dbAll('SELECT id, avatar_url FROM subjects WHERE user_id = ?', [uid]);
    for (const s of userSubjects) {
      const mediaList = await dbAll('SELECT * FROM media WHERE subject_id = ?', [s.id]);
      for (const m of mediaList) {
        await cloudStorage.deleteMediaItem(m).catch(() => {});
      }
      if (s.avatar_url) {
        await cloudStorage.deleteAvatar(s.avatar_url).catch(() => {});
      }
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

// GET /api/admin/users/:id/activity - Get user activity log
router.get('/users/:id/activity', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const limit = parseInt(req.query.limit) || 50;
  const offset = parseInt(req.query.offset) || 0;

  // Get user logins (graceful fallback if table doesn't exist)
  let logins = [];
  try {
    logins = await dbAll(`
      SELECT 'login' as type, 
             'Logged in' as description,
             created_at
      FROM user_sessions 
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `, [userId, limit, offset]);
  } catch (e) {
    logins = [];
  }

  // Get subject creations
  const subjects = await dbAll(`
    SELECT 'subject_create' as type,
           'Created subject "' || name || '"' as description,
           created_at
    FROM subjects
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT ? OFFSET ?
  `, [userId, limit, offset]);

  // Get media uploads
  const media = await dbAll(`
    SELECT 'media_upload' as type,
           'Uploaded media to "' || COALESCE(s.name, 'Unknown') || '"' as description,
           m.created_at
    FROM media m
    LEFT JOIN subjects s ON m.subject_id = s.id
    WHERE m.user_id = ?
    ORDER BY m.created_at DESC
    LIMIT ? OFFSET ?
  `, [userId, limit, offset]);

  // Combine and sort by date
  const activities = [...logins, ...subjects, ...media]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, limit);

  res.json({ activities, total: activities.length });
}));

// GET /api/admin/users/:id/media - Get user's media
router.get('/users/:id/media', adminAuth, asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const offset = (page - 1) * limit;

  const media = await dbAll(`
    SELECT 
      m.*,
      s.name as subject_name,
      s.slug as subject_slug
    FROM media m
    LEFT JOIN subjects s ON m.subject_id = s.id
    WHERE m.user_id = ?
    ORDER BY m.created_at DESC
    LIMIT ? OFFSET ?
  `, [userId, limit, offset]);

  const countResult = await dbGet(`
    SELECT COUNT(*) as total FROM media WHERE user_id = ?
  `, [userId]);

  const total = countResult?.total || 0;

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
      s.*,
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
  const userSubjects = await dbAll('SELECT id, avatar_url FROM subjects WHERE user_id = ?', [userId]);
  for (const s of userSubjects) {
    const mediaList = await dbAll('SELECT * FROM media WHERE subject_id = ?', [s.id]);
    for (const m of mediaList) {
      await cloudStorage.deleteMediaItem(m).catch(() => {});
    }
    if (s.avatar_url) {
      await cloudStorage.deleteAvatar(s.avatar_url).catch(() => {});
    }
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

// GET /api/admin/ai/settings - Get current AI configuration
router.get('/ai/settings', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  res.json({ settings });
}));

// POST /api/admin/ai/settings - Update AI configuration
router.post('/ai/settings', adminAuth, asyncHandler(async (req, res) => {
  const updated = await aiService.updateAISettings(req.body);
  res.json({ success: true, settings: updated });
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

  try {
    const payload = {
      model,
      messages: [
        { role: 'user', content: 'Respond with the single word "OK" to verify API connection.' }
      ],
      max_tokens: 10
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    const resp = await fetch(testUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return res.status(400).json({
        success: false,
        error: `LLM responded with HTTP ${resp.status} ${resp.statusText}: ${errText.slice(0, 200)}`
      });
    }

    const json = await resp.json();
    const reply = json.choices?.[0]?.message?.content || 'Connected successfully!';
    res.json({ success: true, message: `Connected to LLM successfully! Model reply: "${reply.trim()}"` });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: `Failed to connect to LLM at ${testUrl}: ${err.message}`
    });
  }
}));

// POST /api/admin/ai/test-face - Test Face API connectivity (Hugging Face Gradio or custom)
router.post('/ai/test-face', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const endpoint = (req.body.endpoint !== undefined ? req.body.endpoint : settings.face_api_endpoint || 'oxrynajtae/FaceComparision').trim();
  const apiKey = req.body.api_key !== undefined ? req.body.api_key : settings.face_api_key;

  const isHF = !endpoint || endpoint === 'oxrynajtae/FaceComparision' || endpoint.includes('FaceComparision') || endpoint.includes('hf.space');

  if (isHF) {
    try {
      const { Client } = await import('@gradio/client');
      const targetSpace = endpoint.includes('/') && !endpoint.startsWith('http') ? endpoint : 'oxrynajtae/FaceComparision';
      const client = await Client.connect(targetSpace, apiKey ? { hf_token: apiKey.trim() } : {});
      return res.json({
        success: true,
        message: `Connected to Hugging Face Space "${targetSpace}" successfully! Endpoints ready: /compare_faces, /detect_faces`,
        space: targetSpace,
        endpoints: ['/compare_faces', '/detect_faces']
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
    res.status(500).json({
      success: false,
      error: `Could not reach Face API at ${endpoint}: ${err.message}`
    });
  }
}));

// POST /api/admin/ai/analyze-avatar - Analyze avatar image with LLM to extract profile details
router.post('/ai/analyze-avatar', adminAuth, asyncHandler(async (req, res) => {
  let avatarUrl = req.body.avatar_url;

  // Support direct multipart upload if provided
  const contentType = req.headers['content-type'] || '';
  if (contentType.includes('multipart/form-data')) {
    avatarUrl = await handleAvatarUpload(req);
  }

  if (!avatarUrl) {
    return res.status(400).json({ error: 'Avatar image URL or file is required for analysis.' });
  }

  try {
    const analysis = await aiService.analyzeAvatarWithLLM(avatarUrl);
    res.json({
      success: true,
      avatar_url: avatarUrl,
      data: analysis
    });
  } catch (err) {
    console.error('Avatar analysis error:', err);
    res.status(500).json({
      success: false,
      error: err.message || 'Failed to analyze avatar with LLM'
    });
  }
}));

// GET /api/admin/ai/alerts - Get duplicate profile and media consistency alerts
router.get('/ai/alerts', adminAuth, asyncHandler(async (req, res) => {
  const alerts = await dbAll(`
    SELECT fm.*,
      s.name as subject_name, s.avatar_url as subject_avatar, s.uniqueness_score as subject_uniqueness,
      ms.name as matched_subject_name, ms.avatar_url as matched_subject_avatar, ms.uniqueness_score as matched_uniqueness,
      m.type as media_type, m.original_url as media_url, m.thumb_url as media_thumb
    FROM face_matches fm
    LEFT JOIN subjects s ON fm.subject_id = s.id
    LEFT JOIN subjects ms ON fm.matched_subject_id = ms.id
    LEFT JOIN media m ON fm.media_id = m.id
    WHERE fm.status != 'dismissed'
    ORDER BY fm.created_at DESC
    LIMIT 100
  `);

  const duplicates = alerts.filter(a => a.type === 'duplicate_profile');
  const mediaInconsistencies = alerts.filter(a => a.type === 'media_inconsistency');

  res.json({
    alerts,
    duplicates,
    mediaInconsistencies,
    total: alerts.length
  });
}));

// POST /api/admin/ai/alerts/:id/dismiss - Dismiss an alert
router.post('/ai/alerts/:id/dismiss', adminAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  await dbRun("UPDATE face_matches SET status = 'dismissed' WHERE id = ?", [id]);
  res.json({ success: true, message: 'Alert dismissed' });
}));

// POST /api/admin/ai/scan-duplicates - Trigger full duplication scan
router.post('/ai/scan-duplicates', adminAuth, asyncHandler(async (req, res) => {
  const result = await aiWorker.scanAllSubjectsForDuplicates();
  res.json({ success: true, message: `Started duplication check for ${result.enqueued} profiles in the background.` });
}));

// POST /api/admin/ai/scan-consistency - Trigger full media consistency scan
router.post('/ai/scan-consistency', adminAuth, asyncHandler(async (req, res) => {
  const result = await aiWorker.scanAllMediaForConsistency();
  res.json({ success: true, message: `Started consistency check for ${result.enqueued} media items in the background.` });
}));

// POST /api/admin/ai/test-imglink - Test ImgLink API Key
router.post('/ai/test-imglink', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const apiKey = req.body.api_key !== undefined ? req.body.api_key : settings.imglink_api_key;
  const result = await cloudStorage.testImgLinkConnection(apiKey);
  res.json(result);
}));

// POST /api/admin/ai/test-catbox - Test Catbox userhash
router.post('/ai/test-catbox', adminAuth, asyncHandler(async (req, res) => {
  const settings = await aiService.getAISettings();
  const userhash = req.body.userhash !== undefined ? req.body.userhash : settings.catbox_userhash;
  const result = await cloudStorage.testCatboxConnection(userhash);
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
      database_provider: 'supabase'
    });
    res.json({
      success: true,
      message: 'Supabase schema successfully synchronized and active as primary database!',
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
    accent_color: '#e1306c',
    footer_text: '© 2026 MediaShare'
  };
  res.json({
    success: true,
    settings: row ? { ...defaults, ...row } : defaults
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
    accent_color,
    footer_text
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
  const newAccentColor = accent_color !== undefined ? String(accent_color).trim() : (current?.accent_color || '#e1306c');
  const newFooterText = footer_text !== undefined ? String(footer_text).trim() || '© 2026 MediaShare' : (current?.footer_text || '© 2026 MediaShare');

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
      accent_color = ?,
      footer_text = ?,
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
    newAccentColor,
    newFooterText
  ]);

  const updated = await dbGet('SELECT * FROM ui_settings WHERE id = 1');
  res.json({
    success: true,
    message: 'UI Settings updated successfully',
    settings: updated
  });
}));

// POST /api/admin/ui-settings/icon - Upload App Icon
router.post('/ui-settings/icon', adminAuth, asyncHandler(async (req, res) => {
  let iconUrl = '';
  if (req.headers['content-type'] && req.headers['content-type'].includes('multipart/form-data')) {
    iconUrl = await handleAvatarUpload(req);
  } else if (req.body && req.body.icon_url) {
    iconUrl = req.body.icon_url;
  }

  if (!iconUrl) {
    return res.status(400).json({ error: 'App icon image file or URL is required' });
  }

  await dbRun('UPDATE ui_settings SET app_icon_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [iconUrl]);

  res.json({
    success: true,
    message: 'App icon updated successfully',
    app_icon_url: iconUrl
  });
}));

// POST /api/admin/ui-settings/reset-icon - Reset App Icon to Default
router.post('/ui-settings/reset-icon', adminAuth, asyncHandler(async (req, res) => {
  await dbRun("UPDATE ui_settings SET app_icon_url = '', updated_at = CURRENT_TIMESTAMP WHERE id = 1");
  res.json({
    success: true,
    message: 'App icon reset to default successfully',
    app_icon_url: ''
  });
}));

module.exports = router;