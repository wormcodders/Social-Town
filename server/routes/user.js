const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const config = require('../config');
const { db, dbRun, dbGet, dbAll, logSystemError } = require('../db');
const { userAuth, optionalAuth, getUserById } = require('../middleware/userAuth');
const asyncHandler = require('../middleware/errors').asyncHandler;
const aiService = require('../utils/aiService');
const aiWorker = require('../utils/aiBackgroundWorker');
const cloudStorage = require('../utils/cloudStorage');
const faceSearch = require('../utils/faceSearch');
const mailer = require('../utils/mailer');
const { resolveClientIp } = require('../utils/trafficAnalytics');
const {
  issuePasswordResetToken,
  findValidResetToken,
  consumeResetTokenAndUpdatePassword,
  checkForgotPasswordRateLimit,
} = require('../utils/passwordReset');
const {
  getSubjectCardColumns,
  getSubjectSafeColumns,
  getMediaPublicColumns,
  fetchPreviewMediaMap,
  invalidateCache
} = require('../utils/queryHelpers');
const {
  registerSchema,
  loginSchema,
  passwordChangeSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  updateProfileSchema,
  createSubjectSchema: createUserSubjectSchema,
  updateSubjectSchema: updateUserSubjectSchema,
  commentSchema,
  mediaCaptionSchema,
  normalizeEmail,
  sanitizeText,
  generateSafeBaseSlug,
  isSafeUrl,
} = require('../utils/security');

const router = express.Router();

/**
 * Record user session activity for admin activity logs without blocking auth flow.
 */
async function recordUserSession(userId, req) {
  try {
    const ipAddress = String(resolveClientIp(req) || '').slice(0, 100);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 500);
    await dbRun(
      `INSERT INTO user_sessions (user_id, ip_address, user_agent, created_at)
       VALUES (?, ?, ?, datetime('now'))`,
      [userId, ipAddress, userAgent]
    );
  } catch (err) {
    console.warn('[User Session] Failed to record session:', err.message);
  }
}

// POST /api/user/register
router.post('/register', asyncHandler(async (req, res) => {
  const validation = registerSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { username, email, password } = validation.data;
  const normalizedEmail = normalizeEmail(email);
  const trimmedUsername = username.trim();

  // Check if user already exists (case-insensitive)
  const existingUser = await dbGet(
    'SELECT id FROM users WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)',
    [normalizedEmail, trimmedUsername]
  );

  if (existingUser) {
    return res.status(409).json({ error: 'User with this email or username already exists' });
  }

  // Hash password
  const password_hash = await bcrypt.hash(password, 12);

  // Create user
  const result = await dbRun(
    `INSERT INTO users (username, email, password_hash, created_at)
     VALUES (?, ?, ?, datetime('now'))`,
    [trimmedUsername, normalizedEmail, password_hash]
  );

  const userId = result.lastID;

  // Generate JWT
  const token = jwt.sign(
    { id: userId, username: trimmedUsername, email: normalizedEmail },
    config.JWT_SECRET,
    { expiresIn: config.JWT_EXPIRES_IN }
  );

  // Set cookie
  res.cookie('user_token', token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  });

  await recordUserSession(userId, req);

  // Send welcome email (fail-open: delivery issues never block account creation)
  let emailSent = false;
  try {
    const baseUrl = await mailer.resolveEffectiveBaseUrl();
    const mailResult = await mailer.sendWelcomeEmail({
      to: normalizedEmail,
      username: trimmedUsername,
      baseUrl,
    });
    emailSent = Boolean(mailResult?.sent);
  } catch (mailErr) {
    console.warn('[User Register] Welcome email error:', mailErr.message);
    await logSystemError('mailjet', 'Welcome email exception', mailErr.message, '/api/user/register');
  }

  res.status(201).json({
    user: {
      id: userId,
      username: trimmedUsername,
      email: normalizedEmail,
    },
    token,
    email_sent: emailSent,
  });
}));

// POST /api/user/login
router.post('/login', asyncHandler(async (req, res) => {
  const validation = loginSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { email, password } = validation.data;
  const normalizedEmail = normalizeEmail(email);

  // Find user (case-insensitive email matching)
  const user = await dbGet(
    'SELECT * FROM users WHERE LOWER(email) = LOWER(?)',
    [normalizedEmail]
  );

  if (!user) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  // Verify password
  const validPassword = await bcrypt.compare(password, user.password_hash);
  if (!validPassword) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  // Enforce admin bans / account suspension
  if (Number(user.is_active) === 0 || String(user.status || '').trim().toLowerCase() === 'banned') {
    return res.status(403).json({ error: 'Your account has been suspended.' });
  }

  // Generate JWT
  const token = jwt.sign(
    { id: user.id, username: user.username, email: user.email },
    config.JWT_SECRET,
    { expiresIn: config.JWT_EXPIRES_IN }
  );

  // Set cookie
  res.cookie('user_token', token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  });

  await recordUserSession(user.id, req);

  res.json({
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      avatar_url: user.avatar_url,
      bio: user.bio,
    },
    token,
  });
}));

// POST /api/user/logout
router.post('/logout', (req, res) => {
  res.clearCookie('user_token');
  res.json({ message: 'Logged out successfully' });
});

// GET /api/user/me - Get current user
router.get('/me', userAuth, asyncHandler(async (req, res) => {
  const user = await getUserById(req.user.id);

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Get stats: media count from subjects user created
  const mediaCount = await dbGet(
    `SELECT COUNT(m.id) as count FROM media m 
     JOIN subjects s ON s.id = m.subject_id 
     WHERE s.user_id = ?`,
    [user.id]
  );

  const subjectsCount = await dbGet(
    'SELECT COUNT(*) as count FROM subjects WHERE user_id = ?',
    [user.id]
  );

  const followersCount = await dbGet(
    `SELECT COUNT(*) as count FROM follows WHERE following_id = ?`,
    [user.id]
  );

  const followingSubjectsCount = await dbGet(
    `SELECT COUNT(*) as count FROM subject_follows WHERE user_id = ?`,
    [user.id]
  );

  const followingCount = await dbGet(
    `SELECT COUNT(*) as count FROM follows WHERE follower_id = ?`,
    [user.id]
  );

  res.json({
    user: {
      ...user,
      media_count: mediaCount?.count || 0,
      subjects_count: subjectsCount?.count || 0,
      followers_count: followersCount?.count || 0,
      following_count: followingCount?.count || 0,
      following_subjects_count: followingSubjectsCount?.count || 0,
    },
  });
}));

