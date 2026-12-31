/**
 * Security & Validation Utilities — Media Share Platform
 * 
 * Provides centralized regex patterns, sanitizers, reserved word filters,
 * and Zod validation schemas to protect the database against SQL injection,
 * stored XSS, ReDoS, parameter tampering, and weak credential storage.
 */

const { z } = require('zod');

// ============================================
// REGEX PATTERNS
// ============================================

/**
 * Username: 3 to 30 characters, letters, numbers, and underscores only.
 */
const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,30}$/;

/**
 * RFC 5322 compliant email regex enforcing domain with at least one dot.
 */
const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

/**
 * Country name: letters, spaces, commas, periods, apostrophes, hyphens up to 100 chars.
 * Rejects angle brackets, quotes, braces, scripts, and SQL characters.
 */
const COUNTRY_REGEX = /^[a-zA-Z\s,.'-]{0,100}$/;

/**
 * URL-safe slug: lowercase alphanumeric and single hyphens.
 */
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ============================================
// RESERVED USERNAMES & IDENTIFIERS
// ============================================

const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'root', 'system', 'api', 'dashboard', 'public',
  'user', 'users', 'explore', 'profile', 'login', 'logout', 'register',
  'auth', 'media', 'settings', 'static', 'uploads', 'assets', 'null',
  'undefined', 'moderator', 'support', 'test', 'help', 'about', 'feed',
  'config', 'database', 'app'
]);

function isReservedUsername(username) {
  if (!username || typeof username !== 'string') return false;
  return RESERVED_USERNAMES.has(username.trim().toLowerCase());
}

// ============================================
// SANITIZATION & SAFETY HELPERS
// ============================================

/**
 * Remove dangerous control characters and null bytes from input.
 */
function stripControlCharacters(str) {
  if (typeof str !== 'string') return str;
  // Disallow null bytes and control chars (except tabs, newlines, carriage returns)
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

/**
 * Disallow null bytes and ASCII control characters in passwords.
 */
function hasControlChars(str) {
  return /[\x00-\x1F\x7F]/.test(str);
}

/**
 * Strip executable HTML script/style tags and generic HTML tags from input string.
 */
function stripHtml(input) {
  if (typeof input !== 'string') return input;
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '') // remove script tags & contents
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')   // remove style tags & contents
    .replace(/<[^>]+>/g, '')                                           // strip remaining HTML tags
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')                 // strip control characters
    .trim();
}

/**
 * Sanitize plain text input: strips HTML, strips control chars, and limits length.
 */
function sanitizeText(str, maxLength = 1000) {
  if (!str || typeof str !== 'string') return '';
  const cleaned = stripHtml(str);
  return maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Normalizes email address to trimmed lowercase.
 */
function normalizeEmail(email) {
  if (!email || typeof email !== 'string') return '';
  return email.trim().toLowerCase().slice(0, 254);
}

/**
 * Validate that an image/avatar URL is safe.
 * Allows:
 * - Relative paths starting with `/` (e.g., `/uploads/avatars/...`)
 * - Absolute `http://` or `https://` URLs
 * - Safe image data URLs (`data:image/(png|jpeg|jpg|webp|gif|svg+xml);base64,...`)
 * Rejects:
 * - `javascript:`, `vbscript:`, `file:`, `data:text/html`, and invalid schemes
 */
function isSafeUrl(url) {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (trimmed === '') return true;

  // Explicitly block malicious URI schemes
  if (/^(?:javascript|vbscript|file):/i.test(trimmed)) return false;

  // Safe image data URLs
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return true;
  }

  // Reject any other data URIs (e.g. data:text/html)
  if (/^data:/i.test(trimmed)) return false;

  // Allow relative paths starting with /
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;

  // Allow http / https URLs
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Generate a clean, URL-safe base slug from a name string (truncated to 80 chars).
 */
function generateSafeBaseSlug(name) {
  if (!name || typeof name !== 'string') return 'profile';
  let base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!base) base = 'profile';
  return base.slice(0, 80);
}

/**
 * Normalize & validate an external link URL (allows relative '/' or http/https URLs).
 * Returns normalized string (max 2048 chars) or null if unsafe/empty.
 */
function normalizeSafeExternalUrl(input) {
  let rawUrl = typeof input === 'string' ? input.trim() : '';
  if (!rawUrl) return null;

  // Block dangerous URI schemes
  if (/^(?:javascript|vbscript|file|data):/i.test(rawUrl)) return null;

  // Prepend https:// if user entered a bare domain (no protocol, no leading '/')
  if (!rawUrl.startsWith('/') && !/^https?:\/\//i.test(rawUrl)) {
    if (rawUrl.includes(':') && !/^[^/]+:\d+/.test(rawUrl)) {
      return null; // unknown scheme
    }
    rawUrl = `https://${rawUrl}`;
  }

  if (!isSafeUrl(rawUrl)) return null;
  return rawUrl.slice(0, 2048);
}

