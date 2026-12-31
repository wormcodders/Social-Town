const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const config = require('../config');
const { dbGet, dbRun, dbAll, initSupabase } = require('../db');
const {
  normalizeImgLinkAccounts,
  resolveEffectiveImgLinkAccounts,
  getPrimaryImgLinkApiKey
} = require('./imglinkAccounts');

/**
 * Retrieve current AI & Cloud configuration from the database.
 */
async function getAISettings() {
  const envDbUrl = config.DATABASE_URL || '';
  const defaultDbProvider = config.DATABASE_PROVIDER || (envDbUrl ? 'cloud' : 'local');
  const defaultStorageProvider = config.STORAGE_PROVIDER || 'cloud';
  const envFallback = {
    IMGLINK_API_KEY: config.IMGLINK_API_KEY || '',
    IMGLINK_API_KEYS: config.IMGLINK_API_KEYS || ''
  };

  try {
    const row = await dbGet('SELECT * FROM ai_settings WHERE id = 1');
    if (row) {
      const imglinkAccounts = resolveEffectiveImgLinkAccounts(row, envFallback);
      const primaryImgLinkKey = getPrimaryImgLinkApiKey(imglinkAccounts) || row.imglink_api_key || config.IMGLINK_API_KEY || '';
      return {
        id: row.id || 1,
        llm_endpoint: row.llm_endpoint || config.LLM_ENDPOINT || 'http://localhost:11434/v1',
        llm_api_key: row.llm_api_key || config.LLM_API_KEY || '',
        llm_model: row.llm_model || config.LLM_MODEL || 'llama3.2-vision',
        llm_prompt: row.llm_prompt || '',
        face_api_endpoint: row.face_api_endpoint || config.FACE_API_ENDPOINT || 'oxrynajtae/FaceComparision',
        face_api_key: row.face_api_key || config.FACE_API_KEY || '',
        face_duplicate_threshold: row.face_duplicate_threshold ?? 75.0,
        face_consistency_threshold: row.face_consistency_threshold ?? 60.0,
        auto_check_enabled: row.auto_check_enabled ?? 1,
        imglink_api_key: primaryImgLinkKey,
        imglink_api_keys: imglinkAccounts,
        catbox_userhash: row.catbox_userhash || config.CATBOX_USERHASH || '',
        streamtape_login: row.streamtape_login || config.STREAMTAPE_LOGIN || process.env.STREAMTAPE_LOGIN || '',
        streamtape_key: row.streamtape_key || config.STREAMTAPE_KEY || process.env.STREAMTAPE_KEY || '',
        storage_provider: row.storage_provider || defaultStorageProvider,
        supabase_connection_string: row.supabase_connection_string || envDbUrl,
        database_provider: row.database_provider || defaultDbProvider,
        email_enabled: row.email_enabled !== undefined && row.email_enabled !== null ? (Number(row.email_enabled) !== 0 ? 1 : 0) : 1,
        mailjet_sender_email: (row.mailjet_sender_email || config.MAILJET_SENDER_EMAIL || '').trim(),
        mailjet_sender_name: (row.mailjet_sender_name || config.MAILJET_SENDER_NAME || '').trim(),
        mailjet_api_base_url: (row.mailjet_api_base_url || config.MAILJET_API_BASE_URL || 'https://api.mailjet.com').trim().replace(/\/+$/, ''),
        password_reset_token_ttl_min: Math.max(5, Math.min(1440, parseInt(row.password_reset_token_ttl_min ?? config.PASSWORD_RESET_TOKEN_TTL_MIN ?? 30, 10) || 30)),
        email_base_url: (row.email_base_url || '').trim().replace(/\/+$/, '')
      };
    }
  } catch (err) {
    console.warn('[getAISettings] Notice:', err.message);
  }
  
  // Return default settings if none found
  const defaultAccounts = resolveEffectiveImgLinkAccounts(null, envFallback);
  return {
    id: 1,
    llm_endpoint: config.LLM_ENDPOINT || 'http://localhost:11434/v1',
    llm_api_key: config.LLM_API_KEY || '',
    llm_model: config.LLM_MODEL || 'llama3.2-vision',
    llm_prompt: '',
    face_api_endpoint: config.FACE_API_ENDPOINT || 'oxrynajtae/FaceComparision',
    face_api_key: config.FACE_API_KEY || '',
    face_duplicate_threshold: 75.0,
    face_consistency_threshold: 60.0,
    auto_check_enabled: 1,
    imglink_api_key: getPrimaryImgLinkApiKey(defaultAccounts),
    imglink_api_keys: defaultAccounts,
    catbox_userhash: config.CATBOX_USERHASH || '',
    streamtape_login: config.STREAMTAPE_LOGIN || process.env.STREAMTAPE_LOGIN || '',
    streamtape_key: config.STREAMTAPE_KEY || process.env.STREAMTAPE_KEY || '',
    storage_provider: defaultStorageProvider,
    supabase_connection_string: envDbUrl,
    database_provider: defaultDbProvider,
    email_enabled: 1,
    mailjet_sender_email: (config.MAILJET_SENDER_EMAIL || '').trim(),
    mailjet_sender_name: (config.MAILJET_SENDER_NAME || '').trim(),
    mailjet_api_base_url: (config.MAILJET_API_BASE_URL || 'https://api.mailjet.com').trim().replace(/\/+$/, ''),
    password_reset_token_ttl_min: Math.max(5, Math.min(1440, parseInt(config.PASSWORD_RESET_TOKEN_TTL_MIN ?? 30, 10) || 30)),
    email_base_url: ''
  };
}

/**
 * Update AI & Cloud configuration in the database.
 */