// PATCH /api/user/me - Update current user
router.patch('/me', userAuth, asyncHandler(async (req, res) => {
  const validation = updateProfileSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { display_name, bio, avatar_url } = validation.data;

  // Build update query dynamically
  const updates = [];
  const values = [];

  if (display_name !== undefined) {
    updates.push('display_name = ?');
    values.push(display_name);
  }

  if (bio !== undefined) {
    updates.push('bio = ?');
    values.push(bio);
  }

  if (avatar_url !== undefined) {
    const current = await dbGet('SELECT avatar_url FROM users WHERE id = ?', [req.user.id]);
    if (current && current.avatar_url && current.avatar_url !== avatar_url) {
      await cloudStorage.deleteAvatar(current.avatar_url).catch(err => {
        console.warn(`[User Profile PATCH] Error deleting old avatar ${current.avatar_url}:`, err.message);
      });
    }
    updates.push('avatar_url = ?');
    values.push(avatar_url || null);
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  values.push(req.user.id);

  await dbRun(
    `UPDATE users SET ${updates.join(', ')} WHERE id = ?`,
    values
  );

  const user = await getUserById(req.user.id);
  res.json({ user });
}));

// POST /api/user/me/password & /api/user/password - Change password
const handlePasswordUpdate = asyncHandler(async (req, res) => {
  const validation = passwordChangeSchema.safeParse(req.body);
  if (!validation.success) {
    const errorMsg = validation.error.errors[0]?.message || 'Validation failed';
    return res.status(400).json({ error: errorMsg, details: validation.error.errors });
  }

  const { current_password, new_password } = validation.data;

  // Get user with password hash
  const user = await dbGet('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!user || !user.password_hash) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Verify current password
  const validPassword = await bcrypt.compare(current_password, user.password_hash);
  if (!validPassword) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  // Hash new password
  const newHash = await bcrypt.hash(new_password, 12);
  await dbRun(
    "UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?",
    [newHash, req.user.id]
  );

  res.json({ success: true, message: 'Password updated successfully' });
});

router.post('/me/password', userAuth, handlePasswordUpdate);
router.post('/password', userAuth, handlePasswordUpdate);

// POST /api/user/forgot-password - Request a password reset link via email (anti-enumeration)
const GENERIC_FORGOT_PASSWORD_MSG =
  'If an account with that email exists, we have sent a password reset link.';

router.post('/forgot-password', asyncHandler(async (req, res) => {
  const validation = forgotPasswordSchema.safeParse(req.body);
  if (!validation.success) {
    const errorMsg = validation.error.errors[0]?.message || 'Please enter a valid email address';
    return res.status(400).json({ error: errorMsg, details: validation.error.errors });
  }

  const normalizedEmail = normalizeEmail(validation.data.email);
  const limit = checkForgotPasswordRateLimit(req, normalizedEmail);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({
      error: `Too many reset requests. Please try again in ${limit.retryAfterSec} seconds.`,
      retry_after: limit.retryAfterSec,
    });
  }

  const user = await dbGet(
    'SELECT id, username, email, is_active FROM users WHERE LOWER(email) = LOWER(?)',
    [normalizedEmail]
  );

  if (user && Number(user.is_active) !== 0) {
    try {
      const requestedIp = resolveClientIp(req);
      const { rawToken, ttlMinutes } = await issuePasswordResetToken(user.id, { requestedIp });
      const baseUrl = await mailer.resolveEffectiveBaseUrl();
      const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

      await mailer.sendPasswordResetEmail({
        to: user.email,
        username: user.username,
        resetUrl,
        ttlMinutes,
      });
    } catch (err) {
      console.warn('[Forgot Password] Failed to process reset email:', err.message);
      await logSystemError('mailjet', 'Password reset email exception', err.message, '/api/user/forgot-password');
    }
  }

  res.json({
    success: true,
    message: GENERIC_FORGOT_PASSWORD_MSG,
  });
}));

// GET /api/user/reset-password/validate - Verify a password reset token without consuming it
router.get('/reset-password/validate', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const valid = await findValidResetToken(rawToken);
  if (!valid) {
    return res.status(400).json({
      valid: false,
      error: 'This password reset link is invalid or has expired.',
    });
  }
  res.json({ valid: true });
}));

// POST /api/user/reset-password - Consume a reset token and update the user's password
router.post('/reset-password', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const validation = resetPasswordSchema.safeParse(req.body);
  if (!validation.success) {
    const errorMsg = validation.error.errors[0]?.message || 'Validation failed';
    return res.status(400).json({ error: errorMsg, details: validation.error.errors });
  }

  const { token, new_password } = validation.data;
  const existingToken = await findValidResetToken(token);
  if (!existingToken) {
    return res.status(400).json({
      error: 'This password reset link is invalid or has expired.',
    });
  }

  const newHash = await bcrypt.hash(new_password, 12);
  const result = await consumeResetTokenAndUpdatePassword(token, newHash);

  if (!result.ok) {
    return res.status(400).json({
      error: 'This password reset link is invalid or has expired.',
    });
  }

  // Send password-changed confirmation email (fail-open)
  if (result.user?.email) {
    try {
      const baseUrl = await mailer.resolveEffectiveBaseUrl();
      await mailer.sendPasswordChangedEmail({
        to: result.user.email,
        username: result.user.username,
        baseUrl,
      });
    } catch (mailErr) {
      console.warn('[Reset Password] Confirmation email error:', mailErr.message);
      await logSystemError('mailjet', 'Password changed email exception', mailErr.message, '/api/user/reset-password');
    }
  }

  // Clear existing auth cookie on this browser so user signs in with the new password
  res.clearCookie('user_token');

  res.json({
    success: true,
    message: 'Your password has been reset. You can now sign in with your new password.',
  });
}));

// GET /api/user/likes - Get media liked by current user
router.get('/likes', userAuth, asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const offset = (page - 1) * limit;

  const likes = await dbAll(`
    SELECT 
      l.id as like_id,
      l.created_at,
      l.media_id,
      COALESCE(m.thumb_url, m.original_url) as thumb_path,
      m.caption,
      m.type as media_type,
      s.name as subject_name,
      s.slug as subject_slug
    FROM likes l
    JOIN media m ON m.id = l.media_id
    JOIN subjects s ON s.id = m.subject_id
    WHERE l.user_id = ?
    ORDER BY l.created_at DESC
    LIMIT ? OFFSET ?
  `, [req.user.id, limit, offset]);

  const total = await dbGet(`
    SELECT COUNT(*) as count 
    FROM likes l
    JOIN media m ON m.id = l.media_id
    WHERE l.user_id = ?
  `, [req.user.id]);

  res.json({
    likes,
    total: total?.count || 0,
    page,
    limit
  });
}));

// GET /api/user/comments - Get comments authored by current user
router.get('/comments', userAuth, asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const offset = (page - 1) * limit;

  const comments = await dbAll(`
    SELECT 
      c.id,
      c.content,
      c.created_at,
      c.media_id,
      COALESCE(m.thumb_url, m.original_url) as thumb_path,
      s.name as subject_name,
      s.slug as subject_slug
    FROM comments c
    JOIN media m ON m.id = c.media_id
    JOIN subjects s ON s.id = m.subject_id
    WHERE c.user_id = ?
    ORDER BY c.created_at DESC
    LIMIT ? OFFSET ?
  `, [req.user.id, limit, offset]);

  const total = await dbGet(`
    SELECT COUNT(*) as count 
    FROM comments c
    JOIN media m ON m.id = c.media_id
    WHERE c.user_id = ?
  `, [req.user.id]);

  res.json({
    comments,
    total: total?.count || 0,
    page,
    limit
  });
}));

// DELETE /api/user/comment/:id & /api/user/comments/:id - Delete a user's comment
const handleDeleteUserComment = asyncHandler(async (req, res) => {
  const commentId = parseInt(req.params.id);
  if (!commentId || isNaN(commentId)) {
    return res.status(400).json({ error: 'Invalid comment ID' });
  }

  const comment = await dbGet('SELECT * FROM comments WHERE id = ?', [commentId]);
  if (!comment) {
    return res.status(404).json({ error: 'Comment not found' });
  }

  if (comment.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'You are not authorized to delete this comment' });
  }

  await dbRun('DELETE FROM comments WHERE id = ?', [commentId]);
  invalidateCache('public:trending_banner');
  res.json({ success: true, message: 'Comment deleted successfully' });
});

router.delete('/comment/:id', userAuth, handleDeleteUserComment);
router.delete('/comments/:id', userAuth, handleDeleteUserComment);