/**
 * Parse a JSON string or array into a bounded list (max 20 items).
 */
function parseLinkArray(input, limit = 20) {
  let list = input;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  return Array.isArray(list) ? list.slice(0, limit) : [];
}

/**
 * Normalize & validate an array (or JSON string) of navbar redirect links.
 * Enforces safe http/https/relative URLs and sanitized FontAwesome icon classes / image URLs.
 */
function sanitizeRedirectLinks(input) {
  const sanitized = [];
  for (const item of parseLinkArray(input, 20)) {
    if (!item || typeof item !== 'object') continue;

    const safeUrl = normalizeSafeExternalUrl(item.url);
    if (!safeUrl) continue;

    const rawIcon = typeof item.icon === 'string' ? item.icon.trim() : '';
    const safeIcon = /^[a-z0-9\s-]{2,60}$/i.test(rawIcon) ? rawIcon : 'fas fa-external-link-alt';

    const rawIconUrl = typeof item.icon_url === 'string' ? item.icon_url.trim() : '';
    const safeIconUrl = (rawIconUrl && isSafeUrl(rawIconUrl)) ? rawIconUrl.slice(0, 2048) : '';

    sanitized.push({
      label: sanitizeText(item.label || '', 60) || 'External Link',
      url: safeUrl,
      icon: safeIcon,
      icon_url: safeIconUrl,
      new_tab: item.new_tab !== false && item.new_tab !== 0 && item.new_tab !== 'false',
    });
  }
  return sanitized;
}

const DOWNLOAD_LINK_TYPE_DEFAULTS = {
  videos: 'Profile Videos',
  images_zip: 'Images Archive (ZIP)',
  archive: 'Full Archive',
  other: 'Download Link',
};

/**
 * Normalize & validate an array (or JSON string) of profile download links.
 * Enforces safe http/https/relative URLs and sanitized labels, types, and notes.
 */
function sanitizeDownloadLinks(input) {
  const sanitized = [];
  for (const item of parseLinkArray(input, 20)) {
    if (!item || typeof item !== 'object') continue;

    const safeUrl = normalizeSafeExternalUrl(item.url);
    if (!safeUrl) continue;

    const rawType = typeof item.type === 'string' ? item.type.trim().toLowerCase() : 'other';
    const type = Object.prototype.hasOwnProperty.call(DOWNLOAD_LINK_TYPE_DEFAULTS, rawType)
      ? rawType
      : 'other';

    sanitized.push({
      label: sanitizeText(item.label || '', 80) || DOWNLOAD_LINK_TYPE_DEFAULTS[type],
      url: safeUrl,
      type,
      note: sanitizeText(item.note || '', 40),
    });
  }
  return sanitized;
}

// ============================================
// ZOD VALIDATION SCHEMAS
// ============================================

/**
 * User Registration Schema
 */
const registerSchema = z.object({
  username: z.string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(30, 'Username must be at most 30 characters')
    .regex(USERNAME_REGEX, 'Username can only contain letters, numbers, and underscores')
    .refine(u => !isReservedUsername(u), { message: 'This username is reserved' }),
  email: z.string()
    .trim()
    .toLowerCase()
    .max(254, 'Email must be at most 254 characters')
    .regex(EMAIL_REGEX, 'Invalid email address'),
  password: z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(100, 'Password must be at most 100 characters')
    .refine(p => !hasControlChars(p), { message: 'Password contains invalid control characters' }),
  display_name: z.string().trim().max(100).optional(),
});

/**
 * User Login Schema
 */
const loginSchema = z.object({
  email: z.string()
    .trim()
    .toLowerCase()
    .max(254, 'Email must be at most 254 characters')
    .regex(EMAIL_REGEX, 'Invalid email address'),
  password: z.string()
    .min(1, 'Password cannot be empty')
    .max(100, 'Password is too long')
    .refine(p => !hasControlChars(p), { message: 'Password contains invalid control characters' }),
});

/**
 * Admin Login Schema
 */
const adminLoginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(100),
  password: z.string().min(1, 'Password is required').max(100)
    .refine(p => !hasControlChars(p), { message: 'Password contains invalid control characters' }),
});

/**
 * Password Change Schema
 */
