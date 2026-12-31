/**
 * Provider-Agnostic Transactional Email Service
 *
 * Currently backed by the Mailjet Send API v3.1 adapter (POST /v3.1/send).
 * Uses native Node 18+ fetch (zero extra npm dependencies).
 * To switch providers in the future, register a new adapter in EMAIL_ADAPTERS
 * and set EMAIL_PROVIDER in .env — templates and route callers stay unchanged.
 */

const config = require('../config');
const { dbGet, logSystemError } = require('../db');
const { getOrSetCache } = require('./queryHelpers');
const {
  buildWelcomeEmail,
  buildPasswordResetEmail,
  buildPasswordChangedEmail,
} = require('./emailTemplates');

const REQUEST_TIMEOUT_MS = 10000;
const MAX_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 300;
const MAX_RETRY_AFTER_MS = 5000;

const PLACEHOLDER_VALUES = new Set([
  'your_mailjet_api_key',
  'your_mailjet_secret_key',
  'no-reply@yourdomain.com',
]);

function isPlaceholderOrEmpty(value) {
  const clean = String(value || '').trim();
  if (!clean) return true;
  return PLACEHOLDER_VALUES.has(clean.toLowerCase());
}

/**
 * Redact tokens or credentials from error strings before logging.
 */
function redactSensitive(text, secrets = []) {
  let out = String(text || '');
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  out = out.replace(/([?&]token=)[a-zA-Z0-9_-]+/gi, '$1[REDACTED]');
  out = out.replace(/(Authorization["']?\s*[:=]\s*["']?Basic\s+)[A-Za-z0-9+/=]+/gi, '$1[REDACTED]');
  return out;
}

/**
 * Resolve configured brand name from ui_settings (cached 30s), with safe fallback.
 */
async function getAppDisplayName() {
  try {
    const settings = await getOrSetCache('public:ui_settings', 30000, async () => {
      const row = await dbGet('SELECT app_name FROM ui_settings WHERE id = 1');
      return row || null;
    });
    if (settings?.app_name && String(settings.app_name).trim()) {
      return String(settings.app_name).trim();
    }
  } catch (_) {}
  return config.MAILJET_SENDER_NAME || 'MediaShare';
}

function getMailjetSettings(overrides = {}) {
  return {
    apiKey: String(overrides.apiKey ?? config.MAILJET_API_KEY ?? '').trim(),
    secretKey: String(overrides.secretKey ?? config.MAILJET_SECRET_KEY ?? '').trim(),
    senderEmail: String(overrides.senderEmail ?? config.MAILJET_SENDER_EMAIL ?? '').trim(),
    senderName: String(overrides.senderName ?? config.MAILJET_SENDER_NAME ?? '').trim(),
    apiBaseUrl: String(overrides.apiBaseUrl ?? config.MAILJET_API_BASE_URL ?? 'https://api.mailjet.com')
      .trim()
      .replace(/\/+$/, ''),
    sandboxMode: overrides.sandboxMode !== undefined
      ? Boolean(overrides.sandboxMode)
      : Boolean(config.MAILJET_SANDBOX_MODE),
  };
}

function isValidHttpBaseUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

/**
 * Load effective email settings from ai_settings with .env fallback.
 * Secrets (MAILJET_API_KEY, MAILJET_SECRET_KEY) and EMAIL_PROVIDER always come strictly from .env.
 */
async function getEffectiveEmailSettings() {
  let row = null;
  try {
    row = await dbGet(
      `SELECT email_enabled, mailjet_sender_email, mailjet_sender_name,
              mailjet_api_base_url, password_reset_token_ttl_min, email_base_url
       FROM ai_settings WHERE id = 1`
    );
  } catch (_) {}

  const rawTtl = row?.password_reset_token_ttl_min ?? config.PASSWORD_RESET_TOKEN_TTL_MIN ?? 30;
  const ttlMinutes = Math.max(5, Math.min(1440, parseInt(rawTtl, 10) || 30));
  const rawApiBase = String(row?.mailjet_api_base_url || config.MAILJET_API_BASE_URL || 'https://api.mailjet.com')
    .trim()
    .replace(/\/+$/, '');
  const apiBaseUrl = isValidHttpBaseUrl(rawApiBase) ? rawApiBase : 'https://api.mailjet.com';
  const rawEmailBase = String(row?.email_base_url || '').trim().replace(/\/+$/, '');
  const emailBaseUrl = isValidHttpBaseUrl(rawEmailBase) ? rawEmailBase : '';

  return {
    provider: String(config.EMAIL_PROVIDER || 'mailjet').trim().toLowerCase(),
    emailEnabled: row?.email_enabled !== undefined && row?.email_enabled !== null
      ? Number(row.email_enabled) !== 0
      : true,
    senderEmail: String(row?.mailjet_sender_email || config.MAILJET_SENDER_EMAIL || '').trim(),
    senderName: String(row?.mailjet_sender_name || config.MAILJET_SENDER_NAME || '').trim(),
    apiBaseUrl,
    ttlMinutes,
    emailBaseUrl,
    apiKeyConfigured: !isPlaceholderOrEmpty(config.MAILJET_API_KEY),
    secretKeyConfigured: !isPlaceholderOrEmpty(config.MAILJET_SECRET_KEY),
  };
}

/**
 * Resolve effective public base URL for email links & sitemap:
 * 1. Admin UI pinned URL (ai_settings.email_base_url)
 * 2. Explicit BASE_URL env var
 * 3. Hosting auto-provided RENDER_EXTERNAL_URL
 * 4. Localhost fallback
 */
async function resolveEffectiveBaseUrl(settingsOverride = null) {
  const settings = settingsOverride || (await getEffectiveEmailSettings());
  if (isValidHttpBaseUrl(settings?.emailBaseUrl)) {
    return String(settings.emailBaseUrl).trim().replace(/\/+$/, '');
  }
  if (isValidHttpBaseUrl(config.EXPLICIT_BASE_URL)) {
    return String(config.EXPLICIT_BASE_URL).trim().replace(/\/+$/, '');
  }
  if (isValidHttpBaseUrl(config.RENDER_EXTERNAL_URL)) {
    return String(config.RENDER_EXTERNAL_URL).trim().replace(/\/+$/, '');
  }
  return `http://localhost:${config.PORT || 3010}`;
}

function isMailjetConfigured(overrides = {}) {
  const s = getMailjetSettings(overrides);
  return (
    !isPlaceholderOrEmpty(s.apiKey) &&
    !isPlaceholderOrEmpty(s.secretKey) &&
    !isPlaceholderOrEmpty(s.senderEmail)
  );
}

function isEmailConfigured(overrides = {}) {
  const provider = String(overrides.provider || config.EMAIL_PROVIDER || 'mailjet').trim().toLowerCase();
  if (provider === 'mailjet') return isMailjetConfigured(overrides);
  return false;
}

function buildMailjetAuthHeader(apiKey, secretKey) {
  return `Basic ${Buffer.from(`${apiKey}:${secretKey}`, 'utf8').toString('base64')}`;
}

function parseRetryAfterMs(retryAfterHeader) {
  if (!retryAfterHeader) return null;
  const seconds = Number(retryAfterHeader);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(retryAfterHeader);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), MAX_RETRY_AFTER_MS);
  }
  return null;
}

