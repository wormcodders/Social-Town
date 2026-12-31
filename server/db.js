const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const {
  PRIMARY_IMGLINK_ACCOUNT_ID,
  normalizeImgLinkAccounts,
  getPrimaryImgLinkApiKey
} = require('./utils/imglinkAccounts');

// -------------------------------------------------------------
// SQLite Setup (Lazy-loaded fallback when Supabase isn't primary)
// -------------------------------------------------------------
let sqliteDb = null;

function ensureSqliteDb() {
  if (sqliteDb) return sqliteDb;
  const dataDir = path.dirname(config.DB_PATH);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const sqlite3 = require('sqlite3').verbose();
  sqliteDb = new sqlite3.Database(config.DB_PATH);
  return sqliteDb;
}

const sqliteRun = (sql, params = []) => new Promise((resolve, reject) => {
  ensureSqliteDb().run(sql, params, function (err) {
    if (err) reject(err);
    else resolve(this);
  });
});

const sqliteAll = (sql, params = []) => new Promise((resolve, reject) => {
  ensureSqliteDb().all(sql, params, (err, rows) => {
    if (err) reject(err);
    else resolve(rows || []);
  });
});

const sqliteGet = (sql, params = []) => new Promise((resolve, reject) => {
  ensureSqliteDb().get(sql, params, (err, row) => {
    if (err) reject(err);
    else resolve(row || null);
  });
});

const sqliteExec = (sql) => new Promise((resolve, reject) => {
  ensureSqliteDb().exec(sql, (err) => {
    if (err) reject(err);
    else resolve();
  });
});

// -------------------------------------------------------------
// Active Engine State & Cloud PostgreSQL Pool
// -------------------------------------------------------------
let activeEngine = 'sqlite'; // 'sqlite' or 'supabase' (Cloud PostgreSQL: Supabase / Aiven)
let pgPool = null;
let pgVectorSupported = false;
let bootInitResolve;
const bootInitPromise = new Promise((resolve) => {
  bootInitResolve = resolve;
});

function getActiveEngine() {
  return activeEngine;
}

function hasPgVectorSupport() {
  return activeEngine === 'supabase' && pgVectorSupported;
}

/**
 * Normalize PostgreSQL pool config for Supabase / Aiven / local PostgreSQL.
 * Strips conflicting `?sslmode=...` query params on remote URIs so TLS connects
 * without SELF_SIGNED_CERT_IN_CHAIN errors under pg@8.x.
 */
function buildPgPoolConfig(connectionString, overrides = {}) {
  const clean = String(connectionString || '').trim();
  const isLocal = /localhost|127\.0\.0\.1/i.test(clean);
  let normalizedUri = clean;

  if (!isLocal && clean) {
    try {
      const parsed = new URL(clean);
      parsed.searchParams.delete('sslmode');
      parsed.searchParams.delete('sslrootcert');
      parsed.searchParams.delete('sslcert');
      parsed.searchParams.delete('sslkey');
      normalizedUri = parsed.toString();
    } catch (_) {
      normalizedUri = clean
        .replace(/([?&])(sslmode|sslrootcert|sslcert|sslkey)=[^&]*/gi, '$1')
        .replace(/[?&]+$/, '')
        .replace(/\?&/, '?');
    }
  }

  return {
    connectionString: normalizedUri,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    ...overrides
  };
}

/**
 * Translate SQLite query dialect to PostgreSQL
 */
function sqliteToPgQuery(sql) {
  let index = 1;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let out = '';

  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const prev = i > 0 ? sql[i - 1] : '';

    if (c === "'" && prev !== '\\' && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      out += c;
    } else if (c === '"' && prev !== '\\' && !inSingleQuote) {
      // In SQLite, double quotes were often used for string literals (e.g. "" or "check_failed").
      // In PostgreSQL, double quotes are interpreted as column/table identifiers, causing 42601 / 42703 errors.
      // Convert double quotes outside single quotes to single quotes.
      inDoubleQuote = !inDoubleQuote;
      out += "'";
    } else if (c === '?' && !inSingleQuote && !inDoubleQuote) {
      out += `$${index++}`;
    } else {
      out += c;
    }
  }

  // Translate SQLite 'start of ...' modifiers:
  // e.g. datetime('now', 'start of day') -> date_trunc('day', CURRENT_TIMESTAMP)
  // e.g. datetime('now', 'start of day', '-1 day') -> (date_trunc('day', CURRENT_TIMESTAMP) + INTERVAL '-1 day')
  out = out.replace(/datetime\(\s*'now'\s*,\s*'start\s+of\s+day'\s*,\s*'([^']+)'\s*\)/gi, "(date_trunc('day', CURRENT_TIMESTAMP) + INTERVAL '$1')");
  out = out.replace(/datetime\(\s*'now'\s*,\s*'start\s+of\s+month'\s*,\s*'([^']+)'\s*\)/gi, "(date_trunc('month', CURRENT_TIMESTAMP) + INTERVAL '$1')");
  out = out.replace(/datetime\(\s*'now'\s*,\s*'start\s+of\s+year'\s*,\s*'([^']+)'\s*\)/gi, "(date_trunc('year', CURRENT_TIMESTAMP) + INTERVAL '$1')");

  out = out.replace(/datetime\(\s*'now'\s*,\s*'start\s+of\s+day'\s*\)/gi, "date_trunc('day', CURRENT_TIMESTAMP)");
  out = out.replace(/datetime\(\s*'now'\s*,\s*'start\s+of\s+month'\s*\)/gi, "date_trunc('month', CURRENT_TIMESTAMP)");
  out = out.replace(/datetime\(\s*'now'\s*,\s*'start\s+of\s+year'\s*\)/gi, "date_trunc('year', CURRENT_TIMESTAMP)");

  out = out.replace(/datetime\(\s*([a-zA-Z0-9_\.]+)\s*,\s*'start\s+of\s+day'\s*,\s*'([^']+)'\s*\)/gi, "(date_trunc('day', ($1)::timestamptz) + INTERVAL '$2')");
  out = out.replace(/datetime\(\s*([a-zA-Z0-9_\.]+)\s*,\s*'start\s+of\s+month'\s*,\s*'([^']+)'\s*\)/gi, "(date_trunc('month', ($1)::timestamptz) + INTERVAL '$2')");
  out = out.replace(/datetime\(\s*([a-zA-Z0-9_\.]+)\s*,\s*'start\s+of\s+year'\s*,\s*'([^']+)'\s*\)/gi, "(date_trunc('year', ($1)::timestamptz) + INTERVAL '$2')");

  out = out.replace(/datetime\(\s*([a-zA-Z0-9_\.]+)\s*,\s*'start\s+of\s+day'\s*\)/gi, "date_trunc('day', ($1)::timestamptz)");
  out = out.replace(/datetime\(\s*([a-zA-Z0-9_\.]+)\s*,\s*'start\s+of\s+month'\s*\)/gi, "date_trunc('month', ($1)::timestamptz)");
  out = out.replace(/datetime\(\s*([a-zA-Z0-9_\.]+)\s*,\s*'start\s+of\s+year'\s*\)/gi, "date_trunc('year', ($1)::timestamptz)");

  // Translate datetime('now', '-24 hours') -> (CURRENT_TIMESTAMP + INTERVAL '-24 hours')
  out = out.replace(/datetime\(\s*'now'\s*,\s*'([^']+)'\s*\)/gi, "(CURRENT_TIMESTAMP + INTERVAL '$1')");

  // Translate datetime(col, '-24 hours') -> (col + INTERVAL '-24 hours')
  out = out.replace(/datetime\(\s*([a-zA-Z0-9_\.]+)\s*,\s*'([^']+)'\s*\)/gi, "($1 + INTERVAL '$2')");

  // Common dialect translations
  out = out.replace(/datetime\(\s*'now'\s*\)/gi, 'CURRENT_TIMESTAMP');
  out = out.replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, 'INSERT INTO');
  return out;
}

/**
 * Universal dbRun: works across both SQLite and Supabase PostgreSQL
 */
const dbRun = async (sql, params = []) => {
  if (bootInitPromise) {
    try { await bootInitPromise; } catch (_) {}
  }

  if (activeEngine === 'supabase' && pgPool) {
    let pgSql = sqliteToPgQuery(sql);
    // Auto-append RETURNING id for INSERT if not present
    const isInsert = /^\s*INSERT\s+INTO/i.test(pgSql);
    if (isInsert && !/RETURNING/i.test(pgSql)) {
      pgSql += ' RETURNING id';
    }

    try {
      const res = await pgPool.query(pgSql, params);
      return {
        lastID: res.rows[0]?.id || 0,
        changes: res.rowCount || 0
      };
    } catch (err) {
      console.error('[Supabase Query Error in dbRun]:', err.message, 'SQL:', pgSql);
      throw err;
    }
  }

  return sqliteRun(sql, params);
};