// GET /api/user/media/:id/comments - Get comments for media
router.get('/media/:id/comments', asyncHandler(async (req, res) => {
  const mediaId = parseInt(req.params.id);
  const page = parseInt(req.query.page) || 1;
  const limit = 20;
  const offset = (page - 1) * limit;

  // Check if media exists
  const media = await dbGet('SELECT id FROM media WHERE id = ?', [mediaId]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  const comments = await dbAll(`
    SELECT c.id, c.content, c.content as text, c.created_at, c.user_id,
      COALESCE(u.username, c.guest_name, 'Viewer') as username,
      COALESCE(u.avatar_url, '/uploads/avatars/default.svg') as avatar_url
    FROM comments c
    LEFT JOIN users u ON u.id = c.user_id
    WHERE c.media_id = ?
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ? OFFSET ?
  `, [mediaId, limit, offset]);

  const total = await dbGet(
    'SELECT COUNT(*) as count FROM comments WHERE media_id = ?',
    [mediaId]
  );

  res.json({
    comments,
    pagination: {
      page,
      limit,
      total: total?.count || 0,
      pages: Math.ceil((total?.count || 0) / limit),
    },
  });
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

// POST /api/user/media/:id/comment & /api/user/media/:id/comments - Add a comment to media
const handleUserComment = asyncHandler(async (req, res) => {
  const mediaId = parseInt(req.params.id);
  const rawContent = (req.body.text || req.body.content || '').trim();
  const validation = commentSchema.safeParse({ content: rawContent });
  if (!validation.success) {
    const errorMsg = validation.error.errors[0]?.message || 'Invalid comment content';
    return res.status(400).json({ error: errorMsg, details: validation.error.errors });
  }
  const text = validation.data.content;

  // Check if media exists
  const media = await dbGet('SELECT id FROM media WHERE id = ?', [mediaId]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  const userId = req.user?.id || null;
  let username = '';
  let avatarUrl = '/uploads/avatars/default.svg';

  if (userId) {
    const u = await getUserById(userId);
    if (u) {
      username = u.username;
      avatarUrl = u.avatar_url || '/uploads/avatars/default.svg';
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
    username = guestName;
  }

  // Create comment
  const result = await dbRun(
    'INSERT INTO comments (user_id, media_id, guest_name, content) VALUES (?, ?, ?, ?)',
    [userId, mediaId, userId ? null : username, text]
  );

  const commentId = result.lastID;
  invalidateCache('public:trending_banner');
  const countRow = await dbGet('SELECT COUNT(*) as count FROM comments WHERE media_id = ?', [mediaId]);

  const comment = {
    id: commentId,
    media_id: mediaId,
    user_id: userId,
    username,
    avatar_url: avatarUrl,
    content: text,
    text,
    created_at: new Date().toISOString()
  };

  res.status(201).json({ comment, comment_count: countRow?.count || 1 });
});

router.post('/media/:id/comment', optionalAuth, handleUserComment);
router.post('/media/:id/comments', optionalAuth, handleUserComment);

// DELETE /api/user/media/:id/comment/:commentId - Delete a comment
router.delete('/media/:id/comment/:commentId', userAuth, asyncHandler(async (req, res) => {
  const { id: mediaId, commentId } = req.params;
  const userId = req.user.id;

  // Check if comment exists and belongs to user
  const comment = await dbGet(
    'SELECT id, user_id FROM comments WHERE id = ? AND media_id = ?',
    [commentId, mediaId]
  );

  if (!comment) {
    return res.status(404).json({ error: 'Comment not found' });
  }

  if (comment.user_id !== userId) {
    return res.status(403).json({ error: 'You can only delete your own comments' });
  }

  await dbRun('DELETE FROM comments WHERE id = ?', [commentId]);
  invalidateCache('public:trending_banner');

  res.json({ message: 'Comment deleted successfully' });
}));

// GET /api/user/:id - Get user by ID
router.get('/:id', optionalAuth, asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  if (!id || isNaN(Number(id))) {
    return next();
  }

  const user = await dbGet(
    'SELECT id, username, avatar_url, bio, created_at FROM users WHERE id = ?',
    [id]
  );

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Get stats
  const mediaCount = await dbGet(
    'SELECT COUNT(*) as count FROM media WHERE user_id = ?',
    [id]
  );

  const followersCount = await dbGet(
    'SELECT COUNT(*) as count FROM follows WHERE following_id = ?',
    [id]
  );

  const followingCount = await dbGet(
    'SELECT COUNT(*) as count FROM follows WHERE follower_id = ?',
    [id]
  );

  // Check if current user is following this user
  let is_following = false;
  if (req.user) {
    const follow = await dbGet(
      'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
      [req.user.id, id]
    );
    is_following = !!follow;
  }

  res.json({
    user: {
      ...user,
      media_count: mediaCount?.count || 0,
      followers_count: followersCount?.count || 0,
      following_count: followingCount?.count || 0,
      is_following,
    },
  });
}));

// POST /api/user/:id/follow - Follow a user
router.post('/:id/follow', userAuth, asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  if (!id || isNaN(Number(id))) return next();
  const followerId = req.user.id;
  const followingId = parseInt(id);

  // Can't follow yourself
  if (followerId === followingId) {
    return res.status(400).json({ error: 'You cannot follow yourself' });
  }

  // Check if target user exists
  const targetUser = await dbGet('SELECT id FROM users WHERE id = ?', [followingId]);
  if (!targetUser) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Check if already following
  const existingFollow = await dbGet(
    'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
    [followerId, followingId]
  );

  if (existingFollow) {
    return res.status(409).json({ error: 'You are already following this user' });
  }

  // Create follow relationship
  await dbRun(
    'INSERT INTO follows (follower_id, following_id) VALUES (?, ?)',
    [followerId, followingId]
  );

  res.status(201).json({ message: 'Successfully followed user' });
}));

// DELETE /api/user/:id/follow - Unfollow a user
router.delete('/:id/follow', userAuth, asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  if (!id || isNaN(Number(id))) return next();
  const followerId = req.user.id;
  const followingId = parseInt(id);

  // Check if following
  const existingFollow = await dbGet(
    'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
    [followerId, followingId]
  );

  if (!existingFollow) {
    return res.status(404).json({ error: 'You are not following this user' });
  }

  // Remove follow relationship
  await dbRun(
    'DELETE FROM follows WHERE follower_id = ? AND following_id = ?',
    [followerId, followingId]
  );

  res.json({ message: 'Successfully unfollowed user' });
}));

// GET /api/user/:id/followers - Get user's followers
router.get('/:id/followers', asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  if (!id || isNaN(Number(id))) return next();
  const page = parseInt(req.query.page) || 1;
  const limit = 20;
  const offset = (page - 1) * limit;

  const followers = await dbAll(
    `SELECT u.id, u.username,  u.avatar_url, u.bio
     FROM follows f
     JOIN users u ON f.follower_id = u.id
     WHERE f.following_id = ?
     ORDER BY f.created_at DESC
     LIMIT ? OFFSET ?`,
    [id, limit, offset]
  );

  const total = await dbGet(
    'SELECT COUNT(*) as count FROM follows WHERE following_id = ?',
    [id]
  );

  res.json({
    followers,
    pagination: {
      page,
      limit,
      total: total?.count || 0,
      pages: Math.ceil((total?.count || 0) / limit),
    },
  });
}));

// GET /api/user/:id/following - Get users that this user follows
router.get('/:id/following', asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  if (!id || isNaN(Number(id))) return next();
  const page = parseInt(req.query.page) || 1;
  const limit = 20;
  const offset = (page - 1) * limit;

  const following = await dbAll(
    `SELECT u.id, u.username,  u.avatar_url, u.bio
     FROM follows f
     JOIN users u ON f.following_id = u.id
     WHERE f.follower_id = ?
     ORDER BY f.created_at DESC
     LIMIT ? OFFSET ?`,
    [id, limit, offset]
  );

  const total = await dbGet(
    'SELECT COUNT(*) as count FROM follows WHERE follower_id = ?',
    [id]
  );

  res.json({
    following,
    pagination: {
      page,
      limit,
      total: total?.count || 0,
      pages: Math.ceil((total?.count || 0) / limit),
    },
  });
}));

