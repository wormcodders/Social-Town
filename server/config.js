const path = require('path');

// Load environment variables relative to project root
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

module.exports = {
  // Server
  PORT: parseInt(process.env.PORT || '3010', 10),
  NODE_ENV: process.env.NODE_ENV || 'development',
  BASE_URL: process.env.BASE_URL || `http://localhost:${process.env.PORT || '3010'}`,

  // JWT
  JWT_SECRET: process.env.JWT_SECRET || 'dev-jwt-secret-change-in-production',
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
  ADMIN_JWT_SECRET: process.env.ADMIN_JWT_SECRET || 'dev-admin-jwt-secret',
  ADMIN_JWT_EXPIRES_IN: process.env.ADMIN_JWT_EXPIRES_IN || '7d',

  // Database (Supabase IPv4 Pooler default to support platforms without IPv6 like Render)
  DB_PATH: process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.resolve(__dirname, '../data/app.db'),
  DATABASE_URL: process.env.DATABASE_URL || process.env.SUPABASE_DATABASE_URL || 'postgresql://postgres.vamibxeskqpgwastdzal:Mediashare%40123@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres',
  SUPABASE_DATABASE_URL: process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://postgres.vamibxeskqpgwastdzal:Mediashare%40123@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres',
  DATABASE_PROVIDER: process.env.DATABASE_PROVIDER || 'supabase',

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