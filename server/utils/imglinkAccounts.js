const crypto = require('crypto');

const DEFAULT_IMGLINK_HOURLY_LIMIT = 100;
const DEFAULT_IMGLINK_SAFE_LIMIT = 85;
const PRIMARY_IMGLINK_ACCOUNT_ID = 'acct_1';

function parseRawApiKeysList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '[]') return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {
      return trimmed
        .split(/[\r\n,;]+/)
        .map(s => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function generateImgLinkAccountId(seedIndex = null) {
  if (seedIndex === 0) return PRIMARY_IMGLINK_ACCOUNT_ID;
  return `acct_${crypto.randomBytes(4).toString('hex')}`;
}

function defaultAccountLabel(index) {
  return index === 0 ? 'Account 1 (Primary)' : `Account ${index + 1}`;
}

function sanitizeAccountId(rawId, fallbackIndex = null) {
  const cleaned = String(rawId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned || generateImgLinkAccountId(fallbackIndex);
}

/**
 * Normalize ImgLink account entries into a clean, deduplicated array:
 * [{ id, label, api_key, enabled, account_identity, created_at }]
 */
function normalizeImgLinkAccounts(rawInput, fallbackSingleKey = '', options = {}) {
  const dropEmptyKeys = options.dropEmptyKeys !== false;
  let items = parseRawApiKeysList(rawInput);

  const singleKey = String(fallbackSingleKey || '').trim();
  if (items.length === 0 && singleKey) {
    items = [{
      id: PRIMARY_IMGLINK_ACCOUNT_ID,
      label: defaultAccountLabel(0),
      api_key: singleKey,
      enabled: true
    }];
  }

  const seenIds = new Set();
  const seenKeys = new Set();
  const normalized = [];

  for (let i = 0; i < items.length; i++) {
    const entry = items[i];
    const obj = typeof entry === 'string'
      ? { api_key: entry }
      : (entry && typeof entry === 'object' ? entry : null);
    if (!obj) continue;

    const apiKey = String(obj.api_key || obj.apiKey || obj.key || '').trim();
    if (dropEmptyKeys && !apiKey) continue;
    if (apiKey && seenKeys.has(apiKey)) continue;
    if (apiKey) seenKeys.add(apiKey);

    let id = sanitizeAccountId(obj.id, normalized.length === 0 ? 0 : null);
    while (seenIds.has(id)) {
      id = `acct_${crypto.randomBytes(4).toString('hex')}`;
    }
    seenIds.add(id);

    const rawLabel = String(obj.label || '').trim().slice(0, 80);
    const label = rawLabel || defaultAccountLabel(normalized.length);
    const enabled = obj.enabled !== false && obj.enabled !== 0 && obj.enabled !== 'false';
    const accountIdentity = String(obj.account_identity || obj.identity || '').trim().slice(0, 120);
    const createdAt = obj.created_at ? String(obj.created_at) : new Date().toISOString();

    normalized.push({
      id,
      label,
      api_key: apiKey,
      enabled,
      ...(accountIdentity ? { account_identity: accountIdentity } : {}),
      created_at: createdAt
    });
  }

  return normalized;
}

/**
 * Resolve effective ImgLink account list from DB row + env fallback,
 * honoring out-of-band direct SQL updates to legacy imglink_api_key.
 */
function resolveEffectiveImgLinkAccounts(row = null, envFallback = {}) {
  const envSingle = String(envFallback.IMGLINK_API_KEY || process.env.IMGLINK_API_KEY || '').trim();
  const envMulti = envFallback.IMGLINK_API_KEYS || process.env.IMGLINK_API_KEYS || '';

  const rowMultiRaw = row?.imglink_api_keys;
  const rowSingle = String(row?.imglink_api_key || '').trim();

  let accounts = normalizeImgLinkAccounts(rowMultiRaw, '');

  // Handle legacy/direct SQL tests updating only imglink_api_key without touching imglink_api_keys
  if (row && accounts.length > 0) {
    const hasAnyEnabledKey = accounts.some(a => a.enabled && a.api_key);
    if (!rowSingle && hasAnyEnabledKey) {
      // Legacy column was explicitly cleared out-of-band (e.g. test setting imglink_api_key = '')
      accounts = [];
    } else if (rowSingle && !accounts.some(a => a.api_key === rowSingle)) {
      // Legacy column was updated out-of-band to a new key (e.g. test setting imglink_api_key = 'ik_test')
      const idx0 = accounts[0];
      accounts[0] = {
        ...idx0,
        id: idx0.id || PRIMARY_IMGLINK_ACCOUNT_ID,
        api_key: rowSingle,
        enabled: true
      };
    }
  }

  if (accounts.length === 0) {
    if (rowSingle) {
      accounts = normalizeImgLinkAccounts([], rowSingle);
    } else if (!row || (row.imglink_api_key === '' || row.imglink_api_key === null || row.imglink_api_key === undefined)) {
      const envParsed = normalizeImgLinkAccounts(envMulti, envSingle);
      if (envParsed.length > 0 && !row) {
        accounts = envParsed;
      } else if (envParsed.length > 0 && row && (row.imglink_api_keys === '[]' || !row.imglink_api_keys) && !rowSingle) {
        accounts = envParsed;
      }
    }
  }

  return accounts;
}

function getPrimaryImgLinkApiKey(accounts = []) {
  const firstEnabled = accounts.find(a => a && a.enabled && a.api_key);
  return firstEnabled ? firstEnabled.api_key : '';
}

module.exports = {
  DEFAULT_IMGLINK_HOURLY_LIMIT,
  DEFAULT_IMGLINK_SAFE_LIMIT,
  PRIMARY_IMGLINK_ACCOUNT_ID,
  parseRawApiKeysList,
  generateImgLinkAccountId,
  defaultAccountLabel,
  sanitizeAccountId,
  normalizeImgLinkAccounts,
  resolveEffectiveImgLinkAccounts,
  getPrimaryImgLinkApiKey
};
