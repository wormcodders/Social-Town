if (!process.env.VIPS_CONCURRENCY) {
  process.env.VIPS_CONCURRENCY = '1';
}
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');
const config = require('./config');

// Create Express app
const app = express();

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdnjs.cloudflare.com"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      scriptSrcAttr: ["'unsafe-inline'"],
      frameSrc: [
        "'self'",
        "https://streamta.pe",
        "https://*.streamta.pe",
        "https://strcloud.link",
        "https://*.strcloud.link",
        "https://streamtape.com",
        "https://*.streamtape.com",
        "https://streamtape.to",
        "https://*.streamtape.to",
        "https://streamtape.net",
        "https://*.streamtape.net"
      ],
      imgSrc: [
        "'self'",
        "data:",
        "blob:",
        "https://imglink.cc",
        "https://*.imglink.cc",
        "https://i.imglink.cc",
        "https://catbox.moe",
        "https://*.catbox.moe",
        "https://files.catbox.moe",
        "https://streamta.pe",
        "https://*.streamta.pe",
        "https://strcloud.link",
        "https://*.strcloud.link",
        "https://streamtape.com",
        "https://*.streamtape.com",
        "https://*.supabase.co",
        "https://images.unsplash.com"
      ],
      mediaSrc: [
        "'self'",
        "blob:",
        "https://catbox.moe",
        "https://*.catbox.moe",
        "https://files.catbox.moe",
        "https://imglink.cc",
        "https://*.imglink.cc",
        "https://streamta.pe",
        "https://*.streamta.pe",
        "https://strcloud.link",
        "https://*.strcloud.link",
        "https://streamtape.com",
        "https://*.streamtape.com"
      ],
      connectSrc: [
        "'self'",
        "https://imglink.cc",
        "https://*.imglink.cc",
        "https://catbox.moe",
        "https://*.catbox.moe",
        "https://files.catbox.moe",
        "https://streamta.pe",
        "https://*.streamta.pe",
        "https://strcloud.link",
        "https://*.strcloud.link",
        "https://streamtape.com",
        "https://*.streamtape.com",
        "https://*.supabase.co",
        "https://api-inference.huggingface.co",
        "https://*.hf.space"
      ],
      fontSrc: ["'self'", "https://fonts.googleapis.com", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: [],
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));

// Parse JSON and cookies
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Ensure upload directories exist
const uploadDirs = [
  config.UPLOAD_DIR,
  path.join(config.UPLOAD_DIR, 'originals'),
  path.join(config.UPLOAD_DIR, 'thumbs'),
  path.join(config.UPLOAD_DIR, 'avatars'),
];

for (const dir of uploadDirs) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    console.log(`📁 Created directory: ${dir}`);
  }
}

// Prevent reset token leakage via Referer header or browser cache
app.use(['/reset-password', '/reset-password.html'], (req, res, next) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// Serve static files
app.use(express.static(path.join(config.ROOT_DIR, 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  }
}));
app.use('/uploads', express.static(config.UPLOADS_DIR));

// Favicon fallback
app.get('/favicon.ico', (req, res) => res.redirect('/favicon.svg'));

// Initialize database (runs migrations)
require('./db');

// Import routes
const publicRoutes = require('./routes/public');

// Mount routes
app.use('/api/public', publicRoutes);

// Admin routes stub (Phase 6)
app.use('/api/admin', require('./routes/admin'));

// User auth routes stub (Phase 5)
app.use('/api/user', require('./routes/user'));

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// UI settings shortcut
app.get('/api/ui-settings', (req, res, next) => {
  req.url = '/ui-settings';
  publicRoutes(req, res, next);
});

// Dynamic sitemap.xml endpoint
app.get('/sitemap.xml', async (req, res) => {
  try {
    const { dbAll } = require('./db');
    
    // Get all active subjects
    const subjects = await dbAll(`
      SELECT slug, updated_at 
      FROM subjects 
      WHERE is_active = 1 
      ORDER BY updated_at DESC
    `);
    
    const mailer = require('./utils/mailer');
    const baseUrl = await mailer.resolveEffectiveBaseUrl().catch(() => config.BASE_URL || `http://localhost:${config.PORT}`);
    const now = new Date().toISOString();
    
    // Generate XML
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${baseUrl}/</loc>
    <lastmod>${now}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${baseUrl}/profile</loc>
    <lastmod>${now}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  ${subjects.map(s => `  <url>
    <loc>${baseUrl}/s/${s.slug}</loc>
    <lastmod>${s.updated_at || now}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>`).join('\n')}
</urlset>`;
    
    res.set('Content-Type', 'application/xml');
    res.send(xml);
  } catch (err) {
    console.error('Sitemap generation error:', err);
    res.status(500).send('Error generating sitemap');
  }
});

// Serve index.html for root and /explore
app.get(['/', '/explore'], (req, res) => {
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'index.html'));
});

// Serve subject.html for /s/:slug and /profile/:slug
app.get(['/s/:slug', '/profile/:slug'], (req, res) => {
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'subject.html'));
});

// Serve admin subject-form.html
app.get('/admin/subject-form', (req, res) => {
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'admin', 'subject-form.html'));
});

// Serve profile.html
app.get('/profile', (req, res) => {
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'profile.html'));
});

// Serve dashboard.html
app.get(['/dashboard', '/dashboard.html'], (req, res) => {
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'dashboard.html'));
});

// Serve standalone user authentication page
app.get('/login', (req, res) => {
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'login.html'));
});

// Serve forgot-password page
app.get(['/forgot-password', '/forgot-password.html'], (req, res) => {
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'forgot-password.html'));
});

// Serve reset-password page
app.get(['/reset-password', '/reset-password.html'], (req, res) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(config.ROOT_DIR, 'public', 'reset-password.html'));
});

// 404 handler
app.use((req, res, next) => {
  res.status(404).json({ error: 'Not found' });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

// Process error logging
process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('UNHANDLED REJECTION:', reason);
});

// Start server
const PORT = config.PORT;
app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════════════════════╗
║  🎬 Media Share Platform                                 ║
║  Server running at http://localhost:${PORT}                 ║
║  Environment: ${config.NODE_ENV.padEnd(20)}                ║
╚══════════════════════════════════════════════════════════╝
  `);

  if (process.env.NODE_ENV !== 'test' && process.env.DISABLE_AI_SWEEPER !== '1') {
    const aiWorker = require('./utils/aiBackgroundWorker');
    aiWorker.startBackgroundSweeper();
  }
});

module.exports = app;