async function updateAISettings(settings) {
  const current = await getAISettings();

  let nextImgLinkAccounts = current.imglink_api_keys || [];
  let nextPrimaryImgLinkKey = current.imglink_api_key || '';

  if (settings.imglink_api_keys !== undefined) {
    nextImgLinkAccounts = normalizeImgLinkAccounts(settings.imglink_api_keys, '');
    nextPrimaryImgLinkKey = getPrimaryImgLinkApiKey(nextImgLinkAccounts);
  } else if (settings.imglink_api_key !== undefined) {
    const single = String(settings.imglink_api_key || '').trim();
    if (!single) {
      nextImgLinkAccounts = [];
      nextPrimaryImgLinkKey = '';
    } else if (nextImgLinkAccounts.length === 0) {
      nextImgLinkAccounts = normalizeImgLinkAccounts([], single);
      nextPrimaryImgLinkKey = single;
    } else {
      nextImgLinkAccounts = [
        { ...nextImgLinkAccounts[0], api_key: single, enabled: true },
        ...nextImgLinkAccounts.slice(1)
      ];
      nextImgLinkAccounts = normalizeImgLinkAccounts(nextImgLinkAccounts, '');
      nextPrimaryImgLinkKey = getPrimaryImgLinkApiKey(nextImgLinkAccounts) || single;
    }
  }

  const nextImgLinkKeysJson = JSON.stringify(nextImgLinkAccounts);

  const normalizeOptionalHttpUrl = (val, fallback = '') => {
    const clean = String(val ?? '').trim().replace(/\/+$/, '');
    if (!clean) return fallback;
    try {
      const parsed = new URL(clean);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return clean;
      }
    } catch (_) {}
    return fallback;
  };

  const nextApiBaseUrl = settings.mailjet_api_base_url !== undefined
    ? normalizeOptionalHttpUrl(settings.mailjet_api_base_url, 'https://api.mailjet.com')
    : (current.mailjet_api_base_url || 'https://api.mailjet.com');

  const nextEmailBaseUrl = settings.email_base_url !== undefined
    ? normalizeOptionalHttpUrl(settings.email_base_url, '')
    : (current.email_base_url || '');

  const rawTtl = settings.password_reset_token_ttl_min !== undefined
    ? settings.password_reset_token_ttl_min
    : current.password_reset_token_ttl_min;
  const nextTtl = Math.max(5, Math.min(1440, parseInt(rawTtl, 10) || 30));

  const updated = {
    llm_endpoint: settings.llm_endpoint ?? current.llm_endpoint,
    llm_api_key: settings.llm_api_key !== undefined ? settings.llm_api_key : current.llm_api_key,
    llm_model: settings.llm_model ?? current.llm_model,
    llm_prompt: settings.llm_prompt ?? current.llm_prompt,
    face_api_endpoint: settings.face_api_endpoint ?? current.face_api_endpoint,
    face_api_key: settings.face_api_key !== undefined ? settings.face_api_key : current.face_api_key,
    face_duplicate_threshold: settings.face_duplicate_threshold ?? current.face_duplicate_threshold,
    face_consistency_threshold: settings.face_consistency_threshold ?? current.face_consistency_threshold,
    auto_check_enabled: settings.auto_check_enabled !== undefined ? (settings.auto_check_enabled ? 1 : 0) : current.auto_check_enabled,
    imglink_api_key: nextPrimaryImgLinkKey,
    imglink_api_keys: nextImgLinkAccounts,
    imglink_api_keys_json: nextImgLinkKeysJson,
    catbox_userhash: settings.catbox_userhash !== undefined ? settings.catbox_userhash : current.catbox_userhash,
    streamtape_login: settings.streamtape_login !== undefined ? settings.streamtape_login : current.streamtape_login,
    streamtape_key: settings.streamtape_key !== undefined ? settings.streamtape_key : current.streamtape_key,
    storage_provider: settings.storage_provider ?? current.storage_provider,
    supabase_connection_string: settings.supabase_connection_string !== undefined ? settings.supabase_connection_string : current.supabase_connection_string,
    database_provider: settings.database_provider ?? current.database_provider,
    email_enabled: settings.email_enabled !== undefined ? (settings.email_enabled ? 1 : 0) : current.email_enabled,
    mailjet_sender_email: settings.mailjet_sender_email !== undefined ? String(settings.mailjet_sender_email || '').trim() : current.mailjet_sender_email,
    mailjet_sender_name: settings.mailjet_sender_name !== undefined ? String(settings.mailjet_sender_name || '').trim() : current.mailjet_sender_name,
    mailjet_api_base_url: nextApiBaseUrl,
    password_reset_token_ttl_min: nextTtl,
    email_base_url: nextEmailBaseUrl
  };

  await dbRun(
    `UPDATE ai_settings SET
      llm_endpoint = ?,
      llm_api_key = ?,
      llm_model = ?,
      llm_prompt = ?,
      face_api_endpoint = ?,
      face_api_key = ?,
      face_duplicate_threshold = ?,
      face_consistency_threshold = ?,
      auto_check_enabled = ?,
      imglink_api_key = ?,
      imglink_api_keys = ?,
      catbox_userhash = ?,
      streamtape_login = ?,
      streamtape_key = ?,
      storage_provider = ?,
      supabase_connection_string = ?,
      database_provider = ?,
      email_enabled = ?,
      mailjet_sender_email = ?,
      mailjet_sender_name = ?,
      mailjet_api_base_url = ?,
      password_reset_token_ttl_min = ?,
      email_base_url = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = 1`,
    [
      updated.llm_endpoint,
      updated.llm_api_key,
      updated.llm_model,
      updated.llm_prompt,
      updated.face_api_endpoint,
      updated.face_api_key,
      updated.face_duplicate_threshold,
      updated.face_consistency_threshold,
      updated.auto_check_enabled,
      updated.imglink_api_key,
      updated.imglink_api_keys_json,
      updated.catbox_userhash,
      updated.streamtape_login,
      updated.streamtape_key,
      updated.storage_provider,
      updated.supabase_connection_string,
      updated.database_provider,
      updated.email_enabled,
      updated.mailjet_sender_email,
      updated.mailjet_sender_name,
      updated.mailjet_api_base_url,
      updated.password_reset_token_ttl_min,
      updated.email_base_url
    ]
  );

  // Always mirror configuration to local SQLite bootstrap so server reboots can auto-connect
  try {
    const { db: sqliteDb } = require('../db');
    if (sqliteDb) {
      sqliteDb.run(
        `UPDATE ai_settings SET
          llm_endpoint = ?,
          llm_api_key = ?,
          llm_model = ?,
          llm_prompt = ?,
          face_api_endpoint = ?,
          face_api_key = ?,
          face_duplicate_threshold = ?,
          face_consistency_threshold = ?,
          auto_check_enabled = ?,
          imglink_api_key = ?,
          imglink_api_keys = ?,
          catbox_userhash = ?,
          streamtape_login = ?,
          streamtape_key = ?,
          storage_provider = ?,
          supabase_connection_string = ?,
          database_provider = ?,
          email_enabled = ?,
          mailjet_sender_email = ?,
          mailjet_sender_name = ?,
          mailjet_api_base_url = ?,
          password_reset_token_ttl_min = ?,
          email_base_url = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = 1`,
        [
          updated.llm_endpoint,
          updated.llm_api_key,
          updated.llm_model,
          updated.llm_prompt,
          updated.face_api_endpoint,
          updated.face_api_key,
          updated.face_duplicate_threshold,
          updated.face_consistency_threshold,
          updated.auto_check_enabled,
          updated.imglink_api_key,
          updated.imglink_api_keys_json,
          updated.catbox_userhash,
          updated.streamtape_login,
          updated.streamtape_key,
          updated.storage_provider,
          updated.supabase_connection_string,
          updated.database_provider,
          updated.email_enabled,
          updated.mailjet_sender_email,
          updated.mailjet_sender_name,
          updated.mailjet_api_base_url,
          updated.password_reset_token_ttl_min,
          updated.email_base_url
        ],
        () => {}
      );
    }
  } catch (_) {}

  // If switching database provider to Cloud PostgreSQL (Supabase / Aiven), activate it
  if (config.isCloudDatabaseProvider(updated.database_provider) && updated.supabase_connection_string) {
    try {
      await initSupabase(updated.supabase_connection_string);
    } catch (dbErr) {
      console.warn('[updateAISettings] Failed to switch to Cloud PostgreSQL:', dbErr.message);
    }
  }

  // Reset cached face API client & cooldown when face endpoint/credentials change
  if (settings.face_api_endpoint !== undefined || settings.face_api_key !== undefined) {
    resetGradioFaceClient(true);
  }

  return updated;
}

/**
 * Resolve an avatar or media URL/path to an absolute file path.
 * If already an HTTP/HTTPS URL, returns the URL.
 */