function computeBackoffMs(attempt, retryAfterHeader, randomFn = Math.random) {
  const headerDelay = parseRetryAfterMs(retryAfterHeader);
  if (headerDelay !== null) return headerDelay;
  const exp = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
  const jitter = Math.floor(randomFn() * 200);
  return exp + jitter;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(statusCode) {
  return statusCode === 429 || statusCode >= 500;
}

function formatMailjetMessageError(errObj) {
  if (!errObj || typeof errObj !== 'object') return 'Unknown Mailjet error';
  const code = errObj.ErrorCode || '';
  const msg = errObj.ErrorMessage || '';
  return [code, msg].filter(Boolean).join(': ') || 'Mailjet rejected message';
}

/**
 * Mailjet Send API v3.1 transport adapter.
 * Reference: https://dev.mailjet.com/docs/api-reference
 */
async function sendViaMailjet(message, options = {}) {
  const settings = getMailjetSettings(options);
  if (!isMailjetConfigured(options)) {
    console.warn('[Mailer/Mailjet] Skipped send — MAILJET_API_KEY, MAILJET_SECRET_KEY, or MAILJET_SENDER_EMAIL is missing or still a placeholder.');
    return { sent: false, skipped: true, reason: 'not_configured', provider: 'mailjet' };
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { sent: false, skipped: true, reason: 'fetch_unavailable', provider: 'mailjet' };
  }

  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  const sleepImpl = options.sleepImpl || sleep;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const endpoint = `${settings.apiBaseUrl}/v3.1/send`;

  const payload = {
    ...(settings.sandboxMode ? { SandboxMode: true } : {}),
    Messages: [
      {
        From: {
          Email: settings.senderEmail,
          Name: message.fromName || settings.senderName || 'MediaShare',
        },
        To: [
          {
            Email: message.to,
            ...(message.toName ? { Name: message.toName } : {}),
          },
        ],
        Subject: message.subject,
        TextPart: message.textPart,
        HTMLPart: message.htmlPart,
        ...(message.customId ? { CustomID: String(message.customId).slice(0, 64) } : {}),
      },
    ],
  };

  const authHeader = buildMailjetAuthHeader(settings.apiKey, settings.secretKey);
  const secrets = [settings.apiKey, settings.secretKey, authHeader];

  let lastResult = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const fetchOpts = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authHeader,
        },
        body: JSON.stringify(payload),
      };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        fetchOpts.signal = AbortSignal.timeout(timeoutMs);
      }

      const res = await fetchImpl(endpoint, fetchOpts);
      const rawText = await res.text().catch(() => '');
      let data = null;
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch (_) {
          data = null;
        }
      }

      if (res.ok) {
        const msgResult = Array.isArray(data?.Messages) ? data.Messages[0] : null;
        if (msgResult && String(msgResult.Status || '').toLowerCase() === 'success') {
          const recipient = Array.isArray(msgResult.To) ? msgResult.To[0] : null;
          return {
            sent: true,
            provider: 'mailjet',
            sandbox: settings.sandboxMode,
            statusCode: res.status,
            status: msgResult.Status,
            messageId: recipient?.MessageID ?? null,
            messageUuid: recipient?.MessageUUID ?? null,
          };
        }

        // Mailjet v3.1 can return HTTP 200 with per-message Status: "error"
        const firstErr = Array.isArray(msgResult?.Errors) ? msgResult.Errors[0] : null;
        const errStatus = Number(firstErr?.StatusCode || res.status || 400);
        const errCode = firstErr?.ErrorCode || 'mailjet-message-error';
        const errMsg = redactSensitive(formatMailjetMessageError(firstErr), secrets);

        lastResult = {
          sent: false,
          provider: 'mailjet',
          statusCode: errStatus,
          errorCode: errCode,
          error: errMsg,
        };

        if (isRetryableStatus(errStatus) && attempt < maxRetries) {
          await sleepImpl(computeBackoffMs(attempt, null));
          continue;
        }

        console.error(`[Mailer/Mailjet] Message rejected (${errStatus} / ${errCode}): ${errMsg}`);
        await logSystemError('mailjet', `Mailjet message rejected (${errCode})`, errMsg, '/v3.1/send');
        return lastResult;
      }

      // Non-2xx HTTP response
      const msgErrors = data?.Messages?.[0]?.Errors;
      const firstErr = Array.isArray(msgErrors) ? msgErrors[0] : data;
      const errCode = firstErr?.ErrorCode || `http-${res.status}`;
      const rawErrMsg = firstErr?.ErrorMessage || data?.ErrorInfo || rawText.slice(0, 300) || res.statusText || 'Request failed';
      const errMsg = redactSensitive(rawErrMsg, secrets);

      lastResult = {
        sent: false,
        provider: 'mailjet',
        statusCode: res.status,
        errorCode: errCode,
        error: errMsg,
      };

      if (isRetryableStatus(res.status) && attempt < maxRetries) {
        const retryAfter = res.headers && typeof res.headers.get === 'function'
          ? res.headers.get('retry-after')
          : null;
        await sleepImpl(computeBackoffMs(attempt, retryAfter));
        continue;
      }

      console.error(`[Mailer/Mailjet] HTTP ${res.status} (${errCode}): ${errMsg}`);
      await logSystemError('mailjet', `Mailjet HTTP ${res.status} (${errCode})`, errMsg, '/v3.1/send');
      return lastResult;
    } catch (err) {
      const errMsg = redactSensitive(err?.message || 'Network error', secrets);
      lastResult = {
        sent: false,
        provider: 'mailjet',
        statusCode: 0,
        errorCode: err?.name === 'TimeoutError' ? 'timeout' : 'network-error',
        error: errMsg,
      };

      if (attempt < maxRetries) {
        await sleepImpl(computeBackoffMs(attempt, null));
        continue;
      }

      console.error(`[Mailer/Mailjet] Delivery failed after ${attempt + 1} attempt(s): ${errMsg}`);
      await logSystemError('mailjet', `Mailjet delivery error (${lastResult.errorCode})`, errMsg, '/v3.1/send');
      return lastResult;
    }
  }

  return lastResult || { sent: false, provider: 'mailjet', error: 'Unknown delivery failure' };
}