const passwordChangeSchema = z.object({
  current_password: z.string()
    .min(1, 'Current password is required')
    .max(100)
    .refine(p => !hasControlChars(p), { message: 'Password contains invalid control characters' }),
  new_password: z.string()
    .min(8, 'New password must be at least 8 characters')
    .max(100, 'New password must be at most 100 characters')
    .refine(p => !hasControlChars(p), { message: 'Password contains invalid control characters' }),
});

/**
 * Forgot Password Request Schema
 */
const forgotPasswordSchema = z.object({
  email: z.string()
    .trim()
    .toLowerCase()
    .max(254, 'Email must be at most 254 characters')
    .regex(EMAIL_REGEX, 'Invalid email address'),
});

/**
 * Password Reset Completion Schema
 */
const resetPasswordSchema = z.object({
  token: z.string()
    .trim()
    .regex(/^[a-f0-9]{64}$/i, 'Invalid reset token'),
  new_password: z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(100, 'Password must be at most 100 characters')
    .refine(p => !hasControlChars(p), { message: 'Password contains invalid control characters' }),
});

/**
 * User Profile Update Schema
 */
const updateProfileSchema = z.object({
  display_name: z.string().trim().max(100).transform(stripHtml).optional(),
  bio: z.string().trim().max(500).transform(stripHtml).optional(),
  avatar_url: z.union([
    z.string().max(2048).refine(isSafeUrl, 'Invalid or unsafe avatar URL'),
    z.literal(''),
    z.null()
  ]).optional(),
});

/**
 * User / Admin Create Subject Schema
 */
const createSubjectSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name cannot exceed 100 characters').transform(stripHtml),
  bio: z.union([z.string().trim().max(500).transform(stripHtml), z.literal(''), z.null()]).optional(),
  avatar_url: z.union([
    z.string().max(2048).refine(isSafeUrl, 'Invalid or unsafe avatar URL'),
    z.literal(''),
    z.null()
  ]).optional(),
  country: z.union([
    z.string().trim().max(100).regex(COUNTRY_REGEX, 'Country name contains invalid characters'),
    z.literal(''),
    z.null()
  ]).optional(),
  age: z.union([
    z.coerce.number().int().min(1, 'Age must be at least 1').max(120, 'Age must be 120 or less'),
    z.null()
  ]).optional(),
  is_featured: z.boolean().optional(),
  is_active: z.union([z.boolean(), z.number()]).optional(),
  imglink_account_id: z.union([z.string().trim().max(100), z.literal(''), z.null()]).optional(),
  download_links: z.union([z.array(z.any()), z.string(), z.null()]).optional(),
});

/**
 * User / Admin Update Subject Schema
 */
const updateSubjectSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name cannot exceed 100 characters').transform(stripHtml).optional(),
  bio: z.union([z.string().trim().max(500).transform(stripHtml), z.literal(''), z.null()]).optional(),
  avatar_url: z.union([
    z.string().max(2048).refine(isSafeUrl, 'Invalid or unsafe avatar URL'),
    z.literal(''),
    z.null()
  ]).optional(),
  country: z.union([
    z.string().trim().max(100).regex(COUNTRY_REGEX, 'Country name contains invalid characters'),
    z.literal(''),
    z.null()
  ]).optional(),
  age: z.union([
    z.coerce.number().int().min(1, 'Age must be at least 1').max(120, 'Age must be 120 or less'),
    z.null()
  ]).optional(),
  is_featured: z.boolean().optional(),
  is_active: z.union([z.boolean(), z.number()]).optional(),
  download_links: z.union([z.array(z.any()), z.string(), z.null()]).optional(),
});

/**
 * Comment Schema
 */
const commentSchema = z.object({
  content: z.string().trim().min(1, 'Comment cannot be empty').max(1000, 'Comment exceeds 1000 characters').transform(stripHtml),
});

/**
 * Media Caption Schema
 */
const mediaCaptionSchema = z.object({
  caption: z.string().trim().max(1000, 'Caption exceeds 1000 characters').transform(stripHtml).optional(),
});

module.exports = {
  // Regexes
  USERNAME_REGEX,
  EMAIL_REGEX,
  COUNTRY_REGEX,
  SLUG_REGEX,
  
  // Helpers
  stripControlCharacters,
  hasControlChars,
  stripHtml,
  sanitizeText,
  normalizeEmail,
  isSafeUrl,
  isReservedUsername,
  generateSafeBaseSlug,
  normalizeSafeExternalUrl,
  sanitizeRedirectLinks,
  sanitizeDownloadLinks,
  
  // Schemas
  registerSchema,
  loginSchema,
  adminLoginSchema,
  passwordChangeSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  updateProfileSchema,
  createSubjectSchema,
  updateSubjectSchema,
  commentSchema,
  mediaCaptionSchema,
};