function resolveFilePath(urlOrPath) {
  if (!urlOrPath) return null;
  if (typeof urlOrPath === 'string' && (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://'))) {
    return urlOrPath;
  }
  if (path.isAbsolute(urlOrPath) && fs.existsSync(urlOrPath)) {
    return urlOrPath;
  }

  // If path starts with /uploads/
  let relPath = urlOrPath;
  if (relPath.startsWith('/')) {
    relPath = relPath.substring(1);
  }
  if (relPath.startsWith('uploads/')) {
    relPath = relPath.replace(/^uploads\//, '');
    const fullPath = path.join(config.UPLOAD_DIR, relPath);
    if (fs.existsSync(fullPath)) return fullPath;
  }

  // Check in public/uploads and public/
  const inPublicUploads = path.join(config.ROOT_DIR, 'public', 'uploads', relPath.replace(/^uploads\//, ''));
  if (fs.existsSync(inPublicUploads)) return inPublicUploads;

  const inPublic = path.join(config.ROOT_DIR, 'public', relPath);
  if (fs.existsSync(inPublic)) return inPublic;

  // Fallback checks
  const directPath = path.join(config.ROOT_DIR, relPath);
  if (fs.existsSync(directPath)) return directPath;

  const inUploadDir = path.join(config.UPLOAD_DIR, path.basename(urlOrPath));
  if (fs.existsSync(inUploadDir)) return inUploadDir;

  const inAvatars = path.join(config.UPLOAD_DIR, 'avatars', path.basename(urlOrPath));
  if (fs.existsSync(inAvatars)) return inAvatars;

  const inPublicAvatars = path.join(config.ROOT_DIR, 'public', 'uploads', 'avatars', path.basename(urlOrPath));
  if (fs.existsSync(inPublicAvatars)) return inPublicAvatars;

  return null;
}

/**
 * Convert local image file or remote image URL to base64 Data URL.
 */
async function imageInputToDataUrl(urlOrPath) {
  if (!urlOrPath) return null;

  // Handle existing base64 Data URL
  if (typeof urlOrPath === 'string' && urlOrPath.startsWith('data:')) {
    return urlOrPath;
  }

  // Handle remote HTTP/HTTPS image URL (e.g. from imglink.cc)
  if (typeof urlOrPath === 'string' && (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://'))) {
    try {
      const resp = await fetch(urlOrPath, { headers: { 'User-Agent': 'MediaShare/1.0' } });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const arrayBuffer = await resp.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const mime = resp.headers.get('content-type') || 'image/jpeg';
      return `data:${mime};base64,${buffer.toString('base64')}`;
    } catch (e) {
      console.warn('[imageInputToDataUrl] Could not fetch remote URL, passing direct URL:', e.message);
      return urlOrPath;
    }
  }

  // Handle local file
  const filePath = resolveFilePath(urlOrPath);
  if (!filePath || !fs.existsSync(filePath)) return null;

  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml'
  };
  const mimeType = mimeTypes[ext] || 'image/jpeg';
  const buffer = fs.readFileSync(filePath);

  // If SVG, convert to high-res JPEG so vision models won't choke on vector XML
  if (ext === '.svg' || mimeType === 'image/svg+xml') {
    try {
      const sharp = require('sharp');
      const jpgBuf = await sharp(buffer).jpeg({ quality: 90 }).toBuffer();
      return `data:image/jpeg;base64,${jpgBuf.toString('base64')}`;
    } catch (svgErr) {
      console.warn('[imageInputToDataUrl] SVG rasterization failed, using raw:', svgErr.message);
    }
  }

  // Optimize and downscale large avatar images before base64 encoding
  // Large files (> 1MB or > 1024px) trigger HTTP 413 or token limits on remote vision APIs (NVIDIA, Groq, OpenAI)
  try {
    const sharp = require('sharp');
    const optimized = await sharp(buffer)
      .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    return `data:image/jpeg;base64,${optimized.toString('base64')}`;
  } catch (optErr) {
    return `data:${mimeType};base64,${buffer.toString('base64')}`;
  }
}

/**
 * Convert local image file to base64 Data URL synchronously (legacy helper)
 */
function fileToDataUrl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml'
  };
  const mimeType = mimeTypes[ext] || 'image/jpeg';
  const buffer = fs.readFileSync(filePath);
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

/**
 * Robust parser for LLM profile responses.
 * Handles <think> blocks, markdown code blocks, trailing commas, unescaped quotes,
 * plain-text key-value responses, case-insensitive keys, and nested structures.
 */
function parseLLMProfileResponse(rawContent) {
  if (!rawContent || typeof rawContent !== 'string') return null;

  // 1. Strip think / thought / reasoning blocks (e.g. DeepSeek-R1, Qwen reasoning, StepFun, Nemotron)
  let cleaned = rawContent
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '')
    .trim();

  // If <think> was unclosed (cut off by token limit or model generated without closing tag), isolate JSON
  if (cleaned.includes('<think>') || cleaned.includes('<thought>') || cleaned.includes('<reasoning>')) {
    const firstJsonBrace = cleaned.indexOf('{');
    if (firstJsonBrace !== -1) {
      cleaned = cleaned.substring(firstJsonBrace).trim();
    } else {
      cleaned = cleaned
        .replace(/<think>[\s\S]*/gi, '')
        .replace(/<thought>[\s\S]*/gi, '')
        .replace(/<reasoning>[\s\S]*/gi, '')
        .trim();
    }
  }

  // 2. Strip markdown code fences if wrapped
  cleaned = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed = null;

  // 3. Try to locate JSON object
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidateJson = cleaned.substring(firstBrace, lastBrace + 1);
    try {
      parsed = JSON.parse(candidateJson);
    } catch (e1) {
      // Try repairing common JSON issues (trailing commas, single quotes, unquoted keys)
      try {
        const repaired = candidateJson
          .replace(/,\s*([\}\]])/g, '$1') // trailing commas
          .replace(/([{,]\s*)(\w+)\s*:/g, '$1"$2":') // unquoted keys
          .replace(/:\s*'([^']*)'/g, ':"$1"'); // single-quoted values
        parsed = JSON.parse(repaired);
      } catch (e2) {
        // Continue to regex fallback
      }
    }
  }

  // 4. If parsed as array, take first object
  if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object') {
    parsed = parsed[0];
  }

  // 5. If parsed object has a nested "profile", "person", or "data" wrapper
  if (parsed && typeof parsed === 'object') {
    const inner = parsed.profile || parsed.person || parsed.data || parsed.subject || parsed.model;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      parsed = { ...inner, ...parsed };
    }
  }

  // Helper to get case-insensitive / synonym property
  const getField = (obj, keys) => {
    if (!obj || typeof obj !== 'object') return null;
    for (const k of keys) {
      for (const prop of Object.keys(obj)) {
        if (prop.toLowerCase() === k.toLowerCase() && obj[prop] !== undefined && obj[prop] !== null) {
          const val = String(obj[prop]).trim();
          if (val) return val;
        }
      }
    }
    return null;
  };

  // 6. Regex extraction fallback if JSON parsing failed completely
  const regexExtract = (patterns, text) => {
    for (const pat of patterns) {
      const match = text.match(pat);
      if (match && match[1] && match[1].trim()) {
        return match[1].trim().replace(/^["'*]+|["'*]+$/g, '').trim();
      }
    }
    return null;
  };

  let name = getField(parsed, ['name', 'full_name', 'fullName', 'person_name', 'subject_name', 'model_name']);
  if (!name) {
    name = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:name|full[_\s]?name|person[_\s]?name)\b[\s*"'#]*[:=][\s*]*["']?([^"\r\n,*]+)/i,
      /"name"\s*:\s*"([^"]+)"/i
    ], cleaned);
  }
  // Fallback to searching unstripped rawContent if thinking tags stripped the answer
  if (!name && rawContent !== cleaned) {
    name = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:name|full[_\s]?name|person[_\s]?name)\b[\s*"'#]*[:=][\s*]*["']?([^"\r\n,*]+)/i,
      /"name"\s*:\s*"([^"]+)"/i
    ], rawContent);
  }

  let country = getField(parsed, ['country', 'nationality', 'origin', 'location', 'region']);
  if (!country) {
    country = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:country|nationality|origin|location)\b[\s*"'#]*[:=][\s*]*["']?([^"\r\n,*]+)/i,
      /"country"\s*:\s*"([^"]+)"/i
    ], cleaned);
  }
  if (!country && rawContent !== cleaned) {
    country = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:country|nationality|origin|location)\b[\s*"'#]*[:=][\s*]*["']?([^"\r\n,*]+)/i,
      /"country"\s*:\s*"([^"]+)"/i
    ], rawContent);
  }

  let ageVal = getField(parsed, ['age', 'years_old', 'estimated_age', 'years']);
  if (!ageVal) {
    ageVal = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:age|years[_\s]?old|estimated[_\s]?age)\b[\s*"'#]*[:=][\s*]*["']?(\d+)/i,
      /"age"\s*:\s*(\d+)/i
    ], cleaned);
  }
  if (!ageVal && rawContent !== cleaned) {
    ageVal = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:age|years[_\s]?old|estimated[_\s]?age)\b[\s*"'#]*[:=][\s*]*["']?(\d+)/i,
      /"age"\s*:\s*(\d+)/i
    ], rawContent);
  }

  let bio = getField(parsed, ['bio', 'biography', 'about', 'description', 'summary']);
  if (!bio) {
    bio = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:bio|biography|about|description|summary)\b[\s*"'#]*[:=][\s*]*["']?([^\r\n}]+)/i,
      /"bio"\s*:\s*"([^"]+)"/i
    ], cleaned);
  }
  if (!bio && rawContent !== cleaned) {
    bio = regexExtract([
      /(?:^|[\r\n,*])[\s*"'#\-]*\b(?:bio|biography|about|description|summary)\b[\s*"'#]*[:=][\s*]*["']?([^\r\n}]+)/i,
      /"bio"\s*:\s*"([^"]+)"/i
    ], rawContent);
  }

  // Filter out dummy placeholder text generated when vision is unavailable
  const isPlaceholder = (val) => {
    if (!val) return true;
    const lower = val.toLowerCase();
    return lower.includes('example name') || lower.includes('your name') || lower.includes('insert name') ||
           lower.includes('example country') || lower.includes('example biography') || lower.includes('placeholder');
  };

  let region = getField(parsed, ['region', 'subregion', 'heritage', 'culture', 'ethnicity']);
  if (isPlaceholder(name)) name = null;
  if (isPlaceholder(country)) country = null;
  if (isPlaceholder(region) || (country && !isIndianCountry(country))) region = null;
  if (isPlaceholder(bio)) bio = null;

  let age = null;
  if (ageVal) {
    const num = parseInt(ageVal, 10);
    if (!isNaN(num) && num >= 18 && num <= 90) {
      age = num;
    }
  }

  return { name, country, region, age, bio };
}

/**
 * Regional naming logic applies exclusively when the inferred country is India / Indian.
 */
function isIndianCountry(country) {
  const norm = String(country || '').trim().toLowerCase();
  return /^(?:republic of\s+)?india(?:n)?$/.test(norm);
}

/**
 * Normalize a profile name for exact case- and whitespace-insensitive comparison.
 */
function normalizeSubjectName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Query all subject names from the database (active & inactive) to prevent duplicates.
 */