// GET /api/user/media/:id/like - Check if user liked media and get count
router.get('/media/:id/like', userAuth, asyncHandler(async (req, res) => {
  const mediaId = parseInt(req.params.id);
  const userId = req.user.id;

  // Check if media exists
  const media = await dbGet('SELECT id FROM media WHERE id = ?', [mediaId]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  // Check if user liked this media
  const existingLike = await dbGet(
    'SELECT id FROM likes WHERE user_id = ? AND media_id = ?',
    [userId, mediaId]
  );

  // Get total like count
  const likeCount = await dbGet(
    'SELECT COUNT(*) as count FROM likes WHERE media_id = ?',
    [mediaId]
  );

  res.json({
    liked: !!existingLike,
    count: likeCount?.count || 0,
  });
}));

// POST /api/user/media/:id/like - Like a media item (supports user or session)
router.post('/media/:id/like', optionalAuth, asyncHandler(async (req, res) => {
  const mediaId = parseInt(req.params.id);
  const media = await dbGet('SELECT id FROM media WHERE id = ?', [mediaId]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  let sessionId = req.cookies.viewer_id;
  if (!sessionId && !req.user?.id) {
    sessionId = 'v_' + Math.random().toString(36).substring(2, 12) + Date.now().toString(36);
    res.cookie('viewer_id', sessionId, { maxAge: 365 * 24 * 60 * 60 * 1000, httpOnly: true, sameSite: 'lax' });
  }

  const userId = req.user?.id || null;

  // Check if already liked
  let existingLike;
  if (userId) {
    existingLike = await dbGet('SELECT id FROM likes WHERE user_id = ? AND media_id = ?', [userId, mediaId]);
  } else {
    existingLike = await dbGet('SELECT id FROM likes WHERE session_id = ? AND media_id = ?', [sessionId, mediaId]);
  }

  if (existingLike) {
    const likeCount = await dbGet('SELECT COUNT(*) as count FROM likes WHERE media_id = ?', [mediaId]);
    return res.json({
      message: 'Already liked this media',
      liked: true,
      like_count: likeCount?.count || 0,
    });
  }

  // Create like
  await dbRun(
    'INSERT INTO likes (user_id, session_id, media_id) VALUES (?, ?, ?)',
    [userId, sessionId, mediaId]
  );
  invalidateCache('public:trending_banner');

  const likeCount = await dbGet('SELECT COUNT(*) as count FROM likes WHERE media_id = ?', [mediaId]);

  res.status(201).json({
    message: 'Media liked successfully',
    liked: true,
    like_count: likeCount?.count || 0,
  });
}));

// DELETE /api/user/media/:id/like - Unlike a media item
router.delete('/media/:id/like', optionalAuth, asyncHandler(async (req, res) => {
  const mediaId = parseInt(req.params.id);
  const media = await dbGet('SELECT id FROM media WHERE id = ?', [mediaId]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  const sessionId = req.cookies.viewer_id;
  const userId = req.user?.id || null;

  if (userId) {
    await dbRun('DELETE FROM likes WHERE user_id = ? AND media_id = ?', [userId, mediaId]);
  } else if (sessionId) {
    await dbRun('DELETE FROM likes WHERE session_id = ? AND media_id = ?', [sessionId, mediaId]);
  }
  invalidateCache('public:trending_banner');

  const likeCount = await dbGet('SELECT COUNT(*) as count FROM likes WHERE media_id = ?', [mediaId]);

  res.json({
    message: 'Media unliked successfully',
    liked: false,
    like_count: likeCount?.count || 0,
  });
}));

// ============================================
// SUBJECT FOLLOW ENDPOINTS
// ============================================

// GET /api/user/subjects/:id/follow - Check if user follows subject
router.get('/subjects/:id/follow', userAuth, asyncHandler(async (req, res) => {
  const subjectId = parseInt(req.params.id);
  const userId = req.user.id;

  // Check if subject exists
  const subject = await dbGet('SELECT id FROM subjects WHERE id = ?', [subjectId]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  // Check if user follows this subject
  const existingFollow = await dbGet(
    'SELECT id FROM subject_follows WHERE user_id = ? AND subject_id = ?',
    [userId, subjectId]
  );

  // Get follower count
  const followerCount = await dbGet(
    'SELECT COUNT(*) as count FROM subject_follows WHERE subject_id = ?',
    [subjectId]
  );

  res.json({
    following: !!existingFollow,
    follower_count: followerCount?.count || 0,
  });
}));

// POST /api/user/subjects/:id/follow - Follow a subject
router.post('/subjects/:id/follow', userAuth, asyncHandler(async (req, res) => {
  const subjectId = parseInt(req.params.id);
  const userId = req.user.id;

  // Check if subject exists
  const subject = await dbGet('SELECT id FROM subjects WHERE id = ?', [subjectId]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  // Check if already following
  const existingFollow = await dbGet(
    'SELECT id FROM subject_follows WHERE user_id = ? AND subject_id = ?',
    [userId, subjectId]
  );

  if (existingFollow) {
    return res.status(409).json({ error: 'You are already following this subject' });
  }

  // Create follow relationship
  await dbRun(
    'INSERT INTO subject_follows (user_id, subject_id) VALUES (?, ?)',
    [userId, subjectId]
  );

  // Get updated follower count
  const followerCount = await dbGet(
    'SELECT COUNT(*) as count FROM subject_follows WHERE subject_id = ?',
    [subjectId]
  );

  res.status(201).json({
    message: 'Successfully followed subject',
    following: true,
    follower_count: followerCount?.count || 0,
  });
}));

// DELETE /api/user/subjects/:id/follow - Unfollow a subject
router.delete('/subjects/:id/follow', userAuth, asyncHandler(async (req, res) => {
  const subjectId = parseInt(req.params.id);
  const userId = req.user.id;

  // Check if subject exists
  const subject = await dbGet('SELECT id FROM subjects WHERE id = ?', [subjectId]);
  if (!subject) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  // Check if following
  const existingFollow = await dbGet(
    'SELECT id FROM subject_follows WHERE user_id = ? AND subject_id = ?',
    [userId, subjectId]
  );

  if (!existingFollow) {
    return res.status(404).json({ error: 'You are not following this subject' });
  }

  // Remove follow relationship
  await dbRun(
    'DELETE FROM subject_follows WHERE user_id = ? AND subject_id = ?',
    [userId, subjectId]
  );

  // Get updated follower count
  const followerCount = await dbGet(
    'SELECT COUNT(*) as count FROM subject_follows WHERE subject_id = ?',
    [subjectId]
  );

  res.json({
    message: 'Successfully unfollowed subject',
    following: false,
    follower_count: followerCount?.count || 0,
  });
}));

// GET /api/user/subjects/following - Get subjects the user follows
router.get('/subjects/following', userAuth, asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const page = parseInt(req.query.page) || 1;
  const limit = 20;
  const offset = (page - 1) * limit;

  const [subjects, total] = await Promise.all([
    dbAll(`
      SELECT ${getSubjectCardColumns('s')}, 
        COUNT(DISTINCT m.id) as media_count,
        (SELECT COUNT(*) FROM subject_follows WHERE subject_id = s.id) as follower_count
      FROM subject_follows sf
      JOIN subjects s ON s.id = sf.subject_id
      LEFT JOIN media m ON m.subject_id = s.id
      WHERE sf.user_id = ?
      GROUP BY s.id, sf.created_at
      ORDER BY sf.created_at DESC
      LIMIT ? OFFSET ?
    `, [userId, limit, offset]),
    dbGet(
      'SELECT COUNT(*) as count FROM subject_follows WHERE user_id = ?',
      [userId]
    )
  ]);

  res.json({
    subjects,
    pagination: {
      page,
      limit,
      total: Number(total?.count || 0),
      pages: Math.ceil(Number(total?.count || 0) / limit),
    },
  });
}));

// ============================================
// USER AVATAR & DASHBOARD MANAGEMENT ENDPOINTS
// ============================================

function parseAvatarUpload(req, folderName = null, options = {}) {
  const returnDetails = Boolean(options.returnDetails);
  const resolveValue = (url, accountId = '') => (returnDetails ? { url, imglink_account_id: accountId || '' } : url);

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
                const cloudResult = await cloudStorage.uploadImageToImgLink(
                  jpgBuffer,
                  jpgFilename,
                  jpgMime,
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
                console.error('[User Avatar Upload] ImgLink upload failed after 3 retries:', cloudErr.message);
                logSystemError('upload', `User avatar upload failed on ImgLink after 3 retries: ${cloudErr.message}`, { filename, error: cloudErr.message }, req.originalUrl || '/api/user/avatar');
                const errOut = new Error(`Avatar upload failed on ImgLink after 3 retries: ${cloudErr.message}`);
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
              const result = await processImage(jpgBuffer, 'avatar', jpgFilename);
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

function parseUserMediaUpload(req, subjectId, userId, folderName = null, imglinkCtx = null) {
  const { processImage, isValidImageType, isValidVideoType, generateFilename, convertToJpg } = require('../utils/upload');
  const Busboy = require('busboy');
  const path = require('path');
  const fs = require('fs');

  return new Promise((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: { files: 20, fileSize: 100 * 1024 * 1024 }
    });

    const files = [];
    const filePromises = [];
    let fileCount = 0;
    const maxFiles = 20;
    let fieldCaption = '';

    bb.on('field', (fieldname, val) => {
      if (fieldname === 'caption') fieldCaption = sanitizeText(val, 1000);
    });

    bb.on('file', (fieldname, file, info) => {
      const { filename, mimeType } = info;
      if (fileCount >= maxFiles || !filename) {
        file.resume();
        return;
      }

      const chunks = [];
      file.on('data', chunk => chunks.push(chunk));

      const filePromise = new Promise(resolveFile => {
        file.on('end', async () => {
          const buffer = Buffer.concat(chunks);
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

            const settings = await aiService.getAISettings();
            const useCloud = settings.storage_provider === 'cloud';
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
                    imglinkCtx?.folderName || folderName,
                    3,
                    {
                      accountId: imglinkCtx?.accountId || null,
                      subjectId,
                      itemType: 'media',
                      recordAssetAccount: false
                    }
                  );
                  originalUrl = cloudResult.url;
                  thumbUrl = cloudResult.thumb_url;
                  externalId = cloudResult.id || '';
                  storageProvider = 'imglink';
                  imglinkAccountId = cloudResult.imglink_account_id || imglinkCtx?.accountId || '';
                } catch (cloudErr) {
                  const errMsg = `Image upload failed for "${filename}" on ImgLink after 3 retries: ${cloudErr.message}`;
                  console.error(`[User Media Upload] ${errMsg}`);
                  logSystemError('upload', errMsg, { filename, error: cloudErr.message }, `/api/user/my-subjects/${subjectId}/media`);
                  files.push({
                    error: errMsg,
                    filename,
                    isRateLimit: Boolean(cloudErr.isRateLimit || cloudErr.statusCode === 429),
                    statusCode: cloudErr.statusCode || 400,
                    imglink_account_id: cloudErr.imglink_account_id || imglinkCtx?.accountId || ''
                  });
                  fileCount++;
                  resolveFile();
                  return;
                }
              } else {
                const original = await processImage(jpgBuffer, 'original', jpgFilename);
                const thumb = await processImage(jpgBuffer, 'thumb', jpgFilename);
                originalUrl = original.url;
                thumbUrl = thumb.url;
                storageProvider = 'local';
              }
            } else {
              if (useCloud) {
                const dualRes = await cloudStorage.uploadVideoDual(
                  buffer,
                  filename,
                  mimeType || 'video/mp4',
                  imglinkCtx?.folderName || folderName,
                  {
                    imglinkAccountId: imglinkCtx?.accountId || null,
                    imglinkFolderName: imglinkCtx?.folderName || folderName,
                    subjectId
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
                imglinkAccountId = dualRes.thumb_url ? (dualRes.imglink_account_id || imglinkCtx?.accountId || '') : '';
                fileSize = dualRes.file_size || buffer.length;
                streamtapeStatus = dualRes.streamtape_status;
                catboxStatus = dualRes.catbox_status;

                // Never create any local copy (video or thumbnail) when cloud storage is enabled
                if (streamtapeStatus === 'failed' && catboxStatus === 'failed') {
                  const errMsg = `Video upload failed for "${filename}" on both Streamtape & Catbox.moe after 3 retries.`;
                  console.error(`[User Media Upload] ${errMsg}`);
                  logSystemError('upload', errMsg, { filename, streamtapeError: dualRes.streamtape_error, catboxError: dualRes.catbox_error }, `/api/user/my-subjects/${subjectId}/media`);
                  files.push({ error: errMsg, filename });
                  fileCount++;
                  resolveFile();
                  return;
                }

                if (streamtapeStatus === 'ready' && catboxStatus === 'failed') {
                  // Keep Streamtape upload; report Catbox error (user can upload from computer via Retry Catbox)
                  warning = `Video uploaded to Streamtape, but Catbox.moe failed after 3 retries (${dualRes.catbox_error || 'Upload error'}). Broken Catbox link discarded — retry from Media Preview using your computer.`;
                  logSystemError('upload', warning, { filename, streamtapeId, catboxError: dualRes.catbox_error }, `/api/user/my-subjects/${subjectId}/media`);
                }

                if (streamtapeStatus === 'failed' && catboxStatus === 'ready') {
                  warning = `Video uploaded to Catbox.moe, but Streamtape failed after 3 retries (${dualRes.streamtape_error || 'Upload error'}).`;
                  logSystemError('upload', warning, { filename, streamtapeError: dualRes.streamtape_error, catboxUrl: backupUrl }, `/api/user/my-subjects/${subjectId}/media`);
                }
              } else {
                const ext = path.extname(filename).toLowerCase();
                const newFilename = generateFilename(filename, 'video-');
                const videosDir = path.join(config.UPLOADS_DIR, 'videos');
                if (!fs.existsSync(videosDir)) {
                  fs.mkdirSync(videosDir, { recursive: true });
                }
                const videoPath = path.join(videosDir, newFilename);
                await fs.promises.writeFile(videoPath, buffer);
                originalUrl = `/uploads/videos/${newFilename}`;
                localPath = originalUrl;
                storageProvider = 'local';
                streamtapeStatus = 'none';
                catboxStatus = 'none';

                const { generateVideoPoster } = require('../utils/thumbs');
                const posterFilename = newFilename.replace(ext, '.jpg');
                const posterPath = path.join(config.UPLOADS_DIR, 'thumbs', posterFilename);
                const posterGenerated = await generateVideoPoster(videoPath, posterPath);
                thumbUrl = posterGenerated ? `/uploads/thumbs/${posterFilename}` : '';
              }
            }

            const maxOrder = await dbGet(
              'SELECT MAX(sort_order) as max_order FROM media WHERE subject_id = ?',
              [subjectId]
            );
            const sortOrder = (maxOrder?.max_order || 0) + 1 + fileCount;

            const result = await dbRun(
              `INSERT INTO media (subject_id, user_id, type, original_url, backup_url, streamtape_id, catbox_id, streamtape_url, thumb_url, caption, sort_order, storage_provider, external_id, imglink_account_id, file_size, local_path, streamtape_status, catbox_status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
              [subjectId, userId, type, originalUrl, backupUrl, streamtapeId, catboxId, streamtapeUrl, thumbUrl, fieldCaption, sortOrder, storageProvider, externalId, imglinkAccountId, fileSize, localPath || '', streamtapeStatus || '', catboxStatus || '']
            );

            const media = await dbGet('SELECT * FROM media WHERE id = ?', [result.lastID]);
            files.push({ success: true, media, warning });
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

    let isDone = false;
    async function finish() {
      if (isDone) return;
      isDone = true;
      await Promise.all(filePromises);
      resolve(files);
    }

    bb.on('finish', finish);
    bb.on('close', finish);
    bb.on('error', err => reject(err));

    req.pipe(bb);
  });
}

async function generateUniqueSubjectSlug(name) {
  let baseSlug = generateSafeBaseSlug(name);
  let slug = baseSlug;
  let counter = 1;

  while (true) {
    const existing = await dbGet('SELECT id FROM subjects WHERE slug = ?', [slug]);
    if (!existing) {
      return slug;
    }
    counter++;
    slug = `${baseSlug}-${counter}`;
  }
}

// POST /api/user/avatar & /api/user/me/avatar - Upload user avatar
router.post(['/avatar', '/me/avatar'], userAuth, asyncHandler(async (req, res) => {
  const current = await dbGet('SELECT avatar_url FROM users WHERE id = ?', [req.user.id]);
  const uploadRes = await parseAvatarUpload(req, 'Avatars', {
    returnDetails: true,
    recordAssetAccount: true
  });
  const avatarUrl = uploadRes.url;
  if (current && current.avatar_url && current.avatar_url !== avatarUrl) {
    await cloudStorage.deleteAvatar(current.avatar_url).catch(err => {
      console.warn(`[User Avatar] Error deleting old avatar ${current.avatar_url}:`, err.message);
    });
  }
  await dbRun('UPDATE users SET avatar_url = ? WHERE id = ?', [avatarUrl, req.user.id]);
  const user = await getUserById(req.user.id);
  res.json({ success: true, avatar_url: avatarUrl, imglink_account_id: uploadRes.imglink_account_id || '', user });
}));

// DELETE /api/user/avatar - Remove user avatar
router.delete('/avatar', userAuth, asyncHandler(async (req, res) => {
  const current = await dbGet('SELECT avatar_url FROM users WHERE id = ?', [req.user.id]);
  if (current && current.avatar_url) {
    await cloudStorage.deleteAvatar(current.avatar_url).catch(err => {
      console.warn(`[User Avatar Delete] Error deleting old avatar ${current.avatar_url}:`, err.message);
    });
  }
  await dbRun("UPDATE users SET avatar_url = '' WHERE id = ?", [req.user.id]);
  const user = await getUserById(req.user.id);
  res.json({ success: true, avatar_url: '', user });
}));

// ============================================
// USER-CREATED PROFILES (SUBJECTS) ENDPOINTS
// ============================================

// POST /api/user/subjects - Create a new profile/subject
router.post('/subjects', userAuth, asyncHandler(async (req, res) => {
  const validation = createUserSubjectSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { name, bio, avatar_url, country, age } = validation.data;
  const slug = await generateUniqueSubjectSlug(name);

  // Pin this profile permanently to one ImgLink account and lock its folder name
  const avatarAccountId = avatar_url ? await cloudStorage.lookupImgLinkAssetAccount(avatar_url) : '';
  const assignedAccount = await cloudStorage.selectImgLinkAccountForNewProfile(avatarAccountId || null);
  const pinnedAccountId = assignedAccount?.id || avatarAccountId || '';

  const cleanAvatarUrl = avatar_url ? String(avatar_url).trim() : '';
  const hasAvatar = Boolean(cleanAvatarUrl);

  const result = await dbRun(
    `INSERT INTO subjects (slug, name, bio, avatar_url, country, age, user_id, is_active, imglink_account_id, imglink_folder_name, uniqueness_score, duplicate_match_percent, avatar_face_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [
      slug,
      name,
      bio || '',
      cleanAvatarUrl,
      country || '',
      age || null,
      req.user.id,
      pinnedAccountId,
      name,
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
        console.warn('[User Create Subject] ImgLink album pre-create:', e.message);
      });
  }

  // Calculate uniqueness score for new subject avatar
  if (avatar_url) {
    aiWorker.queueAvatarDuplicationCheck(result.lastID);
  }

  res.status(201).json({
    success: true,
    message: 'Profile created successfully and published to Universal Dashboard',
    subject,
  });
}));

// GET /api/user/my-subjects - List all profiles created by current user
router.get('/my-subjects', userAuth, asyncHandler(async (req, res) => {
  const subjects = await dbAll(`
    SELECT ${getSubjectSafeColumns('s')},
      COUNT(DISTINCT m.id) as media_count,
      (SELECT COUNT(*) FROM subject_follows WHERE subject_id = s.id) as follower_count,
      (SELECT COUNT(*) FROM likes l JOIN media m2 ON m2.id = l.media_id WHERE m2.subject_id = s.id) as total_likes
    FROM subjects s
    LEFT JOIN media m ON m.subject_id = s.id
    WHERE s.user_id = ?
    GROUP BY s.id
    ORDER BY s.created_at DESC
  `, [req.user.id]);

  const subjectIds = subjects.map(s => s.id);
  const previewMap = await fetchPreviewMediaMap(subjectIds, 6, { includeBackup: false, includeCreatedAt: true });
  for (const s of subjects) {
    s.recent_media = previewMap[s.id] || [];
  }

  res.json({ subjects });
}));

// GET /api/user/my-subjects/:id - Get specific profile created by current user
router.get('/my-subjects/:id', userAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet(
    `SELECT ${getSubjectSafeColumns('s')},
      COUNT(DISTINCT m.id) as media_count,
      (SELECT COUNT(*) FROM subject_follows WHERE subject_id = s.id) as follower_count,
      (SELECT COUNT(*) FROM likes l JOIN media m2 ON m2.id = l.media_id WHERE m2.subject_id = s.id) as total_likes
    FROM subjects s
    LEFT JOIN media m ON m.subject_id = s.id
    WHERE s.id = ? AND s.user_id = ?
    GROUP BY s.id`,
    [id, req.user.id]
  );

  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
  }

  res.json({ subject });
}));

// PATCH /api/user/my-subjects/:id - Update profile created by current user
router.patch('/my-subjects/:id', userAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
  }

  const validation = updateUserSubjectSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({ error: 'Validation failed', details: validation.error.errors });
  }

  const { name, bio, avatar_url, country, age } = validation.data;
  const updates = [];
  const values = [];

  if (name !== undefined) {
    updates.push('name = ?');
    values.push(name);
    if (!subject.imglink_folder_name) {
      updates.push('imglink_folder_name = ?');
      values.push(name);
    }
  }
  if (bio !== undefined) {
    updates.push('bio = ?');
    values.push(bio);
  }
  if (avatar_url !== undefined) {
    const nextAvatarUrl = avatar_url ? String(avatar_url).trim() : null;
    const prevAvatarUrl = subject.avatar_url ? String(subject.avatar_url).trim() : null;
    if (prevAvatarUrl !== nextAvatarUrl) {
      if (prevAvatarUrl) {
        await cloudStorage.deleteAvatar(prevAvatarUrl, {
          accountId: subject.imglink_account_id || null,
          subjectId: subject.id
        }).catch(err => {
          console.warn(`[User Subject PATCH] Error deleting old avatar ${prevAvatarUrl}:`, err.message);
        });
      }
      if (nextAvatarUrl) {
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
    values.push(country);
  }
  if (age !== undefined) {
    updates.push('age = ?');
    values.push(age);
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  updates.push("updated_at = datetime('now')");
  values.push(id, req.user.id);

  await dbRun(`UPDATE subjects SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`, values);

  if (avatar_url !== undefined && avatar_url && subject.avatar_url !== avatar_url) {
    aiWorker.queueAvatarDuplicationCheck(id);
  }

  const updatedSubject = await dbGet('SELECT * FROM subjects WHERE id = ?', [id]);
  res.json({ success: true, subject: updatedSubject });
}));

// DELETE /api/user/my-subjects/:id - Delete profile and all underneath media
router.delete('/my-subjects/:id', userAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
  }

  // 1. Delete all associated media files from remote cloud storage and local disk
  const mediaList = await dbAll('SELECT * FROM media WHERE subject_id = ?', [id]);
  for (const item of mediaList) {
    await cloudStorage.deleteMediaItem(item);
  }

  // 2. Delete avatar if remote or local
  if (subject.avatar_url) {
    await cloudStorage.deleteAvatar(subject.avatar_url, {
      accountId: subject.imglink_account_id || null,
      subjectId: subject.id
    });
  }

  await dbRun('DELETE FROM face_matches WHERE subject_id = ? OR matched_subject_id = ?', [id, id]).catch(() => {});
  await dbRun('DELETE FROM media WHERE subject_id = ?', [id]);
  await dbRun('DELETE FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  res.json({ success: true, message: 'Profile and all associated media deleted successfully' });
}));

// POST /api/user/my-subjects/:id/avatar - Upload avatar for a user profile
router.post('/my-subjects/:id/avatar', userAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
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
    uploadRes = await parseAvatarUpload(req, ctx?.folderName || subject.imglink_folder_name || subject.name, {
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

  if (subject.avatar_url && subject.avatar_url !== avatarUrl) {
    await cloudStorage.deleteAvatar(subject.avatar_url, {
      accountId: subject.imglink_account_id || null,
      subjectId: subject.id
    }).catch(err => {
      console.warn(`[User Subject Avatar] Error deleting old avatar ${subject.avatar_url}:`, err.message);
    });
  }
  await dbRun(
    `UPDATE subjects
     SET avatar_url = ?,
         imglink_account_id = CASE WHEN COALESCE(imglink_account_id, '') = '' THEN ? ELSE imglink_account_id END,
         imglink_folder_name = CASE WHEN COALESCE(imglink_folder_name, '') = '' THEN ? ELSE imglink_folder_name END,
         embedding = NULL,
         duplicate_match_percent = NULL,
         duplicate_match_subject_id = NULL,
         uniqueness_score = NULL,
         avatar_face_status = 'pending',
         updated_at = datetime('now')
     WHERE id = ?`,
    [avatarUrl, resolvedAccountId, lockedFolder, id]
  );
  aiWorker.queueAvatarDuplicationCheck(id);

  res.json({ success: true, avatar_url: avatarUrl, imglink_account_id: resolvedAccountId });
}));

// GET /api/user/my-subjects/:id/media - Get all media for user profile
router.get('/my-subjects/:id/media', userAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
  }

  const media = await dbAll(`
    SELECT ${getMediaPublicColumns('m')},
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
  `, [id, id, id]);

  res.json({ media });
}));

