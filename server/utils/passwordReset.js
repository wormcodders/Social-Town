/**
 * Password Reset Token Lifecycle & Rate-Limiting Service
 *
 * - Issues 256-bit random tokens and stores ONLY their SHA-256 hash in the DB.
 * - Uses epoch milliseconds (expires_at_ms) so expiration checks behave identically
 *   across SQLite and PostgreSQL without datetime string format drift.
 * - Consumes tokens atomically (single-use) via conditional UPDATE.
 * - Enforces sliding-window rate limits per IP and per email address.
 */

const crypto = require('crypto');
const config = require('../config');
const { dbRun, dbGet } = require('../db');
const { resolveClientIp } = require('./trafficAnalytics');

const TOKEN_HEX_REGEX = /^[a-f0-9]{64}$/i;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS_PER_IP = 10;
const MAX_REQUESTS_PER_EMAIL = 3;

const ipRateBuckets = new Map();
const emailRateBuckets = new Map();

function pruneTimestamps(list, windowMs, now) {
  const cutoff = now - windowMs;
  let idx = 0;
  while (idx < list.length && list[idx] <= cutoff) {
    idx++;
  }
  return idx > 0 ? list.slice(idx) : list;
}

function pruneMap(map, windowMs, now) {
  for (const [key, list] of map.entries()) {
    const next = pruneTimestamps(list, windowMs, now);
    if (next.length === 0) map.delete(key);
    else map.set(key, next);
  }
}

// Periodically evict stale rate-limit entries without blocking process exit
setInterval(() => {
  const now = Date.now();
  pruneMap(ipRateBuckets, RATE_WINDOW_MS, now);
  pruneMap(emailRateBuckets, RATE_WINDOW_MS, now);
}, 30 * 60 * 1000).unref();

/**
 * Reset in-memory rate-limit buckets (used by automated tests).
 */
function resetForgotPasswordRateLimits() {
  ipRateBuckets.clear();
  emailRateBuckets.clear();
}

/**
 * Check and record a forgot-password request against sliding-window limits.
 */
function checkForgotPasswordRateLimit(req, normalizedEmail, now = Date.now()) {
  const ip = resolveClientIp(req) || 'unknown';
  const emailKey = String(normalizedEmail || '').trim().toLowerCase();

  const ipList = pruneTimestamps(ipRateBuckets.get(ip) || [], RATE_WINDOW_MS, now);
  if (ipList.length >= MAX_REQUESTS_PER_IP) {
    const retryAfterSec = Math.max(1, Math.ceil((ipList[0] + RATE_WINDOW_MS - now) / 1000));
    ipRateBuckets.set(ip, ipList);
    return { allowed: false, scope: 'ip', retryAfterSec };
  }

  const emailList = emailKey
    ? pruneTimestamps(emailRateBuckets.get(emailKey) || [], RATE_WINDOW_MS, now)
    : [];
  if (emailKey && emailList.length >= MAX_REQUESTS_PER_EMAIL) {
    const retryAfterSec = Math.max(1, Math.ceil((emailList[0] + RATE_WINDOW_MS - now) / 1000));
    emailRateBuckets.set(emailKey, emailList);
    return { allowed: false, scope: 'email', retryAfterSec };
  }

  ipList.push(now);
  ipRateBuckets.set(ip, ipList);
  if (emailKey) {
    emailList.push(now);
    emailRateBuckets.set(emailKey, emailList);
  }

  return { allowed: true };
}

function isValidTokenFormat(rawToken) {
  return typeof rawToken === 'string' && TOKEN_HEX_REGEX.test(rawToken.trim());
}

function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '').trim()).digest('hex');
}

/**
 * Issue a new single-use password reset token for a user.
 * Cleans up expired rows globally and invalidates prior unused tokens for that user.
 */