/**
 * Universal dbAll: works across both SQLite and Supabase PostgreSQL
 */
const dbAll = async (sql, params = []) => {
  if (bootInitPromise) {
    try { await bootInitPromise; } catch (_) {}
  }

  if (activeEngine === 'supabase' && pgPool) {
    const pgSql = sqliteToPgQuery(sql);
    try {
      const res = await pgPool.query(pgSql, params);
      return res.rows || [];
    } catch (err) {
      console.error('[Supabase Query Error in dbAll]:', err.message, 'SQL:', pgSql);
      throw err;
    }
  }

  return sqliteAll(sql, params);
};

/**
 * Universal dbGet: works across both SQLite and Supabase PostgreSQL
 */
const dbGet = async (sql, params = []) => {
  if (bootInitPromise) {
    try { await bootInitPromise; } catch (_) {}
  }

  if (activeEngine === 'supabase' && pgPool) {
    const pgSql = sqliteToPgQuery(sql);
    try {
      const res = await pgPool.query(pgSql, params);
      return res.rows[0] || null;
    } catch (err) {
      console.error('[Supabase Query Error in dbGet]:', err.message, 'SQL:', pgSql);
      throw err;
    }
  }

  return sqliteGet(sql, params);
};

// -------------------------------------------------------------
// Supabase Migrations & Initializer
// -------------------------------------------------------------
async function runSupabaseMigrations(pool) {
  const client = typeof pool.connect === 'function' ? await pool.connect() : null;
  const runQ = (sql, params) => (client ? client.query(sql, params) : pool.query(sql, params));

  try {
    // Prevent concurrent startup migration locks (e.g. "tuple concurrently updated")
    try { await runQ('SELECT pg_advisory_lock(8812345)'); } catch (_) {}

    const funcRes = await runQ("SELECT COUNT(*) as cnt FROM pg_proc WHERE proname = 'datetime'").catch(() => ({ rows: [{ cnt: 0 }] }));
    const hasDatetimePolyfills = Number(funcRes.rows?.[0]?.cnt || 0) >= 3;

    if (!hasDatetimePolyfills) {
      await runQ(`
        -- SQLite datetime() compatibility polyfills for PostgreSQL
        CREATE OR REPLACE FUNCTION datetime(timestr TEXT, modifier TEXT DEFAULT NULL)
        RETURNS TIMESTAMP WITH TIME ZONE AS $$
        DECLARE
          base_ts TIMESTAMP WITH TIME ZONE;
        BEGIN
          IF lower(timestr) = 'now' THEN
            base_ts := CURRENT_TIMESTAMP;
          ELSE
            base_ts := timestr::timestamptz;
          END IF;

          IF modifier IS NULL OR modifier = '' THEN
            RETURN base_ts;
          ELSIF lower(modifier) = 'start of day' THEN
            RETURN date_trunc('day', base_ts);
          ELSIF lower(modifier) = 'start of month' THEN
            RETURN date_trunc('month', base_ts);
          ELSIF lower(modifier) = 'start of year' THEN
            RETURN date_trunc('year', base_ts);
          ELSE
            RETURN base_ts + (modifier)::interval;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RETURN CURRENT_TIMESTAMP;
        END;
        $$ LANGUAGE plpgsql STABLE;

        CREATE OR REPLACE FUNCTION datetime(ts TIMESTAMP WITH TIME ZONE, modifier TEXT DEFAULT NULL)
        RETURNS TIMESTAMP WITH TIME ZONE AS $$
        BEGIN
          IF modifier IS NULL OR modifier = '' THEN
            RETURN ts;
          ELSIF lower(modifier) = 'start of day' THEN
            RETURN date_trunc('day', ts);
          ELSIF lower(modifier) = 'start of month' THEN
            RETURN date_trunc('month', ts);
          ELSIF lower(modifier) = 'start of year' THEN
            RETURN date_trunc('year', ts);
          ELSE
            RETURN ts + (modifier)::interval;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RETURN ts;
        END;
        $$ LANGUAGE plpgsql STABLE;

        CREATE OR REPLACE FUNCTION datetime(ts TIMESTAMP WITHOUT TIME ZONE, modifier TEXT DEFAULT NULL)
        RETURNS TIMESTAMP WITH TIME ZONE AS $$
        BEGIN
          IF modifier IS NULL OR modifier = '' THEN
            RETURN ts::timestamptz;
          ELSIF lower(modifier) = 'start of day' THEN
            RETURN date_trunc('day', ts::timestamptz);
          ELSIF lower(modifier) = 'start of month' THEN
            RETURN date_trunc('month', ts::timestamptz);
          ELSIF lower(modifier) = 'start of year' THEN
            RETURN date_trunc('year', ts::timestamptz);
          ELSE
            RETURN ts::timestamptz + (modifier)::interval;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RETURN CURRENT_TIMESTAMP;
        END;
        $$ LANGUAGE plpgsql STABLE;
      `);
    }

    const ddl = `

    CREATE TABLE IF NOT EXISTS admins (
      id SERIAL PRIMARY KEY,
      username VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(255) UNIQUE NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      display_name VARCHAR(255) DEFAULT '',
      bio TEXT DEFAULT '',
      avatar_url TEXT DEFAULT '',
      is_admin INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      status VARCHAR(50) DEFAULT 'active',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id SERIAL PRIMARY KEY,
      slug VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(255) NOT NULL,
      bio TEXT DEFAULT '',
      avatar_url TEXT DEFAULT '',
      country VARCHAR(100) DEFAULT '',
      age INTEGER DEFAULT NULL,
      is_featured INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      status VARCHAR(50) DEFAULT 'active',
      duplicate_match_percent REAL DEFAULT NULL,
      duplicate_match_subject_id INTEGER DEFAULT NULL,
      uniqueness_score REAL DEFAULT NULL,
      avatar_face_status VARCHAR(50) DEFAULT 'pending',
      view_count INTEGER DEFAULT 0,
      user_id INTEGER DEFAULT NULL,
      imglink_account_id VARCHAR(100) DEFAULT '',
      imglink_folder_name TEXT DEFAULT '',
      imglink_album_id VARCHAR(255) DEFAULT '',
      download_links TEXT DEFAULT '[]',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS media (
      id SERIAL PRIMARY KEY,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      type VARCHAR(50) NOT NULL,
      original_url TEXT NOT NULL,
      backup_url TEXT DEFAULT '',
      streamtape_id VARCHAR(255) DEFAULT '',
      catbox_id VARCHAR(255) DEFAULT '',
      streamtape_url TEXT DEFAULT '',
      thumb_url TEXT DEFAULT '',
      caption TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      view_count INTEGER DEFAULT 0,
      share_count INTEGER DEFAULT 0,
      status VARCHAR(50) DEFAULT 'active',
      face_match_percent REAL DEFAULT NULL,
      face_match_status VARCHAR(50) DEFAULT 'pending',
      face_match_checked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
      user_id INTEGER DEFAULT NULL,
      storage_provider VARCHAR(50) DEFAULT 'cloud',
      external_id VARCHAR(255) DEFAULT '',
      imglink_account_id VARCHAR(100) DEFAULT '',
      file_size BIGINT DEFAULT 0,
      local_path TEXT DEFAULT '',
      streamtape_status VARCHAR(50) DEFAULT '',
      catbox_status VARCHAR(50) DEFAULT '',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS likes (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      session_id VARCHAR(255),
      media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS comments (
      id SERIAL PRIMARY KEY,
      media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      guest_name VARCHAR(255) DEFAULT 'Viewer',
      content TEXT NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS media_shares (
      id SERIAL PRIMARY KEY,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      media_id INTEGER DEFAULT NULL REFERENCES media(id) ON DELETE CASCADE,
      user_id INTEGER DEFAULT NULL,
      session_id VARCHAR(255) DEFAULT '',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS follows (
      id SERIAL PRIMARY KEY,
      follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(follower_id, following_id)
    );

    CREATE TABLE IF NOT EXISTS subject_follows (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS ai_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      llm_endpoint TEXT DEFAULT 'http://localhost:11434/v1',
      llm_api_key TEXT DEFAULT '',
      llm_model TEXT DEFAULT 'llama3.2-vision',
      llm_prompt TEXT DEFAULT '',
      face_api_endpoint TEXT DEFAULT 'oxrynajtae/FaceComparision',
      face_api_key TEXT DEFAULT '',
      face_duplicate_threshold REAL DEFAULT 75.0,
      face_consistency_threshold REAL DEFAULT 60.0,
      auto_check_enabled INTEGER DEFAULT 1,
      imglink_api_key TEXT DEFAULT '',
      imglink_api_keys TEXT DEFAULT '[]',
      catbox_userhash TEXT DEFAULT '',
      streamtape_login TEXT DEFAULT '',
      streamtape_key TEXT DEFAULT '',
      storage_provider TEXT DEFAULT 'cloud',
      supabase_connection_string TEXT DEFAULT '',
      database_provider TEXT DEFAULT 'supabase',
      scheduler_pair_enabled INTEGER DEFAULT 0,
      scheduler_pair_password_hash TEXT DEFAULT '',
      scheduler_last_connected_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
      email_enabled INTEGER DEFAULT 1,
      mailjet_sender_email TEXT DEFAULT '',
      mailjet_sender_name TEXT DEFAULT '',
      mailjet_api_base_url TEXT DEFAULT 'https://api.mailjet.com',
      password_reset_token_ttl_min INTEGER DEFAULT 30,
      email_base_url TEXT DEFAULT '',
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    INSERT INTO ai_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

    CREATE TABLE IF NOT EXISTS traffic_logs (
      id SERIAL PRIMARY KEY,
      subject_id INTEGER REFERENCES subjects(id) ON DELETE CASCADE,
      ip_address VARCHAR(100) DEFAULT '',
      country_code VARCHAR(10) DEFAULT '',
      country_name VARCHAR(150) DEFAULT '',
      city VARCHAR(150) DEFAULT '',
      user_agent TEXT DEFAULT '',
      device_type VARCHAR(50) DEFAULT 'desktop',
      referrer TEXT DEFAULT '',
      referrer_domain VARCHAR(150) DEFAULT '',
      session_id VARCHAR(255) DEFAULT '',
      user_id INTEGER DEFAULT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_traffic_subject ON traffic_logs(subject_id);
    CREATE INDEX IF NOT EXISTS idx_traffic_created ON traffic_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_traffic_country ON traffic_logs(country_code);
    CREATE INDEX IF NOT EXISTS idx_traffic_ip ON traffic_logs(ip_address);

    CREATE TABLE IF NOT EXISTS face_matches (
      id SERIAL PRIMARY KEY,
      type VARCHAR(50) NOT NULL DEFAULT 'duplicate_profile',
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      matched_subject_id INTEGER,
      media_id INTEGER,
      similarity_percent REAL NOT NULL,
      status VARCHAR(50) DEFAULT 'unreviewed',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_messages (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sender_admin_id INTEGER,
      title VARCHAR(255) DEFAULT '',
      message TEXT NOT NULL,
      is_read INTEGER DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ui_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      app_name VARCHAR(100) DEFAULT 'MediaShare',
      app_icon_url TEXT DEFAULT '',
      grid_layout VARCHAR(20) DEFAULT '4x5',
      grid_columns INTEGER DEFAULT 4,
      profiles_per_page INTEGER DEFAULT 20,
      enable_pagination INTEGER DEFAULT 1,
      card_aspect_ratio VARCHAR(20) DEFAULT 'portrait',
      show_trending_banner INTEGER DEFAULT 1,
      show_top_notification_bar INTEGER DEFAULT 1,
      top_notification_message TEXT DEFAULT '',
      accent_color VARCHAR(30) DEFAULT '#e1306c',
      footer_text TEXT DEFAULT '© 2026 MediaShare',
      redirect_links TEXT DEFAULT '[]',
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    INSERT INTO ui_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

    CREATE INDEX IF NOT EXISTS idx_user_messages_user ON user_messages(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_messages_read ON user_messages(user_id, is_read);

    CREATE TABLE IF NOT EXISTS error_logs (
      id SERIAL PRIMARY KEY,
      type VARCHAR(50) NOT NULL DEFAULT 'server',
      message TEXT NOT NULL,
      details TEXT DEFAULT '',
      path VARCHAR(255) DEFAULT '',
      status VARCHAR(20) DEFAULT 'unresolved',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_error_logs_type ON error_logs(type);
    CREATE INDEX IF NOT EXISTS idx_error_logs_status ON error_logs(status);

    CREATE TABLE IF NOT EXISTS user_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ip_address VARCHAR(100) DEFAULT '',
      user_agent TEXT DEFAULT '',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash VARCHAR(64) UNIQUE NOT NULL,
      expires_at_ms BIGINT NOT NULL,
      used_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
      requested_ip VARCHAR(100) DEFAULT '',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_tokens(expires_at_ms);

    CREATE TABLE IF NOT EXISTS imglink_upload_events (
      id SERIAL PRIMARY KEY,
      account_id VARCHAR(100) NOT NULL,
      subject_id INTEGER DEFAULT NULL,
      item_type VARCHAR(50) DEFAULT 'image',
      status VARCHAR(50) DEFAULT 'ok',
      cooldown_until_ms BIGINT DEFAULT 0,
      created_at_ms BIGINT NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_imglink_events_lookup ON imglink_upload_events(account_id, status, created_at_ms);

    CREATE TABLE IF NOT EXISTS imglink_asset_accounts (
      id SERIAL PRIMARY KEY,
      asset_url TEXT UNIQUE NOT NULL,
      external_id VARCHAR(255) DEFAULT '',
      account_id VARCHAR(100) NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_created ON user_sessions(created_at);

    CREATE INDEX IF NOT EXISTS idx_media_subject ON media(subject_id);
    CREATE INDEX IF NOT EXISTS idx_media_subject_created ON media(subject_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_media_created ON media(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id);
    CREATE INDEX IF NOT EXISTS idx_media_sort ON media(subject_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_subjects_active_created ON subjects(is_active, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_subjects_user ON subjects(user_id);
    CREATE INDEX IF NOT EXISTS idx_subjects_country ON subjects(country);
    CREATE INDEX IF NOT EXISTS idx_likes_media ON likes(media_id);
    CREATE INDEX IF NOT EXISTS idx_likes_user ON likes(user_id);
    CREATE INDEX IF NOT EXISTS idx_likes_created ON likes(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_likes_media_created ON likes(media_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_comments_media ON comments(media_id);
    CREATE INDEX IF NOT EXISTS idx_comments_media_created ON comments(media_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_media_shares_subject_created ON media_shares(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_media_shares_media_created ON media_shares(media_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id);
    CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);
    CREATE INDEX IF NOT EXISTS idx_subject_follows_user ON subject_follows(user_id);
    CREATE INDEX IF NOT EXISTS idx_subject_follows_subject ON subject_follows(subject_id);
    CREATE INDEX IF NOT EXISTS idx_face_matches_subject ON face_matches(subject_id);
    CREATE INDEX IF NOT EXISTS idx_face_matches_matched ON face_matches(matched_subject_id);
    CREATE INDEX IF NOT EXISTS idx_traffic_referrer_domain ON traffic_logs(referrer_domain);
  `;

    await runQ(ddl);

    // Attempt to enable pgvector extension & add vector(512) columns; fall back to TEXT if unsupported
    let detectedVector = false;
    try {
      await runQ('CREATE EXTENSION IF NOT EXISTS vector;');
      await runQ(`
        ALTER TABLE subjects ADD COLUMN IF NOT EXISTS embedding vector(512);
        ALTER TABLE media ADD COLUMN IF NOT EXISTS embedding vector(512);
        CREATE INDEX IF NOT EXISTS idx_subjects_embedding ON subjects USING hnsw (embedding vector_cosine_ops);
        CREATE INDEX IF NOT EXISTS idx_media_embedding ON media USING hnsw (embedding vector_cosine_ops);
      `);
      detectedVector = true;
    } catch (vecErr) {
      console.warn('[Cloud DB Vector Extension Warning]:', vecErr.message);
      try {
        await runQ(`
          ALTER TABLE subjects ADD COLUMN IF NOT EXISTS embedding TEXT DEFAULT '';
          ALTER TABLE media ADD COLUMN IF NOT EXISTS embedding TEXT DEFAULT '';
        `);
      } catch (_) {}
    }

    // Batched safe column additions (1 query per table instead of ~40 round-trips)
    const batchedAlters = [
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'active'",
      `ALTER TABLE subjects
        ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS uniqueness_score REAL DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS avatar_face_status VARCHAR(50) DEFAULT 'pending',
        ADD COLUMN IF NOT EXISTS view_count INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS imglink_account_id VARCHAR(100) DEFAULT '',
        ADD COLUMN IF NOT EXISTS imglink_folder_name TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS imglink_album_id VARCHAR(255) DEFAULT '',
        ADD COLUMN IF NOT EXISTS download_links TEXT DEFAULT '[]'`,
      `ALTER TABLE media
        ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS storage_provider VARCHAR(50) DEFAULT 'cloud',
        ADD COLUMN IF NOT EXISTS file_size BIGINT DEFAULT 0,
        ADD COLUMN IF NOT EXISTS backup_url TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS streamtape_id VARCHAR(255) DEFAULT '',
        ADD COLUMN IF NOT EXISTS catbox_id VARCHAR(255) DEFAULT '',
        ADD COLUMN IF NOT EXISTS streamtape_url TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS local_path TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS streamtape_status VARCHAR(50) DEFAULT '',
        ADD COLUMN IF NOT EXISTS catbox_status VARCHAR(50) DEFAULT '',
        ADD COLUMN IF NOT EXISTS imglink_account_id VARCHAR(100) DEFAULT ''`,
      `ALTER TABLE ai_settings
        ADD COLUMN IF NOT EXISTS imglink_api_keys TEXT DEFAULT '[]',
        ADD COLUMN IF NOT EXISTS streamtape_login TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS streamtape_key TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS scheduler_pair_enabled INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS scheduler_pair_password_hash TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS scheduler_last_connected_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS email_enabled INTEGER DEFAULT 1,
        ADD COLUMN IF NOT EXISTS mailjet_sender_email TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS mailjet_sender_name TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS mailjet_api_base_url TEXT DEFAULT 'https://api.mailjet.com',
        ADD COLUMN IF NOT EXISTS password_reset_token_ttl_min INTEGER DEFAULT 30,
        ADD COLUMN IF NOT EXISTS email_base_url TEXT DEFAULT ''`,
      `ALTER TABLE traffic_logs
        ADD COLUMN IF NOT EXISTS referrer TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS referrer_domain VARCHAR(150) DEFAULT ''`,
      `ALTER TABLE ui_settings
        ADD COLUMN IF NOT EXISTS app_name VARCHAR(100) DEFAULT 'MediaShare',
        ADD COLUMN IF NOT EXISTS app_icon_url TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS grid_layout VARCHAR(20) DEFAULT '4x5',
        ADD COLUMN IF NOT EXISTS grid_columns INTEGER DEFAULT 4,
        ADD COLUMN IF NOT EXISTS profiles_per_page INTEGER DEFAULT 20,
        ADD COLUMN IF NOT EXISTS enable_pagination INTEGER DEFAULT 1,
        ADD COLUMN IF NOT EXISTS card_aspect_ratio VARCHAR(20) DEFAULT 'portrait',
        ADD COLUMN IF NOT EXISTS show_trending_banner INTEGER DEFAULT 1,
        ADD COLUMN IF NOT EXISTS show_top_notification_bar INTEGER DEFAULT 1,
        ADD COLUMN IF NOT EXISTS top_notification_message TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS accent_color VARCHAR(30) DEFAULT '#e1306c',
        ADD COLUMN IF NOT EXISTS footer_text TEXT DEFAULT '© 2026 MediaShare',
        ADD COLUMN IF NOT EXISTS redirect_links TEXT DEFAULT '[]'`
    ];

    for (const q of batchedAlters) {
      try {
        await runQ(q);
      } catch (_) {}
    }

    try {
      // Ensure face_api_endpoint defaults to live Hugging Face Gradio Space
      await runQ("UPDATE ai_settings SET face_api_endpoint = 'oxrynajtae/FaceComparision' WHERE face_api_endpoint LIKE '%localhost:5001%' OR face_api_endpoint = '' OR face_api_endpoint IS NULL");
    } catch (_) {}

    // Sync environment settings to PostgreSQL ai_settings if empty
    try {
      await runQ(
        `UPDATE ai_settings SET
          database_provider = 'cloud',
          supabase_connection_string = CASE WHEN supabase_connection_string = '' OR supabase_connection_string IS NULL THEN $1 ELSE supabase_connection_string END,
          imglink_api_key = CASE WHEN imglink_api_key = '' OR imglink_api_key IS NULL THEN $2 ELSE imglink_api_key END,
          catbox_userhash = CASE WHEN catbox_userhash = '' OR catbox_userhash IS NULL THEN $3 ELSE catbox_userhash END,
          streamtape_login = CASE WHEN streamtape_login = '' OR streamtape_login IS NULL THEN $4 ELSE streamtape_login END,
          streamtape_key = CASE WHEN streamtape_key = '' OR streamtape_key IS NULL THEN $5 ELSE streamtape_key END,
          storage_provider = CASE WHEN storage_provider = '' OR storage_provider IS NULL THEN 'cloud' ELSE storage_provider END,
          mailjet_sender_email = CASE WHEN mailjet_sender_email = '' OR mailjet_sender_email IS NULL THEN $6 ELSE mailjet_sender_email END,
          mailjet_sender_name = CASE WHEN mailjet_sender_name = '' OR mailjet_sender_name IS NULL THEN $7 ELSE mailjet_sender_name END,
          mailjet_api_base_url = CASE WHEN mailjet_api_base_url = '' OR mailjet_api_base_url IS NULL THEN $8 ELSE mailjet_api_base_url END
        WHERE id = 1`,
        [
          config.DATABASE_URL || '',
          config.IMGLINK_API_KEY || '',
          config.CATBOX_USERHASH || '',
          config.STREAMTAPE_LOGIN || process.env.STREAMTAPE_LOGIN || '',
          config.STREAMTAPE_KEY || process.env.STREAMTAPE_KEY || '',
          config.MAILJET_SENDER_EMAIL || '',
          config.MAILJET_SENDER_NAME || '',
          config.MAILJET_API_BASE_URL || 'https://api.mailjet.com'
        ]
      );
    } catch (syncErr) {
      console.warn('[Cloud DB ai_settings sync notice]:', syncErr.message);
    }

    // Backfill imglink_api_keys & pin legacy subjects to primary ImgLink account
    try {
      const aiRowRes = await runQ('SELECT imglink_api_key, imglink_api_keys FROM ai_settings WHERE id = 1');
      const aiRow = aiRowRes.rows[0];
      if (aiRow) {
        let parsedAccounts = normalizeImgLinkAccounts(aiRow.imglink_api_keys, '');
        if (parsedAccounts.length === 0) {
          const legacyKey = (aiRow.imglink_api_key || config.IMGLINK_API_KEY || '').trim();
          parsedAccounts = normalizeImgLinkAccounts(config.IMGLINK_API_KEYS || '', legacyKey);
          if (parsedAccounts.length > 0) {
            const primaryKey = getPrimaryImgLinkApiKey(parsedAccounts) || legacyKey;
            await runQ(
              'UPDATE ai_settings SET imglink_api_keys = $1, imglink_api_key = $2 WHERE id = 1',
              [JSON.stringify(parsedAccounts), primaryKey]
            );
          }
        }
        if (parsedAccounts.length > 0) {
          const defaultAcctId = parsedAccounts[0].id || PRIMARY_IMGLINK_ACCOUNT_ID;
          await runQ(
            `UPDATE subjects SET
              imglink_account_id = CASE WHEN imglink_account_id = '' OR imglink_account_id IS NULL THEN $1 ELSE imglink_account_id END,
              imglink_folder_name = CASE WHEN imglink_folder_name = '' OR imglink_folder_name IS NULL THEN name ELSE imglink_folder_name END
             WHERE imglink_account_id = '' OR imglink_account_id IS NULL OR imglink_folder_name = '' OR imglink_folder_name IS NULL`,
            [defaultAcctId]
          );
        }
      }
    } catch (backfillErr) {
      console.warn('[Supabase Legacy ImgLink Backfill notice]:', backfillErr.message);
    }

    // Ensure default admin user is seeded on Supabase
    try {
      const bcrypt = require('bcryptjs');
      const targetUser = config.ADMIN_DEFAULT_USER || 'admin';
      const explicitEnvPassword = process.env.ADMIN_DEFAULT_PASSWORD || process.env.ADMIN_PASSWORD;
      const targetPass = explicitEnvPassword || config.ADMIN_DEFAULT_PASSWORD || 'admin123';

      const adminCheck = await runQ('SELECT id, username, password_hash FROM admins WHERE LOWER(username) = LOWER($1)', [targetUser]);
      if (adminCheck.rows.length === 0) {
        const anyAdmin = await runQ('SELECT id, username, password_hash FROM admins LIMIT 1');
        if (anyAdmin.rows.length === 0) {
          const defaultHash = await bcrypt.hash(targetPass, 10);
          await runQ(
            'INSERT INTO admins (username, password_hash) VALUES ($1, $2)',
            [targetUser, defaultHash]
          );
          console.log(`[Supabase Migrations] Seeded default admin "${targetUser}" into Supabase`);
        } else if (explicitEnvPassword) {
          const adminRow = anyAdmin.rows[0];
          const isMatch = await bcrypt.compare(explicitEnvPassword, adminRow.password_hash);
          if (!isMatch) {
            const newHash = await bcrypt.hash(explicitEnvPassword, 10);
            await runQ('UPDATE admins SET password_hash = $1, username = $2 WHERE id = $3', [newHash, targetUser, adminRow.id]);
            console.log(`[Supabase Migrations] Synchronized admin "${targetUser}" credentials from environment variable in Supabase`);
          }
        }
      } else if (explicitEnvPassword) {
        const adminRow = adminCheck.rows[0];
        const isMatch = await bcrypt.compare(explicitEnvPassword, adminRow.password_hash);
        if (!isMatch) {
          const newHash = await bcrypt.hash(explicitEnvPassword, 10);
          await runQ('UPDATE admins SET password_hash = $1 WHERE id = $2', [newHash, adminRow.id]);
          console.log(`[Supabase Migrations] Synchronized admin "${targetUser}" password from environment variable in Supabase`);
        }
      }
    } catch (adminErr) {
      console.warn('[Supabase Migrations] Admin sync warning:', adminErr.message);
    }

    console.log('[Cloud DB Migrations] Schema synced successfully');
    return detectedVector;
  } finally {
    try { await runQ('SELECT pg_advisory_unlock(8812345)'); } catch (_) {}
    if (client && typeof client.release === 'function') {
      client.release();
    }
  }
}