// POST /api/user/my-subjects/:id/media - Upload media (photos/videos) to user profile
router.post('/my-subjects/:id/media', userAuth, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
  }

  const settings = await aiService.getAISettings();
  let imglinkCtx = null;
  if (settings.storage_provider === 'cloud') {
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
        success: false,
        error: ctxErr.message,
        imglink_account_id: ctxErr.imglink_account_id || subject.imglink_account_id || ''
      });
    }
  }

  const files = await parseUserMediaUpload(req, id, req.user.id, imglinkCtx?.folderName || subject.imglink_folder_name || subject.name, imglinkCtx);
  const successes = files.filter(f => f.success && f.media?.id);
  const errors = files.filter(f => f.error);
  const mediaIds = successes.map(f => f.media.id);
  if (mediaIds.length > 0) {
    aiWorker.queueTwoStageUploadCheck(id, mediaIds);
  }

  if (successes.length === 0 && errors.length > 0) {
    const isRateLimited = errors.some(e => e.isRateLimit || e.statusCode === 429);
    const errAccountId = errors.find(e => e.imglink_account_id)?.imglink_account_id || imglinkCtx?.accountId || subject.imglink_account_id || '';
    return res.status(isRateLimited ? 429 : 400).json({
      success: false,
      error: errors[0].error,
      rate_limited: isRateLimited,
      imglink_account_id: errAccountId,
      errors,
      files
    });
  }

  res.json({
    success: true,
    files,
    uploaded: successes.map(f => ({ ...f.media, warning: f.warning })),
    warnings: successes.filter(f => f.warning).map(f => f.warning),
    imglink_account_id: imglinkCtx?.accountId || subject.imglink_account_id || '',
    errors
  });
}));