const EMAIL_ADAPTERS = {
  mailjet: sendViaMailjet,
};

/**
 * Provider-agnostic entry point for sending a transactional email.
 * Merges DB-backed operational settings (sender, base URL, enabled flag) while
 * keeping EMAIL_PROVIDER and API secrets strictly in .env.
 */
async function sendEmail(message, options = {}) {
  const dbSettings = options.skipDbSettings ? null : await getEffectiveEmailSettings();
  const provider = String(options.provider || config.EMAIL_PROVIDER || 'mailjet').trim().toLowerCase();
  const adapter = EMAIL_ADAPTERS[provider];
  if (!adapter) {
    const errMsg = `Unsupported EMAIL_PROVIDER "${provider}"`;
    console.error(`[Mailer] ${errMsg}`);
    return { sent: false, skipped: true, reason: 'unsupported_provider', error: errMsg };
  }

  const emailEnabled = options.emailEnabled !== undefined
    ? Boolean(options.emailEnabled)
    : (dbSettings ? dbSettings.emailEnabled : true);

  if (!emailEnabled && !options.forceSend) {
    return { sent: false, skipped: true, reason: 'disabled', provider };
  }

  const mergedOptions = {
    ...options,
    senderEmail: options.senderEmail !== undefined ? options.senderEmail : (dbSettings?.senderEmail ?? config.MAILJET_SENDER_EMAIL),
    senderName: options.senderName !== undefined ? options.senderName : (dbSettings?.senderName ?? config.MAILJET_SENDER_NAME),
    apiBaseUrl: options.apiBaseUrl !== undefined ? options.apiBaseUrl : (dbSettings?.apiBaseUrl ?? config.MAILJET_API_BASE_URL),
  };

  return adapter(message, mergedOptions);
}