/**
 * Initialize or switch to Cloud PostgreSQL (Supabase / Aiven) connection
 */
async function initSupabase(connectionString) {
  if (!connectionString || !connectionString.trim()) {
    throw new Error('Cloud PostgreSQL connection string is empty');
  }

  const pool = new Pool(
    buildPgPoolConfig(connectionString, {
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      keepAlive: true
    })
  );

  // Prevent unhandled idle socket errors from crashing Node process
  pool.on('error', (err) => {
    console.warn('[Cloud DB Pool Idle Client Notice]:', err.message);
  });

  // Test connection
  const res = await pool.query('SELECT version()');
  console.log('[Cloud DB Connection Established]:', res.rows[0]?.version);

  // Run schema migrations on PostgreSQL
  const vectorOk = await runSupabaseMigrations(pool);

  // Close previous pool if active
  if (pgPool) {
    try { await pgPool.end(); } catch (e) {}
  }

  pgPool = pool;
  pgVectorSupported = Boolean(vectorOk);
  activeEngine = 'supabase';
  return { success: true, version: res.rows[0]?.version, vectorSupported: pgVectorSupported };
}

/**
 * Test Cloud PostgreSQL connection without activating it
 */
async function testSupabase(connectionString) {
  if (!connectionString || !connectionString.trim()) {
    return { success: false, error: 'Connection string is required' };
  }

  const pool = new Pool(
    buildPgPoolConfig(connectionString, {
      connectionTimeoutMillis: 8000
    })
  );

  try {
    const start = Date.now();
    const res = await pool.query('SELECT version()');
    const latency = Date.now() - start;

    // Check pgvector extension
    let vectorAvailable = false;
    try {
      const vecCheck = await pool.query("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'");
      vectorAvailable = vecCheck.rows.length > 0;
    } catch (e) {}

    // Check table count
    const tableRes = await pool.query("SELECT COUNT(*) as count FROM information_schema.tables WHERE table_schema = 'public'");
    const tableCount = parseInt(tableRes.rows[0]?.count || 0, 10);

    await pool.end();
    return {
      success: true,
      latencyMs: latency,
      version: res.rows[0]?.version?.split(' ')?.[0] || 'PostgreSQL',
      fullVersion: res.rows[0]?.version,
      vectorAvailable,
      tableCount,
      message: `Connected to Cloud PostgreSQL in ${latency}ms! (pgvector: ${vectorAvailable ? 'Available' : 'Not installed'}, Tables: ${tableCount})`
    };
  } catch (err) {
    try { await pool.end(); } catch (e) {}
    return {
      success: false,
      error: `Failed to connect to Cloud PostgreSQL: ${err.message}`
    };
  }
}

