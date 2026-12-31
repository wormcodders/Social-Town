const path = require('path');

// Load environment variables relative to project root
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

function normalizeDatabaseProvider(raw, hasDbUrl = false) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'local' || val === 'sqlite') return 'local';
  if (val === 'cloud' || val === 'supabase' || val === 'aiven' || val === 'postgres' || val === 'postgresql') return 'cloud';
  return hasDbUrl ? 'cloud' : 'local';
}

function isLocalDatabaseProvider(raw) {
  const val = String(raw || '').trim().toLowerCase();
  return val === 'local' || val === 'sqlite';
}

function isCloudDatabaseProvider(raw) {
  const val = String(raw || '').trim().toLowerCase();
  return val === 'cloud' || val === 'supabase' || val === 'aiven' || val === 'postgres' || val === 'postgresql';
}

const rawEnvDatabaseUrl = (process.env.DATABASE_URL || '').trim();

module.exports = {
  // Server
  PORT: parseInt(process.env.PORT || '3010', 10),
  NODE_ENV: process.env.NODE_ENV || 'development',
  EXPLICIT_BASE_URL: (process.env.BASE_URL || '').trim().replace(/\/+$/, ''),
  RENDER_EXTERNAL_URL: (process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, ''),
  BASE_URL: (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || '3010'}`).trim().replace(/\/+$/, ''),

  // JWT
  JWT_SECRET: process.env.JWT_SECRET || 'dev-jwt-secret-change-in-production',
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
  ADMIN_JWT_SECRET: process.env.ADMIN_JWT_SECRET || 'dev-admin-jwt-secret',
  ADMIN_JWT_EXPIRES_IN: process.env.ADMIN_JWT_EXPIRES_IN || '7d',

  // Database (Cloud PostgreSQL [Supabase / Aiven] via DATABASE_URL, or local SQLite)
  DB_PATH: process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.resolve(__dirname, '../data/app.db'),
  DATABASE_URL: rawEnvDatabaseUrl,
  DATABASE_PROVIDER: normalizeDatabaseProvider(process.env.DATABASE_PROVIDER, Boolean(rawEnvDatabaseUrl)),
  normalizeDatabaseProvider,
  isLocalDatabaseProvider,
  isCloudDatabaseProvider,

  // Cloud Storage (Streamtape, ImgLink & Catbox)
  STORAGE_PROVIDER: process.env.STORAGE_PROVIDER || 'cloud',
  IMGLINK_API_KEY: process.env.IMGLINK_API_KEY || '',
  IMGLINK_API_KEYS: process.env.IMGLINK_API_KEYS || '',
  CATBOX_USERHASH: process.env.CATBOX_USERHASH || '',
  STREAMTAPE_LOGIN: process.env.STREAMTAPE_LOGIN || '',
  STREAMTAPE_KEY: process.env.STREAMTAPE_KEY || '',

  // AI & Models
  HF_API_TOKEN: process.env.HF_API_TOKEN || '',
  LLM_ENDPOINT: process.env.LLM_ENDPOINT || 'http://localhost:11434/v1',
  LLM_API_KEY: process.env.LLM_API_KEY || '',
  LLM_MODEL: process.env.LLM_MODEL || 'llama3.2-vision',
  FACE_API_ENDPOINT: process.env.FACE_API_ENDPOINT || 'oxrynajtae/FaceComparision',
  FACE_API_KEY: process.env.FACE_API_KEY || '',

  // Email Service (provider-agnostic; Mailjet Send API v3.1 adapter)
  EMAIL_PROVIDER: (process.env.EMAIL_PROVIDER || 'mailjet').trim().toLowerCase(),
  MAILJET_API_KEY: (process.env.MAILJET_API_KEY || '').trim(),
  MAILJET_SECRET_KEY: (process.env.MAILJET_SECRET_KEY || '').trim(),
  MAILJET_SENDER_EMAIL: (process.env.MAILJET_SENDER_EMAIL || '').trim(),
  MAILJET_SENDER_NAME: (process.env.MAILJET_SENDER_NAME || '').trim(),
  MAILJET_API_BASE_URL: (process.env.MAILJET_API_BASE_URL || 'https://api.mailjet.com').trim().replace(/\/+$/, ''),
  MAILJET_SANDBOX_MODE: String(process.env.MAILJET_SANDBOX_MODE || 'false').trim().toLowerCase() === 'true',
  PASSWORD_RESET_TOKEN_TTL_MIN: Math.max(5, parseInt(process.env.PASSWORD_RESET_TOKEN_TTL_MIN || '30', 10) || 30),

  // Admin Defaults
  ADMIN_DEFAULT_USER: process.env.ADMIN_DEFAULT_USER || process.env.ADMIN_USER || 'admin',
  ADMIN_DEFAULT_PASSWORD: process.env.ADMIN_DEFAULT_PASSWORD || process.env.ADMIN_PASSWORD || 'admin123',

  // Uploads
  MAX_FILE_SIZE: parseInt(process.env.MAX_FILE_SIZE || '52428800', 10), // 50MB
  UPLOAD_DIR: process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.resolve(__dirname, '../uploads'),
  UPLOADS_DIR: process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.resolve(__dirname, '../uploads'),

  // CSRF
  CSRF_SECRET: process.env.CSRF_SECRET || 'dev-csrf-secret',

  // Paths
  ROOT_DIR: path.resolve(__dirname, '..'),
  DATA_DIR: path.resolve(__dirname, '../data'),
  UPLOADS_DIR: path.resolve(__dirname, '../uploads'),
};