async function getAllSubjectNames() {
  const existingList = [];
  const normSet = new Set();
  try {
    const subjects = await dbAll('SELECT name FROM subjects');
    for (const s of subjects || []) {
      const clean = String(s.name || '').trim().replace(/\s+/g, ' ');
      if (clean) {
        existingList.push(clean);
        normSet.add(clean.toLowerCase());
      }
    }
  } catch (dbErr) {
    console.warn('[analyzeAvatarWithLLM] Could not query existing subjects:', dbErr.message);
  }
  return { existingList, normSet };
}

/**
 * Check directly against the database whether a subject name already exists (exact normalized match).
 */
async function isSubjectNameTaken(candidateName) {
  const norm = normalizeSubjectName(candidateName);
  if (!norm) return true;
  const { normSet } = await getAllSubjectNames();
  return normSet.has(norm);
}

/**
 * Deterministic unique name fallback if all LLM retries still collide.
 */
function buildUniqueFallbackName(baseName, normSet) {
  const cleanBase = String(baseName || '').trim().replace(/\s+/g, ' ') || 'Creator';
  const suffixes = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  for (const s of suffixes) {
    const cand = `${cleanBase} ${s}`;
    if (!normSet.has(cand.toLowerCase())) return cand;
  }
  let n = 11;
  while (normSet.has(`${cleanBase} ${n}`.toLowerCase())) {
    n++;
  }
  return `${cleanBase} ${n}`;
}

/**
 * Extract assistant text content across OpenAI, NVIDIA NIM, OpenRouter, Groq, Ollama, and KoboldCpp payloads.
 */
function extractContentFromLLMResult(result) {
  let rawContent = null;
  if (result?.choices?.[0]?.message?.content) {
    const c = result.choices[0].message.content;
    if (typeof c === 'string') rawContent = c;
    else if (Array.isArray(c)) rawContent = c.map(p => (typeof p === 'string' ? p : p.text || '')).join('\n');
  }
  if ((!rawContent || !rawContent.trim()) && result?.choices?.[0]?.message?.reasoning_content) {
    const rc = result.choices[0].message.reasoning_content;
    if (typeof rc === 'string') rawContent = rc;
  }
  if (!rawContent && typeof result?.choices?.[0]?.text === 'string') {
    rawContent = result.choices[0].text;
  } else if (!rawContent && typeof result?.message?.content === 'string') {
    rawContent = result.message.content;
  } else if (!rawContent && typeof result?.response === 'string') {
    rawContent = result.response;
  } else if (!rawContent && typeof result?.content === 'string') {
    rawContent = result.content;
  } else if (!rawContent && typeof result?.generated_text === 'string') {
    rawContent = result.generated_text;
  }
  return rawContent;
}

/**
 * Execute candidate payload formats against a single LLM endpoint until a non-empty response is obtained.
 */
async function invokeLLMEndpoint(candidate, requestHeaders, payloadAttempts) {
  let rawContent = null;
  let lastAttemptError = null;

  for (const attempt of payloadAttempts) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 300000);

      const response = await fetch(candidate.url, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(attempt.body),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        const err = new Error(`HTTP ${response.status} ${response.statusText}: ${errorBody.slice(0, 300)}`);
        if (response.status === 400 || response.status === 422) {
          console.warn(`[analyzeAvatarWithLLM] ${attempt.desc} returned ${response.status}. Trying next format...`);
          lastAttemptError = err;
          continue;
        }
        throw err;
      }

      const result = await response.json();
      rawContent = extractContentFromLLMResult(result);
      if (rawContent && rawContent.trim()) {
        return rawContent;
      }
    } catch (fetchErr) {
      lastAttemptError = fetchErr;
      if (fetchErr.name === 'AbortError') {
        throw new Error(`LLM inference timed out at ${candidate.url}`);
      }
      console.warn(`[analyzeAvatarWithLLM] Attempt ${attempt.desc} failed: ${fetchErr.message}`);
    }
  }

  throw lastAttemptError || new Error('LLM returned an empty response.');
}

/**
 * Build lightweight text-only retry payloads when regenerating a duplicate profile name.
 */
function buildTextRetryPayloads(candidate, promptText, temperature) {
  const isNvidia = candidate.url.includes('nvidia.com');
  const maxTokens = isNvidia ? 2048 : 1024;
  if (isNvidia) {
    return [
      {
        desc: 'NVIDIA text retry with thinking',
        body: {
          model: candidate.model,
          messages: [{ role: 'user', content: promptText }],
          max_tokens: maxTokens,
          temperature,
          top_p: 0.95,
          reasoning_budget: 1024,
          chat_template_kwargs: { enable_thinking: true }
        }
      },
      {
        desc: 'NVIDIA text retry standard',
        body: {
          model: candidate.model,
          messages: [{ role: 'user', content: promptText }],
          max_tokens: maxTokens,
          temperature,
          top_p: 0.95
        }
      }
    ];
  }
  return [
    {
      desc: 'text retry standard',
      body: {
        model: candidate.model,
        messages: [{ role: 'user', content: promptText }],
        temperature,
        max_tokens: maxTokens
      }
    }
  ];
}

/**
 * Call the configured Vision LLM to analyze the avatar image and extract profile details.
 * Ensures generated name is unique and avoids repeating existing profile names/surnames.
 */
