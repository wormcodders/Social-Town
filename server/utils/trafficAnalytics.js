/**
 * Traffic Analytics & Geolocation Tracking Service
 * Tracks profile views, geographical origins, device types, and debounces view spamming.
 */
const geoip = require('geoip-lite');
const { dbRun, dbAll, dbGet } = require('../db');

// In-memory sliding window for view debounce: 15 minutes per (IP, subjectId)
const DEBOUNCE_MS = 15 * 60 * 1000;
const viewDebounceMap = new Map();

// Periodic cleanup of stale debounce entries every 30 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamp] of viewDebounceMap.entries()) {
    if (now - timestamp > DEBOUNCE_MS * 2) {
      viewDebounceMap.delete(key);
    }
  }
}, 30 * 60 * 1000).unref();

/**
 * Standard ISO-3166-1 alpha-2 country code to English name map
 */
const COUNTRY_NAMES = {
  US: 'United States',
  IN: 'India',
  GB: 'United Kingdom',
  CA: 'Canada',
  AU: 'Australia',
  DE: 'Germany',
  FR: 'France',
  BR: 'Brazil',
  JP: 'Japan',
  CN: 'China',
  RU: 'Russia',
  ES: 'Spain',
  IT: 'Italy',
  NL: 'Netherlands',
  MX: 'Mexico',
  ID: 'Indonesia',
  PK: 'Pakistan',
  NG: 'Nigeria',
  BD: 'Bangladesh',
  PH: 'Philippines',
  EG: 'Egypt',
  VN: 'Vietnam',
  TR: 'Turkey',
  IR: 'Iran',
  TH: 'Thailand',
  ZA: 'South Africa',
  KR: 'South Korea',
  CO: 'Colombia',
  AR: 'Argentina',
  PL: 'Poland',
  UA: 'Ukraine',
  SA: 'Saudi Arabia',
  AE: 'United Arab Emirates',
  SG: 'Singapore',
  MY: 'Malaysia',
  SE: 'Sweden',
  CH: 'Switzerland',
  BE: 'Belgium',
  AT: 'Austria',
  NO: 'Norway',
  DK: 'Denmark',
  FI: 'Finland',
  IE: 'Ireland',
  NZ: 'New Zealand',
  PT: 'Portugal',
  GR: 'Greece',
  IL: 'Israel',
  CL: 'Chile',
  PE: 'Peru',
  RO: 'Romania',
  CZ: 'Czech Republic',
  HU: 'Hungary',
  HK: 'Hong Kong',
  TW: 'Taiwan',
  LOC: 'Local / Development',
  XX: 'Unknown'
};

function getCountryName(code) {
  if (!code) return 'Unknown';
  const upper = code.toUpperCase();
  return COUNTRY_NAMES[upper] || upper;
}

/**
 * Extract clean IP address from Express request
 */
function resolveClientIp(req) {
  if (!req) return '127.0.0.1';
  let ip = '';
  const xForwardedFor = req.headers && req.headers['x-forwarded-for'];
  if (xForwardedFor) {
    ip = xForwardedFor.split(',')[0].trim();
  } else if (req.headers && req.headers['x-real-ip']) {
    ip = req.headers['x-real-ip'].trim();
  } else if (req.connection && req.connection.remoteAddress) {
    ip = req.connection.remoteAddress;
  } else if (req.socket && req.socket.remoteAddress) {
    ip = req.socket.remoteAddress;
  } else if (req.ip) {
    ip = req.ip;
  }

  // Strip IPv4-mapped IPv6 prefix (::ffff:)
  if (ip && ip.startsWith('::ffff:')) {
    ip = ip.substring(7);
  }
  if (!ip || ip === '::1' || ip === 'localhost') {
    ip = '127.0.0.1';
  }
  return ip;
}

/**
 * Check if IP is in private/loopback range
 */
function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('fc00:') || ip.startsWith('fe80:')) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(ip)) return true;
  return false;
}

/**
 * Resolve IP geolocation (Country, City)
 */