/**
 * Send welcome email after user registration.
 */
async function sendWelcomeEmail({ to, username, baseUrl, appName } = {}, options = {}) {
  const dbSettings = options.skipDbSettings ? null : await getEffectiveEmailSettings();
  const resolvedAppName = appName || dbSettings?.senderName || (await getAppDisplayName());
  const resolvedBase = baseUrl || (await resolveEffectiveBaseUrl(dbSettings));
  const cleanBase = String(resolvedBase || '').trim().replace(/\/+$/, '');
  const dashboardUrl = cleanBase ? `${cleanBase}/dashboard` : '';
  const content = buildWelcomeEmail({
    username: username || 'there',
    appName: resolvedAppName,
    dashboardUrl,
  });

  return sendEmail(
    {
      to,
      toName: username || '',
      fromName: dbSettings?.senderName || resolvedAppName,
      subject: content.subject,
      textPart: content.textPart,
      htmlPart: content.htmlPart,
      customId: 'signup-welcome',
    },
    options
  );
}

/**
 * Send password reset link email.
 */
async function sendPasswordResetEmail({ to, username, resetUrl, ttlMinutes, appName } = {}, options = {}) {
  const dbSettings = options.skipDbSettings ? null : await getEffectiveEmailSettings();
  const resolvedAppName = appName || dbSettings?.senderName || (await getAppDisplayName());
  const ttl = ttlMinutes ?? dbSettings?.ttlMinutes ?? config.PASSWORD_RESET_TOKEN_TTL_MIN;
  const content = buildPasswordResetEmail({
    username: username || 'there',
    appName: resolvedAppName,
    resetUrl,
    ttlMinutes: ttl,
  });

  return sendEmail(
    {
      to,
      toName: username || '',
      fromName: dbSettings?.senderName || resolvedAppName,
      subject: content.subject,
      textPart: content.textPart,
      htmlPart: content.htmlPart,
      customId: 'password-reset',
    },
    options
  );
}