async function analyzeAvatarWithLLM(avatarPathOrUrl) {
  // Query all existing subject names from DB to enforce exact uniqueness
  const { existingList } = await getAllSubjectNames();

  const dataUrl = await imageInputToDataUrl(avatarPathOrUrl);
  if (!dataUrl) {
    console.warn(`[analyzeAvatarWithLLM] Avatar image could not be loaded into Data URL: ${avatarPathOrUrl}.`);
    throw new Error('Avatar image could not be loaded into base64 Data URL for AI analysis.');
  }

  const settings = await getAISettings();
  // Cap prompt list to recent 80 names so prompts stay fast; exact DB check still enforces 100% uniqueness
  const promptBannedNames = existingList.slice(-80);
  const existingListStr = promptBannedNames.length > 0 ? promptBannedNames.join(', ') : 'None yet';

  // Build list of candidate endpoints (configured endpoint first, then local fallback if primary fails)
  const candidateEndpoints = [];
  if (settings.llm_endpoint && settings.llm_endpoint.trim()) {
    let ep = settings.llm_endpoint.trim();
    if (ep.endsWith('/')) ep = ep.slice(0, -1);
    if (!ep.endsWith('/chat/completions')) {
      if (ep.endsWith('/v1')) {
        ep = `${ep}/chat/completions`;
      } else {
        ep = `${ep}/v1/chat/completions`;
      }
    }
    candidateEndpoints.push({
      url: ep,
      model: settings.llm_model || 'llama3.2-vision',
      isPrimary: true
    });
  }

  // Only if no endpoint is configured at all, add local LM Studio and Ollama as default discovery endpoints
  if (candidateEndpoints.length === 0) {
    candidateEndpoints.push({
      url: 'http://127.0.0.1:1234/v1/chat/completions',
      model: 'qwen3.5-v',
      isPrimary: false
    });
    candidateEndpoints.push({
      url: 'http://127.0.0.1:11434/v1/chat/completions',
      model: 'llama3.2-vision',
      isPrimary: false
    });
  }

  const systemPrompt = settings.llm_prompt && settings.llm_prompt.trim().length > 0
    ? settings.llm_prompt
    : `You are an expert AI stylist and creative profiler. Analyze the portrait/avatar image provided and return structured data about the person.
Your response MUST be a single, valid JSON object with the following fields:
- "country": Standardized country of origin (e.g. "India", "United States", "Pakistan", "Bangladesh", "Nepal", "Sri Lanka", "Brazil", "United Kingdom", etc.).
- "region": ONLY if "country" is "India", infer a specific Indian regional or cultural heritage from appearance, styling, and features (e.g. "South Indian (Tamil)", "South Indian (Malayali)", "South Indian (Telugu)", "South Indian (Kannada)", "Bengali", "Punjabi", "Maharashtrian", "Gujarati", "Kashmiri", "Rajasthani", "Odia", "Northeast Indian", "Goan", "North Indian"). For all non-Indian countries, leave "region" empty ("").
- "age": A realistic estimated integer age (e.g. 24).
- "name": A realistic, natural, uncommon full name matching the inferred "country" (and ONLY if "country" is "India", match the inferred Indian "region" using authentic regional first names and surnames—e.g. Tamil/Malayali/Bengali/Punjabi/Gujarati/Marathi/etc.—and avoid generic overused names like "Priya Sharma" or "Ananya Patel"). CRITICAL REQUIREMENT: You MUST NOT reuse any of these existing names: [${existingListStr}].
- "bio": A short, glamorous, engaging bio (3-4 sentences with erotic emojis, max 400 characters) written in an authentic tone that drips with charisma. She's a gorgeous whore who treats dating like a buffet; ready to devour any stranger for a quick, filthy hookup.
Output strictly JSON without markdown delimiters or extra text.`;

  const userPrompt = `Analyze this profile picture/avatar.
Identify her country. ONLY if the country is India, also infer her specific Indian regional/cultural background (e.g. South Indian, Bengali, Punjabi, Marathi, Gujarati, Kashmiri, Northeast Indian, etc.) to choose a wider, authentic, DISTINCT NON-DUPLICATE regional name; for any non-Indian country, leave "region" empty ("") and pick an uncommon, authentic name fitting her country.
DO NOT use any existing name: ${existingListStr}. Estimate her age and write an attractive, glamorous bio.
Return strictly valid JSON with keys: "country", "region", "age", "name", "bio".`;

  const headers = { 'Content-Type': 'application/json' };
  if (settings.llm_api_key && settings.llm_api_key.trim().length > 0) {
    headers['Authorization'] = `Bearer ${settings.llm_api_key.trim()}`;
  }

  let lastError = null;

  for (const candidate of candidateEndpoints) {
    try {
      console.log(`[analyzeAvatarWithLLM] Attempting vision LLM analysis via ${candidate.url} (model: ${candidate.model})...`);
      
      const isNvidia = candidate.url.includes('nvidia.com');
      const isReasoning = candidate.model.toLowerCase().includes('reasoning') ||
                          candidate.model.toLowerCase().includes('step-5') ||
                          candidate.model.toLowerCase().includes('deepseek-r1') ||
                          candidate.model.toLowerCase().includes('qwq');

      const maxTokens = isReasoning || isNvidia ? 4096 : 2048;
      const temperature = isReasoning || isNvidia ? 0.6 : 0.7;
      const topP = isReasoning || isNvidia ? 0.95 : 1.0;

      const requestHeaders = { ...headers };
      if (candidate.url.includes('openrouter.ai')) {
        requestHeaders['HTTP-Referer'] = 'http://localhost:3000';
        requestHeaders['X-Title'] = 'MediaShare';
      }

      // Build prioritized list of payload attempts based on provider characteristics
      const payloadAttempts = [];

      if (isNvidia) {
        // NVIDIA NIM reasoning models (e.g. nemotron-3-nano-omni, step-5-preview)
        // Format 1: Single user message with chat_template_kwargs thinking enabled
        payloadAttempts.push({
          desc: 'NVIDIA multimodal with thinking enabled',
          body: {
            model: candidate.model,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: `${systemPrompt}\n\n${userPrompt}` },
                  { type: 'image_url', image_url: { url: dataUrl } }
                ]
              }
            ],
            max_tokens: maxTokens,
            temperature,
            top_p: topP,
            reasoning_budget: 2048,
            chat_template_kwargs: { enable_thinking: true }
          }
        });

        // Format 2: Single user message without chat_template_kwargs (for standard NVIDIA vision endpoints)
        payloadAttempts.push({
          desc: 'NVIDIA multimodal standard user message',
          body: {
            model: candidate.model,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: `${systemPrompt}\n\n${userPrompt}` },
                  { type: 'image_url', image_url: { url: dataUrl } }
                ]
              }
            ],
            max_tokens: maxTokens,
            temperature,
            top_p: topP
          }
        });

        // Format 3: System + User multimodal
        payloadAttempts.push({
          desc: 'NVIDIA multimodal with system role',
          body: {
            model: candidate.model,
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: [
                  { type: 'text', text: userPrompt },
                  { type: 'image_url', image_url: { url: dataUrl } }
                ]
              }
            ],
            max_tokens: maxTokens,
            temperature,
            top_p: topP
          }
        });

        // Format 4: Text-only fallback
        payloadAttempts.push({
          desc: 'NVIDIA text-only fallback',
          body: {
            model: candidate.model,
            messages: [
              {
                role: 'user',
                content: `${systemPrompt}\n\n${userPrompt}`
              }
            ],
            max_tokens: maxTokens,
            temperature,
            top_p: topP
          }
        });
      } else {
        // Standard OpenAI / OpenRouter / Groq / Ollama / LM Studio endpoints
        payloadAttempts.push({
          desc: 'multimodal standard (system + user)',
          body: {
            model: candidate.model,
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: [
                  { type: 'text', text: userPrompt },
                  { type: 'image_url', image_url: { url: dataUrl } }
                ]
              }
            ],
            temperature,
            max_tokens: maxTokens
          }
        });

        payloadAttempts.push({
          desc: 'multimodal single-user message',
          body: {
            model: candidate.model,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: `${systemPrompt}\n\n${userPrompt}` },
                  { type: 'image_url', image_url: { url: dataUrl } }
                ]
              }
            ],
            temperature,
            max_tokens: maxTokens
          }
        });

        payloadAttempts.push({
          desc: 'text-only fallback',
          body: {
            model: candidate.model,
            messages: [
              {
                role: 'user',
                content: `${systemPrompt}\n\n${userPrompt}`
              }
            ],
            temperature,
            max_tokens: maxTokens
          }
        });
      }

      const rawContent = await invokeLLMEndpoint(candidate, requestHeaders, payloadAttempts);

      // Robust extraction of profile fields from the model response
      const parsedData = parseLLMProfileResponse(rawContent);
      if (!parsedData) {
        throw new Error(`Could not parse profile fields from model output: "${rawContent.slice(0, 150)}..."`);
      }

      let generatedName = String(parsedData.name || '').trim().replace(/\s+/g, ' ');
      let currentBio = parsedData.bio || '';
      const country = parsedData.country || '';
      const region = isIndianCountry(country) ? (parsedData.region || '') : '';
      const age = parsedData.age || null;

      if (!generatedName) {
        throw new Error('AI model did not return a valid name. You can fill details manually.');
      }

      // Exact database check against all existing profile names; retry LLM with rejected feedback if matched
      const MAX_NAME_RETRIES = 4;
      const rejectedNames = [];
      let isTaken = await isSubjectNameTaken(generatedName);

      if (isTaken) {
        rejectedNames.push(generatedName);
        const retryTemps = [0.85, 0.92, 0.98, 1.0];

        for (let retryIdx = 0; retryIdx < MAX_NAME_RETRIES; retryIdx++) {
          console.warn(`[analyzeAvatarWithLLM] Exact name match "${generatedName}" found in DB. Retrying LLM (${retryIdx + 1}/${MAX_NAME_RETRIES}) for a unique name...`);
          try {
            const { existingList: latestNames } = await getAllSubjectNames();
            const banCombined = [...new Set([...latestNames.slice(-60), ...rejectedNames])].join(', ');
            const retryPrompt = `The profile name "${generatedName}" ALREADY EXISTS in our database.
Keep the exact same inferred profile details:
- Country: ${country || 'same as image'}
${region ? `- Regional/Cultural Background: ${region}\n` : ''}- Age: ${age || 'adult'}
- Current bio: ${JSON.stringify(currentBio)}

TASK: Generate a COMPLETELY DIFFERENT, uncommon, authentic first name and surname fitting this country${region ? ` (specifically ${region} regional heritage)` : ''} that is NOT in this forbidden list: [${banCombined}].
If the current bio mentions the rejected name "${generatedName.split(' ')[0]}", update the bio text cleanly to match your new name; otherwise keep the bio style intact.
Output strictly valid JSON: {"name": "...", "bio": "..."}`;

            const retryPayloads = buildTextRetryPayloads(candidate, retryPrompt, retryTemps[retryIdx] || 0.95);
            const retryRaw = await invokeLLMEndpoint(candidate, requestHeaders, retryPayloads);
            const retryParsed = parseLLMProfileResponse(retryRaw);
            const retryName = String(retryParsed?.name || '').trim().replace(/\s+/g, ' ');

            if (retryName) {
              const retryTaken = await isSubjectNameTaken(retryName);
              if (!retryTaken && !rejectedNames.some(r => normalizeSubjectName(r) === normalizeSubjectName(retryName))) {
                const oldFirst = generatedName.split(' ')[0];
                const newFirst = retryName.split(' ')[0];
                if (retryParsed?.bio) {
                  currentBio = retryParsed.bio;
                }
                if (oldFirst && newFirst && currentBio && oldFirst.toLowerCase() !== newFirst.toLowerCase()) {
                  const newFirstRe = new RegExp(`\\b${newFirst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
                  if (!newFirstRe.test(currentBio)) {
                    currentBio = currentBio.replace(
                      new RegExp(`\\b${oldFirst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
                      newFirst
                    );
                  }
                }
                generatedName = retryName;
                isTaken = false;
                console.log(`[analyzeAvatarWithLLM] Retry #${retryIdx + 1} produced unique name: "${generatedName}"`);
                break;
              }
              rejectedNames.push(retryName);
              generatedName = retryName;
            }
          } catch (retryErr) {
            console.warn(`[analyzeAvatarWithLLM] Name retry #${retryIdx + 1} failed: ${retryErr.message}`);
          }
        }
      }

      // Deterministic safety fallback only if all retries still collided
      if (isTaken) {
        const { normSet } = await getAllSubjectNames();
        generatedName = buildUniqueFallbackName(rejectedNames[0] || generatedName, normSet);
        console.warn(`[analyzeAvatarWithLLM] All ${MAX_NAME_RETRIES} LLM retries collided; applied unique fallback "${generatedName}".`);
      }

      console.log(`[analyzeAvatarWithLLM] Successfully generated profile for "${generatedName}"${region ? ` [${region}]` : ''} via ${candidate.model}`);
      return {
        name: generatedName,
        country,
        region,
        age,
        bio: currentBio,
        from_llm: true,
        model_used: candidate.model
      };
    } catch (err) {
      console.warn(`[analyzeAvatarWithLLM] Candidate endpoint ${candidate.url} failed: ${err.message}`);
      lastError = err;
    }
  }

  // If all candidate endpoints failed, throw error instead of feeding dummy data
  console.warn(`[analyzeAvatarWithLLM] All LLM endpoints failed (${lastError?.message || 'unknown error'}).`);
  throw new Error(`AI analysis failed: ${lastError?.message || 'LLM unreachable or returned invalid response'}. You can fill details manually.`);
}