// DELETE /api/user/my-subjects/:id/media/:mediaId - Delete media from user profile
router.delete('/my-subjects/:id/media/:mediaId', userAuth, asyncHandler(async (req, res) => {
  const { id, mediaId } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
  }

  const media = await dbGet('SELECT * FROM media WHERE id = ? AND subject_id = ?', [mediaId, id]);
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }

  await cloudStorage.deleteMediaItem(media);
  await dbRun('DELETE FROM face_matches WHERE media_id = ?', [mediaId]).catch(() => {});
  await dbRun('DELETE FROM media WHERE id = ? AND subject_id = ?', [mediaId, id]);
  res.json({ success: true, message: 'Media deleted successfully' });
}));

// PATCH /api/user/my-subjects/:id/media/:mediaId - Update caption
router.patch('/my-subjects/:id/media/:mediaId', userAuth, asyncHandler(async (req, res) => {
  const { id, mediaId } = req.params;
  const subject = await dbGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!subject) {
    return res.status(404).json({ error: 'Profile not found or access denied' });
  }

  const caption = (req.body.caption || '').trim();
  await dbRun('UPDATE media SET caption = ? WHERE id = ? AND subject_id = ?', [caption, mediaId, id]);

  const updatedMedia = await dbGet('SELECT * FROM media WHERE id = ?', [mediaId]);
  res.json({ success: true, media: updatedMedia });
}));