function getGeoData(ip, req = null) {
  const cfCountry = req?.headers?.['cf-ipcountry'];
  
  if (isPrivateIp(ip)) {
    if (cfCountry && cfCountry !== 'XX') {
      return {
        country_code: cfCountry.toUpperCase(),
        country_name: getCountryName(cfCountry),
        city: 'Cloudflare Proxy'
      };
    }
    return {
      country_code: 'LOC',
      country_name: 'Local / Development',
      city: 'Localhost'
    };
  }

  try {
    const geo = geoip.lookup(ip);
    if (geo && geo.country) {
      const code = (cfCountry && cfCountry !== 'XX') ? cfCountry.toUpperCase() : geo.country.toUpperCase();
      return {
        country_code: code,
        country_name: getCountryName(code),
        city: geo.city || ''
      };
    }
  } catch (err) {
    console.warn('[geoip-lite lookup error]:', err.message);
  }

  if (cfCountry && cfCountry !== 'XX') {
    const code = cfCountry.toUpperCase();
    return {
      country_code: code,
      country_name: getCountryName(code),
      city: ''
    };
  }

  return {
    country_code: 'XX',
    country_name: 'Unknown',
    city: ''
  };
}

/**
 * Parse client device type from user agent string
 */
function getDeviceType(userAgent = '') {
  if (!userAgent) return 'desktop';
  const ua = userAgent.toLowerCase();
  if (ua.includes('ipad') || ua.includes('tablet')) return 'tablet';
  if (/mobile|android|iphone|ipod|blackberry|opera mini|iemobile/i.test(ua)) return 'mobile';
  return 'desktop';
}

/**
 * Parse referral domain from referrer URL or query param
 * Normalizes domains (e.g. google.com, instagram.com, Direct / None)
 */
function parseReferrerDomain(referrerUrl = '', currentHost = '') {
  if (!referrerUrl || typeof referrerUrl !== 'string') {
    return 'Direct / None';
  }
  const cleanRef = referrerUrl.trim();
  if (!cleanRef) return 'Direct / None';

  try {
    const parsed = new URL(cleanRef);
    let host = parsed.hostname.toLowerCase();

    // Check if referrer is internal / self
    if (currentHost) {
      const cleanCurrentHost = currentHost.toLowerCase().split(':')[0];
      if (host === cleanCurrentHost || host.endsWith('.' + cleanCurrentHost)) {
        return 'Direct / Internal';
      }
    }

    // Strip common subdomains
    if (host.startsWith('www.')) host = host.substring(4);
    if (host.startsWith('m.')) host = host.substring(2);
    if (host.startsWith('l.')) host = host.substring(2);

    // Major platform beautifications
    if (host === 't.co' || host.includes('twitter.com') || host.includes('x.com')) return 'twitter.com / X';
    if (host.includes('google.')) return 'google.com';
    if (host.includes('facebook.com') || host.includes('fb.com')) return 'facebook.com';
    if (host.includes('instagram.com')) return 'instagram.com';
    if (host.includes('youtube.com') || host.includes('youtu.be')) return 'youtube.com';
    if (host.includes('reddit.com')) return 'reddit.com';
    if (host.includes('pinterest.')) return 'pinterest.com';
    if (host.includes('tiktok.com')) return 'tiktok.com';
    if (host.includes('linkedin.com')) return 'linkedin.com';
    if (host.includes('bing.com')) return 'bing.com';
    if (host.includes('yahoo.com')) return 'yahoo.com';
    if (host.includes('duckduckgo.com')) return 'duckduckgo.com';

    return host;
  } catch (err) {
    if (cleanRef.includes('://')) {
      const match = cleanRef.match(/:\/\/([^\/:]+)/);
      if (match && match[1]) {
        let h = match[1].toLowerCase();
        if (h.startsWith('www.')) h = h.substring(4);
        return h;
      }
    }
    return cleanRef.slice(0, 50);
  }
}

/**
 * Record a profile view with 15-minute sliding window debounce per (IP, subjectId).
 *
 * @param {Object} params
 * @param {number|string} params.subjectId - ID of profile viewed
 * @param {Object} params.req - Express request object
 * @param {number} [params.userId] - Optional logged-in user ID
 * @param {string} [params.sessionId] - Optional session ID
 * @returns {Promise<{ recorded: boolean, debounced: boolean, country: string, ip: string, referrer: string, referrer_domain: string }>}
 */