/**
 * Extract the first frame of a video using ffmpeg or fallback to placeholder.
 * Returns the absolute path and relative URL of the extracted image.
 */
function extractVideoFirstFrame(videoPathOrUrl, customOutputDir = null) {
  const uploadsDir = config.UPLOADS_DIR || config.UPLOAD_DIR || path.resolve(__dirname, '../../uploads');
  const thumbsDir = customOutputDir || path.join(uploadsDir, 'thumbs');
  if (!fs.existsSync(thumbsDir)) {
    fs.mkdirSync(thumbsDir, { recursive: true });
  }

  // If remote URL, derive filename from URL
  let baseName = 'video_' + Date.now();
  let videoPath = videoPathOrUrl;
  const isRemote = videoPathOrUrl.startsWith('http://') || videoPathOrUrl.startsWith('https://');

  if (isRemote) {
    try {
      baseName = path.parse(new URL(videoPathOrUrl).pathname).name || baseName;
    } catch (e) {
      baseName = 'video_' + Date.now();
    }
  } else {
    videoPath = resolveFilePath(videoPathOrUrl);
    if (!videoPath) {
      console.warn(`Video file not found: ${videoPathOrUrl}`);
      return null;
    }
    baseName = path.parse(videoPath).name;
  }

  const frameFileName = `${baseName}_frame1.jpg`;
  const framePath = path.join(thumbsDir, frameFileName);
  const webUrl = customOutputDir ? null : `/uploads/thumbs/${frameFileName}`;

  if (fs.existsSync(framePath) && fs.statSync(framePath).size > 0) {
    return {
      filePath: framePath,
      url: webUrl
    };
  }

  try {
    execSync(`ffmpeg -y -i "${videoPath}" -ss 00:00:00.500 -vframes 1 -q:v 2 "${framePath}"`, {
      stdio: 'ignore',
      timeout: 30000
    });
  } catch (e) {
    try {
      execSync(`ffmpeg -y -i "${videoPath}" -vframes 1 -q:v 2 "${framePath}"`, {
        stdio: 'ignore',
        timeout: 30000
      });
    } catch (err2) {
      if (isRemote) {
        // Check if remote URL is an HTML embed webpage (like Streamtape /e/ or /v/) rather than a direct video stream
        const isHtmlEmbed = /streamtape\.(?:com|to|net)\/(?:e|v)\//i.test(videoPathOrUrl);
        if (isHtmlEmbed) {
          console.warn(`[extractVideoFirstFrame] Skipping direct curl download of embed URL: ${videoPathOrUrl}`);
          return null;
        }

        // Fallback: download remote video to a temporary local file and extract frame
        const tempVideoPath = path.join(thumbsDir, `temp_dl_${Date.now()}_${baseName}.mp4`);
        try {
          execSync(`curl -s -L --max-time 25 -o "${tempVideoPath}" "${videoPathOrUrl}"`, { stdio: 'ignore', timeout: 30000 });
          if (fs.existsSync(tempVideoPath) && fs.statSync(tempVideoPath).size > 0) {
            execSync(`ffmpeg -y -i "${tempVideoPath}" -vframes 1 -q:v 2 "${framePath}"`, { stdio: 'ignore', timeout: 30000 });
          }
        } catch (curlErr) {
          console.warn(`Remote video download/extraction fallback failed: ${curlErr.message}`);
        } finally {
          if (fs.existsSync(tempVideoPath)) {
            try { fs.unlinkSync(tempVideoPath); } catch (_) {}
          }
        }
      } else {
        console.warn(`ffmpeg failed to extract video frame for ${videoPath}:`, err2.message);
      }
    }
  }

  if (fs.existsSync(framePath) && fs.statSync(framePath).size > 0) {
    return {
      filePath: framePath,
      url: `/uploads/thumbs/${frameFileName}`
    };
  }

  return null;
}

const DEFAULT_FACE_SPACE = 'oxrynajtae/FaceComparision';
const FACE_CONNECT_TIMEOUT_MS = parseInt(process.env.FACE_CONNECT_TIMEOUT_MS || '15000', 10);
const FACE_DETECT_TIMEOUT_MS = parseInt(process.env.FACE_DETECT_TIMEOUT_MS || '30000', 10);
const FACE_COMPARE_TIMEOUT_MS = parseInt(process.env.FACE_COMPARE_TIMEOUT_MS || '45000', 10);
const DETECT_FACES_COOLDOWN_MS = parseInt(process.env.DETECT_FACES_COOLDOWN_MS || '300000', 10);

let cachedGradioClient = null;
let cachedGradioToken = null;
let cachedGradioSpace = null;
let detectFacesCooldownUntil = 0;

function isHuggingFaceEndpoint(endpoint) {
  const ep = String(endpoint || '').trim();
  if (!ep) return true;
  if (ep === DEFAULT_FACE_SPACE || ep.includes('FaceComparision') || ep.includes('hf.space')) {
    return true;
  }
  return /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(ep) && !ep.startsWith('http');
}

function resolveGradioSpaceTarget(endpoint) {
  const ep = String(endpoint || '').trim();
  if (!ep) return DEFAULT_FACE_SPACE;
  if (ep.includes('hf.space') || (ep.includes('/') && !ep.startsWith('http'))) {
    return ep;
  }
  return DEFAULT_FACE_SPACE;
}

function resetGradioFaceClient(clearCooldown = false) {
  cachedGradioClient = null;
  cachedGradioToken = null;
  cachedGradioSpace = null;
  if (clearCooldown) {
    detectFacesCooldownUntil = 0;
  }
}

function isDetectFacesInCooldown() {
  return Date.now() < detectFacesCooldownUntil;
}

function markDetectFacesCooldown(ms = DETECT_FACES_COOLDOWN_MS) {
  detectFacesCooldownUntil = Date.now() + Math.max(0, ms);
}

async function withTimeout(promise, ms, label, onTimeout = null) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { if (typeof onTimeout === 'function') onTimeout(); } catch (_) {}
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.code = 'TIMEOUT';
      err.transient = true;
      reject(err);
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });

  if (promise && typeof promise.catch === 'function') {
    promise.catch(() => {});
  }

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error(`Request to ${url} timed out after ${timeoutMs}ms`);
      timeoutErr.code = 'TIMEOUT';
      timeoutErr.transient = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function getGradioFaceClient(token = '', endpoint = DEFAULT_FACE_SPACE) {
  const targetSpace = resolveGradioSpaceTarget(endpoint);
  const cleanToken = token ? String(token).trim() : '';
  if (cachedGradioClient && cachedGradioToken === cleanToken && cachedGradioSpace === targetSpace) {
    return cachedGradioClient;
  }

  const { Client } = await import('@gradio/client');
  const connectPromise = Client.connect(targetSpace, cleanToken ? { hf_token: cleanToken } : {});
  try {
    const client = await withTimeout(connectPromise, FACE_CONNECT_TIMEOUT_MS, `Connecting to ${targetSpace}`);
    cachedGradioClient = client;
    cachedGradioToken = cleanToken;
    cachedGradioSpace = targetSpace;
    return client;
  } catch (err) {
    resetGradioFaceClient(false);
    throw err;
  }
}