async function issuePasswordResetToken(userId, { requestedIp = '', ttlMinutes } = {}) {
  const nowMs = Date.now();
  let resolvedTtl = ttlMinutes;
  if (resolvedTtl === undefined || resolvedTtl === null) {
    try {
      const row = await dbGet('SELECT password_reset_token_ttl_min FROM ai_settings WHERE id = 1');
      if (row && row.password_reset_token_ttl_min != null) {
        resolvedTtl = row.password_reset_token_ttl_min;
      }
    } catch (_) {}
  }
  const effectiveTtlMin = Math.max(
    5,
    Math.min(1440, parseInt(resolvedTtl ?? config.PASSWORD_RESET_TOKEN_TTL_MIN, 10) || 30)
  );
  const expiresAtMs = nowMs + effectiveTtlMin * 60 * 1000;

  // Opportunistic expired-token cleanup (non-fatal)
  await dbRun('DELETE FROM password_reset_tokens WHERE expires_at_ms <= ?', [nowMs]).catch(() => {});

  // Invalidate any prior unused tokens for this user
  await dbRun(
    "UPDATE password_reset_tokens SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL",
    [userId]
  );

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashResetToken(rawToken);
  const safeIp = String(requestedIp || '').slice(0, 100);

  await dbRun(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at_ms, requested_ip, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`,
    [userId, tokenHash, expiresAtMs, safeIp]
  );

  return { rawToken, tokenHash, expiresAtMs, ttlMinutes: effectiveTtlMin };
}

/**
 * Verify that a raw reset token exists, is unused, has not expired, and belongs to an active user.
 */
async function findValidResetToken(rawToken, nowMs = Date.now()) {
  if (!isValidTokenFormat(rawToken)) return null;
  const tokenHash = hashResetToken(rawToken);

  const row = await dbGet(
    `SELECT t.id, t.user_id, t.expires_at_ms, u.username, u.email, u.is_active
     FROM password_reset_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.used_at IS NULL AND t.expires_at_ms > ?`,
    [tokenHash, nowMs]
  );

  if (!row || Number(row.is_active) === 0) return null;
  return row;
}

/**
 * Atomically consume a valid reset token and update the user's password hash.
 * Prevents concurrent double-use of the same token.
 */
async function consumeResetTokenAndUpdatePassword(rawToken, newPasswordHash, nowMs = Date.now()) {
  if (!isValidTokenFormat(rawToken)) {
    return { ok: false, reason: 'invalid_or_expired' };
  }
  const tokenHash = hashResetToken(rawToken);

  // Atomic claim: only one concurrent caller can flip used_at from NULL
  const claim = await dbRun(
    `UPDATE password_reset_tokens
     SET used_at = datetime('now')
     WHERE token_hash = ?
       AND used_at IS NULL
       AND expires_at_ms > ?
       AND user_id IN (SELECT id FROM users WHERE COALESCE(is_active, 1) != 0)`,
    [tokenHash, nowMs]
  );

  if (!claim || claim.changes !== 1) {
    return { ok: false, reason: 'invalid_or_expired' };
  }

  const tokenRow = await dbGet(
    'SELECT user_id FROM password_reset_tokens WHERE token_hash = ?',
    [tokenHash]
  );
  if (!tokenRow || !tokenRow.user_id) {
    return { ok: false, reason: 'invalid_or_expired' };
  }

  await dbRun(
    "UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?",
    [newPasswordHash, tokenRow.user_id]
  );

  // Invalidate any remaining unused tokens for the user
  await dbRun(
    "UPDATE password_reset_tokens SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL",
    [tokenRow.user_id]
  );

  const user = await dbGet(
    'SELECT id, username, email FROM users WHERE id = ?',
    [tokenRow.user_id]
  );

  return { ok: true, user };
}

module.exports = {
  RATE_WINDOW_MS,
  MAX_REQUESTS_PER_IP,
  MAX_REQUESTS_PER_EMAIL,
  isValidTokenFormat,
  hashResetToken,
  issuePasswordResetToken,
  findValidResetToken,
  consumeResetTokenAndUpdatePassword,
  checkForgotPasswordRateLimit,
  resetForgotPasswordRateLimits,
};