// ============================================
// FEED, RECOMMENDATIONS & UNIVERSAL ENDPOINTS
// ============================================

// GET /api/user/feed - Media feed from followed profiles with Random-Latest algorithm
router.get('/feed', userAuth, asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 8;
  const offset = (page - 1) * limit;
  const seed = parseInt(req.query.seed) || (req.user.id * 10007 + 42);

  // Get list of subjects the user follows
  const followedSubjects = await dbAll(`
    SELECT s.id, s.name, s.slug, s.avatar_url
    FROM subject_follows sf
    JOIN subjects s ON s.id = sf.subject_id
    WHERE sf.user_id = ? AND s.is_active = 1
    ORDER BY s.name ASC
  `, [req.user.id]);

  const subjectIds = followedSubjects.map(s => s.id);

  if (subjectIds.length === 0) {
    return res.json({
      media: [],
      followed_subjects: [],
      seed,
      pagination: { page, limit, total: 0, pages: 0, has_more: false }
    });
  }

  const placeholders = subjectIds.map(() => '?').join(',');

  // Random-Latest Algorithm without transferring 512-dim embeddings
  const [media, total] = await Promise.all([
    dbAll(`
      WITH ranked_media AS (
        SELECT ${getMediaPublicColumns('m')},
          ROW_NUMBER() OVER(
            PARTITION BY m.subject_id 
            ORDER BY m.created_at DESC
          ) as recency_rank
        FROM media m
        WHERE m.subject_id IN (${placeholders})
      )
      SELECT ${getMediaPublicColumns('rm')},
        s.name as subject_name,
        s.slug as subject_slug,
        s.avatar_url as subject_avatar,
        (SELECT COUNT(*) FROM likes WHERE media_id = rm.id) as like_count,
        (SELECT COUNT(*) FROM comments WHERE media_id = rm.id) as comment_count,
        EXISTS(SELECT 1 FROM likes WHERE media_id = rm.id AND user_id = ?) as liked_by_me
      FROM ranked_media rm
      JOIN subjects s ON s.id = rm.subject_id
      ORDER BY
        ((rm.recency_rank - 1) / 2) ASC,
        ABS((rm.id * 31 + rm.subject_id * 17 + ?) % 999983) ASC
      LIMIT ? OFFSET ?
    `, [...subjectIds, req.user.id, seed, limit, offset]),
    dbGet(`
      SELECT COUNT(*) as count FROM media WHERE subject_id IN (${placeholders})
    `, subjectIds)
  ]);

  const totalCount = Number(total?.count || 0);
  const mediaIds = media.map(m => m.id);
  const commentsMap = {};

  if (mediaIds.length > 0) {
    const mediaPlaceholders = mediaIds.map(() => '?').join(',');
    const commentsRows = await dbAll(`
      SELECT id, media_id, content, text, created_at, username, avatar_url
      FROM (
        SELECT c.id, c.media_id, c.content, c.content as text, c.created_at,
               COALESCE(u.username, c.guest_name, 'Viewer') as username,
               COALESCE(u.avatar_url, '/uploads/avatars/default.svg') as avatar_url,
               ROW_NUMBER() OVER (PARTITION BY c.media_id ORDER BY c.created_at DESC, c.id DESC) as rn
        FROM comments c
        LEFT JOIN users u ON u.id = c.user_id
        WHERE c.media_id IN (${mediaPlaceholders})
      ) t
      WHERE rn <= 3
      ORDER BY created_at DESC, id DESC
    `, mediaIds);

    for (const c of commentsRows || []) {
      if (!commentsMap[c.media_id]) commentsMap[c.media_id] = [];
      commentsMap[c.media_id].push(c);
    }
  }

  const formattedMedia = media.map(m => {
    const isEmbed = (u) => u && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(u);
    let finalUrl = m.original_url || '';
    let finalStreamtapeUrl = m.streamtape_url || '';
    const stIdMatch = String(finalUrl).match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i) ||
                      String(finalStreamtapeUrl).match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i) ||
                      (m.streamtape_id ? [null, m.streamtape_id] : null);
    const resolvedStId = stIdMatch && stIdMatch[1] ? stIdMatch[1] : (m.streamtape_id || '');
    if (resolvedStId) {
      finalStreamtapeUrl = `https://streamta.pe/e/${resolvedStId}`;
      if (finalUrl.includes('streamtape')) {
        finalUrl = finalStreamtapeUrl;
      }
    }
    const cleanThumb = (!isEmbed(m.thumb_url) && m.thumb_url && !/\.(mp4|webm|mov)$/i.test(m.thumb_url))
      ? m.thumb_url
      : (m.type === 'image' && !isEmbed(finalUrl) ? finalUrl : '');

    return {
      ...m,
      original_url: finalUrl,
      streamtape_id: resolvedStId,
      streamtape_url: finalStreamtapeUrl,
      thumb_url: cleanThumb,
      like_count: Number(m.like_count || 0),
      comment_count: Number(m.comment_count || 0),
      share_count: Number(m.share_count || 0),
      liked_by_me: Boolean(m.liked_by_me),
      recent_comments: commentsMap[m.id] || []
    };
  });

  res.json({
    media: formattedMedia,
    followed_subjects: followedSubjects,
    seed,
    pagination: {
      page,
      limit,
      total: totalCount,
      pages: Math.ceil(totalCount / limit),
      has_more: (offset + formattedMedia.length) < totalCount
    }
  });
}));