/**
 * Invoke a Gradio endpoint with timeout and cancellation support so a hung Space queue cannot freeze the worker.
 */
async function invokeGradioEndpoint(endpointName, payload, { token = '', endpoint = DEFAULT_FACE_SPACE, timeoutMs = FACE_DETECT_TIMEOUT_MS } = {}) {
  const client = await getGradioFaceClient(token, endpoint);

  if (typeof client.submit !== 'function') {
    return withTimeout(
      client.predict(endpointName, payload),
      timeoutMs,
      `Gradio ${endpointName}`,
      () => resetGradioFaceClient(false)
    );
  }

  const job = client.submit(endpointName, payload);
  let aborted = false;

  const consumeJob = (async () => {
    for await (const msg of job) {
      if (aborted) break;
      if (msg && msg.type === 'data') {
        return msg;
      }
      if (msg && msg.type === 'status' && msg.stage === 'error') {
        const errMsg = typeof msg.message === 'string'
          ? msg.message
          : (Array.isArray(msg.message) ? JSON.stringify(msg.message) : `Gradio ${endpointName} failed`);
        const err = new Error(errMsg);
        err.transient = true;
        throw err;
      }
    }
    const endErr = new Error(`Gradio ${endpointName} stream ended without data`);
    endErr.transient = true;
    throw endErr;
  })();

  try {
    return await withTimeout(consumeJob, timeoutMs, `Gradio ${endpointName}`, () => {
      aborted = true;
      try { job.cancel?.().catch(() => {}); } catch (_) {}
      try { job.close_stream?.(); } catch (_) {}
      resetGradioFaceClient(false);
    });
  } catch (err) {
    aborted = true;
    try { job.close_stream?.(); } catch (_) {}
    if (err.code === 'TIMEOUT' || err.transient) {
      resetGradioFaceClient(false);
    }
    throw err;
  }
}

/**
 * Resolve a local or remote image target for Gradio handle_file(), ensuring missing local files fail fast.
 */
function resolveGradioImageTarget(imagePathOrUrl) {
  if (!imagePathOrUrl || typeof imagePathOrUrl !== 'string') return null;
  if (/^https?:\/\//i.test(imagePathOrUrl)) {
    return imagePathOrUrl;
  }
  const resolved = resolveFilePath(imagePathOrUrl);
  if (resolved && fs.existsSync(resolved)) {
    return resolved;
  }
  return null;
}

function isNoFaceMessage(text) {
  if (typeof text !== 'string') return false;
  const normalized = text.trim();
  return /no face detected/i.test(normalized) ||
         /could not detect.*face/i.test(normalized) ||
         normalized.startsWith('❌');
}

/**
 * Parse text/markdown output returned by Gradio /compare_faces (including negative cosine similarity values).
 */
function parseGradioCompareOutput(rawOutput, consistencyThreshold = 60) {
  const outputStr = String(rawOutput ?? '').trim();
  if (isNoFaceMessage(outputStr)) {
    const referenceNoFace = /Reference Image/i.test(outputStr);
    const targetNoFace = /Target Image/i.test(outputStr);
    return {
      success: false,
      noFace: true,
      referenceNoFace,
      targetNoFace,
      transientError: false,
      error: outputStr,
      percent: 0,
      similarity: 0,
      match: false
    };
  }

  if (outputStr.startsWith('⚠️')) {
    return {
      success: false,
      noFace: false,
      transientError: true,
      error: outputStr,
      percent: 0,
      similarity: 0,
      match: false
    };
  }

  const match = outputStr.match(/(?:Similarity\s*Score|Cosine\s*Similarity|Similarity)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(%)?/i);
  if (match) {
    const score = parseFloat(match[1]);
    const isPercent = Boolean(match[2]) || (score > 1.05 && score <= 100);
    const percent = isPercent
      ? Math.max(0, Math.min(100, Math.round(score * 10) / 10))
      : Math.max(0, Math.min(100, Math.round(score * 1000) / 10));
    const similarity = isPercent ? percent / 100 : score;
    return {
      success: true,
      similarity,
      percent,
      match: percent >= (consistencyThreshold || 60),
      raw: outputStr
    };
  }

  return {
    success: false,
    noFace: false,
    transientError: true,
    similarity: 0,
    percent: 0,
    match: false,
    error: `Unexpected compare_faces response: ${String(outputStr).slice(0, 150)}`,
    raw: outputStr
  };
}

/**
 * Probe live Gradio Space health for both /compare_faces and /detect_faces.
 */
async function probeGradioFaceHealth({ endpoint = DEFAULT_FACE_SPACE, apiKey = '', timeoutMs = 8000 } = {}) {
  const targetSpace = resolveGradioSpaceTarget(endpoint);
  await getGradioFaceClient(apiKey, targetSpace);

  const probeEndpoint = async (epName, args) => {
    try {
      await invokeGradioEndpoint(epName, args, { token: apiKey, endpoint: targetSpace, timeoutMs });
      return { ok: true, error: null };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  };

  const [compareRes, detectRes] = await Promise.all([
    probeEndpoint('/compare_faces', { ref_image_path: null, target_image_path: null }),
    probeEndpoint('/detect_faces', { img_path: null })
  ]);

  if (detectRes.ok) {
    detectFacesCooldownUntil = 0;
  } else {
    markDetectFacesCooldown();
  }

  return {
    connected: true,
    space: targetSpace,
    compareHealthy: compareRes.ok,
    detectHealthy: detectRes.ok,
    compareError: compareRes.error,
    detectError: detectRes.error
  };
}

/**
 * Extract 512-dim ArcFace face embedding using /detect_faces on Hugging Face Gradio Space (or custom /embed API).
 * Returns { success, embedding?, noFace?, transientError?, error? }.
 */
async function detectFaceEmbedding(imagePathOrUrl, options = {}) {
  try {
    const settings = await getAISettings();
    const endpoint = (settings.face_api_endpoint || DEFAULT_FACE_SPACE).trim();
    const isHF = isHuggingFaceEndpoint(endpoint);

    if (!isHF) {
      const dataUrl = await imageInputToDataUrl(imagePathOrUrl);
      if (!dataUrl) {
        return { success: false, noFace: false, transientError: false, error: 'Image file could not be loaded' };
      }
      let embedUrl = endpoint.endsWith('/') ? endpoint.slice(0, -1) : endpoint;
      if (!embedUrl.endsWith('/embed')) {
        embedUrl = `${embedUrl}/embed`;
      }
      const headers = { 'Content-Type': 'application/json' };
      if (settings.face_api_key && settings.face_api_key.trim()) {
        headers['Authorization'] = `Bearer ${settings.face_api_key.trim()}`;
      }
      const res = await fetchWithTimeout(embedUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ image: dataUrl })
      }, FACE_DETECT_TIMEOUT_MS);
      if (!res.ok) {
        return { success: false, noFace: false, transientError: true, error: `Embed API HTTP ${res.status}` };
      }
      const data = await res.json();
      const emb = data.embedding || data.embeddings?.[0];
      if (!Array.isArray(emb) || emb.length === 0) {
        return { success: false, noFace: true, transientError: false, error: 'No face embedding returned', faces: [] };
      }
      return {
        success: true,
        faceCount: 1,
        embedding: emb,
        score: data.score ?? 1.0
      };
    }

    if (!options.bypassCooldown && isDetectFacesInCooldown()) {
      return {
        success: false,
        noFace: false,
        transientError: true,
        skippedCooldown: true,
        error: 'detect_faces temporarily bypassed after recent timeout/queue stall'
      };
    }

    const inputTarget = resolveGradioImageTarget(imagePathOrUrl);
    if (!inputTarget) {
      return {
        success: false,
        noFace: false,
        transientError: false,
        error: `Image file could not be located (${imagePathOrUrl})`
      };
    }

    const { handle_file } = await import('@gradio/client');
    const timeoutMs = options.timeoutMs || FACE_DETECT_TIMEOUT_MS;
    const res = await invokeGradioEndpoint(
      '/detect_faces',
      { img_path: handle_file(inputTarget) },
      { token: settings.face_api_key, endpoint, timeoutMs }
    );

    if (!res || !res.data || res.data[0] === undefined || res.data[0] === null || res.data[0] === '') {
      return { success: false, noFace: false, transientError: true, error: 'Empty response from detect_faces' };
    }

    const rawStr = res.data[0];
    if (isNoFaceMessage(rawStr)) {
      return { success: false, noFace: true, transientError: false, error: rawStr, faces: [] };
    }

    const parsed = typeof rawStr === 'string' ? JSON.parse(rawStr) : rawStr;
    if (parsed && !Array.isArray(parsed) && parsed.error) {
      return { success: false, noFace: isNoFaceMessage(parsed.error), transientError: !isNoFaceMessage(parsed.error), error: parsed.error };
    }
    const faces = parsed;
    if (!Array.isArray(faces) || faces.length === 0) {
      return { success: false, noFace: true, transientError: false, error: 'No faces detected in image', faces: [] };
    }

    // Select the face with highest detection score
    const bestFace = faces.reduce((prev, curr) => (curr.det_score > prev.det_score ? curr : prev), faces[0]);
    return {
      success: true,
      faceCount: faces.length,
      bestFace,
      embedding: bestFace.embedding,
      score: bestFace.det_score,
      bbox: bestFace.bbox
    };
  } catch (err) {
    if (err.code === 'TIMEOUT' || err.transient) {
      markDetectFacesCooldown();
    }
    return {
      success: false,
      noFace: false,
      transientError: true,
      error: `detect_faces failed: ${err.message}`
    };
  }
}