/**
 * Send security confirmation email after password reset succeeds.
 */
async function sendPasswordChangedEmail({ to, username, baseUrl, appName } = {}, options = {}) {
  const dbSettings = options.skipDbSettings ? null : await getEffectiveEmailSettings();
  const resolvedAppName = appName || dbSettings?.senderName || (await getAppDisplayName());
  const resolvedBase = baseUrl || (await resolveEffectiveBaseUrl(dbSettings));
  const cleanBase = String(resolvedBase || '').trim().replace(/\/+$/, '');
  const loginUrl = cleanBase ? `${cleanBase}/login` : '';
  const content = buildPasswordChangedEmail({
    username: username || 'there',
    appName: resolvedAppName,
    loginUrl,
  });

  return sendEmail(
    {
      to,
      toName: username || '',
      fromName: dbSettings?.senderName || resolvedAppName,
      subject: content.subject,
      textPart: content.textPart,
      htmlPart: content.htmlPart,
      customId: 'password-changed',
    },
    options
  );
}

/**
 * Send an admin-initiated test email (bypasses email_enabled toggle).
 */
async function sendTestEmail({ to, baseUrl, appName } = {}, options = {}) {
  const dbSettings = options.skipDbSettings ? null : await getEffectiveEmailSettings();
  const resolvedAppName = appName || options.senderName || dbSettings?.senderName || (await getAppDisplayName());
  const resolvedBase = baseUrl || (await resolveEffectiveBaseUrl(dbSettings));
  const cleanBase = String(resolvedBase || '').trim().replace(/\/+$/, '');
  const timestamp = new Date().toISOString();

  return sendEmail(
    {
      to,
      toName: 'Admin Test',
      fromName: resolvedAppName,
      subject: `${resolvedAppName} — Test email`,
      textPart: [
        `This is a test email from ${resolvedAppName}.`,
        '',
        `Provider: ${config.EMAIL_PROVIDER || 'mailjet'}`,
        `Effective Base URL: ${cleanBase}`,
        `Sent at: ${timestamp}`,
      ].join('\n'),
      htmlPart: `<p>This is a test email from <strong>${String(resolvedAppName).replace(/[<>&"']/g, '')}</strong>.</p><p style="color:#666;font-size:13px;">Provider: ${String(config.EMAIL_PROVIDER || 'mailjet').replace(/[<>&"']/g, '')}<br>Effective Base URL: ${String(cleanBase).replace(/[<>&"']/g, '')}<br>Sent at: ${timestamp}</p>`,
      customId: 'admin-test-email',
    },
    { ...options, forceSend: true }
  );
}

module.exports = {
  EMAIL_ADAPTERS,
  isPlaceholderOrEmpty,
  isValidHttpBaseUrl,
  isMailjetConfigured,
  isEmailConfigured,
  getEffectiveEmailSettings,
  resolveEffectiveBaseUrl,
  buildMailjetAuthHeader,
  redactSensitive,
  getAppDisplayName,
  sendViaMailjet,
  sendEmail,
  sendWelcomeEmail,
  sendPasswordResetEmail,
  sendPasswordChangedEmail,
  sendTestEmail,
};