// GET /api/user/recommendations - Random suggestions for profiles to follow
router.get('/recommendations', userAuth, asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit) || 6;

  const recommendations = await dbAll(`
    SELECT s.id, s.name, s.slug, s.bio, s.avatar_url, s.country, s.age,
      COUNT(DISTINCT m.id) as media_count,
      (SELECT COUNT(*) FROM subject_follows WHERE subject_id = s.id) as follower_count
    FROM subjects s
    LEFT JOIN media m ON m.subject_id = s.id
    WHERE s.is_active = 1
      AND s.id NOT IN (SELECT subject_id FROM subject_follows WHERE user_id = ?)
      AND (s.user_id IS NULL OR s.user_id != ?)
    GROUP BY s.id
    ORDER BY RANDOM()
    LIMIT ?
  `, [req.user.id, req.user.id, limit]);

  res.json({ recommendations });
}));

// GET /api/user/universal - Universal dashboard subjects with following state, filters and sorting
router.get('/universal', userAuth, asyncHandler(async (req, res) => {
  const { 
    sort = 'trending', 
    country = '', 
    ageGroup = '',
    page = 1,
    limit = 0
  } = req.query;
  const search = req.query.search || req.query.q || '';
  const numLimit = Number(limit) || 0;
  const numPage = Math.max(1, Number(page) || 1);
  const offset = numLimit > 0 ? (numPage - 1) * numLimit : 0;

  let orderBy = 's.created_at DESC';
  if (sort === 'most_followed') orderBy = 'follower_count DESC, s.created_at DESC';
  else if (sort === 'most_liked') orderBy = 'total_likes DESC, s.created_at DESC';
  else if (sort === 'trending') orderBy = 'engagement_24h DESC, total_engagement DESC, s.created_at DESC';
  else if (sort === 'alpha_asc' || sort === 'a-z') orderBy = 's.name ASC';
  else if (sort === 'alpha_desc' || sort === 'z-a') orderBy = 's.name DESC';
  else if (sort === 'new') orderBy = 's.created_at DESC';

  const whereClauses = ['s.is_active = 1'];
  const params = [];

  if (search) {
    whereClauses.push('(s.name LIKE ? OR s.bio LIKE ? OR s.slug LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }

  if (country) {
    whereClauses.push('s.country = ?');
    params.push(country);
  }

  if (ageGroup) {
    if (ageGroup === '18-27') {
      whereClauses.push('s.age >= 18 AND s.age <= 27');
    } else if (ageGroup === '28-35') {
      whereClauses.push('s.age >= 28 AND s.age <= 35');
    } else if (ageGroup === '36-45') {
      whereClauses.push('s.age >= 36 AND s.age <= 45');
    } else if (ageGroup === '46+' || ageGroup === '46 and above') {
      whereClauses.push('s.age >= 46');
    }
  }

  let paginationSql = '';
  const queryParams = [req.user.id, ...params];
  if (numLimit > 0) {
    paginationSql = ' LIMIT ? OFFSET ?';
    queryParams.push(numLimit, offset);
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
    SELECT ${getSubjectCardColumns('s')},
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
    WHERE ${whereClauses.join(' AND ')}
    ORDER BY ${orderBy}
    ${paginationSql}
  `, queryParams);

  let total = 0;
  if (subjects.length > 0) {
    total = Number(subjects[0].full_count || 0);
  } else if (offset > 0) {
    const countRow = await dbGet(`
      SELECT COUNT(*) as count FROM subjects s
      WHERE ${whereClauses.join(' AND ')}
    `, params);
    total = Number(countRow?.count || 0);
  }

  // Batch-load top 3 preview media for all subjects in 1 query (eliminates N+1 loop)
  const previewMap = await fetchPreviewMediaMap(subjects.map(s => s.id), 3, { includeBackup: false });
  for (const s of subjects) {
    s.media_count = Number(s.media_count || 0);
    s.follower_count = Number(s.follower_count || 0);
    s.total_likes = Number(s.total_likes || 0);
    s.likes_24h = Number(s.likes_24h || 0);
    s.comments_24h = Number(s.comments_24h || 0);
    s.shares_24h = Number(s.shares_24h || 0);
    s.engagement_24h = Number(s.engagement_24h || 0);
    s.preview_media = previewMap[s.id] || [];
    delete s.full_count;
  }

  res.json({
    subjects,
    total,
    page: numPage,
    limit: numLimit || subjects.length,
    pages: numLimit > 0 ? Math.ceil(total / numLimit) : 1
  });
}));

// POST /api/user/universal/face-search - Search universal profiles by uploaded face/image
router.post('/universal/face-search', userAuth, asyncHandler(async (req, res) => {
  await faceSearch.handleFaceSearchRequest(req, res, { scope: 'user' });
}));

// ─── User Notifications (Admin Messages) Endpoints ───────────

// GET /api/user/notifications - Get current user notifications & unread count
router.get('/notifications', userAuth, asyncHandler(async (req, res) => {
  const userId = req.user.id;

  const notifications = await dbAll(
    'SELECT * FROM user_messages WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
    [userId]
  );

  const countRow = await dbGet(
    'SELECT COUNT(*) as unread_count FROM user_messages WHERE user_id = ? AND is_read = 0',
    [userId]
  );

  res.json({
    notifications,
    unread_count: countRow ? countRow.unread_count : 0
  });
}));

// PATCH /api/user/notifications/:id/read - Mark notification as read
router.patch('/notifications/:id/read', userAuth, asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const notifId = req.params.id;

  await dbRun(
    'UPDATE user_messages SET is_read = 1 WHERE id = ? AND user_id = ?',
    [notifId, userId]
  );

  const countRow = await dbGet(
    'SELECT COUNT(*) as unread_count FROM user_messages WHERE user_id = ? AND is_read = 0',
    [userId]
  );

  res.json({
    success: true,
    unread_count: countRow ? countRow.unread_count : 0
  });
}));

// POST /api/user/notifications/read-all - Mark all user notifications as read
router.post('/notifications/read-all', userAuth, asyncHandler(async (req, res) => {
  const userId = req.user.id;

  await dbRun(
    'UPDATE user_messages SET is_read = 1 WHERE user_id = ?',
    [userId]
  );

  res.json({
    success: true,
    unread_count: 0
  });
}));

// DELETE /api/user/notifications/:id - Delete a user notification
router.delete('/notifications/:id', userAuth, asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const notifId = req.params.id;

  const result = await dbRun(
    'DELETE FROM user_messages WHERE id = ? AND user_id = ?',
    [notifId, userId]
  );

  const countRow = await dbGet(
    'SELECT COUNT(*) as unread_count FROM user_messages WHERE user_id = ? AND is_read = 0',
    [userId]
  );

  res.json({
    success: true,
    deleted: result ? result.changes : 0,
    unread_count: countRow ? countRow.unread_count : 0
  });
}));

// DELETE /api/user/notifications/clear-read - Delete all read notifications for current user
router.delete('/notifications/clear-read', userAuth, asyncHandler(async (req, res) => {
  const userId = req.user.id;

  const result = await dbRun(
    'DELETE FROM user_messages WHERE user_id = ? AND is_read = 1',
    [userId]
  );

  const countRow = await dbGet(
    'SELECT COUNT(*) as unread_count FROM user_messages WHERE user_id = ? AND is_read = 0',
    [userId]
  );

  res.json({
    success: true,
    deleted: result ? result.changes : 0,
    unread_count: countRow ? countRow.unread_count : 0
  });
}));

module.exports = router;