/**
 * Compute cosine similarity between two 512-dimensional embedding arrays.
 */
function computeCosineSimilarity(emb1, emb2) {
  if (!emb1 || !emb2 || emb1.length !== emb2.length) return 0;
  let dot = 0, norm1 = 0, norm2 = 0;
  for (let i = 0; i < emb1.length; i++) {
    dot += emb1[i] * emb2[i];
    norm1 += emb1[i] * emb1[i];
    norm2 += emb2[i] * emb2[i];
  }
  const denom = Math.sqrt(norm1) * Math.sqrt(norm2);
  if (denom === 0) return 0;
  return dot / denom;
}

/**
 * Compare two faces using either the Hugging Face Gradio Space or configured Face API.
 * Returns { success: boolean, similarity: number, percent: number, match: boolean, noFace?: boolean, referenceNoFace?: boolean, targetNoFace?: boolean, transientError?: boolean, error?: string }
 */
async function compareFaces(image1PathOrUrl, image2PathOrUrl, options = {}) {
  const settings = await getAISettings();
  const endpoint = (settings.face_api_endpoint || DEFAULT_FACE_SPACE).trim();
  const isHF = isHuggingFaceEndpoint(endpoint);

  if (isHF) {
    try {
      const p1 = resolveGradioImageTarget(image1PathOrUrl);
      const p2 = resolveGradioImageTarget(image2PathOrUrl);
      if (!p1 || !p2) {
        return {
          success: false,
          noFace: false,
          transientError: false,
          percent: 0,
          similarity: 0,
          match: false,
          error: `One or both image files could not be located (${image1PathOrUrl}, ${image2PathOrUrl})`
        };
      }

      const { handle_file } = await import('@gradio/client');
      const timeoutMs = options.timeoutMs || FACE_COMPARE_TIMEOUT_MS;
      const res = await invokeGradioEndpoint(
        '/compare_faces',
        {
          ref_image_path: handle_file(p1),
          target_image_path: handle_file(p2)
        },
        { token: settings.face_api_key, endpoint, timeoutMs }
      );

      return parseGradioCompareOutput(res?.data?.[0], settings.face_consistency_threshold || 60);
    } catch (err) {
      console.warn('[compareFaces] Hugging Face Space compare failed:', err.message);
      return {
        success: false,
        noFace: false,
        transientError: true,
        percent: 0,
        similarity: 0,
        match: false,
        error: `Gradio face comparison failed: ${err.message}`
      };
    }
  }

  // Legacy/Custom HTTP API fallback
  const dataUrl1 = await imageInputToDataUrl(image1PathOrUrl);
  const dataUrl2 = await imageInputToDataUrl(image2PathOrUrl);

  if (!dataUrl1 || !dataUrl2) {
    return {
      success: false,
      noFace: false,
      transientError: false,
      percent: 0,
      similarity: 0,
      match: false,
      error: `One or both image files could not be located (${image1PathOrUrl}, ${image2PathOrUrl})`
    };
  }

  if (!settings.face_api_endpoint) {
    return {
      success: false,
      noFace: false,
      transientError: false,
      percent: 0,
      similarity: 0,
      match: false,
      error: 'Face recognition API endpoint is not configured in AI settings.'
    };
  }

  let httpEndpoint = settings.face_api_endpoint.trim();
  if (httpEndpoint.endsWith('/')) {
    httpEndpoint = httpEndpoint.slice(0, -1);
  }

  const headers = { 'Content-Type': 'application/json' };
  if (settings.face_api_key && settings.face_api_key.trim().length > 0) {
    headers['Authorization'] = `Bearer ${settings.face_api_key.trim()}`;
  }

  try {
    // If endpoint ends with /embed, fetch embeddings individually and compute cosine similarity
    if (httpEndpoint.endsWith('/embed')) {
      const res1 = await fetchWithTimeout(httpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ image: dataUrl1 })
      }, FACE_COMPARE_TIMEOUT_MS);
      const res2 = await fetchWithTimeout(httpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ image: dataUrl2 })
      }, FACE_COMPARE_TIMEOUT_MS);
      if (!res1.ok || !res2.ok) {
        throw new Error(`Embedding API failed with status ${res1.status} / ${res2.status}`);
      }
      const data1 = await res1.json();
      const data2 = await res2.json();
      const emb1 = data1.embedding || data1.embeddings?.[0];
      const emb2 = data2.embedding || data2.embeddings?.[0];
      if (!emb1 || !emb2 || emb1.length !== emb2.length) {
        throw new Error('Valid embeddings could not be generated for comparison.');
      }
      const similarity = computeCosineSimilarity(emb1, emb2);
      const percent = Math.max(0, Math.min(100, Math.round(similarity * 1000) / 10));
      return {
        success: true,
        similarity,
        percent,
        match: percent >= (settings.face_consistency_threshold || 60)
      };
    }

    // Default pairwise comparison (/verify, /match, or root endpoint)
    let verifyUrl = httpEndpoint;
    if (!verifyUrl.endsWith('/verify') && !verifyUrl.endsWith('/match')) {
      verifyUrl = `${verifyUrl}/verify`;
    }

    const response = await fetchWithTimeout(verifyUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        image1: dataUrl1,
        image2: dataUrl2
      })
    }, FACE_COMPARE_TIMEOUT_MS);

    if (!response.ok) {
      if (response.status === 404 && verifyUrl.endsWith('/verify')) {
        const fallbackRes = await fetchWithTimeout(httpEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            image1: dataUrl1,
            image2: dataUrl2
          })
        }, FACE_COMPARE_TIMEOUT_MS);
        if (fallbackRes.ok) {
          const fbData = await fallbackRes.json();
          return parseFaceApiResponse(fbData, settings);
        }
      }
      const errText = await response.text().catch(() => '');
      throw new Error(`Face API HTTP ${response.status}: ${errText.slice(0, 200)}`);
    }

    const data = await response.json();
    return parseFaceApiResponse(data, settings);
  } catch (err) {
    return {
      success: false,
      noFace: false,
      transientError: true,
      percent: 0,
      similarity: 0,
      match: false,
      error: `Face comparison API request failed: ${err.message}`
    };
  }
}

/**
 * Standardize various face API response formats into a percentage score.
 */
function parseFaceApiResponse(data, settings) {
  let percent = 0;
  if (typeof data.percent === 'number') {
    percent = data.percent;
  } else if (typeof data.similarity === 'number') {
    percent = data.similarity <= 1.0 ? data.similarity * 100 : data.similarity;
  } else if (typeof data.score === 'number') {
    percent = data.score <= 1.0 ? data.score * 100 : data.score;
  } else if (typeof data.distance === 'number') {
    const sim = Math.max(0, 1 - (data.distance / 1.2));
    percent = sim * 100;
  }

  percent = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));

  return {
    success: true,
    percent,
    similarity: percent / 100,
    match: percent >= (settings.face_consistency_threshold || 60),
    raw: data
  };
}

module.exports = {
  getAISettings,
  updateAISettings,
  resolveFilePath,
  fileToDataUrl,
  imageInputToDataUrl,
  parseLLMProfileResponse,
  analyzeAvatarWithLLM,
  isSubjectNameTaken,
  normalizeSubjectName,
  isIndianCountry,
  extractVideoFirstFrame,
  compareFaces,
  detectFaceEmbedding,
  computeCosineSimilarity,
  getGradioFaceClient,
  resetGradioFaceClient,
  isDetectFacesInCooldown,
  isHuggingFaceEndpoint,
  resolveGradioSpaceTarget,
  probeGradioFaceHealth,
  parseGradioCompareOutput
};
