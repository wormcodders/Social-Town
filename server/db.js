const sqlite3 = require('sqlite3').verbose();
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const config = require('./config');

// Ensure data directory exists for SQLite
const dataDir = path.dirname(config.DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// -------------------------------------------------------------
// SQLite Setup (Local Default & Resilient Fallback)
// -------------------------------------------------------------
const sqliteDb = new sqlite3.Database(config.DB_PATH);
sqliteDb.run('PRAGMA journal_mode = WAL');
sqliteDb.run('PRAGMA foreign_keys = ON');

// -------------------------------------------------------------
// Active Engine State & Supabase Pool
// -------------------------------------------------------------
let activeEngine = 'sqlite'; // 'sqlite' or 'supabase'
let pgPool = null;
let bootInitResolve;
const bootInitPromise = new Promise((resolve) => {
  bootInitResolve = resolve;
});

function getActiveEngine() {
  return activeEngine;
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

  return new Promise((resolve, reject) => {
    sqliteDb.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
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

  return new Promise((resolve, reject) => {
    sqliteDb.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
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

  return new Promise((resolve, reject) => {
    sqliteDb.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
};

// -------------------------------------------------------------
// Supabase Migrations & Initializer
// -------------------------------------------------------------
async function runSupabaseMigrations(pool) {
  const ddl = `
    CREATE EXTENSION IF NOT EXISTS vector;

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
      uniqueness_score REAL DEFAULT 100.0,
      view_count INTEGER DEFAULT 0,
      user_id INTEGER DEFAULT NULL,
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
      catbox_userhash TEXT DEFAULT '',
      streamtape_login TEXT DEFAULT '',
      streamtape_key TEXT DEFAULT '',
      storage_provider TEXT DEFAULT 'cloud',
      supabase_connection_string TEXT DEFAULT '',
      database_provider TEXT DEFAULT 'supabase',
      scheduler_pair_enabled INTEGER DEFAULT 0,
      scheduler_pair_password_hash TEXT DEFAULT '',
      scheduler_last_connected_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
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

    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_created ON user_sessions(created_at);

    CREATE INDEX IF NOT EXISTS idx_media_subject ON media(subject_id);
    CREATE INDEX IF NOT EXISTS idx_media_sort ON media(subject_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_likes_media ON likes(media_id);
    CREATE INDEX IF NOT EXISTS idx_likes_user ON likes(user_id);
    CREATE INDEX IF NOT EXISTS idx_comments_media ON comments(media_id);
    CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id);
    CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);
    CREATE INDEX IF NOT EXISTS idx_subject_follows_user ON subject_follows(user_id);
    CREATE INDEX IF NOT EXISTS idx_subject_follows_subject ON subject_follows(subject_id);
    CREATE INDEX IF NOT EXISTS idx_face_matches_subject ON face_matches(subject_id);
    CREATE INDEX IF NOT EXISTS idx_face_matches_matched ON face_matches(matched_subject_id);
  `;

  await pool.query(ddl);

  // Attempt to add embedding column with vector type if vector extension is active
  try {
    await pool.query('ALTER TABLE subjects ADD COLUMN IF NOT EXISTS embedding vector(512)');
    await pool.query('ALTER TABLE media ADD COLUMN IF NOT EXISTS embedding vector(512)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_subjects_embedding ON subjects USING hnsw (embedding vector_cosine_ops)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_media_embedding ON media USING hnsw (embedding vector_cosine_ops)');
  } catch (vecErr) {
    console.warn('[Supabase Vector Extension Warning]:', vecErr.message);
  }

  // Safe column additions for existing Supabase databases
  const safeAlterQueries = [
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'active'",
    "ALTER TABLE subjects ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'active'",
    "ALTER TABLE subjects ADD COLUMN IF NOT EXISTS uniqueness_score REAL DEFAULT 100.0",
    "ALTER TABLE subjects ADD COLUMN IF NOT EXISTS view_count INTEGER DEFAULT 0",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'active'",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS storage_provider VARCHAR(50) DEFAULT 'cloud'",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS file_size BIGINT DEFAULT 0",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS backup_url TEXT DEFAULT ''",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS streamtape_id VARCHAR(255) DEFAULT ''",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS catbox_id VARCHAR(255) DEFAULT ''",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS streamtape_url TEXT DEFAULT ''",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS local_path TEXT DEFAULT ''",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS streamtape_status VARCHAR(50) DEFAULT ''",
    "ALTER TABLE media ADD COLUMN IF NOT EXISTS catbox_status VARCHAR(50) DEFAULT ''",
    "ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS streamtape_login TEXT DEFAULT ''",
    "ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS streamtape_key TEXT DEFAULT ''",
    "ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS scheduler_pair_enabled INTEGER DEFAULT 0",
    "ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS scheduler_pair_password_hash TEXT DEFAULT ''",
    "ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS scheduler_last_connected_at TIMESTAMP WITH TIME ZONE DEFAULT NULL",
    "ALTER TABLE traffic_logs ADD COLUMN IF NOT EXISTS referrer TEXT DEFAULT ''",
    "ALTER TABLE traffic_logs ADD COLUMN IF NOT EXISTS referrer_domain VARCHAR(150) DEFAULT ''",
    "CREATE INDEX IF NOT EXISTS idx_traffic_referrer_domain ON traffic_logs(referrer_domain)",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS app_name VARCHAR(100) DEFAULT 'MediaShare'",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS app_icon_url TEXT DEFAULT ''",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS grid_layout VARCHAR(20) DEFAULT '4x5'",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS grid_columns INTEGER DEFAULT 4",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS profiles_per_page INTEGER DEFAULT 20",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS enable_pagination INTEGER DEFAULT 1",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS card_aspect_ratio VARCHAR(20) DEFAULT 'portrait'",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS show_trending_banner INTEGER DEFAULT 1",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS accent_color VARCHAR(30) DEFAULT '#e1306c'",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS footer_text TEXT DEFAULT '© 2026 MediaShare'",
    "ALTER TABLE ui_settings ADD COLUMN IF NOT EXISTS redirect_links TEXT DEFAULT '[]'"
  ];

  for (const q of safeAlterQueries) {
    try {
      await pool.query(q);
    } catch (_) {}
  }

  try {
    // Ensure face_api_endpoint defaults to live Hugging Face Gradio Space
    await pool.query("UPDATE ai_settings SET face_api_endpoint = 'oxrynajtae/FaceComparision' WHERE face_api_endpoint LIKE '%localhost:5001%' OR face_api_endpoint = '' OR face_api_endpoint IS NULL");
  } catch (_) {}

  // Sync environment settings to Supabase ai_settings if empty
  try {
    await pool.query(
      `UPDATE ai_settings SET
        database_provider = 'supabase',
        supabase_connection_string = CASE WHEN supabase_connection_string = '' OR supabase_connection_string IS NULL THEN $1 ELSE supabase_connection_string END,
        imglink_api_key = CASE WHEN imglink_api_key = '' OR imglink_api_key IS NULL THEN $2 ELSE imglink_api_key END,
        catbox_userhash = CASE WHEN catbox_userhash = '' OR catbox_userhash IS NULL THEN $3 ELSE catbox_userhash END,
        streamtape_login = CASE WHEN streamtape_login = '' OR streamtape_login IS NULL THEN $4 ELSE streamtape_login END,
        streamtape_key = CASE WHEN streamtape_key = '' OR streamtape_key IS NULL THEN $5 ELSE streamtape_key END,
        storage_provider = CASE WHEN storage_provider = '' OR storage_provider IS NULL THEN 'cloud' ELSE storage_provider END
      WHERE id = 1`,
      [
        config.SUPABASE_DATABASE_URL || config.DATABASE_URL || '',
        config.IMGLINK_API_KEY || '',
        config.CATBOX_USERHASH || '',
        config.STREAMTAPE_LOGIN || process.env.STREAMTAPE_LOGIN || '',
        config.STREAMTAPE_KEY || process.env.STREAMTAPE_KEY || ''
      ]
    );
  } catch (syncErr) {
    console.warn('[Supabase ai_settings sync notice]:', syncErr.message);
  }

  // Ensure default admin user is seeded on Supabase
  try {
    const bcrypt = require('bcryptjs');
    const targetUser = config.ADMIN_DEFAULT_USER || 'admin';
    const explicitEnvPassword = process.env.ADMIN_DEFAULT_PASSWORD || process.env.ADMIN_PASSWORD;
    const targetPass = explicitEnvPassword || config.ADMIN_DEFAULT_PASSWORD || 'admin123';

    const adminCheck = await pool.query('SELECT id, username, password_hash FROM admins WHERE LOWER(username) = LOWER($1)', [targetUser]);
    if (adminCheck.rows.length === 0) {
      // Check if there are ANY admins
      const anyAdmin = await pool.query('SELECT id, username, password_hash FROM admins LIMIT 1');
      if (anyAdmin.rows.length === 0) {
        const defaultHash = await bcrypt.hash(targetPass, 10);
        await pool.query(
          'INSERT INTO admins (username, password_hash) VALUES ($1, $2)',
          [targetUser, defaultHash]
        );
        console.log(`[Supabase Migrations] Seeded default admin "${targetUser}" into Supabase`);
      } else if (explicitEnvPassword) {
        // Only override existing admin password if ADMIN_PASSWORD is explicitly set in env
        const adminRow = anyAdmin.rows[0];
        const isMatch = await bcrypt.compare(explicitEnvPassword, adminRow.password_hash);
        if (!isMatch) {
          const newHash = await bcrypt.hash(explicitEnvPassword, 10);
          await pool.query('UPDATE admins SET password_hash = $1, username = $2 WHERE id = $3', [newHash, targetUser, adminRow.id]);
          console.log(`[Supabase Migrations] Synchronized admin "${targetUser}" credentials from environment variable in Supabase`);
        }
      }
    } else if (explicitEnvPassword) {
      // Only override existing admin password if ADMIN_PASSWORD is explicitly set in env
      const adminRow = adminCheck.rows[0];
      const isMatch = await bcrypt.compare(explicitEnvPassword, adminRow.password_hash);
      if (!isMatch) {
        const newHash = await bcrypt.hash(explicitEnvPassword, 10);
        await pool.query('UPDATE admins SET password_hash = $1 WHERE id = $2', [newHash, adminRow.id]);
        console.log(`[Supabase Migrations] Synchronized admin "${targetUser}" password from environment variable in Supabase`);
      }
    }
  } catch (adminErr) {
    console.warn('[Supabase Migrations] Admin sync warning:', adminErr.message);
  }

  console.log('[Supabase Migrations] Schema synced successfully');
}

/**
 * Initialize or switch to Supabase PostgreSQL connection
 */
async function initSupabase(connectionString) {
  if (!connectionString || !connectionString.trim()) {
    throw new Error('Supabase connection string is empty');
  }

  const pool = new Pool({
    connectionString: connectionString.trim(),
    ssl: { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });

  // Test connection
  const res = await pool.query('SELECT version()');
  console.log('[Supabase Connection Established]:', res.rows[0]?.version);

  // Run schema migrations on Supabase
  await runSupabaseMigrations(pool);

  // Close previous pool if active
  if (pgPool) {
    try { await pgPool.end(); } catch (e) {}
  }

  pgPool = pool;
  activeEngine = 'supabase';
  return { success: true, version: res.rows[0]?.version };
}

/**
 * Test Supabase connection without activating it
 */
async function testSupabase(connectionString) {
  if (!connectionString || !connectionString.trim()) {
    return { success: false, error: 'Connection string is required' };
  }

  const pool = new Pool({
    connectionString: connectionString.trim(),
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 8000
  });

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
      message: `Connected to Supabase PostgreSQL in ${latency}ms! (pgvector: ${vectorAvailable ? 'Available' : 'Not installed'}, Tables: ${tableCount})`
    };
  } catch (err) {
    try { await pool.end(); } catch (e) {}
    return {
      success: false,
      error: `Failed to connect to Supabase: ${err.message}`
    };
  }
}

// -------------------------------------------------------------
// Run SQLite Migrations (Always kept ready as fallback)
// -------------------------------------------------------------
function runMigrations() {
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
    "  bio TEXT DEFAULT '',",
    "  avatar_url TEXT DEFAULT '',",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "CREATE TABLE IF NOT EXISTS subjects (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  slug TEXT UNIQUE NOT NULL,",
    "  name TEXT NOT NULL,",
    "  bio TEXT DEFAULT '',",
    "  avatar_url TEXT DEFAULT '',",
    "  is_featured INTEGER DEFAULT 0,",
    "  is_active INTEGER DEFAULT 1,",
    "  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,",
    "  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP",
    ");",
    "CREATE TABLE IF NOT EXISTS media (",
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
    "  subject_id INTEGER NOT NULL,",
    "  type TEXT NOT NULL,",
    "  original_url TEXT NOT NULL,",
    "  thumb_url TEXT DEFAULT '',",
    "  caption TEXT DEFAULT '',",
    "  sort_order INTEGER DEFAULT 0,",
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
    "  catbox_userhash TEXT DEFAULT '',",
    "  storage_provider TEXT DEFAULT 'cloud',",
    "  supabase_connection_string TEXT DEFAULT '',",
    "  database_provider TEXT DEFAULT 'sqlite',",
    "  scheduler_pair_enabled INTEGER DEFAULT 0,",
    "  scheduler_pair_password_hash TEXT DEFAULT '',",
    "  scheduler_last_connected_at DATETIME DEFAULT NULL,",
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
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_created ON user_sessions(created_at);"
  ].join('\n');

  sqliteDb.exec(migrations, (err) => {
    if (err) console.error('Migration error:', err);

    // Safe column migrations for users
    sqliteDb.all('PRAGMA table_info(users)', (err, cols) => {
      if (cols) {
        const colNames = cols.map(c => c.name);
        if (!colNames.includes('display_name')) sqliteDb.run("ALTER TABLE users ADD COLUMN display_name TEXT DEFAULT ''");
        if (!colNames.includes('is_admin')) sqliteDb.run('ALTER TABLE users ADD COLUMN is_admin INTEGER DEFAULT 0');
        if (!colNames.includes('is_active')) sqliteDb.run('ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1');
        if (!colNames.includes('status')) sqliteDb.run("ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'active'");
        if (!colNames.includes('updated_at')) sqliteDb.run('ALTER TABLE users ADD COLUMN updated_at DATETIME DEFAULT NULL');
      }
    });

    // Safe column migrations for subjects
    sqliteDb.all('PRAGMA table_info(subjects)', (err, cols) => {
      if (cols) {
        const colNames = cols.map(c => c.name);
        if (!colNames.includes('country')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN country TEXT DEFAULT ''");
        if (!colNames.includes('age')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN age INTEGER DEFAULT NULL");
        if (!colNames.includes('status')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN status TEXT DEFAULT 'active'");
        if (!colNames.includes('duplicate_match_percent')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN duplicate_match_percent REAL DEFAULT NULL");
        if (!colNames.includes('duplicate_match_subject_id')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN duplicate_match_subject_id INTEGER DEFAULT NULL");
        if (!colNames.includes('user_id')) {
          sqliteDb.run("ALTER TABLE subjects ADD COLUMN user_id INTEGER DEFAULT NULL", (alterErr) => {
            if (!alterErr) sqliteDb.run("CREATE INDEX IF NOT EXISTS idx_subjects_user ON subjects(user_id)");
          });
        }
        if (!colNames.includes('embedding')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN embedding TEXT DEFAULT ''");
        if (!colNames.includes('uniqueness_score')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN uniqueness_score REAL DEFAULT 100.0");
        if (!colNames.includes('view_count')) sqliteDb.run("ALTER TABLE subjects ADD COLUMN view_count INTEGER DEFAULT 0");
      }
    });

    // Safe column migrations for media
    sqliteDb.all('PRAGMA table_info(media)', (err, cols) => {
      if (cols) {
        const colNames = cols.map(c => c.name);
        if (!colNames.includes('status')) sqliteDb.run("ALTER TABLE media ADD COLUMN status TEXT DEFAULT 'active'");
        if (!colNames.includes('view_count')) sqliteDb.run("ALTER TABLE media ADD COLUMN view_count INTEGER DEFAULT 0");
        if (!colNames.includes('share_count')) sqliteDb.run("ALTER TABLE media ADD COLUMN share_count INTEGER DEFAULT 0");
        if (!colNames.includes('face_match_percent')) sqliteDb.run("ALTER TABLE media ADD COLUMN face_match_percent REAL DEFAULT NULL");
        if (!colNames.includes('face_match_status')) sqliteDb.run("ALTER TABLE media ADD COLUMN face_match_status TEXT DEFAULT 'pending'");
        if (!colNames.includes('face_match_checked_at')) sqliteDb.run("ALTER TABLE media ADD COLUMN face_match_checked_at DATETIME DEFAULT NULL");
        if (!colNames.includes('user_id')) {
          sqliteDb.run("ALTER TABLE media ADD COLUMN user_id INTEGER DEFAULT NULL", (alterErr) => {
            if (!alterErr) sqliteDb.run("CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id)");
          });
        }
        if (!colNames.includes('storage_provider')) sqliteDb.run("ALTER TABLE media ADD COLUMN storage_provider TEXT DEFAULT 'local'");
        if (!colNames.includes('external_id')) sqliteDb.run("ALTER TABLE media ADD COLUMN external_id TEXT DEFAULT ''");
        if (!colNames.includes('embedding')) sqliteDb.run("ALTER TABLE media ADD COLUMN embedding TEXT DEFAULT ''");
        if (!colNames.includes('file_size')) sqliteDb.run("ALTER TABLE media ADD COLUMN file_size INTEGER DEFAULT 0");
        if (!colNames.includes('backup_url')) sqliteDb.run("ALTER TABLE media ADD COLUMN backup_url TEXT DEFAULT ''");
        if (!colNames.includes('streamtape_id')) sqliteDb.run("ALTER TABLE media ADD COLUMN streamtape_id TEXT DEFAULT ''");
        if (!colNames.includes('catbox_id')) sqliteDb.run("ALTER TABLE media ADD COLUMN catbox_id TEXT DEFAULT ''");
        if (!colNames.includes('streamtape_url')) sqliteDb.run("ALTER TABLE media ADD COLUMN streamtape_url TEXT DEFAULT ''");
        if (!colNames.includes('local_path')) sqliteDb.run("ALTER TABLE media ADD COLUMN local_path TEXT DEFAULT ''");
        if (!colNames.includes('streamtape_status')) sqliteDb.run("ALTER TABLE media ADD COLUMN streamtape_status TEXT DEFAULT ''");
        if (!colNames.includes('catbox_status')) sqliteDb.run("ALTER TABLE media ADD COLUMN catbox_status TEXT DEFAULT ''");
      }
    });

    // Safe column migrations for ai_settings
    sqliteDb.all('PRAGMA table_info(ai_settings)', (err, cols) => {
      if (cols) {
        const colNames = cols.map(c => c.name);
        if (!colNames.includes('imglink_api_key')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN imglink_api_key TEXT DEFAULT ''");
        if (!colNames.includes('catbox_userhash')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN catbox_userhash TEXT DEFAULT ''");
        if (!colNames.includes('streamtape_login')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN streamtape_login TEXT DEFAULT ''");
        if (!colNames.includes('streamtape_key')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN streamtape_key TEXT DEFAULT ''");
        if (!colNames.includes('storage_provider')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN storage_provider TEXT DEFAULT 'cloud'");
        if (!colNames.includes('supabase_connection_string')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN supabase_connection_string TEXT DEFAULT ''");
        if (!colNames.includes('database_provider')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN database_provider TEXT DEFAULT 'sqlite'");
        if (!colNames.includes('scheduler_pair_enabled')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN scheduler_pair_enabled INTEGER DEFAULT 0");
        if (!colNames.includes('scheduler_pair_password_hash')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN scheduler_pair_password_hash TEXT DEFAULT ''");
        if (!colNames.includes('scheduler_last_connected_at')) sqliteDb.run("ALTER TABLE ai_settings ADD COLUMN scheduler_last_connected_at DATETIME DEFAULT NULL");
        sqliteDb.run("UPDATE ai_settings SET face_api_endpoint = 'oxrynajtae/FaceComparision' WHERE face_api_endpoint LIKE '%localhost:5001%' OR face_api_endpoint = '' OR face_api_endpoint IS NULL");
        sqliteDb.run(
          `UPDATE ai_settings SET
            streamtape_login = CASE WHEN streamtape_login = '' OR streamtape_login IS NULL THEN ? ELSE streamtape_login END,
            streamtape_key = CASE WHEN streamtape_key = '' OR streamtape_key IS NULL THEN ? ELSE streamtape_key END,
            imglink_api_key = CASE WHEN imglink_api_key = '' OR imglink_api_key IS NULL THEN ? ELSE imglink_api_key END,
            catbox_userhash = CASE WHEN catbox_userhash = '' OR catbox_userhash IS NULL THEN ? ELSE catbox_userhash END
          WHERE id = 1`,
          [
            config.STREAMTAPE_LOGIN || process.env.STREAMTAPE_LOGIN || '',
            config.STREAMTAPE_KEY || process.env.STREAMTAPE_KEY || '',
            config.IMGLINK_API_KEY || '',
            config.CATBOX_USERHASH || ''
          ]
        );
      }
    });

    // Safe column migrations for ui_settings
    sqliteDb.all('PRAGMA table_info(ui_settings)', (err, cols) => {
      if (cols) {
        const colNames = cols.map(c => c.name);
        if (!colNames.includes('app_name')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN app_name TEXT DEFAULT 'MediaShare'");
        if (!colNames.includes('app_icon_url')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN app_icon_url TEXT DEFAULT ''");
        if (!colNames.includes('grid_layout')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN grid_layout TEXT DEFAULT '4x5'");
        if (!colNames.includes('grid_columns')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN grid_columns INTEGER DEFAULT 4");
        if (!colNames.includes('profiles_per_page')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN profiles_per_page INTEGER DEFAULT 20");
        if (!colNames.includes('enable_pagination')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN enable_pagination INTEGER DEFAULT 1");
        if (!colNames.includes('card_aspect_ratio')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN card_aspect_ratio TEXT DEFAULT 'portrait'");
        if (!colNames.includes('show_trending_banner')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN show_trending_banner INTEGER DEFAULT 1");
        if (!colNames.includes('accent_color')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN accent_color TEXT DEFAULT '#e1306c'");
        if (!colNames.includes('footer_text')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN footer_text TEXT DEFAULT '© 2026 MediaShare'");
        if (!colNames.includes('redirect_links')) sqliteDb.run("ALTER TABLE ui_settings ADD COLUMN redirect_links TEXT DEFAULT '[]'");
      }
    });

    // Safe migration for likes table
    sqliteDb.all('PRAGMA table_info(likes)', (err, cols) => {
      if (cols) {
        const userIdCol = cols.find(c => c.name === 'user_id');
        const sessionCol = cols.find(c => c.name === 'session_id');
        if ((userIdCol && userIdCol.notnull === 1) || !sessionCol) {
          sqliteDb.serialize(() => {
            sqliteDb.run('CREATE TABLE IF NOT EXISTS likes_migrated (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, session_id TEXT, media_id INTEGER NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE, FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE)');
            sqliteDb.run('INSERT OR IGNORE INTO likes_migrated (id, user_id, media_id, created_at) SELECT id, user_id, media_id, created_at FROM likes');
            sqliteDb.run('DROP TABLE IF EXISTS likes');
            sqliteDb.run('ALTER TABLE likes_migrated RENAME TO likes');
            sqliteDb.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_likes_user_media ON likes(user_id, media_id) WHERE user_id IS NOT NULL');
            sqliteDb.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_likes_session_media ON likes(session_id, media_id) WHERE session_id IS NOT NULL');
            sqliteDb.run('CREATE INDEX IF NOT EXISTS idx_likes_media ON likes(media_id)');
          });
        }
      }
    });

    // Safe migration for comments table
    sqliteDb.all('PRAGMA table_info(comments)', (err, cols) => {
      if (cols) {
        const userIdCol = cols.find(c => c.name === 'user_id');
        const guestNameCol = cols.find(c => c.name === 'guest_name');
        if ((userIdCol && userIdCol.notnull === 1) || !guestNameCol) {
          sqliteDb.serialize(() => {
            sqliteDb.run("CREATE TABLE IF NOT EXISTS comments_migrated (id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER NOT NULL, user_id INTEGER, guest_name TEXT DEFAULT 'Viewer', content TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL)");
            sqliteDb.run('INSERT OR IGNORE INTO comments_migrated (id, media_id, user_id, content, created_at) SELECT id, media_id, user_id, content, created_at FROM comments');
            sqliteDb.run('DROP TABLE IF EXISTS comments');
            sqliteDb.run('ALTER TABLE comments_migrated RENAME TO comments');
            sqliteDb.run('CREATE INDEX IF NOT EXISTS idx_comments_media ON comments(media_id)');
          });
        }
      }
    });

    // Safe column migrations for traffic_logs
    sqliteDb.all('PRAGMA table_info(traffic_logs)', (err, cols) => {
      if (cols) {
        const colNames = cols.map(c => c.name);
        if (!colNames.includes('referrer')) sqliteDb.run("ALTER TABLE traffic_logs ADD COLUMN referrer TEXT DEFAULT ''");
        if (!colNames.includes('referrer_domain')) sqliteDb.run("ALTER TABLE traffic_logs ADD COLUMN referrer_domain TEXT DEFAULT ''");
      }
    });

    // Ensure default admin user is seeded on SQLite
    const bcrypt = require('bcryptjs');
    const targetUser = config.ADMIN_DEFAULT_USER || 'admin';
    const explicitEnvPassword = process.env.ADMIN_DEFAULT_PASSWORD || process.env.ADMIN_PASSWORD;
    const targetPass = explicitEnvPassword || config.ADMIN_DEFAULT_PASSWORD || 'admin123';
    sqliteDb.get('SELECT id, username, password_hash FROM admins WHERE LOWER(username) = LOWER(?)', [targetUser], async (err, row) => {
      if (!row) {
        sqliteDb.get('SELECT id, username, password_hash FROM admins LIMIT 1', async (err2, anyAdmin) => {
          if (!anyAdmin) {
            const defaultHash = await bcrypt.hash(targetPass, 10);
            sqliteDb.run('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [targetUser, defaultHash], (err3) => {
              if (!err3) console.log(`[SQLite Migrations] Seeded default admin "${targetUser}" into SQLite`);
            });
          } else if (explicitEnvPassword) {
            const isMatch = await bcrypt.compare(explicitEnvPassword, anyAdmin.password_hash);
            if (!isMatch) {
              const newHash = await bcrypt.hash(explicitEnvPassword, 10);
              sqliteDb.run('UPDATE admins SET password_hash = ?, username = ? WHERE id = ?', [newHash, targetUser, anyAdmin.id]);
              console.log(`[SQLite Migrations] Synchronized admin "${targetUser}" credentials from environment variable in SQLite`);
            }
          }
        });
      } else if (explicitEnvPassword) {
        const isMatch = await bcrypt.compare(explicitEnvPassword, row.password_hash);
        if (!isMatch) {
          const newHash = await bcrypt.hash(explicitEnvPassword, 10);
          sqliteDb.run('UPDATE admins SET password_hash = ? WHERE id = ?', [newHash, row.id]);
          console.log(`[SQLite Migrations] Synchronized admin "${targetUser}" password from environment variable in SQLite`);
        }
      }
    });

    // Check environment variable or settings for Supabase auto-connection on boot
    const envConn = config.SUPABASE_DATABASE_URL || config.DATABASE_URL || process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL;
    if (envConn && envConn.trim().length > 0) {
      initSupabase(envConn)
        .then(() => bootInitResolve(activeEngine))
        .catch(err => {
          console.warn('[Supabase Boot Auto-connect Notice]:', err.message, '- Continuing with SQLite.');
          bootInitResolve(activeEngine);
        });
    } else {
      sqliteDb.get('SELECT supabase_connection_string, database_provider FROM ai_settings WHERE id = 1', (err, row) => {
        if (row && row.database_provider === 'supabase' && row.supabase_connection_string) {
          initSupabase(row.supabase_connection_string)
            .then(() => bootInitResolve(activeEngine))
            .catch(err => {
              console.warn('[Supabase Stored Config Auto-connect Notice]:', err.message, '- Continuing with SQLite.');
              bootInitResolve(activeEngine);
            });
        } else {
          bootInitResolve(activeEngine);
        }
      });
    }
  });

  console.log('Database migrations complete');
}

async function waitForBoot() {
  await bootInitPromise;
  return activeEngine;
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
  db: sqliteDb,
  dbRun,
  dbAll,
  dbGet,
  initSupabase,
  testSupabase,
  runSupabaseMigrations,
  getActiveEngine,
  waitForBoot,
  logSystemError
};