// -------------------------------------------------------------
// Run SQLite Migrations (Always kept ready as fallback)
// -------------------------------------------------------------
async function ensureSqliteColumns(tableName, columns) {
  const cols = await sqliteAll(`PRAGMA table_info(${tableName})`);
  const colNames = cols.map(c => c.name);
  for (const [colName, colDef] of columns) {
    if (!colNames.includes(colName)) {
      await sqliteRun(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${colDef}`);
    }
  }
}

async function runMigrations() {
  const migrations = [
    "CREATE TABLE IF NOT EXISTS admins (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  username TEXT UNIQUE NOT NULL,",
    "  password_hash TEXT NOT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "CREATE TABLE IF NOT EXISTS users (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  username TEXT UNIQUE NOT NULL,",
    "  email TEXT UNIQUE NOT NULL,",
    "  password_hash TEXT NOT NULL,",
    "  display_name TEXT DEFAULT '',",
    "  bio TEXT DEFAULT '',",
    "  avatar_url TEXT DEFAULT '',",
    "  is_admin INTEGER DEFAULT 0,",
    "  is_active INTEGER DEFAULT 1,",
    "  status TEXT DEFAULT 'active',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  updated_at DATETIME DEFAULT NULL",
    ");",
    "CREATE TABLE IF NOT EXISTS subjects (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  slug TEXT UNIQUE NOT NULL,",
    "  name TEXT NOT NULL,",
    "  bio TEXT DEFAULT '',",
    "  avatar_url TEXT DEFAULT '',",
    "  country TEXT DEFAULT '',",
    "  age INTEGER DEFAULT NULL,",
    "  is_featured INTEGER DEFAULT 0,",
    "  is_active INTEGER DEFAULT 1,",
    "  status TEXT DEFAULT 'active',",
    "  duplicate_match_percent REAL DEFAULT NULL,",
    "  duplicate_match_subject_id INTEGER DEFAULT NULL,",
    "  uniqueness_score REAL DEFAULT NULL,",
    "  avatar_face_status TEXT DEFAULT 'pending',",
    "  view_count INTEGER DEFAULT 0,",
    "  user_id INTEGER DEFAULT NULL,",
    "  embedding TEXT DEFAULT '',",
    "  imglink_account_id TEXT DEFAULT '',",
    "  imglink_folder_name TEXT DEFAULT '',",
    "  imglink_album_id TEXT DEFAULT '',",
    "  download_links TEXT DEFAULT '[]',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "CREATE TABLE IF NOT EXISTS media (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  subject_id INTEGER NOT NULL,",
    "  type TEXT NOT NULL,",
    "  original_url TEXT NOT NULL,",
    "  backup_url TEXT DEFAULT '',",
    "  streamtape_id TEXT DEFAULT '',",
    "  catbox_id TEXT DEFAULT '',",
    "  streamtape_url TEXT DEFAULT '',",
    "  thumb_url TEXT DEFAULT '',",
    "  caption TEXT DEFAULT '',",
    "  sort_order INTEGER DEFAULT 0,",
    "  view_count INTEGER DEFAULT 0,",
    "  share_count INTEGER DEFAULT 0,",
    "  status TEXT DEFAULT 'active',",
    "  face_match_percent REAL DEFAULT NULL,",
    "  face_match_status TEXT DEFAULT 'pending',",
    "  face_match_checked_at DATETIME DEFAULT NULL,",
    "  user_id INTEGER DEFAULT NULL,",
    "  storage_provider TEXT DEFAULT 'local',",
    "  external_id TEXT DEFAULT '',",
    "  imglink_account_id TEXT DEFAULT '',",
    "  embedding TEXT DEFAULT '',",
    "  file_size INTEGER DEFAULT 0,",
    "  local_path TEXT DEFAULT '',",
    "  streamtape_status TEXT DEFAULT '',",
    "  catbox_status TEXT DEFAULT '',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE",
    ");",
    "CREATE TABLE IF NOT EXISTS likes (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  user_id INTEGER,",
    "  session_id TEXT,",
    "  media_id INTEGER NOT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,",
    "  FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE",
    ");",
    "CREATE TABLE IF NOT EXISTS comments (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  media_id INTEGER NOT NULL,",
    "  user_id INTEGER,",
    "  guest_name TEXT DEFAULT 'Viewer',",
    "  content TEXT NOT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE,",
    "  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL",
    ");",
    "CREATE TABLE IF NOT EXISTS media_shares (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  subject_id INTEGER NOT NULL,",
    "  media_id INTEGER DEFAULT NULL,",
    "  user_id INTEGER DEFAULT NULL,",
    "  session_id TEXT DEFAULT '',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,",
    "  FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_media_subject ON media(subject_id);",
    "CREATE INDEX IF NOT EXISTS idx_media_sort ON media(subject_id, sort_order);",
    "CREATE INDEX IF NOT EXISTS idx_likes_media ON likes(media_id);",
    "CREATE INDEX IF NOT EXISTS idx_likes_user ON likes(user_id);",
    "CREATE INDEX IF NOT EXISTS idx_comments_media ON comments(media_id);",
    "CREATE TABLE IF NOT EXISTS follows (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  follower_id INTEGER NOT NULL,",
    "  following_id INTEGER NOT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,",
    "  FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE,",
    "  UNIQUE(follower_id, following_id)",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id);",
    "CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);",
    "CREATE TABLE IF NOT EXISTS subject_follows (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  user_id INTEGER NOT NULL,",
    "  subject_id INTEGER NOT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  UNIQUE(user_id, subject_id),",
    "  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,",
    "  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_subject_follows_user ON subject_follows(user_id);",
    "CREATE INDEX IF NOT EXISTS idx_subject_follows_subject ON subject_follows(subject_id);",
    "CREATE TABLE IF NOT EXISTS ai_settings (",
    "  id INTEGER PRIMARY KEY DEFAULT 1,",
    "  llm_endpoint TEXT DEFAULT 'http://localhost:11434/v1',",
    "  llm_api_key TEXT DEFAULT '',",
    "  llm_model TEXT DEFAULT 'llama3.2-vision',",
    "  llm_prompt TEXT DEFAULT '',",
    "  face_api_endpoint TEXT DEFAULT 'oxrynajtae/FaceComparision',",
    "  face_api_key TEXT DEFAULT '',",
    "  face_duplicate_threshold REAL DEFAULT 75.0,",
    "  face_consistency_threshold REAL DEFAULT 60.0,",
    "  auto_check_enabled INTEGER DEFAULT 1,",
    "  imglink_api_key TEXT DEFAULT '',",
    "  imglink_api_keys TEXT DEFAULT '[]',",
    "  catbox_userhash TEXT DEFAULT '',",
    "  streamtape_login TEXT DEFAULT '',",
    "  streamtape_key TEXT DEFAULT '',",
    "  storage_provider TEXT DEFAULT 'cloud',",
    "  supabase_connection_string TEXT DEFAULT '',",
    "  database_provider TEXT DEFAULT 'sqlite',",
    "  scheduler_pair_enabled INTEGER DEFAULT 0,",
    "  scheduler_pair_password_hash TEXT DEFAULT '',",
    "  scheduler_last_connected_at DATETIME DEFAULT NULL,",
    "  email_enabled INTEGER DEFAULT 1,",
    "  mailjet_sender_email TEXT DEFAULT '',",
    "  mailjet_sender_name TEXT DEFAULT '',",
    "  mailjet_api_base_url TEXT DEFAULT 'https://api.mailjet.com',",
    "  password_reset_token_ttl_min INTEGER DEFAULT 30,",
    "  email_base_url TEXT DEFAULT '',",
    "  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "INSERT OR IGNORE INTO ai_settings (id) VALUES (1);",
    "CREATE TABLE IF NOT EXISTS face_matches (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  type TEXT NOT NULL DEFAULT 'duplicate_profile',",
    "  subject_id INTEGER NOT NULL,",
    "  matched_subject_id INTEGER,",
    "  media_id INTEGER,",
    "  similarity_percent REAL NOT NULL,",
    "  status TEXT DEFAULT 'unreviewed',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_face_matches_subject ON face_matches(subject_id);",
    "CREATE INDEX IF NOT EXISTS idx_face_matches_matched ON face_matches(matched_subject_id);",
    "CREATE TABLE IF NOT EXISTS user_messages (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  user_id INTEGER NOT NULL,",
    "  sender_admin_id INTEGER,",
    "  title TEXT DEFAULT '',",
    "  message TEXT NOT NULL,",
    "  is_read INTEGER DEFAULT 0,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_user_messages_user ON user_messages(user_id);",
    "CREATE INDEX IF NOT EXISTS idx_user_messages_read ON user_messages(user_id, is_read);",
    "CREATE TABLE IF NOT EXISTS ui_settings (",
    "  id INTEGER PRIMARY KEY DEFAULT 1,",
    "  app_name TEXT DEFAULT 'MediaShare',",
    "  app_icon_url TEXT DEFAULT '',",
    "  grid_layout TEXT DEFAULT '4x5',",
    "  grid_columns INTEGER DEFAULT 4,",
    "  profiles_per_page INTEGER DEFAULT 20,",
    "  enable_pagination INTEGER DEFAULT 1,",
    "  card_aspect_ratio TEXT DEFAULT 'portrait',",
    "  show_trending_banner INTEGER DEFAULT 1,",
    "  show_top_notification_bar INTEGER DEFAULT 1,",
    "  top_notification_message TEXT DEFAULT '',",
    "  accent_color TEXT DEFAULT '#e1306c',",
    "  footer_text TEXT DEFAULT '© 2026 MediaShare',",
    "  redirect_links TEXT DEFAULT '[]',",
    "  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "INSERT OR IGNORE INTO ui_settings (id) VALUES (1);",
    "CREATE TABLE IF NOT EXISTS traffic_logs (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  subject_id INTEGER REFERENCES subjects(id) ON DELETE CASCADE,",
    "  ip_address TEXT DEFAULT '',",
    "  country_code TEXT DEFAULT '',",
    "  country_name TEXT DEFAULT '',",
    "  city TEXT DEFAULT '',",
    "  user_agent TEXT DEFAULT '',",
    "  device_type TEXT DEFAULT 'desktop',",
    "  referrer TEXT DEFAULT '',",
    "  referrer_domain TEXT DEFAULT '',",
    "  session_id TEXT DEFAULT '',",
    "  user_id INTEGER DEFAULT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_traffic_subject ON traffic_logs(subject_id);",
    "CREATE INDEX IF NOT EXISTS idx_traffic_created ON traffic_logs(created_at);",
    "CREATE INDEX IF NOT EXISTS idx_traffic_country ON traffic_logs(country_code);",
    "CREATE INDEX IF NOT EXISTS idx_traffic_ip ON traffic_logs(ip_address);",
    "CREATE TABLE IF NOT EXISTS error_logs (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  type TEXT NOT NULL DEFAULT 'server',",
    "  message TEXT NOT NULL,",
    "  details TEXT DEFAULT '',",
    "  path TEXT DEFAULT '',",
    "  status TEXT DEFAULT 'unresolved',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs(created_at);",
    "CREATE INDEX IF NOT EXISTS idx_error_logs_type ON error_logs(type);",
    "CREATE INDEX IF NOT EXISTS idx_error_logs_status ON error_logs(status);",
    "CREATE TABLE IF NOT EXISTS user_sessions (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  user_id INTEGER NOT NULL,",
    "  ip_address TEXT DEFAULT '',",
    "  user_agent TEXT DEFAULT '',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);",
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_created ON user_sessions(created_at);",
    "CREATE TABLE IF NOT EXISTS password_reset_tokens (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  user_id INTEGER NOT NULL,",
    "  token_hash TEXT UNIQUE NOT NULL,",
    "  expires_at_ms INTEGER NOT NULL,",
    "  used_at DATETIME DEFAULT NULL,",
    "  requested_ip TEXT DEFAULT '',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id);",
    "CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_tokens(expires_at_ms);",
    "CREATE TABLE IF NOT EXISTS imglink_upload_events (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  account_id TEXT NOT NULL,",
    "  subject_id INTEGER DEFAULT NULL,",
    "  item_type TEXT DEFAULT 'image',",
    "  status TEXT DEFAULT 'ok',",
    "  cooldown_until_ms INTEGER DEFAULT 0,",
    "  created_at_ms INTEGER NOT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_imglink_events_lookup ON imglink_upload_events(account_id, status, created_at_ms);",
    "CREATE TABLE IF NOT EXISTS imglink_asset_accounts (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  asset_url TEXT UNIQUE NOT NULL,",
    "  external_id TEXT DEFAULT '',",
    "  account_id TEXT NOT NULL,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");"
  ].join('\n');

  try {
    const envConn = (config.DATABASE_URL || process.env.DATABASE_URL || '').trim();
    const isLocalDb = config.isLocalDatabaseProvider
      ? config.isLocalDatabaseProvider(config.DATABASE_PROVIDER)
      : (config.DATABASE_PROVIDER === 'local' || config.DATABASE_PROVIDER === 'sqlite');
    const preferCloudFirst = (
      process.env.NODE_ENV !== 'test' &&
      !isLocalDb &&
      Boolean(envConn)
    );

    if (preferCloudFirst) {
      try {
        await initSupabase(envConn);
        return;
      } catch (err) {
        console.warn('[Cloud DB Boot Auto-connect Notice]:', err.message, '- Falling back to SQLite.');
      }
    }

    await sqliteRun('PRAGMA journal_mode = WAL');
    await sqliteRun('PRAGMA foreign_keys = ON');
    await sqliteExec(migrations);

    // Safe sequential column migrations for existing SQLite databases
    await ensureSqliteColumns('users', [
      ['display_name', "TEXT DEFAULT ''"],
      ['is_admin', 'INTEGER DEFAULT 0'],
      ['is_active', 'INTEGER DEFAULT 1'],
      ['status', "TEXT DEFAULT 'active'"],
      ['updated_at', 'DATETIME DEFAULT NULL']
    ]);

    await ensureSqliteColumns('subjects', [
      ['country', "TEXT DEFAULT ''"],
      ['age', 'INTEGER DEFAULT NULL'],
      ['status', "TEXT DEFAULT 'active'"],
      ['duplicate_match_percent', 'REAL DEFAULT NULL'],
      ['duplicate_match_subject_id', 'INTEGER DEFAULT NULL'],
      ['user_id', 'INTEGER DEFAULT NULL'],
      ['embedding', "TEXT DEFAULT ''"],
      ['uniqueness_score', 'REAL DEFAULT NULL'],
      ['avatar_face_status', "TEXT DEFAULT 'pending'"],
      ['view_count', 'INTEGER DEFAULT 0'],
      ['imglink_account_id', "TEXT DEFAULT ''"],
      ['imglink_folder_name', "TEXT DEFAULT ''"],
      ['imglink_album_id', "TEXT DEFAULT ''"]
    ]);
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_subjects_user ON subjects(user_id)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_subjects_active_created ON subjects(is_active, created_at DESC)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_subjects_country ON subjects(country)');

    await ensureSqliteColumns('media', [
      ['status', "TEXT DEFAULT 'active'"],
      ['view_count', 'INTEGER DEFAULT 0'],
      ['share_count', 'INTEGER DEFAULT 0'],
      ['face_match_percent', 'REAL DEFAULT NULL'],
      ['face_match_status', "TEXT DEFAULT 'pending'"],
      ['face_match_checked_at', 'DATETIME DEFAULT NULL'],
      ['user_id', 'INTEGER DEFAULT NULL'],
      ['storage_provider', "TEXT DEFAULT 'local'"],
      ['external_id', "TEXT DEFAULT ''"],
      ['embedding', "TEXT DEFAULT ''"],
      ['file_size', 'INTEGER DEFAULT 0'],
      ['backup_url', "TEXT DEFAULT ''"],
      ['streamtape_id', "TEXT DEFAULT ''"],
      ['catbox_id', "TEXT DEFAULT ''"],
      ['streamtape_url', "TEXT DEFAULT ''"],
      ['local_path', "TEXT DEFAULT ''"],
      ['streamtape_status', "TEXT DEFAULT ''"],
      ['catbox_status', "TEXT DEFAULT ''"],
      ['imglink_account_id', "TEXT DEFAULT ''"]
    ]);
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_media_subject_created ON media(subject_id, created_at DESC, id DESC)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_media_created ON media(created_at DESC, id DESC)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_likes_created ON likes(created_at DESC)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_likes_media_created ON likes(media_id, created_at)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_comments_media_created ON comments(media_id, created_at DESC)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_media_shares_subject_created ON media_shares(subject_id, created_at DESC)');
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_media_shares_media_created ON media_shares(media_id, created_at DESC)');

    await ensureSqliteColumns('ai_settings', [
      ['imglink_api_key', "TEXT DEFAULT ''"],
      ['imglink_api_keys', "TEXT DEFAULT '[]'"],
      ['catbox_userhash', "TEXT DEFAULT ''"],
      ['streamtape_login', "TEXT DEFAULT ''"],
      ['streamtape_key', "TEXT DEFAULT ''"],
      ['storage_provider', "TEXT DEFAULT 'cloud'"],
      ['supabase_connection_string', "TEXT DEFAULT ''"],
      ['database_provider', "TEXT DEFAULT 'sqlite'"],
      ['scheduler_pair_enabled', 'INTEGER DEFAULT 0'],
      ['scheduler_pair_password_hash', "TEXT DEFAULT ''"],
      ['scheduler_last_connected_at', 'DATETIME DEFAULT NULL'],
      ['email_enabled', 'INTEGER DEFAULT 1'],
      ['mailjet_sender_email', "TEXT DEFAULT ''"],
      ['mailjet_sender_name', "TEXT DEFAULT ''"],
      ['mailjet_api_base_url', "TEXT DEFAULT 'https://api.mailjet.com'"],
      ['password_reset_token_ttl_min', 'INTEGER DEFAULT 30'],
      ['email_base_url', "TEXT DEFAULT ''"]
    ]);

    await sqliteRun("UPDATE ai_settings SET face_api_endpoint = 'oxrynajtae/FaceComparision' WHERE face_api_endpoint LIKE '%localhost:5001%' OR face_api_endpoint = '' OR face_api_endpoint IS NULL");
    await sqliteRun(
      `UPDATE ai_settings SET
        streamtape_login = CASE WHEN streamtape_login = '' OR streamtape_login IS NULL THEN ? ELSE streamtape_login END,
        streamtape_key = CASE WHEN streamtape_key = '' OR streamtape_key IS NULL THEN ? ELSE streamtape_key END,
        imglink_api_key = CASE WHEN imglink_api_key = '' OR imglink_api_key IS NULL THEN ? ELSE imglink_api_key END,
        catbox_userhash = CASE WHEN catbox_userhash = '' OR catbox_userhash IS NULL THEN ? ELSE catbox_userhash END,
        mailjet_sender_email = CASE WHEN mailjet_sender_email = '' OR mailjet_sender_email IS NULL THEN ? ELSE mailjet_sender_email END,
        mailjet_sender_name = CASE WHEN mailjet_sender_name = '' OR mailjet_sender_name IS NULL THEN ? ELSE mailjet_sender_name END,
        mailjet_api_base_url = CASE WHEN mailjet_api_base_url = '' OR mailjet_api_base_url IS NULL THEN ? ELSE mailjet_api_base_url END
      WHERE id = 1`,
      [
        config.STREAMTAPE_LOGIN || process.env.STREAMTAPE_LOGIN || '',
        config.STREAMTAPE_KEY || process.env.STREAMTAPE_KEY || '',
        config.IMGLINK_API_KEY || '',
        config.CATBOX_USERHASH || '',
        config.MAILJET_SENDER_EMAIL || '',
        config.MAILJET_SENDER_NAME || '',
        config.MAILJET_API_BASE_URL || 'https://api.mailjet.com'
      ]
    );

    // Backfill imglink_api_keys & pin legacy SQLite subjects to primary ImgLink account
    try {
      const sqliteAiRow = await sqliteGet('SELECT imglink_api_key, imglink_api_keys FROM ai_settings WHERE id = 1');
      if (sqliteAiRow) {
        let parsedAccounts = normalizeImgLinkAccounts(sqliteAiRow.imglink_api_keys, '');
        if (parsedAccounts.length === 0) {
          const legacyKey = (sqliteAiRow.imglink_api_key || config.IMGLINK_API_KEY || '').trim();
          parsedAccounts = normalizeImgLinkAccounts(config.IMGLINK_API_KEYS || '', legacyKey);
          if (parsedAccounts.length > 0) {
            const primaryKey = getPrimaryImgLinkApiKey(parsedAccounts) || legacyKey;
            await sqliteRun(
              'UPDATE ai_settings SET imglink_api_keys = ?, imglink_api_key = ? WHERE id = 1',
              [JSON.stringify(parsedAccounts), primaryKey]
            );
          }
        }
        if (parsedAccounts.length > 0) {
          const defaultAcctId = parsedAccounts[0].id || PRIMARY_IMGLINK_ACCOUNT_ID;
          await sqliteRun(
            `UPDATE subjects SET
              imglink_account_id = CASE WHEN imglink_account_id = '' OR imglink_account_id IS NULL THEN ? ELSE imglink_account_id END,
              imglink_folder_name = CASE WHEN imglink_folder_name = '' OR imglink_folder_name IS NULL THEN name ELSE imglink_folder_name END
             WHERE imglink_account_id = '' OR imglink_account_id IS NULL OR imglink_folder_name = '' OR imglink_folder_name IS NULL`,
            [defaultAcctId]
          );
        }
      }
    } catch (sqliteBackfillErr) {
      console.warn('[SQLite Legacy ImgLink Backfill notice]:', sqliteBackfillErr.message);
    }

    await ensureSqliteColumns('subjects', [
      ['download_links', "TEXT DEFAULT '[]'"]
    ]);

    await ensureSqliteColumns('ui_settings', [
      ['app_name', "TEXT DEFAULT 'MediaShare'"],
      ['app_icon_url', "TEXT DEFAULT ''"],
      ['grid_layout', "TEXT DEFAULT '4x5'"],
      ['grid_columns', 'INTEGER DEFAULT 4'],
      ['profiles_per_page', 'INTEGER DEFAULT 20'],
      ['enable_pagination', 'INTEGER DEFAULT 1'],
      ['card_aspect_ratio', "TEXT DEFAULT 'portrait'"],
      ['show_trending_banner', 'INTEGER DEFAULT 1'],
      ['show_top_notification_bar', 'INTEGER DEFAULT 1'],
      ['top_notification_message', "TEXT DEFAULT ''"],
      ['accent_color', "TEXT DEFAULT '#e1306c'"],
      ['footer_text', "TEXT DEFAULT '© 2026 MediaShare'"],
      ['redirect_links', "TEXT DEFAULT '[]'"]
    ]);

    // Safe migration for likes table
    const likesCols = await sqliteAll('PRAGMA table_info(likes)');
    const likesUserIdCol = likesCols.find(c => c.name === 'user_id');
    const likesSessionCol = likesCols.find(c => c.name === 'session_id');
    if ((likesUserIdCol && likesUserIdCol.notnull === 1) || !likesSessionCol) {
      await sqliteRun('CREATE TABLE IF NOT EXISTS likes_migrated (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, session_id TEXT, media_id INTEGER NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE, FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE)');
      await sqliteRun('INSERT OR IGNORE INTO likes_migrated (id, user_id, media_id, created_at) SELECT id, user_id, media_id, created_at FROM likes');
      await sqliteRun('DROP TABLE IF EXISTS likes');
      await sqliteRun('ALTER TABLE likes_migrated RENAME TO likes');
      await sqliteRun('CREATE UNIQUE INDEX IF NOT EXISTS idx_likes_user_media ON likes(user_id, media_id) WHERE user_id IS NOT NULL');
      await sqliteRun('CREATE UNIQUE INDEX IF NOT EXISTS idx_likes_session_media ON likes(session_id, media_id) WHERE session_id IS NOT NULL');
      await sqliteRun('CREATE INDEX IF NOT EXISTS idx_likes_media ON likes(media_id)');
    }

    // Safe migration for comments table
    const commentCols = await sqliteAll('PRAGMA table_info(comments)');
    const commentUserIdCol = commentCols.find(c => c.name === 'user_id');
    const commentGuestNameCol = commentCols.find(c => c.name === 'guest_name');
    if ((commentUserIdCol && commentUserIdCol.notnull === 1) || !commentGuestNameCol) {
      await sqliteRun("CREATE TABLE IF NOT EXISTS comments_migrated (id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER NOT NULL, user_id INTEGER, guest_name TEXT DEFAULT 'Viewer', content TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL)");
      await sqliteRun('INSERT OR IGNORE INTO comments_migrated (id, media_id, user_id, content, created_at) SELECT id, media_id, user_id, content, created_at FROM comments');
      await sqliteRun('DROP TABLE IF EXISTS comments');
      await sqliteRun('ALTER TABLE comments_migrated RENAME TO comments');
      await sqliteRun('CREATE INDEX IF NOT EXISTS idx_comments_media ON comments(media_id)');
    }

    await ensureSqliteColumns('traffic_logs', [
      ['referrer', "TEXT DEFAULT ''"],
      ['referrer_domain', "TEXT DEFAULT ''"]
    ]);
    await sqliteRun('CREATE INDEX IF NOT EXISTS idx_traffic_referrer_domain ON traffic_logs(referrer_domain)');

    // Ensure default admin user is seeded on SQLite
    const bcrypt = require('bcryptjs');
    const targetUser = config.ADMIN_DEFAULT_USER || 'admin';
    const explicitEnvPassword = process.env.ADMIN_DEFAULT_PASSWORD || process.env.ADMIN_PASSWORD;
    const targetPass = explicitEnvPassword || config.ADMIN_DEFAULT_PASSWORD || 'admin123';
    const row = await sqliteGet('SELECT id, username, password_hash FROM admins WHERE LOWER(username) = LOWER(?)', [targetUser]);
    if (!row) {
      const anyAdmin = await sqliteGet('SELECT id, username, password_hash FROM admins LIMIT 1');
      if (!anyAdmin) {
        const defaultHash = await bcrypt.hash(targetPass, 10);
        await sqliteRun('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [targetUser, defaultHash]);
        console.log(`[SQLite Migrations] Seeded default admin "${targetUser}" into SQLite`);
      } else if (explicitEnvPassword) {
        const isMatch = await bcrypt.compare(explicitEnvPassword, anyAdmin.password_hash);
        if (!isMatch) {
          const newHash = await bcrypt.hash(explicitEnvPassword, 10);
          await sqliteRun('UPDATE admins SET password_hash = ?, username = ? WHERE id = ?', [newHash, targetUser, anyAdmin.id]);
          console.log(`[SQLite Migrations] Synchronized admin "${targetUser}" credentials from environment variable in SQLite`);
        }
      }
    } else if (explicitEnvPassword) {
      const isMatch = await bcrypt.compare(explicitEnvPassword, row.password_hash);
      if (!isMatch) {
        const newHash = await bcrypt.hash(explicitEnvPassword, 10);
        await sqliteRun('UPDATE admins SET password_hash = ? WHERE id = ?', [newHash, row.id]);
        console.log(`[SQLite Migrations] Synchronized admin "${targetUser}" password from environment variable in SQLite`);
      }
    }

    console.log('Database migrations complete');

    // Check environment variable or settings for Cloud PostgreSQL auto-connection on boot
    if (!preferCloudFirst && !isLocalDb && envConn) {
      try {
        await initSupabase(envConn);
      } catch (err) {
        console.warn('[Cloud DB Boot Auto-connect Notice]:', err.message, '- Continuing with SQLite.');
      }
    } else if (!envConn) {
      const storedCfg = await sqliteGet('SELECT supabase_connection_string, database_provider FROM ai_settings WHERE id = 1');
      const storedIsCloud = config.isCloudDatabaseProvider
        ? config.isCloudDatabaseProvider(storedCfg?.database_provider)
        : ['cloud', 'supabase', 'aiven', 'postgres', 'postgresql'].includes(String(storedCfg?.database_provider || '').toLowerCase());
      if (storedCfg && storedIsCloud && storedCfg.supabase_connection_string) {
        try {
          await initSupabase(storedCfg.supabase_connection_string);
        } catch (err) {
          console.warn('[Cloud DB Stored Config Auto-connect Notice]:', err.message, '- Continuing with SQLite.');
        }
      }
    }
  } catch (err) {
    console.error('Migration error:', err);
  } finally {
    bootInitResolve(activeEngine);
  }
}

async function waitForBoot() {
  await bootInitPromise;
  return activeEngine;
}

/**
 * Run a callback with a dedicated PostgreSQL client when Supabase is active
 * (e.g. for transaction-local settings like hnsw.iterative_scan).
 * Returns null if SQLite is active.
 */
async function withPgClient(fn) {
  if (bootInitPromise) {
    try { await bootInitPromise; } catch (_) {}
  }
  if (activeEngine !== 'supabase' || !pgPool) {
    return null;
  }
  const client = await pgPool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

/**
 * Persist an error event into the error_logs table.
 */
async function logSystemError(type, message, details = '', path = '') {
  try {
    const safeType = String(type || 'server').slice(0, 50);
    const safeMsg = String(message || 'Unknown error').slice(0, 2000);
    let safeDetails = '';
    if (typeof details === 'object' && details !== null) {
      safeDetails = (details.stack || JSON.stringify(details)).slice(0, 5000);
    } else {
      safeDetails = String(details || '').slice(0, 5000);
    }
    const safePath = String(path || '').slice(0, 255);
    await dbRun(
      `INSERT INTO error_logs (type, message, details, path, status, created_at)
       VALUES (?, ?, ?, ?, 'unresolved', datetime('now'))`,
      [safeType, safeMsg, safeDetails, safePath]
    );
  } catch (err) {
    console.error('[logSystemError] Failed to persist error log:', err.message);
  }
}

runMigrations();

module.exports = {
  get db() {
    return sqliteDb;
  },
  dbRun,
  dbAll,
  dbGet,
  buildPgPoolConfig,
  initSupabase,
  initPostgres: initSupabase,
  testSupabase,
  testPostgres: testSupabase,
  runSupabaseMigrations,
  getActiveEngine,
  hasPgVectorSupport,
  waitForBoot,
  withPgClient,
  logSystemError
};