async function recordProfileView({ subjectId, req, userId = null, sessionId = '' }) {
  if (!subjectId) return { recorded: false, debounced: false, error: 'No subjectId provided' };

  const ip = resolveClientIp(req);
  const debounceKey = `${ip}_${subjectId}`;
  const now = Date.now();
  const lastViewTime = viewDebounceMap.get(debounceKey);

  // Check 15-minute debounce
  if (lastViewTime && now - lastViewTime < DEBOUNCE_MS) {
    return {
      recorded: false,
      debounced: true,
      country: '',
      ip
    };
  }

  // Record this view
  viewDebounceMap.set(debounceKey, now);

  const geo = getGeoData(ip, req);
  const userAgent = (req?.headers?.['user-agent'] || '').slice(0, 300);
  const deviceType = getDeviceType(userAgent);
  const rawReferrer = (req?.headers?.['referer'] || req?.headers?.['referrer'] || req?.query?.ref || '').slice(0, 300);
  const currentHost = req?.headers?.['host'] || '';
  const referrerDomain = parseReferrerDomain(rawReferrer, currentHost);

  try {
    // 1. Increment subject view count in database
    await dbRun('UPDATE subjects SET view_count = COALESCE(view_count, 0) + 1 WHERE id = ?', [subjectId]);

    // 2. Insert into traffic_logs
    await dbRun(
      `INSERT INTO traffic_logs 
        (subject_id, ip_address, country_code, country_name, city, user_agent, device_type, referrer, referrer_domain, session_id, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        subjectId,
        ip,
        geo.country_code,
        geo.country_name,
        geo.city,
        userAgent,
        deviceType,
        rawReferrer,
        referrerDomain,
        sessionId || '',
        userId || null
      ]
    );

    return {
      recorded: true,
      debounced: false,
      country: geo.country_name,
      country_code: geo.country_code,
      ip,
      referrer: rawReferrer,
      referrer_domain: referrerDomain
    };
  } catch (err) {
    console.error('[recordProfileView error]:', err.message);
    return { recorded: false, debounced: false, error: err.message };
  }
}

/**
 * Build period date filter SQL
 */
function getPeriodClause(period = '7d', tablePrefix = 't') {
  const col = tablePrefix ? `${tablePrefix}.created_at` : 'created_at';
  switch (period) {
    case 'today':
      return { sql: `${col} >= datetime('now', 'start of day')`, params: [] };
    case '7d':
      return { sql: `${col} >= datetime('now', '-7 days')`, params: [] };
    case '30d':
      return { sql: `${col} >= datetime('now', '-30 days')`, params: [] };
    case 'all':
    default:
      return { sql: '1=1', params: [] };
  }
}

/**
 * Get summary metrics for traffic analytics
 */
async function getTrafficSummary({ period = '7d', subjectId = null, country = null, ip = null } = {}) {
  const conditions = [];
  const params = [];

  const periodFilter = getPeriodClause(period, '');
  conditions.push(periodFilter.sql);

  if (subjectId) {
    conditions.push('subject_id = ?');
    params.push(subjectId);
  }
  if (country) {
    conditions.push('country_code = ?');
    params.push(country.toUpperCase());
  }
  if (ip) {
    conditions.push('ip_address LIKE ?');
    params.push(`%${ip.trim()}%`);
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  // Metric counts
  const countRow = await dbGet(
    `SELECT 
      COUNT(*) as total_views,
      COUNT(DISTINCT ip_address) as unique_visitors,
      COUNT(DISTINCT CASE WHEN country_code != 'XX' AND country_code != '' THEN country_code END) as total_countries
     FROM traffic_logs ${whereSql}`,
    params
  );

  // Top country
  const topCountryRow = await dbGet(
    `SELECT country_code, country_name, COUNT(*) as count 
     FROM traffic_logs 
     ${whereSql ? whereSql + ' AND' : 'WHERE'} country_code != 'XX' AND country_code != ''
     GROUP BY country_code, country_name 
     ORDER BY count DESC LIMIT 1`,
    params
  );

  // Top referral source
  let topReferrer = null;
  try {
    const topReferrerRow = await dbGet(
      `SELECT 
        CASE 
          WHEN referrer_domain != '' AND referrer_domain IS NOT NULL THEN referrer_domain 
          WHEN referrer != '' AND referrer IS NOT NULL THEN referrer
          ELSE 'Direct / None' 
        END as domain,
        COUNT(*) as count 
       FROM traffic_logs 
       ${whereSql ? whereSql + ' AND' : 'WHERE'} (referrer_domain != 'Direct / Internal' OR referrer_domain IS NULL)
       GROUP BY domain 
       ORDER BY count DESC LIMIT 1`,
      params
    );
    if (topReferrerRow && topReferrerRow.domain) {
      topReferrer = { domain: topReferrerRow.domain, count: parseInt(topReferrerRow.count, 10) || 0 };
    }
  } catch (_) {}

  // Total active profiles count
  const subjectCountRow = await dbGet('SELECT COUNT(*) as count FROM subjects WHERE is_active = 1');

  return {
    total_views: countRow?.total_views || 0,
    unique_visitors: countRow?.unique_visitors || 0,
    total_countries: countRow?.total_countries || 0,
    top_country: topCountryRow ? { code: topCountryRow.country_code, name: topCountryRow.country_name, count: topCountryRow.count } : null,
    top_referrer: topReferrer,
    total_profiles: subjectCountRow?.count || 0
  };
}

/**
 * Get country traffic distribution
 */
async function getCountryDistribution({ period = '7d', subjectId = null } = {}) {
  const conditions = [];
  const params = [];

  const periodFilter = getPeriodClause(period, '');
  conditions.push(periodFilter.sql);

  if (subjectId) {
    conditions.push('subject_id = ?');
    params.push(subjectId);
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await dbAll(
    `SELECT 
      country_code,
      country_name,
      COUNT(*) as count
     FROM traffic_logs 
     ${whereSql}
     GROUP BY country_code, country_name
     ORDER BY count DESC`,
    params
  );

  const total = rows.reduce((sum, r) => sum + (parseInt(r.count, 10) || 0), 0);

  return rows.map(r => {
    const count = parseInt(r.count, 10) || 0;
    const percent = total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
    return {
      country_code: r.country_code || 'XX',
      country_name: r.country_name || getCountryName(r.country_code),
      count,
      percent
    };
  });
}

/**
 * Get referral website traffic distribution
 */
async function getReferrerDistribution({ period = '7d', subjectId = null } = {}) {
  const conditions = [];
  const params = [];

  const periodFilter = getPeriodClause(period, '');
  conditions.push(periodFilter.sql);

  if (subjectId) {
    conditions.push('subject_id = ?');
    params.push(subjectId);
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await dbAll(
    `SELECT 
      CASE 
        WHEN referrer_domain != '' AND referrer_domain IS NOT NULL THEN referrer_domain 
        WHEN referrer != '' AND referrer IS NOT NULL THEN referrer
        ELSE 'Direct / None' 
      END as domain,
      COUNT(*) as count
     FROM traffic_logs 
     ${whereSql}
     GROUP BY domain
     ORDER BY count DESC`,
    params
  );

  const total = rows.reduce((sum, r) => sum + (parseInt(r.count, 10) || 0), 0);

  return rows.map(r => {
    const count = parseInt(r.count, 10) || 0;
    const percent = total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
    return {
      domain: r.domain || 'Direct / None',
      count,
      percent
    };
  });
}

/**
 * Get profile views with country traffic bifurcation
 */
async function getProfileBifurcation({ period = '7d', country = null } = {}) {
  const periodFilter = getPeriodClause(period, 't');
  let whereClauses = [periodFilter.sql];
  let params = [];

  if (country) {
    whereClauses.push('t.country_code = ?');
    params.push(country.toUpperCase());
  }

  const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

  // 1. Fetch total views per profile in period
  const profileViews = await dbAll(
    `SELECT 
      s.id,
      s.name,
      s.slug,
      s.avatar_url,
      s.user_id,
      COUNT(t.id) as period_views,
      s.view_count as all_time_views
     FROM subjects s
     LEFT JOIN traffic_logs t ON s.id = t.subject_id AND ${periodFilter.sql}
     GROUP BY s.id, s.name, s.slug, s.avatar_url, s.user_id, s.view_count
     ORDER BY period_views DESC, s.name ASC`
  );

  // 2. Fetch country breakdown per profile
  const countryBreakdowns = await dbAll(
    `SELECT 
      t.subject_id,
      t.country_code,
      t.country_name,
      COUNT(*) as country_count
     FROM traffic_logs t
     ${whereSql}
     GROUP BY t.subject_id, t.country_code, t.country_name
     ORDER BY country_count DESC`,
    params
  );

  // Group countries by subject_id
  const subjectCountryMap = new Map();
  for (const row of countryBreakdowns) {
    const list = subjectCountryMap.get(row.subject_id) || [];
    list.push({
      country_code: row.country_code || 'XX',
      country_name: row.country_name || getCountryName(row.country_code),
      count: parseInt(row.country_count, 10) || 0
    });
    subjectCountryMap.set(row.subject_id, list);
  }

  // Combine and calculate percentages
  return profileViews.map(p => {
    const periodViews = parseInt(p.period_views, 10) || 0;
    const countries = (subjectCountryMap.get(p.id) || []).map(c => ({
      ...c,
      percent: periodViews > 0 ? Math.round((c.count / periodViews) * 1000) / 10 : 0
    }));

    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      avatar_url: p.avatar_url,
      user_id: p.user_id,
      views: periodViews,
      all_time_views: p.all_time_views || 0,
      countries
    };
  });
}

/**
 * Get paginated visitor traffic logs
 */
async function getTrafficLogs({
  page = 1,
  limit = 25,
  subjectId = null,
  country = null,
  ip = null,
  referrer = null,
  search = null,
  period = 'all'
} = {}) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 25));
  const offset = (pageNum - 1) * limitNum;

  const conditions = [];
  const params = [];

  if (period && period !== 'all') {
    const pFilter = getPeriodClause(period, 't');
    conditions.push(pFilter.sql);
  }

  if (subjectId) {
    conditions.push('t.subject_id = ?');
    params.push(subjectId);
  }

  if (country) {
    conditions.push('t.country_code = ?');
    params.push(country.toUpperCase());
  }

  if (ip) {
    conditions.push('t.ip_address LIKE ?');
    params.push(`%${ip.trim()}%`);
  }

  if (referrer) {
    conditions.push('(t.referrer_domain = ? OR t.referrer LIKE ?)');
    params.push(referrer, `%${referrer}%`);
  }

  if (search) {
    conditions.push('(s.name LIKE ? OR t.ip_address LIKE ? OR t.country_name LIKE ? OR t.city LIKE ? OR t.referrer_domain LIKE ? OR t.referrer LIKE ?)');
    const term = `%${search.trim()}%`;
    params.push(term, term, term, term, term, term);
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRow = await dbGet(
    `SELECT COUNT(*) as total 
     FROM traffic_logs t
     LEFT JOIN subjects s ON t.subject_id = s.id
     ${whereSql}`,
    params
  );
  const total = countRow?.total || 0;

  const logs = await dbAll(
    `SELECT 
      t.id,
      t.subject_id,
      s.name as subject_name,
      s.slug as subject_slug,
      s.avatar_url as subject_avatar,
      t.ip_address,
      t.country_code,
      t.country_name,
      t.city,
      t.device_type,
      t.referrer,
      t.referrer_domain,
      t.user_agent,
      t.created_at
     FROM traffic_logs t
     LEFT JOIN subjects s ON t.subject_id = s.id
     ${whereSql}
     ORDER BY t.created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset]
  );

  return {
    logs,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages: Math.ceil(total / limitNum) || 1
    }
  };
}

module.exports = {
  recordProfileView,
  getTrafficSummary,
  getCountryDistribution,
  getReferrerDistribution,
  parseReferrerDomain,
  getProfileBifurcation,
  getTrafficLogs,
  resolveClientIp,
  getGeoData,
  getDeviceType,
  getCountryName,
  COUNTRY_NAMES,
  DEBOUNCE_MS
};
