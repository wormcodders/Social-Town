/* =============================================
   ADMIN PANEL — JavaScript Controller
   Media Share Platform
   ============================================= */

'use strict';

// ─── State ─────────────────────────────────────────────
const state = {
  user: null,
  view: 'overview',
  currentPage: 'overview',
  subjects: [],
  users: [],
  media: [],
  pagination: {
    subjects: { page: 1, total: 0, limit: 20 },
    users: { page: 1, total: 0, limit: 20 },
    media: { page: 1, total: 0, limit: 24 }
  },
  deleteTarget: null,
  selection: {
    subjects: new Set(),
    users: new Set(),
    media: new Set()
  },
  sort: {
    subjects: { field: 'created_at', order: 'desc', multi: [] },
    users: { field: 'created_at', order: 'desc', multi: [] },
    media: { field: 'created_at', order: 'desc', multi: [] }
  },
  mediaView: 'grid',
  mediaFilters: {
    subject: '',
    type: '',
    dateFrom: '',
    dateTo: '',
    search: ''
  }
};

// ─── DOM References ─────────────────────────────────────
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// ─── API Helpers ────────────────────────────────────────
function isTokenExpired(token) {
  if (!token || typeof token !== 'string') return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.exp && Date.now() >= payload.exp * 1000) {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

async function api(endpoint, options = {}) {
  const token = state.user?.token || localStorage.getItem('admin_token');
  const res = await fetch(endpoint, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...options.headers
    }
  });
  
  if (!res.ok) {
    if (res.status === 401 && !endpoint.includes('/login')) {
      logout();
      if (typeof showToast === 'function') {
        showToast('Your session has expired. Please log in again.', 'warning');
      }
    }
    const err = await res.json().catch(() => ({ message: 'Request failed' }));
    throw new Error(err.message || `HTTP ${res.status}`);
  }
  
  return res.json();
}

// ─── Auth ───────────────────────────────────────────────
async function login(username, password) {
  const data = await api('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });
  
  state.user = { token: data.token, user: data.admin };
  localStorage.setItem('admin_token', data.token);
  localStorage.setItem('admin_user', JSON.stringify(data.admin));
  
  return data;
}

function logout() {
  state.user = null;
  localStorage.removeItem('admin_token');
  localStorage.removeItem('admin_user');

  if ($('#login-screen')) {
    showLogin();
  } else {
    window.location.href = '/admin/';
  }
}

function restoreSession() {
  const token = localStorage.getItem('admin_token');
  const user = localStorage.getItem('admin_user');
  
  if (token && user && user !== 'undefined') {
    if (isTokenExpired(token)) {
      logout();
      return false;
    }
    try {
      state.user = { token, user: JSON.parse(user) };
      return true;
    } catch (e) {
      console.error('Failed to parse admin session', e);
      logout();
    }
  }
  return false;
}

// ─── UI Helpers ─────────────────────────────────────────
function showLogin() {
  const loginScreen = $('#login-screen');
  const dashboard = $('#dashboard');
  if (loginScreen) loginScreen.style.display = 'flex';
  if (dashboard) dashboard.style.display = 'none';
}

function showDashboard() {
  const loginScreen = $('#login-screen');
  const dashboard = $('#dashboard');
  if (loginScreen) loginScreen.style.display = 'none';
  if (dashboard) dashboard.style.display = 'flex';
  
  if (state.user?.user && $('#admin-name')) {
    $('#admin-name').textContent = state.user.user.username;
  }
}

function toggleAdminSidebar(open) {
  const sidebar = $('#admin-sidebar') || $('.sidebar');
  const backdrop = $('#sidebar-backdrop');
  if (sidebar) {
    if (typeof open === 'boolean') {
      sidebar.classList.toggle('open', open);
    } else {
      sidebar.classList.toggle('open');
    }
  }
  if (backdrop && sidebar) {
    backdrop.classList.toggle('active', sidebar.classList.contains('open'));
  }
}
window.toggleAdminSidebar = toggleAdminSidebar;

function showView(viewName) {
  state.view = viewName;
  state.currentPage = viewName;
  if (window.location.hash !== '#' + viewName) {
    history.replaceState(null, '', '#' + viewName);
  }
  
  // Reset all scroll offsets on window, document, body, and main container
  window.scrollTo(0, 0);
  document.documentElement.scrollLeft = 0;
  document.documentElement.scrollTop = 0;
  document.body.scrollLeft = 0;
  document.body.scrollTop = 0;
  
  const mainContent = document.querySelector('.main-content');
  if (mainContent) {
    mainContent.scrollTop = 0;
    mainContent.scrollLeft = 0;
  }
  
  // Close mobile sidebar on navigation
  toggleAdminSidebar(false);
  
  // Clear bulk selection on navigation
  if (typeof clearSelection === 'function') clearSelection();

  $$('.view').forEach(v => v.classList.remove('active'));
  $('#view-' + viewName)?.classList.add('active');
  
  $$('.nav-item').forEach(n => n.classList.remove('active'));
  $(`.nav-item[data-view="${viewName}"]`)?.classList.add('active');
  
  loadViewData(viewName);
}

function openModal(modalId) {
  $('#' + modalId)?.classList.add('active');
}

function closeModal(modalId) {
  if (modalId === 'media-detail-modal') {
    closeMediaDetailModal();
    return;
  }
  $('#' + modalId)?.classList.remove('active');
}

function closeMediaDetailModal() {
  const modals = document.querySelectorAll('#media-detail-modal, .media-detail-modal');
  modals.forEach(m => {
    m.classList.remove('active');
    m.remove();
  });
}
window.closeMediaDetailModal = closeMediaDetailModal;

// ─── Data Loading ───────────────────────────────────────
async function loadViewData(viewName) {
  switch (viewName) {
    case 'overview':
      await loadStats();
      await loadEngagementSummary();
      break;
    case 'subjects':
      await loadSubjects();
      break;
    case 'users':
      await loadUsers();
      break;
    case 'media-library':
      if (typeof loadMedia === 'function') {
        const savedView = localStorage.getItem('admin_media_view');
        if (savedView) state.mediaView = savedView;
        if (typeof updateMediaView === 'function') updateMediaView();
        await loadMedia();
        if (typeof loadSubjectFilterOptions === 'function') loadSubjectFilterOptions();
      }
      break;
    case 'alerts':
      if (typeof loadFacialAlerts === 'function') await loadFacialAlerts();
      break;
    case 'traffic':
      if (typeof loadTrafficAnalytics === 'function') await loadTrafficAnalytics();
      break;
    case 'ai-config':
      if (typeof loadAISettings === 'function') await loadAISettings();
      if (typeof loadAIAlerts === 'function') await loadAIAlerts();
      break;
    case 'ui-settings':
      if (typeof loadUISettings === 'function') await loadUISettings();
      break;
    case 'errors':
      await loadErrorLogs();
      break;
  }
}

async function loadStats() {
  try {
    const data = await api('/api/admin/stats');
    const stats = data.stats || data;
    
    animateNumber($('#stat-users'), stats.users || 0);
    animateNumber($('#stat-subjects'), stats.subjects || 0);
    animateNumber($('#stat-media'), stats.media || 0);
    animateNumber($('#stat-likes'), stats.likes || 0);
    animateNumber($('#stat-comments'), stats.comments || 0);
    animateNumber($('#stat-shares'), stats.shares || 0);
    
    updateErrorBadge(stats.unresolved_errors || 0);
  } catch (err) {
    console.error('Failed to load stats:', err);
  }
}

// ─── Engagement Summary & Viewer Favorites Controller ──
function formatTimeAgo(dateInput) {
  if (!dateInput) return 'just now';
  const date = new Date(dateInput);
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 60) return `${Math.max(1, diffSec)}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

/**
 * Generates a colorful initial avatar SVG data URI for users or anonymous viewers
 */
function getInitialsAvatar(name, size = 64) {
  const cleanName = (name || 'Viewer').trim();
  const parts = cleanName.split(/\s+/).filter(Boolean);
  let initials = '';
  if (parts.length >= 2) {
    initials = (parts[0][0] + parts[1][0]).toUpperCase();
  } else if (cleanName.length > 0) {
    initials = cleanName.slice(0, 1).toUpperCase();
  } else {
    initials = 'V';
  }

  let hash = 0;
  for (let i = 0; i < cleanName.length; i++) {
    hash = cleanName.charCodeAt(i) + ((hash << 5) - hash);
  }

  const colors = [
    ['#6366f1', '#4f46e5'],
    ['#ec4899', '#db2777'],
    ['#3b82f6', '#2563eb'],
    ['#10b981', '#059669'],
    ['#f59e0b', '#d97706'],
    ['#8b5cf6', '#7c3aed'],
    ['#06b6d4', '#0891b2'],
    ['#f43f5e', '#e11d48'],
    ['#14b8a6', '#0d9488'],
    ['#a855f7', '#9333ea'],
  ];

  const pair = colors[Math.abs(hash) % colors.length];
  const gradId = 'g_' + (Math.abs(hash) % colors.length);
  const fontSize = initials.length > 1 ? Math.round(size * 0.42) : Math.round(size * 0.48);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <defs>
      <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${pair[0]}"/>
        <stop offset="100%" stop-color="${pair[1]}"/>
      </linearGradient>
    </defs>
    <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="url(#${gradId})"/>
    <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="700">${initials}</text>
  </svg>`;

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
window.getInitialsAvatar = getInitialsAvatar;

function isCustomAvatar(url) {
  if (!url || typeof url !== 'string') return false;
  const s = url.trim().toLowerCase();
  if (!s || s === 'null' || s === 'undefined') return false;
  if (s.includes('default.svg') || s.includes('placeholder-avatar') || s.includes('default-avatar')) return false;
  return true;
}
window.isCustomAvatar = isCustomAvatar;

async function loadEngagementSummary() {
  try {
    const data = await api('/api/admin/engagement-summary');
    if (!data) return;

    // Render Insight Callout
    const insightEl = $('#engagement-insight-text');
    if (insightEl) {
      insightEl.textContent = data.summary_insight || 'No engagement recorded yet.';
    }

    // Helper to render a favorite card's profile content
    function renderFavContent(profile, statLabel, count, statClass = 'badge-liked') {
      if (!profile || !profile.name) {
        return `
          <div class="fav-empty-state">
            <span class="fav-empty-icon">📊</span>
            <span>No data yet</span>
          </div>
        `;
      }
      const fallback = getInitialsAvatar(profile.name || 'Profile');
      const avatarSrc = isCustomAvatar(profile.avatar_url) ? profile.avatar_url : fallback;
      const countryStr = profile.country ? `<span class="fav-country">${escapeHtml(profile.country)}</span>` : '';
      return `
        <div class="fav-profile-box">
          <img src="${escapeHtml(avatarSrc)}" alt="${escapeHtml(profile.name)}" class="fav-avatar" onerror="this.onerror=null;this.src=getInitialsAvatar('${escapeHtml(profile.name || 'Profile').replace(/'/g, "\\'")}')" />
          <div class="fav-info">
            <div class="fav-name-row">
              <a href="/s/${encodeURIComponent(profile.slug || profile.id)}" target="_blank" class="fav-profile-link" title="Open public profile">
                ${escapeHtml(profile.name)}
              </a>
              ${countryStr}
            </div>
            <div class="fav-score-row">
              <span class="fav-count-pill ${statClass}">${count} ${statLabel}</span>
            </div>
          </div>
        </div>
      `;
    }

    // 1. Most Liked
    const likedEl = $('#fav-liked-content');
    if (likedEl) {
      const p = data.favorites?.most_liked;
      const count = p ? (p.count || 0) : 0;
      likedEl.innerHTML = renderFavContent(p, 'Likes', count, 'badge-liked');
    }

    // 2. Most Commented
    const commEl = $('#fav-commented-content');
    if (commEl) {
      const p = data.favorites?.most_commented;
      const count = p ? (p.count || 0) : 0;
      commEl.innerHTML = renderFavContent(p, 'Comments', count, 'badge-commented');
    }

    // 3. Most Shared
    const sharedEl = $('#fav-shared-content');
    if (sharedEl) {
      const p = data.favorites?.most_shared;
      const count = p ? (p.count || 0) : 0;
      sharedEl.innerHTML = renderFavContent(p, 'Shares', count, 'badge-shared');
    }

    // 4. Top Overall Favorite
    const overallEl = $('#fav-overall-content');
    if (overallEl) {
      const p = data.favorites?.top_overall;
      if (!p || Number(p.total_score || 0) === 0) {
        overallEl.innerHTML = `
          <div class="fav-empty-state">
            <span class="fav-empty-icon">⭐</span>
            <span>No interactions recorded yet</span>
          </div>
        `;
      } else {
        const fallback = getInitialsAvatar(p.name || 'Profile');
        const avatarSrc = isCustomAvatar(p.avatar_url) ? p.avatar_url : fallback;
        const countryStr = p.country ? `<span class="fav-country">${escapeHtml(p.country)}</span>` : '';
        overallEl.innerHTML = `
          <div class="fav-profile-box">
            <img src="${escapeHtml(avatarSrc)}" alt="${escapeHtml(p.name)}" class="fav-avatar" onerror="this.onerror=null;this.src=getInitialsAvatar('${escapeHtml(p.name || 'Profile').replace(/'/g, "\\'")}')" />
            <div class="fav-info">
              <div class="fav-name-row">
                <a href="/s/${encodeURIComponent(p.slug || p.id)}" target="_blank" class="fav-profile-link" title="Open public profile">
                  ${escapeHtml(p.name)}
                </a>
                ${countryStr}
              </div>
              <div class="fav-breakdown-row">
                <span class="fav-score-total">⭐ ${p.total_score} Total</span>
                <span class="fav-mini-stat">❤️ ${p.likes}</span>
                <span class="fav-mini-stat">💬 ${p.comments}</span>
                <span class="fav-mini-stat">🔄 ${p.shares}</span>
              </div>
            </div>
          </div>
        `;
      }
    }

    // 5. Render Leaderboard List (Top 5)
    const lbContainer = $('#engagement-leaderboard-list');
    if (lbContainer) {
      const topList = (data.rankings?.top_overall || []).slice(0, 5);
      if (topList.length === 0 || Number(topList[0]?.total_score || 0) === 0) {
        lbContainer.innerHTML = '<div class="fav-empty-state"><span>No leaderboard data yet</span></div>';
      } else {
        const maxScore = Math.max(1, ...topList.map(t => Number(t.total_score || 0)));
        const medals = ['🥇', '🥈', '🥉', '4', '5'];
        lbContainer.innerHTML = topList.map((item, idx) => {
          const score = Number(item.total_score || 0);
          const percent = Math.min(100, Math.round((score / maxScore) * 100));
          const fallback = getInitialsAvatar(item.name || 'Profile');
          const avatar = isCustomAvatar(item.avatar_url) ? item.avatar_url : fallback;
          return `
            <div class="leaderboard-item">
              <div class="lb-rank rank-${idx + 1}">${medals[idx]}</div>
              <img src="${escapeHtml(avatar)}" alt="${escapeHtml(item.name)}" class="lb-avatar" onerror="this.onerror=null;this.src=getInitialsAvatar('${escapeHtml(item.name || 'Profile').replace(/'/g, "\\'")}')" />
              <div class="lb-details">
                <div class="lb-top-line">
                  <span class="lb-name">${escapeHtml(item.name)}</span>
                  <span class="lb-score"><strong>${score}</strong> interactions</span>
                </div>
                <div class="lb-bar-bg">
                  <div class="lb-bar-fill" style="width: ${percent}%;"></div>
                </div>
                <div class="lb-sub-counts">
                  <span>${item.likes} likes</span> &bull; 
                  <span>${item.comments} comments</span> &bull; 
                  <span>${item.shares} shares</span>
                </div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // 6. Render Recent Engagement Stream
    const feedContainer = $('#recent-engagement-feed');
    if (feedContainer) {
      const stream = data.recent_engagements || [];
      if (stream.length === 0) {
        feedContainer.innerHTML = '<div class="fav-empty-state"><span>No recent activity recorded</span></div>';
      } else {
        feedContainer.innerHTML = stream.map(act => {
          const isLike = act.activity_type === 'like';
          const icon = isLike 
            ? '<span class="act-badge like-icon">❤️</span>'
            : '<span class="act-badge comment-icon">💬</span>';
          const rawUserName = (act.user_name || (isLike ? 'Viewer' : 'Guest')).trim();
          const fallback = getInitialsAvatar(rawUserName);
          const userAvatar = isCustomAvatar(act.user_avatar) ? act.user_avatar : fallback;
          const userName = escapeHtml(rawUserName);
          const subjName = escapeHtml(act.subject_name || 'Profile');
          const timeAgo = formatTimeAgo(act.created_at);
          const mediaThumb = act.media_thumb 
            ? `<img src="${escapeHtml(act.media_thumb)}" class="act-thumb" alt="media" />` 
            : '';
          const commentQuote = !isLike && act.comment_text 
            ? `<div class="act-quote">"${escapeHtml(act.comment_text)}"</div>` 
            : '';

          return `
            <div class="activity-feed-item">
              <div class="act-avatar-wrapper">
                <img src="${escapeHtml(userAvatar)}" alt="${userName}" class="act-avatar" onerror="this.onerror=null;this.src=getInitialsAvatar('${escapeHtml(rawUserName).replace(/'/g, "\\'")}')" />
                ${icon}
              </div>
              <div class="act-content">
                <div class="act-headline">
                  <strong>${userName}</strong>
                  <span>${isLike ? 'liked media on' : 'commented on'}</span>
                  <a href="/s/${encodeURIComponent(act.subject_slug || act.subject_id)}" target="_blank" class="act-subject-link">${subjName}</a>
                </div>
                ${commentQuote}
                <div class="act-meta">
                  <span class="act-time">${timeAgo}</span>
                </div>
              </div>
              ${mediaThumb}
            </div>
          `;
        }).join('');
      }
    }

  } catch (err) {
    console.error('Failed to load engagement summary:', err);
  }
}
window.loadEngagementSummary = loadEngagementSummary;

// ─── System Error Logs Controller ───────────────────────
if (!state.errors) {
  state.errors = {
    page: 1,
    limit: 15,
    type: 'all',
    status: 'unresolved',
    search: ''
  };
}

async function loadErrorLogs(page = 1) {
  const container = $('#error-logs-container');
  if (!container) return;
  container.innerHTML = `
    <div class="loading-state">
      <svg class="spinner" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10" stroke-opacity="0.25"/>
        <path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"/>
      </svg>
      <span>Loading error logs...</span>
    </div>
  `;

  state.errors.page = page;
  const typeFilter = $('#error-filter-type')?.value || 'all';
  const statusFilter = $('#error-filter-status')?.value || 'all';
  const search = $('#error-search')?.value?.trim() || '';

  try {
    const query = new URLSearchParams({
      page: String(page),
      limit: String(state.errors.limit),
      type: typeFilter,
      status: statusFilter,
      search: search
    });

    const data = await api(`/api/admin/errors?${query.toString()}`);
    const errors = data.errors || [];
    const pagination = data.pagination || { total: 0, page: 1, limit: 15, pages: 1 };

    // Update stats counters
    animateNumber($('#stat-unresolved-errors'), data.unresolved_count || 0);
    animateNumber($('#stat-upload-errors'), data.type_counts?.upload || 0);
    animateNumber($('#stat-llm-errors'), data.type_counts?.llm || 0);
    animateNumber($('#stat-storage-errors'), (data.type_counts?.cloud_storage || 0) + (data.type_counts?.server || 0));

    // Update nav badge & overview counter
    updateErrorBadge(data.unresolved_count || 0);

    if (errors.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon" style="color: #10b981;">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
              <polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
          </div>
          <h3>No Errors Found</h3>
          <p>Everything is running smoothly! No error events match the selected criteria.</p>
        </div>
      `;
      const pag = $('#error-pagination');
      if (pag) pag.style.display = 'none';
      return;
    }

    container.innerHTML = errors.map(err => {
      const typeClass = `error-type-${err.type || 'server'}`;
      const statusClass = err.status === 'resolved' ? 'status-resolved' : 'status-unresolved';
      const timeAgo = formatTimeAgo(err.created_at);
      const isResolved = err.status === 'resolved';

      let detailsHtml = '';
      if (err.details && err.details.trim()) {
        detailsHtml = `
          <div class="error-details-wrapper">
            <button type="button" class="btn-toggle-details" onclick="toggleErrorDetails(${err.id})">
              <span>View Technical Details</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="6 9 12 15 18 9"/>
              </svg>
            </button>
            <div id="error-details-${err.id}" class="error-details-content" style="display: none;">
              <pre><code>${escapeHtml(err.details)}</code></pre>
            </div>
          </div>
        `;
      }

      return `
        <div class="error-log-card ${isResolved ? 'card-resolved' : ''}" id="error-card-${err.id}">
          <div class="error-card-header">
            <div class="error-tags">
              <span class="error-tag ${typeClass}">[${escapeHtml((err.type || 'server').toUpperCase())}]</span>
              <span class="error-status-badge ${statusClass}">${escapeHtml(err.status || 'unresolved')}</span>
              ${err.path ? `<span class="error-path" title="${escapeHtml(err.path)}">${escapeHtml(err.path)}</span>` : ''}
            </div>
            <div class="error-actions">
              ${!isResolved ? `
                <button type="button" class="btn btn-sm btn-ghost btn-resolve" onclick="resolveError(${err.id})" title="Mark as Resolved">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="20 6 9 17 4 12"/>
                  </svg>
                  <span>Resolve</span>
                </button>
              ` : ''}
              <button type="button" class="btn btn-sm btn-ghost btn-clear-single" onclick="clearError(${err.id})" title="Delete this error record">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="3 6 5 6 21 6"/>
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                </svg>
                <span>Clear</span>
              </button>
            </div>
          </div>
          <div class="error-card-body">
            <div class="error-message-text">${escapeHtml(err.message)}</div>
            ${detailsHtml}
          </div>
          <div class="error-card-footer">
            <span class="error-timestamp">Logged: ${timeAgo} (${new Date(err.created_at).toLocaleString()})</span>
            <span class="error-id">ID: #${err.id}</span>
          </div>
        </div>
      `;
    }).join('');

    renderErrorPagination(pagination);

  } catch (err) {
    console.error('Failed to load error logs:', err);
    container.innerHTML = `
      <div class="error-state">
        <p>Failed to load error logs: ${escapeHtml(err.message)}</p>
        <button class="btn btn-secondary btn-sm" onclick="loadErrorLogs()">Retry</button>
      </div>
    `;
  }
}
window.loadErrorLogs = loadErrorLogs;

function toggleErrorDetails(id) {
  const el = $(`#error-details-${id}`);
  if (el) {
    const isHidden = el.style.display === 'none';
    el.style.display = isHidden ? 'block' : 'none';
  }
}
window.toggleErrorDetails = toggleErrorDetails;

async function resolveError(id) {
  try {
    await api(`/api/admin/errors/${id}/resolve`, { method: 'POST' });
    showToast('Error marked as resolved');
    await loadErrorLogs(state.errors.page);
    loadStats();
  } catch (err) {
    showToast(err.message || 'Failed to resolve error', 'error');
  }
}
window.resolveError = resolveError;

async function clearError(id) {
  try {
    await api(`/api/admin/errors/${id}`, { method: 'DELETE' });
    showToast('Error log deleted');
    await loadErrorLogs(state.errors.page);
    loadStats();
  } catch (err) {
    showToast(err.message || 'Failed to clear error', 'error');
  }
}
window.clearError = clearError;

async function confirmClearAllErrors() {
  const typeFilter = $('#error-filter-type')?.value || 'all';
  const label = typeFilter !== 'all' ? `${typeFilter} errors` : 'all system errors';
  if (!confirm(`Are you sure you want to clear ${label}? This will permanently delete these error records.`)) {
    return;
  }

  try {
    const res = await api('/api/admin/errors/clear-all', {
      method: 'POST',
      body: JSON.stringify({ type: typeFilter })
    });
    showToast(`Successfully cleared ${res.changes || 0} error records`);
    await loadErrorLogs(1);
    loadStats();
  } catch (err) {
    showToast(err.message || 'Failed to clear errors', 'error');
  }
}
window.confirmClearAllErrors = confirmClearAllErrors;

function updateErrorBadge(count) {
  const num = Number(count) || 0;
  const badge = $('#errors-nav-badge');
  if (badge) {
    badge.textContent = num > 99 ? '99+' : String(num);
    badge.style.display = num > 0 ? 'inline-flex' : 'none';
  }
  const ovStat = $('#stat-errors');
  if (ovStat) {
    animateNumber(ovStat, num);
  }
}
window.updateErrorBadge = updateErrorBadge;

function renderErrorPagination(p) {
  const container = $('#error-pagination');
  if (!container) return;
  if (p.pages <= 1) {
    container.style.display = 'none';
    return;
  }
  container.style.display = 'flex';
  let html = `
    <button class="pagination-btn" ${p.page <= 1 ? 'disabled' : ''} onclick="loadErrorLogs(${p.page - 1})">
      &laquo; Prev
    </button>
    <span class="pagination-info">Page ${p.page} of ${p.pages} (${p.total} total)</span>
    <button class="pagination-btn" ${p.page >= p.pages ? 'disabled' : ''} onclick="loadErrorLogs(${p.page + 1})">
      Next &raquo;
    </button>
  `;
  container.innerHTML = html;
}

async function loadSubjects(page = 1) {
  const container = $('#subjects-list');
  container.innerHTML = renderLoadingState(5);
  state.pagination.subjects.page = page;
  
  try {
    const params = new URLSearchParams({ page, limit: state.pagination.subjects.limit });
    
    // Add all active filters to the API request
    const filters = activeFilters.subjects;
    if (filters.search) params.set('search', filters.search);
    if (filters.status) params.set('status', filters.status);
    if (filters.featured) params.set('featured', filters.featured);
    if (filters.dateRange) params.set('dateRange', filters.dateRange);
    if (filters.hasAvatar) params.set('hasAvatar', filters.hasAvatar);
    
    // Add sorting parameters
    const sort = state.sort.subjects;
    if (sort.field) {
      params.set('sort', sort.field);
      params.set('order', sort.order);
    }
    
    const data = await api(`/api/admin/subjects?${params}`);
    state.subjects = Array.isArray(data.subjects) ? data.subjects : (Array.isArray(data) ? data : []);
    state.pagination.subjects.total = data.pagination?.total || state.subjects.length;
    
    if (state.subjects.length === 0) {
      container.innerHTML = renderEmptyState('subjects');
    } else {
      container.innerHTML = state.subjects.map(renderSubjectItem).join('');
    }
    
    renderPagination('subjects');
  } catch (err) {
    container.innerHTML = `<div class="empty-state"><p>Failed to load subjects</p></div>`;
    console.error('Failed to load subjects:', err);
  }
}

async function loadUsers(page = 1) {
  const container = $('#users-list');
  container.innerHTML = renderUserLoadingState(5);
  state.pagination.users.page = page;
  
  try {
    const params = new URLSearchParams({ page, limit: state.pagination.users.limit });
    
    // Add all active filters to the API request
    const filters = activeFilters.users;
    if (filters.search) params.set('search', filters.search);
    if (filters.role) params.set('role', filters.role);
    if (filters.dateRange) params.set('dateRange', filters.dateRange);
    if (filters.hasAvatar) params.set('hasAvatar', filters.hasAvatar);
    
    // Add sorting parameters
    const sort = state.sort.users;
    if (sort.field) {
      params.set('sort', sort.field);
      params.set('order', sort.order);
    }
    
    const data = await api(`/api/admin/users?${params}`);
    state.users = Array.isArray(data.users) ? data.users : (Array.isArray(data) ? data : []);
    state.pagination.users.total = data.total || state.users.length;
    
    if (state.users.length === 0) {
      container.innerHTML = renderEmptyState('users');
    } else {
      container.innerHTML = state.users.map(renderUserItem).join('');
    }
    
    renderPagination('users');
    updateSortHeaders('users');
  } catch (err) {
    container.innerHTML = `<div class="empty-state"><p>Failed to load users</p></div>`;
    console.error('Failed to load users:', err);
  }
}

// ─── Render Helpers ─────────────────────────────────────
function renderSubjectItem(subject) {
  const isSelected = state.selection.subjects.has(String(subject.id)) || state.selection.subjects.has(subject.id);
  const isActive = subject.is_active !== false && subject.is_active !== 0;
  const isFeatured = Boolean(subject.is_featured);
  const mediaCount = subject.media_count != null ? subject.media_count : 0;
  const createdAtFormatted = formatDate(subject.created_at);

  const subjFallback = getInitialsAvatar(subject.name || 'Profile');
  const avatar = isCustomAvatar(subject.avatar_url) 
    ? `<img class="data-avatar" src="${subject.avatar_url}" alt="${escapeHtml(subject.name)}" crossorigin="anonymous" onerror="this.onerror=null;this.src='${subjFallback}'">`
    : `<img class="data-avatar" src="${subjFallback}" alt="${escapeHtml(subject.name)}">`;

  return `
    <div class="data-item subject-item ${isSelected ? 'selected' : ''}" data-id="${subject.id}" onclick="window.location.href='/admin/subject-form.html?id=${subject.id}'" style="cursor: pointer;">
      <div class="subject-col subject-col-checkbox" onclick="event.stopPropagation()">
        <label class="data-checkbox-wrapper">
          <input type="checkbox" class="data-checkbox" data-id="${subject.id}" data-type="subject" ${isSelected ? 'checked' : ''}>
        </label>
      </div>

      <div class="subject-col subject-col-name" title="${escapeHtml(subject.name)}">
        ${avatar}
        <div class="subject-name-info">
          <div class="subject-title-line">
            <span class="subject-name-text">${escapeHtml(subject.name)}</span>
            ${subject.country ? `<span class="subject-tag-country">${escapeHtml(subject.country)}${subject.age ? `, ${subject.age}` : ''}</span>` : ''}
          </div>
          <div class="subject-bio-text" title="${escapeHtml(subject.bio || '')}">${escapeHtml(subject.bio || 'No description')}</div>
        </div>
      </div>

      <div class="subject-col subject-col-status">
        <span class="badge ${isActive ? 'badge-active' : 'badge-inactive'}">
          ${isActive ? 'Active' : 'Inactive'}
        </span>
      </div>

      <div class="subject-col subject-col-featured">
        ${isFeatured 
          ? '<span class="badge badge-featured">★ Featured</span>' 
          : '<span class="subject-dash text-muted">—</span>'}
      </div>

      <div class="subject-col subject-col-media">
        <span class="subject-media-pill" title="${mediaCount} media items">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="opacity: 0.7;">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
            <circle cx="8.5" cy="8.5" r="1.5"/>
            <polyline points="21 15 16 10 5 21"/>
          </svg>
          <span>${mediaCount}</span>
        </span>
      </div>

      <div class="subject-col subject-col-created" title="${subject.created_at || ''}">
        <span class="subject-date-text">${createdAtFormatted}</span>
      </div>

      <div class="subject-col subject-col-actions data-actions" onclick="event.stopPropagation()">
        ${(() => {
          const hasAvatar = Boolean(subject.avatar_url);
          const isPending = hasAvatar && (
            subject.uniqueness_score === null ||
            subject.uniqueness_score === undefined ||
            subject.duplicate_match_percent === null ||
            subject.duplicate_match_percent === undefined ||
            subject.avatar_face_status === 'pending'
          );
          if (isPending) {
            return `<span class="badge-uniqueness badge-uniq-pending" title="Avatar face check queued or awaiting automatic retry">
                      ⏳ Checking...
                    </span>`;
          }
          if (subject.avatar_face_status === 'no_face') {
            return `<span class="badge-uniqueness badge-uniq-pending" title="No detectable face found in avatar (defaulted to 100%)">
                      👤 No Face
                    </span>`;
          }
          if (subject.uniqueness_score !== null && subject.uniqueness_score !== undefined) {
            const isFallback = subject.avatar_face_status === 'fallback_checked' ||
              (hasAvatar && subject.has_embedding === 0 && subject.avatar_face_status !== 'no_face' && subject.avatar_face_status !== 'no_avatar');
            const badgeCls = subject.uniqueness_score >= 70 ? 'badge-uniq-high' : subject.uniqueness_score >= 40 ? 'badge-uniq-med' : 'badge-uniq-low';
            const matchText = Math.round((100 - subject.uniqueness_score) * 10) / 10;
            const titleText = isFallback
              ? `Pairwise fallback check (${subject.uniqueness_score}% unique, ${matchText}% match); missing 512-d face embedding will retry automatically`
              : `Uniqueness Score: ${subject.uniqueness_score}% (${matchText}% match with Profile #${subject.duplicate_match_subject_id || 'another'})`;
            const labelText = isFallback
              ? `✨ ~${subject.uniqueness_score}% (No Emb)`
              : `✨ ${subject.uniqueness_score}% Unique`;
            return `<span class="badge-uniqueness ${badgeCls}" title="${titleText}">
                      ${labelText}
                    </span>`;
          }
          return '';
        })()}
        ${subject.duplicate_match_percent && subject.duplicate_match_percent >= 70
          ? `<span class="badge-duplicate-warning" title="Avatar has ${subject.duplicate_match_percent}% match with Profile #${subject.duplicate_match_subject_id || ''}">
               ⚠️ ${subject.duplicate_match_percent}%
             </span>`
          : ''}
        <button class="btn btn-ghost btn-icon btn-edit" title="Edit" data-id="${subject.id}">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </button>
        <button class="btn btn-ghost btn-icon btn-delete" title="Delete" data-id="${subject.id}">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3,6 5,6 21,6"/>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
            <line x1="10" y1="11" x2="10" y2="17"/>
            <line x1="14" y1="11" x2="14" y2="17"/>
          </svg>
        </button>
      </div>
    </div>
  `;
}

function renderUserItem(user) {
  const isSelected = state.selection.users.has(String(user.id)) || state.selection.users.has(user.id);
  const isActive = user.is_active !== false && user.is_active !== 0;
  const isBanned = user.status === 'banned';

  let statusBadgeClass = 'active';
  let statusBadgeText = 'Active';
  if (isBanned) {
    statusBadgeClass = 'banned';
    statusBadgeText = 'Banned';
  } else if (!isActive) {
    statusBadgeClass = 'inactive';
    statusBadgeText = 'Inactive';
  }

  const userFallback = getInitialsAvatar(user.username || 'User');
  const avatar = isCustomAvatar(user.avatar_url) 
    ? `<img class="data-avatar" src="${user.avatar_url}" alt="${escapeHtml(user.username)}" onerror="this.onerror=null;this.src='${userFallback}'">`
    : `<img class="data-avatar" src="${userFallback}" alt="${escapeHtml(user.username)}">`;

  return `
    <div class="data-item user-item ${isSelected ? 'selected' : ''}" data-id="${user.id}" onclick="openUserDetail(${user.id})" style="cursor: pointer;">
      <div class="user-col user-col-checkbox">
        <label class="data-checkbox-wrapper" onclick="event.stopPropagation()">
          <input type="checkbox" class="data-checkbox" data-id="${user.id}" data-type="user" ${isSelected ? 'checked' : ''}>
        </label>
      </div>
      <div class="user-col user-col-name" title="${escapeHtml(user.username)}">
        ${avatar}
        <span class="user-name-text">${escapeHtml(user.username)}</span>
      </div>
      <div class="user-col user-col-email" title="${escapeHtml(user.email || 'No email')}">
        ${user.email ? escapeHtml(user.email) : '<span style="color: var(--text-muted); opacity: 0.6;">No email</span>'}
      </div>
      <div class="user-col user-col-role">
        <span class="badge ${user.is_admin ? 'admin' : 'user'}">
          ${user.is_admin ? 'Admin' : 'User'}
        </span>
      </div>
      <div class="user-col user-col-status">
        <span class="badge ${statusBadgeClass}">
          ${statusBadgeText}
        </span>
      </div>
      <div class="user-col user-col-joined" title="${formatDate(user.created_at)}">
        ${formatDate(user.created_at)}
      </div>
      <div class="user-col user-col-actions" onclick="event.stopPropagation()">
        <button type="button" class="btn btn-ghost btn-icon btn-sm" title="View details" onclick="openUserDetail(${user.id})">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
            <circle cx="12" cy="12" r="3"/>
          </svg>
        </button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm text-danger" title="Delete user" onclick="confirmDeleteUser(${user.id}, event)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
        </button>
      </div>
    </div>
  `;
}

function renderUserLoadingState(count) {
  return Array(count).fill(0).map(() => `
    <div class="data-item user-item loading">
      <div class="user-col user-col-checkbox">
        <div class="skeleton-line" style="width: 18px; height: 18px; border-radius: 4px;"></div>
      </div>
      <div class="user-col user-col-name">
        <div class="skeleton-line" style="width: 32px; height: 32px; border-radius: 50%;"></div>
        <div class="skeleton-line" style="width: 90px; height: 14px;"></div>
      </div>
      <div class="user-col user-col-email">
        <div class="skeleton-line" style="width: 140px; height: 14px;"></div>
      </div>
      <div class="user-col user-col-role">
        <div class="skeleton-line" style="width: 50px; height: 22px; border-radius: 12px;"></div>
      </div>
      <div class="user-col user-col-status">
        <div class="skeleton-line" style="width: 55px; height: 22px; border-radius: 12px;"></div>
      </div>
      <div class="user-col user-col-joined">
        <div class="skeleton-line" style="width: 80px; height: 14px;"></div>
      </div>
      <div class="user-col user-col-actions">
        <div class="skeleton-line" style="width: 60px; height: 28px; border-radius: 6px;"></div>
      </div>
    </div>
  `).join('');
}

function confirmDeleteUser(userId, e) {
  if (e) e.stopPropagation();
  if (confirm('Are you sure you want to delete this user? This action cannot be undone.')) {
    deleteUser(userId);
  }
}
window.confirmDeleteUser = confirmDeleteUser;

function renderLoadingState(count, type = 'subjects') {
  if (type === 'users') {
    return Array(count).fill(0).map(() => `
      <div class="data-item user-item loading">
        <div class="user-col user-col-checkbox">
          <div class="skeleton-line" style="width: 18px; height: 18px; border-radius: 4px;"></div>
        </div>
        <div class="user-col user-col-name" style="gap: 12px;">
          <div class="skeleton-line" style="width: 32px; height: 32px; border-radius: 50%; flex-shrink: 0;"></div>
          <div class="skeleton-line" style="width: 120px; height: 14px;"></div>
        </div>
        <div class="user-col user-col-email">
          <div class="skeleton-line" style="width: 140px; height: 14px;"></div>
        </div>
        <div class="user-col user-col-role">
          <div class="skeleton-line" style="width: 50px; height: 20px; border-radius: 10px;"></div>
        </div>
        <div class="user-col user-col-status">
          <div class="skeleton-line" style="width: 55px; height: 20px; border-radius: 10px;"></div>
        </div>
        <div class="user-col user-col-joined">
          <div class="skeleton-line" style="width: 80px; height: 14px;"></div>
        </div>
        <div class="user-col user-col-actions">
          <div class="skeleton-line" style="width: 28px; height: 28px; border-radius: 6px;"></div>
        </div>
      </div>
    `).join('');
  }

  return Array(count).fill(0).map(() => `
    <div class="data-item subject-item loading">
      <div class="subject-col subject-col-checkbox">
        <div class="skeleton-line" style="width: 18px; height: 18px; border-radius: 4px;"></div>
      </div>
      <div class="subject-col subject-col-name" style="gap: 12px;">
        <div class="skeleton-line" style="width: 44px; height: 44px; border-radius: 8px; flex-shrink: 0;"></div>
        <div style="flex: 1; display: flex; flex-direction: column; gap: 6px;">
          <div class="skeleton-line" style="width: 140px; height: 14px;"></div>
          <div class="skeleton-line" style="width: 80%; height: 12px;"></div>
        </div>
      </div>
      <div class="subject-col subject-col-status">
        <div class="skeleton-line" style="width: 60px; height: 22px; border-radius: 12px;"></div>
      </div>
      <div class="subject-col subject-col-featured">
        <div class="skeleton-line" style="width: 30px; height: 14px;"></div>
      </div>
      <div class="subject-col subject-col-media">
        <div class="skeleton-line" style="width: 45px; height: 22px; border-radius: 12px;"></div>
      </div>
      <div class="subject-col subject-col-created">
        <div class="skeleton-line" style="width: 75px; height: 14px;"></div>
      </div>
      <div class="subject-col subject-col-actions" style="gap: 6px; justify-content: flex-end;">
        <div class="skeleton-line" style="width: 28px; height: 28px; border-radius: 6px;"></div>
        <div class="skeleton-line" style="width: 28px; height: 28px; border-radius: 6px;"></div>
      </div>
    </div>
  `).join('');
}

function renderEmptyState(type) {
  const titles = { subjects: 'No subjects yet', users: 'No users yet' };
  const messages = { subjects: 'Create your first subject to get started', users: 'Users will appear here once they register' };
  
  return `
    <div class="empty-state">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        ${type === 'subjects' 
          ? '<path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>'
          : '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'
        }
      </svg>
      <h3>${titles[type]}</h3>
      <p>${messages[type]}</p>
    </div>
  `;
}

function renderPagination(type) {
  const container = $(`#${type}-pagination`);
  const { page, total, limit } = state.pagination[type];
  const totalPages = Math.ceil(total / limit);
  
  if (totalPages <= 1) {
    container.innerHTML = '';
    return;
  }
  
  let html = `
    <button class="pagination-btn" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="15,18 9,12 15,6"/>
      </svg>
    </button>
  `;
  
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || (i >= page - 1 && i <= page + 1)) {
      html += `<button class="pagination-btn ${i === page ? 'active' : ''}" data-page="${i}">${i}</button>`;
    } else if (i === page - 2 || i === page + 2) {
      html += `<span class="pagination-ellipsis">...</span>`;
    }
  }
  
  html += `
    <button class="pagination-btn" data-page="${page + 1}" ${page === totalPages ? 'disabled' : ''}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9,18 15,12 9,6"/>
      </svg>
    </button>
  `;
  
  container.innerHTML = html;
}

// ─── Subject Form ────────────────────────────────────────
function openSubjectModal(subject = null) {
  const form = $('#subject-form');
  const title = $('#subject-modal-title');
  const submitBtn = $('#subject-submit-btn');
  const activeCheckbox = $('#active-checkbox-wrapper');
  
  form.reset();
  $('#subject-id').value = '';
  
  if (subject) {
    title.textContent = 'Edit Subject';
    submitBtn.textContent = 'Save Changes';
    activeCheckbox.style.display = 'flex';
    
    $('#subject-id').value = subject.id;
    $('#subject-name').value = subject.name || '';
    $('#subject-bio').value = subject.bio || '';
    $('#subject-avatar').value = subject.avatar_url || '';
    $('#subject-featured').checked = subject.is_featured || false;
    $('#subject-active').checked = subject.is_active !== false;
  } else {
    title.textContent = 'Add New Subject';
    submitBtn.textContent = 'Create Subject';
    activeCheckbox.style.display = 'none';
  }
  
  openModal('subject-modal');
}

async function handleSubjectSubmit(e) {
  if (!$('#subject-name')) return;
  e.preventDefault();
  
  const id = $('#subject-id').value;
  const data = {
    name: $('#subject-name').value.trim(),
    bio: $('#subject-bio').value.trim(),
    avatar_url: $('#subject-avatar').value.trim() || null,
    is_featured: $('#subject-featured').checked
  };
  
  if (!data.name) {
    showToast('Subject name is required', 'error');
    return;
  }
  
  const submitBtn = $('#subject-submit-btn');
  const originalText = submitBtn.textContent;
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving...';
  
  try {
    if (id) {
      data.is_active = $('#subject-active').checked;
      await api(`/api/admin/subjects/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data)
      });
      showToast('Subject updated successfully');
    } else {
      await api('/api/admin/subjects', {
        method: 'POST',
        body: JSON.stringify(data)
      });
      showToast('Subject created successfully');
    }
    
    closeModal('subject-modal');
    loadSubjects(state.pagination.subjects.page);
    loadStats();
  } catch (err) {
    showToast(err.message || 'Failed to save subject', 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = originalText;
  }
}

async function deleteSubject(id) {
  const submitBtn = $('#confirm-delete-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Deleting...';
  
  try {
    await api(`/api/admin/subjects/${id}`, { method: 'DELETE' });
    showToast('Subject deleted successfully');
    closeModal('delete-modal');
    loadSubjects(state.pagination.subjects.page);
    loadStats();
  } catch (err) {
    showToast(err.message || 'Failed to delete subject', 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Delete';
  }
}

// ─── Utilities ───────────────────────────────────────────
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function formatDate(dateStr) {
  if (!dateStr) return 'Unknown';
  const date = new Date(dateStr);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function animateNumber(el, target) {
  if (!el) return;
  
  const duration = 600;
  const start = parseInt(el.textContent) || 0;
  const range = target - start;
  const startTime = performance.now();
  
  function update(currentTime) {
    const elapsed = currentTime - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(start + range * eased);
    
    el.textContent = current.toLocaleString();
    
    if (progress < 1) {
      requestAnimationFrame(update);
    }
  }
  
  requestAnimationFrame(update);
}

function debounce(fn, delay) {
  let timeout;
  return (...args) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => fn(...args), delay);
  };
}

// ─── Bulk Actions ────────────────────────────────────────
function getSelection(type) {
  if (type === 'media') return state.selection.media;
  if (type === 'subject') return state.selection.subjects;
  if (type === 'user') return state.selection.users;
  return state.selection[type] || state.selection[type + 's'] || null;
}

function handleCheckboxChange(checkbox) {
  const id = String(checkbox.dataset.id);
  const type = checkbox.dataset.type;
  const selection = getSelection(type);
  if (!selection) return;
  
  if (checkbox.checked) {
    selection.add(id);
  } else {
    selection.delete(id);
    selection.delete(Number(id));
  }
  
  // Toggle row/card visual selected class
  const itemEl = checkbox.closest('.data-item, .media-list-item, .media-grid-item');
  if (itemEl) {
    itemEl.classList.toggle('selected', checkbox.checked);
  }

  // Sync checkboxes with the same ID (e.g. if rendered in multiple places)
  document.querySelectorAll(`.data-checkbox[data-type="${type}"][data-id="${id}"]`).forEach(cb => {
    if (cb !== checkbox) cb.checked = checkbox.checked;
  });

  // Keep select-all checkbox in sync
  const items = type === 'subject' ? state.subjects : type === 'user' ? state.users : state.media;
  const selectAll = $(type === 'media' ? '#select-all-media' : '#select-all-' + type + 's');
  const selectAllList = type === 'media' ? $('#select-all-media-list') : null;
  if (items && items.length > 0) {
    const allSelected = items.every(item => selection.has(String(item.id)) || selection.has(item.id));
    if (selectAll) selectAll.checked = allSelected;
    if (selectAllList) selectAllList.checked = allSelected;
  } else {
    if (selectAll) selectAll.checked = false;
    if (selectAllList) selectAllList.checked = false;
  }
  
  updateBulkActionBar(type);
}

function handleSelectAll(type, selectAllCheckbox) {
  const items = type === 'subject' ? state.subjects : type === 'user' ? state.users : state.media;
  const selection = getSelection(type);
  if (!selection) return;
  
  if (selectAllCheckbox.checked) {
    items.forEach(item => selection.add(String(item.id)));
  } else {
    selection.clear();
  }

  if (type === 'media') {
    const s1 = $('#select-all-media');
    const s2 = $('#select-all-media-list');
    if (s1 && s1 !== selectAllCheckbox) s1.checked = selectAllCheckbox.checked;
    if (s2 && s2 !== selectAllCheckbox) s2.checked = selectAllCheckbox.checked;
  }
  
  // Re-render the list/grid to show updated selection state
  if (type === 'subject') {
    renderSubjectsList();
    updatePagination('subjects');
  } else if (type === 'user') {
    renderUsersList();
    updatePagination('users');
  } else if (type === 'media') {
    renderMedia();
  }
  updateBulkActionBar(type);
}

function updateBulkActionBar(type) {
  if (!type) {
    type = state.currentPage === 'subjects' ? 'subject' : state.currentPage === 'users' ? 'user' : 'media';
  }
  const selection = getSelection(type);
  const count = selection ? selection.size : 0;
  const bar = $('#bulk-action-bar');
  const countEl = $('#bulk-selection-count');
  const typeEl = $('#bulk-selection-type');
  
  if (count > 0) {
    bar?.classList.add('show');
    if (countEl) countEl.textContent = count;
    if (typeEl) {
      if (type === 'media') {
        typeEl.textContent = count === 1 ? 'media item' : 'media items';
      } else {
        typeEl.textContent = count === 1 ? type : type + 's';
      }
    }

    // Toggle button visibility based on entity type
    const btnActivate = bar?.querySelector('[data-action="activate"]');
    const btnDeactivate = bar?.querySelector('[data-action="deactivate"]');
    const btnFeature = bar?.querySelector('[data-action="feature"]');
    const btnUnfeature = bar?.querySelector('[data-action="unfeature"]');
    const btnMove = bar?.querySelector('[data-action="move"]');
    const btnDelete = bar?.querySelector('[data-action="delete"]');

    if (type === 'media') {
      if (btnActivate) btnActivate.style.display = 'none';
      if (btnDeactivate) btnDeactivate.style.display = 'none';
      if (btnFeature) btnFeature.style.display = 'none';
      if (btnUnfeature) btnUnfeature.style.display = 'none';
      if (btnMove) btnMove.style.display = 'inline-flex';
      if (btnDelete) btnDelete.style.display = 'inline-flex';
    } else if (type === 'user') {
      if (btnActivate) btnActivate.style.display = 'inline-flex';
      if (btnDeactivate) btnDeactivate.style.display = 'inline-flex';
      if (btnFeature) btnFeature.style.display = 'none';
      if (btnUnfeature) btnUnfeature.style.display = 'none';
      if (btnMove) btnMove.style.display = 'none';
      if (btnDelete) btnDelete.style.display = 'inline-flex';
    } else { // subject
      if (btnActivate) btnActivate.style.display = 'inline-flex';
      if (btnDeactivate) btnDeactivate.style.display = 'inline-flex';
      if (btnFeature) btnFeature.style.display = 'inline-flex';
      if (btnUnfeature) btnUnfeature.style.display = 'inline-flex';
      if (btnMove) btnMove.style.display = 'none';
      if (btnDelete) btnDelete.style.display = 'inline-flex';
    }
  } else {
    bar?.classList.remove('show');
  }
}

function renderSubjectsList() {
  const container = $('#subjects-list');
  if (!container) return;
  if (state.subjects.length === 0) {
    container.innerHTML = renderEmptyState('subjects');
  } else {
    container.innerHTML = state.subjects.map(renderSubjectItem).join('');
  }
  const selectAll = $('#select-all-subjects');
  if (selectAll && state.subjects.length > 0) {
    selectAll.checked = state.subjects.every(s => state.selection.subjects.has(String(s.id)) || state.selection.subjects.has(s.id));
  }
}

function renderUsersList() {
  const container = $('#users-list');
  if (!container) return;
  if (state.users.length === 0) {
    container.innerHTML = renderEmptyState('users');
  } else {
    container.innerHTML = state.users.map(renderUserItem).join('');
  }
  const selectAll = $('#select-all-users');
  if (selectAll && state.users.length > 0) {
    selectAll.checked = state.users.every(u => state.selection.users.has(String(u.id)) || state.selection.users.has(u.id));
  }
}

function updatePagination(type) {
  renderPagination(type);
}

function showLoading(show) {
  const loader = $('#loading-overlay') || $('.loading-spinner');
  if (loader) loader.style.display = show ? 'flex' : 'none';
}

function clearSelection(type) {
  type = type || (state.currentPage === 'subjects' ? 'subject' : state.currentPage === 'users' ? 'user' : 'media');
  const selection = getSelection(type);
  if (selection) {
    selection.clear();
  } else {
    Object.keys(state.selection).forEach(k => state.selection[k].clear());
  }
  
  // Re-render the appropriate view
  if (type === 'subject') {
    renderSubjectsList();
    updatePagination('subjects');
  } else if (type === 'user') {
    renderUsersList();
    updatePagination('users');
  } else if (type === 'media') {
    renderMedia();
  }
  
  // Uncheck all checkboxes
  document.querySelectorAll(`[data-type="${type}"].data-checkbox, .media-checkbox`).forEach(cb => {
    cb.checked = false;
  });
  
  // Uncheck select-all checkbox
  const selectAll = $(type === 'media' ? '#select-all-media' : '#select-all-' + type + 's');
  if (selectAll) selectAll.checked = false;
  const selectAllList = $('#select-all-media-list');
  if (selectAllList) selectAllList.checked = false;
  
  updateBulkActionBar(type);
}
async function executeBulkAction(action) {
  const currentView = state.currentPage;
  let type, endpoint, method, body;
  
  // Handle media library view
  if (currentView === 'media-library') {
    const selection = state.selection.media;
    const ids = Array.from(selection);
    
    if (ids.length === 0) return;
    
    if (action === 'delete') {
      if (!confirm(`Are you sure you want to delete ${ids.length} media item${ids.length === 1 ? '' : 's'}?`)) return;
      
      try {
        showLoading(true);
        const response = await fetch('/api/admin/media/bulk-delete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + (localStorage.getItem('admin_token') || localStorage.getItem('token') || state.user?.token)
          },
          body: JSON.stringify({ ids })
        });
        
        if (!response.ok) throw new Error('Bulk delete failed');
        
        const result = await response.json();
        showToast('success', `Successfully deleted ${result.deleted || result.affected || ids.length} media item${ids.length === 1 ? '' : 's'}`);
        
        selection.clear();
        updateBulkActionBar('media');
        loadMedia();
        loadStats();
      } catch (err) {
        console.error('Bulk delete error:', err);
        showToast('error', err.message || 'Failed to delete media');
      } finally {
        showLoading(false);
      }
      return;
    } else if (action === 'move') {
      // Open subject selector modal for bulk move
      showSubjectSelector(ids);
      return;
    }
    return;
  }
  
  // Handle subjects/users views
  type = currentView === 'subjects' ? 'subject' : 'user';
  const selection = state.selection[type + 's'];
  const ids = Array.from(selection);
  
  if (ids.length === 0) return;
  
  const actionLabels = {
    delete: 'delete',
    activate: 'activate',
    deactivate: 'deactivate',
    feature: 'feature',
    unfeature: 'unfeature',
    admin: 'make admin',
    user: 'make user'
  };
  
  const confirmMsg = `Are you sure you want to ${actionLabels[action]} ${ids.length} ${ids.length === 1 ? type : type + 's'}?`;
  if (!confirm(confirmMsg)) return;
  
  try {
    showLoading(true);
    
    if (action === 'delete') {
      endpoint = `/api/admin/${type}s/bulk-delete`;
      method = 'POST';
      body = { ids };
    } else {
      endpoint = `/api/admin/${type}s/bulk-update`;
      method = 'PATCH';
      const updates = {};
      if (action === 'activate') updates.is_active = 1;
      if (action === 'deactivate') updates.is_active = 0;
      if (action === 'feature') updates.is_featured = 1;
      if (action === 'unfeature') updates.is_featured = 0;
      if (action === 'admin') updates.is_admin = 1;
      if (action === 'user') updates.is_admin = 0;
      body = { ids, updates };
    }
    
    const response = await fetch(endpoint, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (localStorage.getItem('admin_token') || localStorage.getItem('token') || state.user?.token)
      },
      body: JSON.stringify(body)
    });
    
    if (!response.ok) throw new Error(`Bulk ${action} failed`);
    
    const result = await response.json();
    
    // Show success toast
    showToast('success', `Successfully ${actionLabels[action]}ed ${result.affected || ids.length} ${ids.length === 1 ? type : type + 's'}`);
    
    // Clear selection and refresh
    selection.clear();
    updateBulkActionBar(type);
    if (currentView === 'subjects') loadSubjects();
    else loadUsers();
    loadStats();
    
  } catch (err) {
    console.error('Bulk action error:', err);
    showToast('error', err.message || `Failed to ${action} items`);
  } finally {
    showLoading(false);
  }
}

function showToast(arg1, arg2 = 'success', duration = 5000) {
  let type = 'success';
  let message = '';
  
  if (['success', 'error', 'warning', 'info'].includes(arg1)) {
    type = arg1;
    message = arg2;
  } else if (['success', 'error', 'warning', 'info'].includes(arg2)) {
    type = arg2;
    message = arg1;
  } else {
    message = String(arg1 || '');
    type = 'info';
  }

  if (typeof arg2 === 'number') {
    duration = arg2;
  }

  const container = document.getElementById('toast-container') || createToastContainer();
  const toast = document.createElement('div');
  toast.className = `toast toast-${type} toast-enter`;
  
  const iconHtml = type === 'success' 
    ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
    : type === 'error'
    ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
    : type === 'warning'
    ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>'
    : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';

  toast.innerHTML = `
    <span class="toast-icon">${iconHtml}</span>
    <span class="toast-message">${escapeHtml(message)}</span>
    <button type="button" class="toast-close" title="Dismiss notification" aria-label="Dismiss notification">&times;</button>
  `;
  container.appendChild(toast);

  // Trigger enter animation smoothly
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      toast.classList.remove('toast-enter');
      toast.classList.add('toast-visible');
    });
  });

  let timerId = null;
  let remainingMs = duration;
  let startTime = Date.now();
  let isDismissed = false;

  const dismiss = () => {
    if (isDismissed) return;
    isDismissed = true;
    clearTimeout(timerId);
    toast.classList.remove('toast-visible');
    toast.classList.add('toast-exit');
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 320);
  };

  const startTimer = () => {
    startTime = Date.now();
    timerId = setTimeout(dismiss, remainingMs);
  };

  const pauseTimer = () => {
    clearTimeout(timerId);
    const elapsed = Date.now() - startTime;
    remainingMs = Math.max(500, remainingMs - elapsed);
  };

  toast.querySelector('.toast-close').addEventListener('click', (e) => {
    e.stopPropagation();
    dismiss();
  });

  // Pause on hover so admin can comfortably read long alerts or notifications
  toast.addEventListener('mouseenter', pauseTimer);
  toast.addEventListener('mouseleave', () => {
    startTimer();
  });

  if (duration > 0) {
    startTimer();
  }

  return toast;
}

function createToastContainer() {
  const container = document.createElement('div');
  container.id = 'toast-container';
  container.className = 'toast-container';
  document.body.appendChild(container);
  return container;
}

// ─── Event Listeners ─────────────────────────────────────
function initEventListeners() {
  // Login form
  $('#login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const btn = $('#login-btn');
    const btnText = btn.querySelector('.btn-text');
    const btnLoading = btn.querySelector('.btn-loading');
    const errorEl = $('#login-error');
    
    btn.disabled = true;
    btnText.style.display = 'none';
    btnLoading.style.display = 'flex';
    errorEl.style.display = 'none';
    
    try {
      await login($('#username').value, $('#password').value);
      showDashboard();
      loadStats();
      if (typeof loadSubjectFilterOptions === 'function') loadSubjectFilterOptions();
    } catch (err) {
      errorEl.textContent = err.message || 'Invalid credentials';
      errorEl.style.display = 'block';
    } finally {
      btn.disabled = false;
      btnText.style.display = 'flex';
      btnLoading.style.display = 'none';
    }
  });
  
  // Logout
  $('#logout-btn')?.addEventListener('click', logout);
  
  // Navigation
  $$('.nav-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      showView(item.dataset.view);
    });
  });
  
  // Quick actions
  $('#btn-new-subject')?.addEventListener('click', () => window.location.href = '/admin/subject-form.html');
  $('#btn-add-subject')?.addEventListener('click', () => window.location.href = '/admin/subject-form.html');
  $('#btn-upload-media')?.addEventListener('click', () => window.location.href = '/admin/subject-form.html');

  // Bulk action buttons
  $$('.bulk-btn[data-action]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      executeBulkAction(btn.dataset.action);
    });
  });
  
  // Subject form (admin/index.html quick modal only)
  if ($('#subject-name')) {
    $('#subject-form')?.addEventListener('submit', handleSubjectSubmit);
  }
  
  // Checkbox handling for bulk actions
  $('#select-all-subjects')?.addEventListener('change', (e) => handleSelectAll('subject', e.target));
  $('#select-all-users')?.addEventListener('change', (e) => handleSelectAll('user', e.target));
  $('#select-all-media')?.addEventListener('change', (e) => handleSelectAll('media', e.target));
  $('#select-all-media-list')?.addEventListener('change', (e) => handleSelectAll('media', e.target));

  $('#subjects-list')?.addEventListener('change', (e) => {
    if (e.target.classList.contains('data-checkbox')) {
      handleCheckboxChange(e.target);
    }
  });
  
  $('#users-list')?.addEventListener('change', (e) => {
    if (e.target.classList.contains('data-checkbox')) {
      handleCheckboxChange(e.target);
    }
  });

  $('#media-grid')?.addEventListener('change', (e) => {
    if (e.target.classList.contains('data-checkbox')) {
      handleCheckboxChange(e.target);
    }
  });

  $('#media-list')?.addEventListener('change', (e) => {
    if (e.target.classList.contains('data-checkbox')) {
      handleCheckboxChange(e.target);
    }
  });
  
  // Search
  const searchSubjects = debounce(() => loadSubjects(1), 300);
  const searchUsers = debounce(() => loadUsers(1), 300);
  
  $('#subject-search')?.addEventListener('input', searchSubjects);
  $('#user-search')?.addEventListener('input', searchUsers);
  
  // Subject list actions (delegated)
  $('#subjects-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    
    const id = btn.dataset.id;
    
    if (btn.classList.contains('btn-edit')) {
      window.location.href = '/admin/subject-form.html?id=' + id;
    } else if (btn.classList.contains('btn-delete')) {
      state.deleteTarget = { type: 'subject', id };
      openModal('delete-modal');
    }
  });
  
  // Delete confirmation
  $('#confirm-delete-btn')?.addEventListener('click', () => {
    if (state.deleteTarget?.type === 'subject') {
      deleteSubject(state.deleteTarget.id);
    }
  });
  
  // Pagination (delegated)
  $$('.pagination').forEach(container => {
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('.pagination-btn');
      if (!btn || btn.disabled) return;
      
      const page = parseInt(btn.dataset.page);
      const type = container.id.replace('-pagination', '');
      
      if (type === 'subjects') loadSubjects(page);
      else if (type === 'users') loadUsers(page);
    });
  });
  
  // Modal close buttons
  $$('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  
  // User detail modal tabs
  $$('.user-tab').forEach(tab => {
    tab.addEventListener('click', (e) => {
      e.preventDefault();
      switchUserTab(tab.dataset.tab);
    });
  });
  
  // Close modal on overlay click
  $$('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal(overlay.id);
    });
  });
  
  // Escape key closes modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $$('.modal-overlay.active').forEach(m => closeModal(m.id));
    }
  });
  
  let errorSearchTimer;
  $('#error-search')?.addEventListener('input', () => {
    clearTimeout(errorSearchTimer);
    errorSearchTimer = setTimeout(() => {
      loadErrorLogs(1);
    }, 300);
  });
  
  // ─── Filter Toolbar Event Listeners ────────────────────
  initFilterListeners();
}

// ─── Filter Functionality ────────────────────────────────
const activeFilters = {
  subjects: {},
  users: {}
};

function initFilterListeners() {
  initFilterEventListeners();
}

function initFilterEventListeners() {
  // Subject filters
  const subjectSearch = $('#subject-search');
  const subjectStatus = $('#subject-filter-status');
  const subjectFeatured = $('#subject-filter-featured');
  const subjectDate = $('#subject-filter-date');
  const subjectAvatar = $('#subject-filter-avatar');
  const subjectClearBtn = $('#subject-clear-filters');
  
  if (subjectSearch) {
    let debounceTimer;
    subjectSearch.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        activeFilters.subjects.search = subjectSearch.value;
        updateActiveFilterPills('subjects');
        loadSubjects(1);
      }, 300);
    });
  }
  
  if (subjectStatus) {
    subjectStatus.addEventListener('change', () => {
      activeFilters.subjects.status = subjectStatus.value;
      updateActiveFilterPills('subjects');
      loadSubjects(1);
    });
  }
  
  if (subjectFeatured) {
    subjectFeatured.addEventListener('change', () => {
      activeFilters.subjects.featured = subjectFeatured.value;
      updateActiveFilterPills('subjects');
      loadSubjects(1);
    });
  }
  
  if (subjectDate) {
    subjectDate.addEventListener('change', () => {
      activeFilters.subjects.dateRange = subjectDate.value;
      updateActiveFilterPills('subjects');
      loadSubjects(1);
    });
  }
  
  if (subjectAvatar) {
    subjectAvatar.addEventListener('change', () => {
      activeFilters.subjects.hasAvatar = subjectAvatar.value;
      updateActiveFilterPills('subjects');
      loadSubjects(1);
    });
  }
  
  if (subjectClearBtn) {
    subjectClearBtn.addEventListener('click', () => {
      clearFilters('subjects');
    });
  }
  
  // User filters
  const userSearch = $('#user-search');
  const userRole = $('#user-filter-role');
  const userDate = $('#user-filter-date');
  const userAvatar = $('#user-filter-avatar');
  const userClearBtn = $('#user-clear-filters');
  
  if (userSearch) {
    let debounceTimer;
    userSearch.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        activeFilters.users.search = userSearch.value;
        updateActiveFilterPills('users');
        loadUsers(1);
      }, 300);
    });
  }
  
  if (userRole) {
    userRole.addEventListener('change', () => {
      activeFilters.users.role = userRole.value;
      updateActiveFilterPills('users');
      loadUsers(1);
    });
  }
  
  if (userDate) {
    userDate.addEventListener('change', () => {
      activeFilters.users.dateRange = userDate.value;
      updateActiveFilterPills('users');
      loadUsers(1);
    });
  }
  
  if (userAvatar) {
    userAvatar.addEventListener('change', () => {
      activeFilters.users.hasAvatar = userAvatar.value;
      updateActiveFilterPills('users');
      loadUsers(1);
    });
  }
  
  if (userClearBtn) {
    userClearBtn.addEventListener('click', () => {
      clearFilters('users');
    });
  }
}

function updateActiveFilterPills(type) {
  const container = $(`#${type}-active-filters`);
  const clearBtn = $(`#${type}-clear-filters`);
  const filters = activeFilters[type];
  const pills = [];
  
  // Build filter pills based on active filters
  if (filters.search) {
    pills.push(createFilterPill('Search', filters.search, type, 'search'));
  }
  
  if (filters.status) {
    const label = filters.status === 'active' ? 'Active' : 'Inactive';
    pills.push(createFilterPill('Status', label, type, 'status'));
  }
  
  if (filters.featured) {
    const label = filters.featured === 'true' ? 'Featured' : 'Not Featured';
    pills.push(createFilterPill('Featured', label, type, 'featured'));
  }
  
  if (filters.dateRange) {
    const labels = { '7d': 'Last 7 Days', '30d': 'Last 30 Days', '90d': 'Last 90 Days' };
    pills.push(createFilterPill('Date', labels[filters.dateRange] || filters.dateRange, type, 'dateRange'));
  }
  
  if (filters.hasAvatar) {
    const label = filters.hasAvatar === 'true' ? 'Has Avatar' : 'No Avatar';
    pills.push(createFilterPill('Avatar', label, type, 'hasAvatar'));
  }
  
  if (filters.role) {
    const label = filters.role === 'admin' ? 'Admin' : 'User';
    pills.push(createFilterPill('Role', label, type, 'role'));
  }
  
  container.innerHTML = pills.join('');
  
  // Show/hide clear button
  if (clearBtn) {
    clearBtn.style.display = Object.keys(filters).some(k => filters[k]) ? 'flex' : 'none';
  }
  
  // Update URL with filters
  updateUrlWithFilters(type, filters);
}

function createFilterPill(label, value, type, filterKey) {
  return `
    <span class="filter-pill">
      ${label}: ${escapeHtml(value)}
      <button onclick="removeFilter('${type}', '${filterKey}')" title="Remove filter">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </span>
  `;
}

function removeFilter(type, filterKey) {
  delete activeFilters[type][filterKey];
  
  // Reset the corresponding filter input
  const inputMap = {
    subjects: {
      search: '#subject-search',
      status: '#subject-filter-status',
      featured: '#subject-filter-featured',
      dateRange: '#subject-filter-date',
      hasAvatar: '#subject-filter-avatar'
    },
    users: {
      search: '#user-search',
      role: '#user-filter-role',
      dateRange: '#user-filter-date',
      hasAvatar: '#user-filter-avatar'
    }
  };
  
  const selector = inputMap[type]?.[filterKey];
  if (selector) {
    const input = $(selector);
    if (input) {
      input.value = '';
    }
  }
  
  updateActiveFilterPills(type);
  if (type === 'subjects') loadSubjects(1);
  else if (type === 'users') loadUsers(1);
}

function clearFilters(type) {
  activeFilters[type] = {};
  
  // Reset all filter inputs
  const selectors = type === 'subjects' 
    ? ['#subject-search', '#subject-filter-status', '#subject-filter-featured', '#subject-filter-date', '#subject-filter-avatar']
    : ['#user-search', '#user-filter-role', '#user-filter-date', '#user-filter-avatar'];
  
  selectors.forEach(selector => {
    const input = $(selector);
    if (input) input.value = '';
  });
  
  updateActiveFilterPills(type);
  if (type === 'subjects') loadSubjects(1);
  else if (type === 'users') loadUsers(1);
}

function updateUrlWithFilters(type, filters) {
  const url = new URL(window.location);
  const prefix = type === 'subjects' ? 's_' : 'u_';
  
  // Clear existing params for this type
  url.searchParams.forEach((_, key) => {
    if (key.startsWith(prefix)) {
      url.searchParams.delete(key);
    }
  });
  
  // Add new params
  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      url.searchParams.set(`${prefix}${key}`, value);
    }
  });
  
  window.history.replaceState({}, '', url);
}

function loadFiltersFromUrl() {
  const url = new URL(window.location);
  
  // Subject filters
  const subjectFilters = {
    search: url.searchParams.get('s_search') || '',
    status: url.searchParams.get('s_status') || '',
    featured: url.searchParams.get('s_featured') || '',
    dateRange: url.searchParams.get('s_dateRange') || '',
    hasAvatar: url.searchParams.get('s_hasAvatar') || ''
  };
  
  // User filters
  const userFilters = {
    search: url.searchParams.get('u_search') || '',
    role: url.searchParams.get('u_role') || '',
    dateRange: url.searchParams.get('u_dateRange') || '',
    hasAvatar: url.searchParams.get('u_hasAvatar') || ''
  };
  
  // Apply to state
  Object.assign(activeFilters.subjects, subjectFilters);
  Object.assign(activeFilters.users, userFilters);
  
  // Update UI
  updateActiveFilterPills('subjects');
  updateActiveFilterPills('users');
}

// ─── Column Sorting ──────────────────────────────────────
function initSortEventListeners() {
  // Subject table headers
  const subjectHeaders = $$('#subjects-table .th-sortable, #subjects-list-header .sortable');
  subjectHeaders.forEach(header => {
    header.addEventListener('click', (e) => handleSortClick(e, 'subjects'));
  });
  
  // User table headers
  const userHeaders = $$('#users-table .th-sortable, #users-list-header .sortable');
  userHeaders.forEach(header => {
    header.addEventListener('click', (e) => handleSortClick(e, 'users'));
  });

  // Media table headers
  const mediaHeaders = $$('#media-list-header .sortable');
  mediaHeaders.forEach(header => {
    header.addEventListener('click', (e) => handleSortClick(e, 'media'));
  });
}

function handleSortClick(e, type) {
  const header = e.currentTarget;
  const field = header.dataset.sort;
  
  if (!field) return;
  
  const isMulti = e.shiftKey;
  let sortState = state.sort[type];
  
  if (isMulti) {
    // Multi-column sort (Shift+Click)
    const existingIndex = sortState.multi.findIndex(s => s.field === field);
    
    if (existingIndex >= 0) {
      // Toggle order or remove
      const existing = sortState.multi[existingIndex];
      if (existing.order === 'asc') {
        sortState.multi[existingIndex].order = 'desc';
      } else {
        sortState.multi.splice(existingIndex, 1);
      }
    } else {
      // Add new sort
      sortState.multi.push({ field, order: 'asc' });
    }
    
    // Use first multi-sort as primary if exists
    if (sortState.multi.length > 0) {
      sortState.field = sortState.multi[0].field;
      sortState.order = sortState.multi[0].order;
    }
  } else {
    // Single column sort
    if (sortState.field === field) {
      // Toggle order
      sortState.order = sortState.order === 'asc' ? 'desc' : 'asc';
    } else {
      // New field, default to asc
      sortState.field = field;
      sortState.order = 'asc';
    }
    // Clear multi-sort on single click
    sortState.multi = [{ field: sortState.field, order: sortState.order }];
  }
  
  // Update UI
  updateSortHeaders(type);
  
  // Save preference
  saveSortPreference(type, sortState);
  
  // Reload data
  if (type === 'subjects') loadSubjects(1);
  else if (type === 'users') loadUsers(1);
  else if (type === 'media') {
    state.pagination.media.page = 1;
    loadMedia();
  }
}

function updateSortHeaders(type) {
  let headers;
  if (type === 'subjects') {
    headers = $$('#subjects-table .th-sortable, #subjects-list-header .sortable');
  } else if (type === 'users') {
    headers = $$('#users-table .th-sortable, #users-list-header .sortable');
  } else if (type === 'media') {
    headers = $$('#media-list-header .sortable');
  } else {
    headers = [];
  }
  const sortState = state.sort[type];
  if (!sortState) return;
  
  headers.forEach(header => {
    const field = header.dataset.sort;
    header.classList.remove('sorted', 'asc', 'desc');
    
    // Check if this field is in multi-sort
    const multiIndex = sortState.multi.findIndex(s => s.field === field);
    
    if (multiIndex >= 0) {
      const sortInfo = sortState.multi[multiIndex];
      header.classList.add('sorted', sortInfo.order);
      
      // Update sort indicator
      const indicator = header.querySelector('.sort-icon') || header.querySelector('.sort-indicator');
      if (indicator) {
        indicator.textContent = sortInfo.order === 'asc' ? '▲' : '▼';
        if (sortState.multi.length > 1) {
          indicator.textContent += (multiIndex + 1);
        }
      }
    } else {
      // Reset indicator
      const indicator = header.querySelector('.sort-icon') || header.querySelector('.sort-indicator');
      if (indicator) {
        indicator.textContent = '⋮';
      }
    }
  });
}

function saveSortPreference(type, sortState) {
  try {
    localStorage.setItem(`admin_sort_${type}`, JSON.stringify({
      field: sortState.field,
      order: sortState.order
    }));
  } catch (e) {
    console.warn('Failed to save sort preference', e);
  }
}

function loadSortPreference(type) {
  try {
    const saved = localStorage.getItem(`admin_sort_${type}`);
    if (saved) {
      const parsed = JSON.parse(saved);
      state.sort[type].field = parsed.field || 'created_at';
      state.sort[type].order = parsed.order || 'desc';
      state.sort[type].multi = [{ field: parsed.field, order: parsed.order }];
    }
  } catch (e) {
    console.warn('Failed to load sort preference', e);
  }
}

// ─── Initialize ──────────────────────────────────────────
function init() {
  restoreSession();
  initEventListeners();
  initFilterEventListeners();
  initSortEventListeners();
  initMediaLibrary();

  if (!$('#dashboard')) return;

  if (state.user?.token) {
    showDashboard();
    updateAlertsBadge();
    loadStats();

    setInterval(() => {
      if (state.user?.token && document.visibilityState === 'visible') {
        updateAlertsBadge();
      }
    }, 30000);
    
    // Check URL hash for initial view
    const validViews = ['overview', 'subjects', 'users', 'media-library', 'traffic', 'alerts', 'ai-config', 'ui-settings', 'errors'];
    const hash = window.location.hash.replace('#', '');
    if (hash && validViews.includes(hash)) {
      showView(hash);
    } else {
      showView('overview');
    }
  } else {
    showLogin();
  }
  
  // Listen for hash changes
  window.addEventListener('hashchange', () => {
    const validViews = ['overview', 'subjects', 'users', 'media-library', 'traffic', 'alerts', 'ai-config', 'ui-settings', 'errors'];
    const hash = window.location.hash.replace('#', '');
    if (hash && validViews.includes(hash)) {
      if (state.view !== hash) showView(hash);
    }
  });

  // Keyboard shortcut: Escape to clear selection
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      clearSelection(state.view === 'subjects' ? 'subject' : state.view === 'users' ? 'user' : 'media');
    }
  });
}

// ─── Media Library Functions ─────────────────────────────

function initMediaLibrary() {
  // Segmented view toggle buttons
  const btnGrid = $('#btn-view-grid');
  const btnList = $('#btn-view-list');
  if (btnGrid) {
    btnGrid.addEventListener('click', () => setMediaView('grid'));
  }
  if (btnList) {
    btnList.addEventListener('click', () => setMediaView('list'));
  }

  // Legacy single toggle button if present
  const viewToggle = $('#media-view-toggle');
  if (viewToggle) {
    viewToggle.addEventListener('click', () => {
      setMediaView(state.mediaView === 'grid' ? 'list' : 'grid');
    });
  }

  // Search
  const searchInput = $('#media-search');
  if (searchInput) {
    searchInput.addEventListener('input', debounce((e) => {
      state.mediaFilters.search = e.target.value.trim();
      state.pagination.media.page = 1;
      loadMedia();
    }, 250));
  }

  // Filters
  const subjectFilter = $('#media-filter-subject');
  const typeFilter = $('#media-filter-type');
  const dateFromFilter = $('#media-filter-date-from');
  const dateToFilter = $('#media-filter-date-to');
  const clearFiltersBtn = $('#media-clear-filters');

  if (subjectFilter) {
    subjectFilter.addEventListener('change', (e) => {
      state.mediaFilters.subject = e.target.value;
      state.pagination.media.page = 1;
      loadMedia();
    });
  }

  if (typeFilter) {
    typeFilter.addEventListener('change', (e) => {
      state.mediaFilters.type = e.target.value;
      state.pagination.media.page = 1;
      loadMedia();
    });
  }

  if (dateFromFilter) {
    dateFromFilter.addEventListener('change', (e) => {
      state.mediaFilters.dateFrom = e.target.value;
      state.pagination.media.page = 1;
      loadMedia();
    });
  }

  if (dateToFilter) {
    dateToFilter.addEventListener('change', (e) => {
      state.mediaFilters.dateTo = e.target.value;
      state.pagination.media.page = 1;
      loadMedia();
    });
  }

  if (clearFiltersBtn) {
    clearFiltersBtn.addEventListener('click', () => {
      state.mediaFilters = {
        subject: '',
        type: '',
        dateFrom: '',
        dateTo: '',
        search: ''
      };
      if (subjectFilter) subjectFilter.value = '';
      if (typeFilter) typeFilter.value = '';
      if (dateFromFilter) dateFromFilter.value = '';
      if (dateToFilter) dateToFilter.value = '';
      if (searchInput) searchInput.value = '';
      state.pagination.media.page = 1;
      loadMedia();
    });
  }

  // Load subjects for filter dropdown if logged in
  if (state.user?.token || localStorage.getItem('admin_token')) {
    loadSubjectFilterOptions();
  }
}

function setMediaView(view) {
  state.mediaView = view;
  localStorage.setItem('admin_media_view', view);
  updateMediaView();
}
window.setMediaView = setMediaView;

function updateMediaView() {
  const gridView = $('#media-grid-view');
  const listView = $('#media-list-view');
  const btnGrid = $('#btn-view-grid');
  const btnList = $('#btn-view-list');
  const viewToggle = $('#media-view-toggle');
  const viewText = viewToggle?.querySelector('.view-toggle-text');

  if (state.mediaView === 'list') {
    if (gridView) gridView.style.display = 'none';
    if (listView) listView.style.display = 'block';
    if (btnGrid) btnGrid.classList.remove('active');
    if (btnList) btnList.classList.add('active');
    if (viewText) viewText.textContent = 'List';
  } else {
    if (gridView) gridView.style.display = 'block';
    if (listView) listView.style.display = 'none';
    if (btnGrid) btnGrid.classList.add('active');
    if (btnList) btnList.classList.remove('active');
    if (viewText) viewText.textContent = 'Grid';
  }

  localStorage.setItem('admin_media_view', state.mediaView);
  renderMedia();
}

async function loadSubjectFilterOptions() {
  const token = state.user?.token || localStorage.getItem('admin_token');
  if (!token) return;
  try {
    const response = await api('/api/admin/subjects?minimal=1');
    const subjectFilter = $('#media-filter-subject');
    if (subjectFilter && response.subjects) {
      const currentValue = subjectFilter.value;
      subjectFilter.innerHTML = '<option value="">All Subjects</option>';
      response.subjects.forEach(subject => {
        const option = document.createElement('option');
        option.value = subject.id;
        option.textContent = subject.name;
        subjectFilter.appendChild(option);
      });
      subjectFilter.value = currentValue;
    }
  } catch (err) {
    if (!err.message?.includes('401')) {
      console.error('Failed to load subjects for filter:', err);
    }
  }
}

async function loadMedia() {
  const { page, limit } = state.pagination.media;
  const { subject, type, dateFrom, dateTo, search } = state.mediaFilters;
  const { field, order } = state.sort.media;

  const params = new URLSearchParams({ page, limit });
  if (subject) {
    params.append('subject', subject);
    params.append('subject_id', subject);
  }
  if (type) params.append('type', type);
  if (dateFrom) {
    params.append('dateFrom', dateFrom);
    params.append('date_from', dateFrom);
  }
  if (dateTo) {
    params.append('dateTo', dateTo);
    params.append('date_to', dateTo);
  }
  if (search) params.append('search', search);
  if (field) {
    params.append('sort', field);
    params.append('order', order);
  }

  try {
    const response = await api(`/api/admin/media?${params}`);
    state.media = response.media || [];
    state.pagination.media.total = (response.pagination && response.pagination.total !== undefined)
      ? response.pagination.total
      : (response.total !== undefined ? response.total : state.media.length);
    state.pagination.media.page = (response.pagination && response.pagination.page !== undefined)
      ? response.pagination.page
      : (response.page || page);
    
    renderMedia();
    renderMediaPagination();
    updateActiveMediaFilters();
    updateSortHeaders('media');
  } catch (err) {
    showToast('Failed to load media: ' + err.message, 'error');
  }
}

function renderMedia() {
  if (state.mediaView === 'grid') {
    renderMediaGrid();
  } else {
    renderMediaList();
  }

  // Sync select-all checkboxes with current page selection state
  const s1 = $('#select-all-media');
  const s2 = $('#select-all-media-list');
  const hasMedia = state.media.length > 0;
  const allSelected = hasMedia && state.media.every(m => state.selection.media.has(String(m.id)) || state.selection.media.has(m.id));
  if (s1) s1.checked = allSelected;
  if (s2) s2.checked = allSelected;
  updateBulkActionBar('media');
}

function renderMediaGrid() {
  const grid = $('#media-grid');
  if (!grid) return;

  if (state.media.length === 0) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column: 1/-1;">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
          <circle cx="8.5" cy="8.5" r="1.5"/>
          <polyline points="21,15 16,10 5,21"/>
        </svg>
        <h3>No media found</h3>
        <p>Try adjusting your search or filters</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = state.media.map(media => {
    const isSelected = state.selection.media.has(String(media.id)) || state.selection.media.has(media.id);
    const thumbnailUrl = media.thumb_url || media.original_url;
    const isImage = media.type === 'image';
    const filename = media.original_url ? media.original_url.split('/').pop() : 'media';
    
    const isStreamtapeReady = Boolean(media.streamtape_status === 'ready' || media.streamtape_url || (media.original_url && media.original_url.includes('streamtape')));
    const hasCatboxUrl = Boolean((media.backup_url && media.backup_url.includes('catbox')) || (media.original_url && media.original_url.includes('catbox')));
    const isCatboxReady = Boolean(media.catbox_status === 'ready' || (media.catbox_status !== 'failed' && hasCatboxUrl));
    const isDualFailed = media.type === 'video' && !isStreamtapeReady && !isCatboxReady;
    const isPartialFailed = media.type === 'video' && (!isStreamtapeReady || !isCatboxReady) && !isDualFailed;

    let statusPill = '';
    if (isDualFailed) {
      statusPill = `<div class="upload-failure-pill" style="position: absolute; top: 8px; left: 44px; z-index: 2; background: rgba(220, 38, 38, 0.92); color: #fff; font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.5);">⚠️ Upload Failed</div>`;
    } else if (isPartialFailed) {
      statusPill = `<div class="upload-failure-pill" style="position: absolute; top: 8px; left: 44px; z-index: 2; background: rgba(217, 119, 6, 0.92); color: #fff; font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.5);">${isCatboxReady ? '⚠️ Retry Streamtape' : '⚠️ Retry Catbox'}</div>`;
    }

    return `
      <div class="media-grid-item ${isSelected ? 'selected' : ''}" data-id="${media.id}" onclick="showMediaDetail(${media.id})">
        <div class="media-grid-thumbnail">
          <div class="media-grid-checkbox-wrapper" onclick="event.stopPropagation()">
            <label class="data-checkbox-wrapper" title="Select">
              <input type="checkbox" class="data-checkbox media-checkbox" data-id="${media.id}" data-type="media" ${isSelected ? 'checked' : ''}>
            </label>
          </div>
          <img src="${thumbnailUrl}" alt="${filename}" loading="lazy" onerror="this.src='/placeholder.png'">
          ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--sm') : ''}
          ${statusPill}
          <div class="media-type-icon" title="${isImage ? 'Image' : 'Video'}">
            ${isImage ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21,15 16,10 5,21"/></svg>' : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5,3 19,12 5,21 5,3"/></svg>'}
          </div>
          ${media.face_match_percent !== null && media.face_match_percent !== undefined ? `
            <div class="face-consistency-pill ${media.face_match_percent >= 60 ? 'match' : 'mismatch'}" style="position: absolute; bottom: 8px; right: 8px; z-index: 2;" title="Face match to profile avatar: ${media.face_match_percent}%">
              ${media.face_match_percent >= 60 ? '✓' : '⚠️'} ${media.face_match_percent}%
            </div>
          ` : ''}
        </div>
        <div class="media-grid-info">
          <div class="media-grid-filename" title="${filename}">${filename}</div>
          <div class="media-grid-meta">
            <span class="media-grid-subject" title="${media.subject_name || 'Unknown'}">${media.subject_name || 'Unknown'}</span>
            <span>&bull;</span>
            <span>${formatFileSize(media.file_size)}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function renderMediaList() {
  const list = $('#media-list');
  if (!list) return;

  if (state.media.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
          <circle cx="8.5" cy="8.5" r="1.5"/>
          <polyline points="21,15 16,10 5,21"/>
        </svg>
        <h3>No media found</h3>
        <p>Try adjusting your search or filters</p>
      </div>
    `;
    return;
  }

  list.innerHTML = state.media.map(media => {
    const isSelected = state.selection.media.has(String(media.id)) || state.selection.media.has(media.id);
    const thumbnailUrl = media.thumb_url || media.original_url;
    const filename = media.original_url ? media.original_url.split('/').pop() : 'media';
    
    const isStreamtapeReady = Boolean(media.streamtape_status === 'ready' || media.streamtape_url || (media.original_url && media.original_url.includes('streamtape')));
    const hasCatboxUrl = Boolean((media.backup_url && media.backup_url.includes('catbox')) || (media.original_url && media.original_url.includes('catbox')));
    const isCatboxReady = Boolean(media.catbox_status === 'ready' || (media.catbox_status !== 'failed' && hasCatboxUrl));
    const isDualFailed = media.type === 'video' && !isStreamtapeReady && !isCatboxReady;
    const isPartialFailed = media.type === 'video' && (!isStreamtapeReady || !isCatboxReady) && !isDualFailed;

    let statusBadge = '';
    if (isDualFailed) {
      statusBadge = `<span style="font-size: 10px; padding: 2px 5px; border-radius: 4px; background: rgba(220, 38, 38, 0.2); color: #f87171; border: 1px solid rgba(220, 38, 38, 0.4); margin-left: 4px;">⚠️ Failed</span>`;
    } else if (isPartialFailed) {
      statusBadge = `<span style="font-size: 10px; padding: 2px 5px; border-radius: 4px; background: rgba(217, 119, 6, 0.2); color: #fbbf24; border: 1px solid rgba(217, 119, 6, 0.4); margin-left: 4px;">${isCatboxReady ? '⚠️ Retry Streamtape' : '⚠️ Retry Catbox'}</span>`;
    }

    return `
      <div class="media-list-item ${isSelected ? 'selected' : ''}" data-id="${media.id}" onclick="showMediaDetail(${media.id})">
        <div class="media-list-cell media-col-checkbox" onclick="event.stopPropagation()">
          <label class="data-checkbox-wrapper" title="Select">
            <input type="checkbox" class="data-checkbox media-checkbox" data-id="${media.id}" data-type="media" ${isSelected ? 'checked' : ''}>
          </label>
        </div>
        <div class="media-list-cell media-col-filename">
          <div class="media-thumbnail">
            <img src="${thumbnailUrl}" alt="${filename}" loading="lazy" onerror="this.src='/placeholder.png'">
          </div>
          <div class="media-filename-info">
            <span class="media-name" title="${filename}">${filename}</span>
          </div>
        </div>
        <div class="media-list-cell media-col-subject" title="${media.subject_name || 'Unknown'}">
          ${media.subject_name || 'Unknown'}
        </div>
        <div class="media-list-cell media-col-type">
          <span class="media-type-badge ${media.type}">${media.type}</span>
          ${statusBadge}
          ${media.face_match_percent !== null && media.face_match_percent !== undefined ? `
            <span class="face-consistency-pill ${media.face_match_percent >= 60 ? 'match' : 'mismatch'}" title="Face match: ${media.face_match_percent}%">
              ${media.face_match_percent >= 60 ? '✓' : '⚠️'} ${media.face_match_percent}%
            </span>
          ` : ''}
        </div>
        <div class="media-list-cell media-col-size">${formatFileSize(media.file_size)}</div>
        <div class="media-list-cell media-col-date">${formatDate(media.created_at)}</div>
        <div class="media-list-cell media-col-actions">
          <button class="btn btn-ghost btn-sm" onclick="event.stopPropagation(); showMediaDetail(${media.id})" title="View Details">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
          </button>
          <button class="btn btn-ghost btn-sm btn-danger" onclick="event.stopPropagation(); deleteMedia(${media.id})" title="Delete Media">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3,6 5,6 21,6"/>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
            </svg>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function renderMediaPagination() {
  const container = $('#media-pagination');
  if (!container) return;

  const { page, total, limit } = state.pagination.media;
  const totalPages = Math.ceil(total / limit) || 1;

  if (total === 0) {
    container.innerHTML = '';
    return;
  }

  const startItem = (page - 1) * limit + 1;
  const endItem = Math.min(page * limit, total);

  let pagesHtml = '';
  if (totalPages > 1) {
    // Previous button
    pagesHtml += `
      <button class="pagination-btn" ${page <= 1 ? 'disabled' : ''} onclick="changeMediaPage(${page - 1})" title="Previous Page">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="15,18 9,12 15,6"/>
        </svg>
      </button>
    `;

    const maxVisible = 5;
    let start = Math.max(1, page - Math.floor(maxVisible / 2));
    let end = Math.min(totalPages, start + maxVisible - 1);
    if (end - start < maxVisible - 1) {
      start = Math.max(1, end - maxVisible + 1);
    }

    if (start > 1) {
      pagesHtml += `<button class="pagination-btn" onclick="changeMediaPage(1)">1</button>`;
      if (start > 2) pagesHtml += `<span class="pagination-ellipsis">...</span>`;
    }

    for (let i = start; i <= end; i++) {
      const active = i === page ? 'active' : '';
      pagesHtml += `<button class="pagination-btn ${active}" onclick="changeMediaPage(${i})">${i}</button>`;
    }

    if (end < totalPages) {
      if (end < totalPages - 1) pagesHtml += `<span class="pagination-ellipsis">...</span>`;
      pagesHtml += `<button class="pagination-btn" onclick="changeMediaPage(${totalPages})">${totalPages}</button>`;
    }

    // Next button
    pagesHtml += `
      <button class="pagination-btn" ${page >= totalPages ? 'disabled' : ''} onclick="changeMediaPage(${page + 1})" title="Next Page">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9,18 15,12 9,6"/>
        </svg>
      </button>
    `;
  }

  container.innerHTML = `
    <div class="media-pagination-info">
      Showing <strong>${startItem}–${endItem}</strong> of <strong>${total}</strong> media files
    </div>
    <div class="media-pagination-right">
      <div class="media-limit-selector">
        <span>Show per page:</span>
        <select class="media-limit-select" onchange="changeMediaLimit(this.value)">
          <option value="12" ${limit === 12 ? 'selected' : ''}>12</option>
          <option value="24" ${limit === 24 ? 'selected' : ''}>24</option>
          <option value="48" ${limit === 48 ? 'selected' : ''}>48</option>
          <option value="96" ${limit === 96 ? 'selected' : ''}>96</option>
          <option value="1000" ${limit >= 1000 ? 'selected' : ''}>All</option>
        </select>
      </div>
      ${totalPages > 1 ? `<div class="media-pagination-pages">${pagesHtml}</div>` : ''}
    </div>
  `;
}

function changeMediaPage(page) {
  state.pagination.media.page = page;
  loadMedia();
}
window.changeMediaPage = changeMediaPage;

function changeMediaLimit(newLimit) {
  state.pagination.media.limit = parseInt(newLimit, 10);
  state.pagination.media.page = 1;
  loadMedia();
}
window.changeMediaLimit = changeMediaLimit;

function updateActiveMediaFilters() {
  const container = $('#media-active-filters');
  const clearBtn = $('#media-clear-filters');
  const { subject, type, dateFrom, dateTo, search } = state.mediaFilters;
  
  const hasFilters = subject || type || dateFrom || dateTo || search;
  if (clearBtn) clearBtn.style.display = hasFilters ? 'flex' : 'none';
  if (!container || !hasFilters) {
    if (container) container.innerHTML = '';
    return;
  }

  const pills = [];
  if (subject) {
    const subjectName = $('#media-filter-subject')?.querySelector(`option[value="${subject}"]`)?.textContent || subject;
    pills.push(`<span class="filter-pill">Subject: ${subjectName} <button onclick="clearMediaFilter('subject')">&times;</button></span>`);
  }
  if (type) pills.push(`<span class="filter-pill">Type: ${type} <button onclick="clearMediaFilter('type')">&times;</button></span>`);
  if (dateFrom) pills.push(`<span class="filter-pill">From: ${dateFrom} <button onclick="clearMediaFilter('dateFrom')">&times;</button></span>`);
  if (dateTo) pills.push(`<span class="filter-pill">To: ${dateTo} <button onclick="clearMediaFilter('dateTo')">&times;</button></span>`);
  if (search) pills.push(`<span class="filter-pill">Search: "${search}" <button onclick="clearMediaFilter('search')">&times;</button></span>`);
  
  container.innerHTML = pills.join('');
}

function clearMediaFilter(key) {
  state.mediaFilters[key] = '';
  if (key === 'dateFrom') {
    const el = $('#media-filter-date-from');
    if (el) el.value = '';
  } else if (key === 'dateTo') {
    const el = $('#media-filter-date-to');
    if (el) el.value = '';
  } else if (key === 'search') {
    const searchInput = $('#media-search');
    if (searchInput) searchInput.value = '';
  } else {
    const element = $(`#media-filter-${key}`);
    if (element) element.value = '';
  }
  state.pagination.media.page = 1;
  loadMedia();
}
window.clearMediaFilter = clearMediaFilter;

function showMediaDetail(mediaId) {
  const media = state.media.find(m => m.id === mediaId);
  if (!media) return;

  // Clean up any existing media detail modal before creating a new one
  closeMediaDetailModal();

  const modal = document.createElement('div');
  modal.className = 'modal-overlay active media-detail-modal';
  modal.id = 'media-detail-modal';
  
  const isImage = media.type === 'image';
  const filename = media.original_url ? media.original_url.split('/').pop() : `media_${media.id}`;
  
  const catboxUrl = (media.catbox_status === 'failed') ? '' : (media.backup_url || (media.original_url && media.original_url.includes('catbox') ? media.original_url : ''));
  const streamtapeUrl = media.streamtape_url || (media.streamtape_id ? `https://streamta.pe/e/${media.streamtape_id}` : (media.original_url && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(media.original_url) ? media.original_url : ''));
  const posterUrl = media.thumb_url || '';

  const isStreamtapeReady = Boolean(media.streamtape_status === 'ready' || streamtapeUrl);
  const isCatboxReady = Boolean(media.catbox_status === 'ready' || (media.catbox_status !== 'failed' && catboxUrl));
  const hasLocalBackup = Boolean(media.local_path && media.local_path.trim());
  const isVideo = media.type === 'video';
  const isDualFailed = isVideo && !isStreamtapeReady && !isCatboxReady;
  const isStreamtapeOnlyFailed = isVideo && !isStreamtapeReady && isCatboxReady;
  const isCatboxOnlyFailed = isVideo && isStreamtapeReady && !isCatboxReady;

  let previewHtml = '';
  const watermarkImg = window.MediaWatermark ? MediaWatermark.renderHtml('') : '';
  const watermarkVid = window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--video') : '';
  if (isImage) {
    previewHtml = `
      <div style="position: relative; display: inline-flex; max-width: 100%; border-radius: 8px; overflow: hidden;">
        <img src="${media.original_url}" alt="${filename}" style="max-width: 100%; max-height: 480px; object-fit: contain; border-radius: 8px; display: block;">
        ${watermarkImg}
      </div>
    `;
  } else if (isDualFailed) {
    previewHtml = `
      <div id="admin-player-container-${media.id}" style="width: 100%; background: #000; border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center; position: relative;">
        ${posterUrl 
          ? `<img src="${posterUrl}" alt="First frame poster" style="width: 100%; max-height: 380px; object-fit: contain; display: block; opacity: 0.9;">`
          : `<div style="height: 240px; display: flex; align-items: center; justify-content: center; color: #94a3b8; font-size: 13px;">No video preview available</div>`
        }
        <div style="width: 100%; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; padding: 10px 14px; background: rgba(185, 28, 28, 0.95); color: #fff; font-size: 12px; gap: 8px;">
          <span style="display: flex; align-items: center; gap: 6px;">
            <span>⚠️</span>
            <span><strong>Upload Failed:</strong> Streamtape & Catbox failed after 3 retries.${hasLocalBackup ? '' : ' No local copy saved; please re-upload.'}</span>
          </span>
          ${hasLocalBackup ? `
            <div style="display: flex; gap: 6px;">
              <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${media.id}, 'streamtape')" style="background: rgba(255,255,255,0.2); color: #fff; border: 1px solid rgba(255,255,255,0.4); padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 11px;">
                ⚡ Retry Streamtape
              </button>
              <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${media.id}, 'catbox')" style="background: rgba(255,255,255,0.2); color: #fff; border: 1px solid rgba(255,255,255,0.4); padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 11px;">
                📁 Retry Catbox
              </button>
              <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${media.id}, 'all')" style="background: #fff; color: #b91c1c; font-weight: 600; border: none; padding: 4px 10px; border-radius: 4px; cursor: pointer; font-size: 11px;">
                ↻ Retry Both
              </button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  } else {
    // Video: At least one provider succeeded
    if (catboxUrl) {
      previewHtml = `
        <div id="admin-player-container-${media.id}" style="width: 100%; background: #000; border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center;">
          <div style="position: relative; width: 100%; display: flex; align-items: center; justify-content: center;">
            <video 
              id="admin-preview-video" 
              src="${catboxUrl}" 
              ${posterUrl ? `poster="${posterUrl}"` : ''} 
              controls 
              playsinline 
              onerror="handleAdminVideoPlaybackError(${media.id}, '${streamtapeUrl ? 'streamtape' : ''}', ${hasLocalBackup})"
              style="width: 100%; max-height: 400px; object-fit: contain; background: #000; display: block;"
            ></video>
            ${watermarkVid}
          </div>
          <div style="width: 100%; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; padding: 8px 12px; background: rgba(15,23,42,0.9); border-top: 1px solid rgba(255,255,255,0.1); font-size: 11px; gap: 8px;">
            <span style="color: #10b981; font-weight: 500; display: flex; align-items: center; gap: 4px;">
              <span>✓ Default Player: Catbox.moe (Direct MP4)</span>
            </span>
            <div style="display: flex; gap: 6px; align-items: center;">
              ${streamtapeUrl ? `
                <button type="button" class="btn btn-sm" onclick="switchAdminMediaPreview(${media.id}, 'streamtape')" style="font-size: 11px; padding: 4px 10px; background: #1e293b; color: #fff; border: 1px solid rgba(255,255,255,0.25); border-radius: 4px; cursor: pointer;">
                  ⚡ Switch to Streamtape Embed
                </button>
              ` : `
                <span style="color: #ef4444; font-size: 11px; margin-right: 4px;">⚠️ Streamtape failed</span>
                <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${media.id}, 'streamtape')" style="font-size: 11px; padding: 4px 8px; background: #7f1d1d; color: #fff; border: 1px solid #ef4444; border-radius: 4px; cursor: pointer;">
                  ↻ Replicate to Streamtape
                </button>
              `}
            </div>
          </div>
        </div>
      `;
    } else if (streamtapeUrl) {
      previewHtml = `
        <div id="admin-player-container-${media.id}" style="width: 100%; background: #000; border-radius: 8px; overflow: hidden;">
          <div style="position: relative; width: 100%;">
            <iframe src="${streamtapeUrl}" width="100%" height="400" frameborder="0" allowfullscreen style="border-radius: 8px; background: #000; display: block; width: 100%; border: none;"></iframe>
            ${watermarkVid}
          </div>
          <div style="width: 100%; display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: rgba(15,23,42,0.9); border-top: 1px solid rgba(255,255,255,0.1); font-size: 11px;">
            <span style="color: #94a3b8;">⚡ Player: Streamtape</span>
            <div style="display: flex; align-items: center; gap: 6px;">
              <span style="color: #ef4444; font-size: 11px;">⚠️ Catbox.moe failed</span>
              <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${media.id}, 'catbox', ${hasLocalBackup})" style="font-size: 11px; padding: 4px 8px; background: #7f1d1d; color: #fff; border: 1px solid #ef4444; border-radius: 4px; cursor: pointer;">
                ↻ ${hasLocalBackup ? 'Retry Catbox' : 'Retry Catbox (Upload from PC)'}
              </button>
            </div>
          </div>
        </div>
      `;
    } else {
      previewHtml = `<div style="position: relative; width: 100%;"><video src="${media.original_url}" ${posterUrl ? `poster="${posterUrl}"` : ''} controls style="width: 100%; max-height: 400px; object-fit: contain; display: block;"></video>${watermarkVid}</div>`;
    }
  }

  modal.innerHTML = `
    <div class="modal-content">
      <div class="modal-header">
        <h2>Media Detail</h2>
        <button type="button" class="btn btn-ghost btn-icon modal-close" data-close="media-detail-modal" onclick="closeMediaDetailModal()" aria-label="Close modal">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
      <div class="modal-body">
        <div class="media-detail-preview">
          ${previewHtml}
        </div>
        <div class="media-detail-info">
          <h3>${filename}</h3>
          <div class="media-detail-meta">
            <div class="media-detail-meta-item">
              <span class="media-detail-meta-label">Subject</span>
              <span class="media-detail-meta-value">${media.subject_name || 'Unknown'}</span>
            </div>
            <div class="media-detail-meta-item">
              <span class="media-detail-meta-label">Type</span>
              <span class="media-detail-meta-value">${media.type}</span>
            </div>
            <div class="media-detail-meta-item">
              <span class="media-detail-meta-label">Size</span>
              <span class="media-detail-meta-value">${formatFileSize(media.file_size)}</span>
            </div>
            <div class="media-detail-meta-item">
              <span class="media-detail-meta-label">Dimensions</span>
              <span class="media-detail-meta-value">${media.width || '?'} × ${media.height || '?'}</span>
            </div>
            <div class="media-detail-meta-item">
              <span class="media-detail-meta-label">Created</span>
              <span class="media-detail-meta-value">${formatDate(media.created_at)}</span>
            </div>
            
            ${isVideo ? `
              <!-- Streamtape Provider Status & URL / Retry Row -->
              <div class="media-detail-meta-item" style="grid-column: span 2; padding: 10px 12px; border-radius: 6px; background: ${isStreamtapeReady ? 'rgba(16, 185, 129, 0.08)' : 'rgba(239, 68, 68, 0.08)'}; border: 1px solid ${isStreamtapeReady ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.35)'};">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                  <span class="media-detail-meta-label" style="font-weight: 600; color: ${isStreamtapeReady ? '#10b981' : '#ef4444'}; display: flex; align-items: center; gap: 4px;">
                    ⚡ Streamtape (Primary Embed)
                  </span>
                  ${isStreamtapeReady ? `
                    <span style="font-size: 11px; color: #10b981; font-weight: 600;">✓ Ready</span>
                  ` : (isCatboxReady || hasLocalBackup) ? `
                    <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${media.id}, 'streamtape')" style="font-size: 11px; padding: 3px 8px; background: #ef4444; color: #fff; border: none; border-radius: 4px; cursor: pointer;">
                      ↻ Replicate from Catbox
                    </button>
                  ` : `
                    <span style="font-size: 11px; color: #ef4444; font-weight: 600;">✗ Failed</span>
                  `}
                </div>
                ${streamtapeUrl ? `
                  <span class="media-detail-meta-value" style="word-break: break-all; font-size: 11px; margin-top: 5px; display: block;">
                    <a href="${streamtapeUrl}" target="_blank" rel="noopener noreferrer" style="color: #60a5fa; text-decoration: underline;">${streamtapeUrl}</a>
                  </span>
                ` : `
                  <span style="font-size: 11px; color: #f87171; display: block; margin-top: 5px;">${isCatboxReady ? 'Failed after 3 retries. Click above to replicate directly from Catbox.moe.' : 'Failed after 3 retries with no cloud source available.'}</span>
                `}
              </div>

              <!-- Catbox Provider Status & URL / Retry Row -->
              <div class="media-detail-meta-item" style="grid-column: span 2; padding: 10px 12px; border-radius: 6px; background: ${isCatboxReady ? 'rgba(16, 185, 129, 0.08)' : 'rgba(239, 68, 68, 0.08)'}; border: 1px solid ${isCatboxReady ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.35)'};">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                  <span class="media-detail-meta-label" style="font-weight: 600; color: ${isCatboxReady ? '#10b981' : '#ef4444'}; display: flex; align-items: center; gap: 4px;">
                    📁 Catbox.moe (Direct MP4 / Backup)
                  </span>
                  ${isCatboxReady ? `
                    <span style="font-size: 11px; color: #10b981; font-weight: 600;">✓ Ready</span>
                  ` : `
                    <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${media.id}, 'catbox', ${hasLocalBackup})" style="font-size: 11px; padding: 3px 8px; background: #ef4444; color: #fff; border: none; border-radius: 4px; cursor: pointer;">
                      ↻ ${hasLocalBackup ? 'Retry Catbox' : 'Upload to Catbox from PC'}
                    </button>
                  `}
                </div>
                ${catboxUrl ? `
                  <span class="media-detail-meta-value" style="word-break: break-all; font-size: 11px; margin-top: 5px; display: block;">
                    <a href="${catboxUrl}" target="_blank" rel="noopener noreferrer" style="color: #60a5fa; text-decoration: underline;">${catboxUrl}</a>
                  </span>
                ` : `
                  <span style="font-size: 11px; color: #f87171; display: block; margin-top: 5px;">${hasLocalBackup ? 'Failed after 3 retries during upload. Click the retry button to re-attempt upload.' : 'Failed after 3 retries. Streamtape does not provide a direct download link — click above to select and upload the video from your computer.'}</span>
                `}
              </div>
            ` : `
              <div class="media-detail-meta-item" style="grid-column: span 2;">
                <span class="media-detail-meta-label">Image URL</span>
                <span class="media-detail-meta-value" style="word-break: break-all; font-size: 11px;">
                  <a href="${media.original_url}" target="_blank" rel="noopener noreferrer" style="color: #60a5fa; text-decoration: underline;">${media.original_url}</a>
                </span>
              </div>
            `}

            ${posterUrl ? `
              <div class="media-detail-meta-item" style="grid-column: span 2;">
                <span class="media-detail-meta-label">Poster / First Frame Thumbnail URL (ImgLink)</span>
                <span class="media-detail-meta-value" style="word-break: break-all; font-size: 11px;">
                  <a href="${posterUrl}" target="_blank" rel="noopener noreferrer" style="color: #60a5fa; text-decoration: underline;">${posterUrl}</a>
                </span>
              </div>
            ` : ''}
          </div>
        </div>
      </div>
      <div class="modal-footer">
        ${isDualFailed && hasLocalBackup ? `
          <button class="btn btn-primary btn-sm" onclick="retryMediaUpload(${media.id}, 'all')" style="margin-right: auto;">
            ↻ Retry Both Providers
          </button>
        ` : ''}
        <button type="button" class="btn btn-ghost" onclick="closeMediaDetailModal()">Close</button>
        <button type="button" class="btn btn-danger" onclick="deleteMedia(${media.id}); closeMediaDetailModal()">Delete</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeMediaDetailModal();
  });
  
  modal.querySelector('.modal-close')?.addEventListener('click', (e) => {
    e.preventDefault();
    closeMediaDetailModal();
  });
}
window.showMediaDetail = showMediaDetail;

async function retryMediaUpload(mediaId, provider = 'all', hasLocalBackup = false) {
  const btn = event?.currentTarget;

  // When retrying Catbox in cloud mode (no local server copy), open local file picker dialog
  if (provider === 'catbox' && !hasLocalBackup) {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'video/mp4,video/webm,video/quicktime,video/*';
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;

      let originalBtnHtml = '';
      if (btn) {
        originalBtnHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = `<span style="display:inline-block; width:10px; height:10px; border:2px solid currentColor; border-top-color:transparent; border-radius:50%; animation:spin 0.6s linear infinite; margin-right:4px;"></span> Uploading...`;
      }

      showToast(`Uploading "${file.name}" to Catbox.moe (up to 3 retries)...`, 'info');
      try {
        const formData = new FormData();
        formData.append('provider', 'catbox');
        formData.append('file', file);

        const headers = {};
        if (state.user?.token) {
          headers['Authorization'] = `Bearer ${state.user.token}`;
        }

        const resp = await fetch(`/api/admin/media/${mediaId}/retry-upload`, {
          method: 'POST',
          headers,
          credentials: 'include',
          body: formData
        });
        const res = await resp.json().catch(() => ({}));

        if (resp.ok && res && res.success) {
          showToast(res.message || 'Uploaded to Catbox.moe successfully!', 'success');
          if (res.media) {
            const idx = state.media.findIndex(m => m.id === mediaId);
            if (idx !== -1) state.media[idx] = res.media;
          }
          closeMediaDetailModal();
          showMediaDetail(mediaId);
          renderMedia();
        } else {
          throw new Error(res?.error || 'Catbox upload failed after 3 attempts');
        }
      } catch (err) {
        showToast('Catbox upload error: ' + err.message, 'error');
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = originalBtnHtml;
        }
      }
    };
    fileInput.click();
    return;
  }

  let originalBtnHtml = '';
  if (btn) {
    originalBtnHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span style="display:inline-block; width:10px; height:10px; border:2px solid currentColor; border-top-color:transparent; border-radius:50%; animation:spin 0.6s linear infinite; margin-right:4px;"></span> Retrying...`;
  }

  showToast(`Retrying ${provider === 'all' ? 'both providers' : provider} upload (up to 3 attempts)...`, 'info');

  try {
    const res = await api(`/api/admin/media/${mediaId}/retry-upload`, {
      method: 'POST',
      body: JSON.stringify({ provider })
    });

    if (res && res.success) {
      showToast(res.message || 'Upload retry succeeded!', 'success');
      if (res.media) {
        const idx = state.media.findIndex(m => m.id === mediaId);
        if (idx !== -1) {
          state.media[idx] = res.media;
        }
      }
      closeMediaDetailModal();
      showMediaDetail(mediaId);
      renderMedia();
    } else {
      showToast(res?.error || 'Retry upload failed after 3 attempts', 'error');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalBtnHtml;
      }
    }
  } catch (err) {
    showToast('Retry error: ' + err.message, 'error');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
    }
  }
}
window.retryMediaUpload = retryMediaUpload;

function switchAdminMediaPreview(mediaId, target) {
  const media = state.media.find(m => m.id === mediaId);
  if (!media) return;
  const container = document.getElementById(`admin-player-container-${mediaId}`);
  if (!container) return;

  const catboxUrl = (media.catbox_status === 'failed') ? '' : (media.backup_url || (media.original_url && media.original_url.includes('catbox') ? media.original_url : ''));
  const streamtapeUrl = media.streamtape_url || (media.streamtape_id ? `https://streamta.pe/e/${media.streamtape_id}` : (media.original_url && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(media.original_url) ? media.original_url : ''));
  const posterUrl = media.thumb_url || '';
  const hasLocalBackup = Boolean(media.local_path && media.local_path.trim());

  const watermarkVid = window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--video') : '';
  if (target === 'streamtape') {
    container.innerHTML = `
      <div style="position: relative; width: 100%;">
        <iframe src="${streamtapeUrl}" width="100%" height="400" frameborder="0" allowfullscreen style="border-radius: 8px; background: #000; display: block; width: 100%; border: none;"></iframe>
        ${watermarkVid}
      </div>
      <div style="width: 100%; display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: rgba(15,23,42,0.9); border-top: 1px solid rgba(255,255,255,0.1); font-size: 11px;">
        <span style="color: #94a3b8;">⚡ Player: Streamtape</span>
        ${catboxUrl ? `
          <button type="button" class="btn btn-sm" onclick="switchAdminMediaPreview(${mediaId}, 'catbox')" style="font-size: 11px; padding: 4px 10px; background: #1e293b; color: #fff; border: 1px solid rgba(255,255,255,0.25); border-radius: 4px; cursor: pointer;">
            📁 Switch to Catbox.moe
          </button>
        ` : `
          <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${mediaId}, 'catbox', ${hasLocalBackup})" style="font-size: 11px; padding: 4px 8px; background: #7f1d1d; color: #fff; border: 1px solid #ef4444; border-radius: 4px; cursor: pointer;">
            ↻ ${hasLocalBackup ? 'Retry Catbox' : 'Retry Catbox (Upload from PC)'}
          </button>
        `}
      </div>
    `;
  } else {
    container.innerHTML = `
      <div style="position: relative; width: 100%;">
        <video 
          id="admin-preview-video" 
          src="${catboxUrl}" 
          ${posterUrl ? `poster="${posterUrl}"` : ''} 
          controls 
          autoplay 
          playsinline 
          onerror="handleAdminVideoPlaybackError(${mediaId}, '${streamtapeUrl ? 'streamtape' : ''}', ${hasLocalBackup})"
          style="width: 100%; max-height: 400px; object-fit: contain; background: #000; display: block;"
        ></video>
        ${watermarkVid}
      </div>
      <div style="width: 100%; display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: rgba(15,23,42,0.9); border-top: 1px solid rgba(255,255,255,0.1); font-size: 11px;">
        <span style="color: #10b981; font-weight: 500; display: flex; align-items: center; gap: 4px;">
          <span>✓ Default Player: Catbox.moe (Direct MP4)</span>
        </span>
        ${streamtapeUrl ? `
          <button type="button" class="btn btn-sm" onclick="switchAdminMediaPreview(${mediaId}, 'streamtape')" style="font-size: 11px; padding: 4px 10px; background: #1e293b; color: #fff; border: 1px solid rgba(255,255,255,0.25); border-radius: 4px; cursor: pointer;">
            ⚡ Switch to Streamtape Embed
          </button>
        ` : ''}
      </div>
    `;
  }
}
window.switchAdminMediaPreview = switchAdminMediaPreview;

function handleAdminVideoPlaybackError(mediaId, fallbackTarget = '', hasLocalBackup = false) {
  const container = document.getElementById(`admin-player-container-${mediaId}`);
  if (!container) return;
  if (container.querySelector('.video-playback-error-banner')) return;

  const banner = document.createElement('div');
  banner.className = 'video-playback-error-banner';
  banner.style.cssText = 'width: 100%; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; padding: 8px 12px; background: rgba(185, 28, 28, 0.92); color: #fff; font-size: 11px; gap: 8px;';
  banner.innerHTML = `
    <span>⚠️ Catbox video failed to play (empty/unsupported file).</span>
    <div style="display: flex; gap: 6px; align-items: center;">
      ${fallbackTarget === 'streamtape' ? `
        <button type="button" class="btn btn-sm" onclick="switchAdminMediaPreview(${mediaId}, 'streamtape')" style="font-size: 11px; padding: 3px 8px; background: #fff; color: #b91c1c; font-weight: 600; border: none; border-radius: 4px; cursor: pointer;">
          ⚡ Play via Streamtape
        </button>
      ` : ''}
      <button type="button" class="btn btn-sm" onclick="retryMediaUpload(${mediaId}, 'catbox', ${Boolean(hasLocalBackup)})" style="font-size: 11px; padding: 3px 8px; background: rgba(255,255,255,0.2); color: #fff; border: 1px solid rgba(255,255,255,0.4); border-radius: 4px; cursor: pointer;">
        ↻ Retry Catbox from PC
      </button>
    </div>
  `;
  container.appendChild(banner);
}
window.handleAdminVideoPlaybackError = handleAdminVideoPlaybackError;

async function deleteMedia(mediaId) {
  if (!confirm('Are you sure you want to delete this media? This action cannot be undone.')) return;
  
  try {
    const res = await api(`/api/admin/media/${mediaId}`, { method: 'DELETE' });
    const toastType = (res && res.cloud_deleted === false) ? 'warning' : 'success';
    showToast(res.message || 'Media deleted successfully', toastType);
    loadMedia();
    loadStats();
  } catch (err) {
    showToast('Failed to delete media: ' + err.message, 'error');
  }
}
window.deleteMedia = deleteMedia;

async function bulkDeleteMedia() {
  const ids = Array.from(state.selection.media);
  if (ids.length === 0) return;
  
  if (!confirm(`Are you sure you want to delete ${ids.length} media item(s)? This action cannot be undone.`)) return;
  
  try {
    await api('/api/admin/media/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids })
    });
    showToast(`${ids.length} media item(s) deleted successfully`, 'success');
    state.selection.media.clear();
    updateBulkActionBar('media');
    loadMedia();
    loadStats();
  } catch (err) {
    showToast('Failed to delete media: ' + err.message, 'error');
  }
}

// Subject Selector Modal for Bulk Move
function closeSubjectSelectorModal() {
  const modal = document.getElementById('subject-selector-modal');
  if (modal) {
    modal.classList.remove('active');
    setTimeout(() => modal.remove(), 200);
  }
}
window.closeSubjectSelectorModal = closeSubjectSelectorModal;

async function showSubjectSelector(mediaIds) {
  // Remove existing modal if any
  closeSubjectSelectorModal();

  // Create modal
  const modal = document.createElement('div');
  modal.className = 'modal-overlay active';
  modal.id = 'subject-selector-modal';
  
  // Load subjects for dropdown
  let subjectsHtml = '';
  try {
    const response = await fetch('/api/admin/subjects?minimal=1', {
      headers: { 'Authorization': 'Bearer ' + (localStorage.getItem('admin_token') || localStorage.getItem('token') || state.user?.token) }
    });
    const data = await response.json();
    subjectsHtml = data.subjects?.map(s => 
      `<option value="${s.id}">${escapeHtml(s.name)}</option>`
    ).join('') || '';
  } catch (err) {
    console.error('Failed to load subjects:', err);
  }
  
  modal.innerHTML = `
    <div class="modal-content" style="max-width: 440px;">
      <div class="modal-header">
        <h3 class="modal-title" style="margin: 0; font-size: 1.1rem;">Move ${mediaIds.length} Media Item${mediaIds.length === 1 ? '' : 's'} to Subject</h3>
        <button class="btn btn-ghost btn-sm btn-icon" onclick="closeSubjectSelectorModal()">&times;</button>
      </div>
      <div class="modal-body" style="padding: var(--space-5) var(--space-6);">
        <div class="form-group" style="display: flex; flex-direction: column; gap: var(--space-2);">
          <label class="form-label" style="font-weight: 500; font-size: var(--text-sm);">Select Subject</label>
          <select id="bulk-move-subject-select" class="form-select" style="width: 100%; padding: 8px 12px; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--surface-1); color: var(--text);">
            <option value="">Choose a subject...</option>
            ${subjectsHtml}
          </select>
        </div>
      </div>
      <div class="modal-actions" style="display: flex; justify-content: flex-end; gap: var(--space-3); padding: var(--space-4) var(--space-6); border-top: 1px solid var(--border);">
        <button class="btn btn-ghost" onclick="closeSubjectSelectorModal()">Cancel</button>
        <button class="btn btn-primary" onclick="executeBulkMove([${mediaIds.join(',')}])">Move</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeSubjectSelectorModal();
  });
}
window.showSubjectSelector = showSubjectSelector;

async function executeBulkMove(mediaIds) {
  const subjectId = document.getElementById('bulk-move-subject-select')?.value;
  
  if (!subjectId) {
    showToast('Please select a subject', 'error');
    return;
  }
  
  try {
    showLoading(true);
    
    const response = await fetch('/api/admin/media/bulk-move', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (localStorage.getItem('admin_token') || localStorage.getItem('token') || state.user?.token)
      },
      body: JSON.stringify({ ids: mediaIds, subject_id: parseInt(subjectId) })
    });
    
    if (!response.ok) throw new Error('Bulk move failed');
    
    const result = await response.json();
    showToast(`Successfully moved ${result.affected || result.moved || mediaIds.length} media item${mediaIds.length === 1 ? '' : 's'}`, 'success');
    
    closeSubjectSelectorModal();
    state.selection.media.clear();
    updateBulkActionBar('media');
    loadMedia();
  } catch (err) {
    console.error('Bulk move error:', err);
    showToast(err.message || 'Failed to move media', 'error');
  } finally {
    showLoading(false);
  }
}
window.executeBulkMove = executeBulkMove;

// Escape HTML to prevent XSS
function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function formatFileSize(bytes) {
  if (!bytes) return 'Unknown';
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(2) + ' ' + sizes[i];
}

// ─── User Detail Modal ───────────────────────────────────
let currentUserDetail = null;

function openUserDetail(userId) {
  currentUserDetail = userId;
  openModal('user-detail-modal');
  loadUserDetail(userId);
  switchUserTab('profile');
}

async function loadUserDetail(userId) {
  try {
    const user = await api(`/api/admin/users/${userId}/detail`);
    currentUserDetail = user;
    
    // Avatar and clean letter fallback
    const avatarImg = document.getElementById('user-detail-avatar');
    const avatarFallback = document.getElementById('user-detail-avatar-fallback');
    const initial = (user.username || 'U').charAt(0).toUpperCase();
    
    avatarFallback.textContent = initial;
    if (user.avatar_url && !user.avatar_url.includes('default.jpg')) {
      avatarImg.src = user.avatar_url;
      avatarImg.style.display = 'block';
      avatarFallback.style.display = 'none';
      avatarImg.onerror = () => {
        avatarImg.style.display = 'none';
        avatarFallback.style.display = 'flex';
      };
    } else {
      avatarImg.style.display = 'none';
      avatarFallback.style.display = 'flex';
    }
    
    // Profile info
    document.getElementById('user-detail-username').textContent = user.username || 'User';
    document.getElementById('user-detail-email').textContent = user.email || 'No email provided';
    
    // Role badge
    const roleBadge = document.getElementById('user-detail-role');
    roleBadge.textContent = user.is_admin ? 'Admin' : 'User';
    roleBadge.className = `badge ${user.is_admin ? 'admin' : 'user'}`;
    
    // Status badge
    const statusBadge = document.getElementById('user-detail-status');
    const statusText = user.status || (user.is_active ? 'active' : 'inactive');
    statusBadge.textContent = statusText;
    statusBadge.className = `badge ${statusText}`;
    
    // Details stats
    document.getElementById('user-detail-joined').textContent = formatDate(user.created_at);
    document.getElementById('user-detail-last-login').textContent = user.last_login ? formatDate(user.last_login) : 'Never';
    document.getElementById('user-detail-media-count').textContent = user.media_count || 0;
    document.getElementById('user-detail-subjects-count').textContent = user.subjects_count || 0;
    
    // Update action buttons
    updateUserActionButtons(user);
    
    // Reset to profile tab
    switchUserTab('profile');
  } catch (err) {
    showToast('Failed to load user details: ' + err.message, 'error');
    closeModal('user-detail-modal');
  }
}

function updateUserActionButtons(user) {
  // Role button
  const roleBtn = document.getElementById('user-action-role');
  const roleText = document.getElementById('user-action-role-text');
  roleText.textContent = user.is_admin ? 'Demote to User' : 'Make Admin';
  roleBtn.onclick = () => changeUserRole(user.id, !user.is_admin);
  
  // Ban button
  const banBtn = document.getElementById('user-action-ban');
  const banText = document.getElementById('user-action-ban-text');
  const isBanned = user.status === 'banned';
  banText.textContent = isBanned ? 'Unban User' : 'Ban User';
  banBtn.onclick = () => toggleUserBan(user.id, !isBanned);
  
  // Impersonate button
  const impersonateBtn = document.getElementById('user-action-impersonate');
  impersonateBtn.onclick = () => impersonateUser(user.id);
  
  // Delete button
  const deleteBtn = document.getElementById('user-action-delete');
  deleteBtn.onclick = () => {
    if (confirm(`Are you sure you want to delete user "${user.username}"? This action cannot be undone.`)) {
      deleteUser(user.id);
    }
  };
}

async function changeUserRole(userId, makeAdmin) {
  try {
    await api(`/api/admin/users/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ is_admin: makeAdmin })
    });
    showToast(`User role updated to ${makeAdmin ? 'Admin' : 'User'}`, 'success');
    loadUserDetail(userId);
    loadUsers();
  } catch (err) {
    showToast('Failed to update role: ' + err.message, 'error');
  }
}

async function toggleUserBan(userId, ban) {
  try {
    await api(`/api/admin/users/${userId}/ban`, {
      method: 'PATCH',
      body: JSON.stringify({ banned: ban })
    });
    showToast(ban ? 'User banned' : 'User unbanned', 'success');
    loadUserDetail(userId);
    loadUsers();
  } catch (err) {
    showToast('Failed to update ban status: ' + err.message, 'error');
  }
}

async function impersonateUser(userId) {
  try {
    const data = await api(`/api/admin/users/${userId}/impersonate`, {
      method: 'POST'
    });
    // Store impersonation token
    localStorage.setItem('impersonate_token', data.token);
    showToast(`Now impersonating ${data.user.username}. Opening site...`, 'success');
    window.open('/', '_blank');
  } catch (err) {
    showToast('Failed to impersonate user: ' + err.message, 'error');
  }
}

async function deleteUser(userId) {
  try {
    await api(`/api/admin/users/${userId}`, {
      method: 'DELETE'
    });
    showToast('User deleted successfully', 'success');
    closeModal('user-detail-modal');
    loadUsers();
  } catch (err) {
    showToast('Failed to delete user: ' + err.message, 'error');
  }
}

// User Detail Tabs
function switchUserTab(tabName) {
  // Update tab buttons
  document.querySelectorAll('.user-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.tab === tabName);
  });
  
  // Update tab content
  document.querySelectorAll('.user-tab-content').forEach(content => {
    content.classList.remove('active');
  });
  const target = document.getElementById(`user-tab-${tabName}`);
  if (target) target.classList.add('active');

  // Dynamically load tab data
  if (currentUserDetail) {
    const uid = typeof currentUserDetail === 'object' ? currentUserDetail.id : currentUserDetail;
    if (tabName === 'activity') {
      loadUserActivity(uid);
    } else if (tabName === 'media') {
      loadUserMedia(uid);
    } else if (tabName === 'subjects') {
      loadUserSubjects(uid);
    } else if (tabName === 'messages') {
      loadUserMessages(uid);
    }
  }
}

let userActivityState = {
  userId: null,
  filter: 'all',
  offset: 0,
  limit: 30,
  items: [],
};

function renderUserActivityFilters(counts = {}, activeFilter = 'all', userId) {
  const filtersEl = document.getElementById('user-activity-filters');
  if (!filtersEl) return;
  const defs = [
    ['all', 'All'],
    ['auth', 'Auth'],
    ['subjects', 'Subjects'],
    ['media', 'Media'],
    ['engagement', 'Engagement'],
    ['alerts', 'Alerts'],
  ];
  filtersEl.innerHTML = defs.map(([key, label]) => {
    const isActive = key === activeFilter;
    const count = Number(counts[key] || 0);
    const activeStyle = isActive
      ? 'background: var(--color-primary, #e74c3c); color: #fff; border-color: transparent;'
      : 'background: rgba(148,163,184,0.12); color: inherit; border: 1px solid var(--border, #cbd5e1);';
    return `<button type="button" class="btn btn-sm" style="padding:4px 10px;font-size:0.78rem;border-radius:999px;cursor:pointer;${activeStyle}" onclick="loadUserActivity(${Number(userId)}, '${key}', false)">${label} (${count})</button>`;
  }).join('');
}

function buildActivityMetaPills(activity) {
  const meta = activity?.meta || {};
  const pills = [];
  const pillStyle = 'display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:0.72rem;background:rgba(148,163,184,0.16);color:#475569;margin-right:4px;margin-top:4px;';

  if (meta.ip_address) {
    pills.push(`<span style="${pillStyle}">IP: ${escapeHtml(meta.ip_address)}</span>`);
  }
  if (meta.device) {
    pills.push(`<span style="${pillStyle}">${escapeHtml(meta.device)}</span>`);
  }
  if (meta.status) {
    const statusColor = (meta.status === 'hidden' || meta.status === 'unreviewed' || meta.status === 'hold')
      ? 'background:rgba(239,68,68,0.14);color:#b91c1c;'
      : 'background:rgba(16,185,129,0.14);color:#047857;';
    pills.push(`<span style="${pillStyle}${statusColor}">${escapeHtml(meta.status)}</span>`);
  }
  if (meta.face_status && meta.face_status !== 'no_avatar') {
    const pct = meta.similarity_percent != null ? ` ${meta.similarity_percent}%` : '';
    const faceWarn = /flag|duplicate|mismatch|fail/i.test(meta.face_status);
    const faceStyle = faceWarn ? 'background:rgba(245,158,11,0.16);color:#b45309;' : '';
    pills.push(`<span style="${pillStyle}${faceStyle}">Face: ${escapeHtml(meta.face_status)}${escapeHtml(pct)}</span>`);
  }
  if (meta.slug && /^[-a-z0-9]+$/i.test(meta.slug)) {
    pills.push(`<a href="/s/${encodeURIComponent(meta.slug)}" target="_blank" rel="noopener" style="${pillStyle}color:#2563eb;text-decoration:none;">View profile ↗</a>`);
  }
  return pills.length ? `<div style="display:flex;flex-wrap:wrap;gap:2px;margin-top:2px;">${pills.join('')}</div>` : '';
}

async function loadUserActivity(userId, filter = 'all', append = false) {
  const container = document.getElementById('user-activity-list');
  const paginationEl = document.getElementById('user-activity-pagination');
  if (!container) return;

  if (!append) {
    userActivityState = { userId, filter, offset: 0, limit: 30, items: [] };
    container.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading activity...</p></div>';
    if (paginationEl) paginationEl.innerHTML = '';
  }

  const reqOffset = append ? userActivityState.offset : 0;
  try {
    const params = new URLSearchParams({
      filter,
      limit: String(userActivityState.limit),
      offset: String(reqOffset),
    });
    const data = await api(`/api/admin/users/${encodeURIComponent(userId)}/activity?${params.toString()}`);

    renderUserActivityFilters(data.counts || {}, data.filter || filter, userId);

    const newItems = Array.isArray(data.activities) ? data.activities : [];
    userActivityState.items = append ? [...userActivityState.items, ...newItems] : newItems;
    userActivityState.offset = userActivityState.items.length;

    if (userActivityState.items.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding: 36px 20px; text-align: center;">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2">
            <circle cx="12" cy="12" r="10"/>
            <polyline points="12 6 12 12 16 14"/>
          </svg>
          <h3 style="margin-top: 10px; font-size: 1rem; color: #475569;">No Activity Found</h3>
          <p style="color: #94a3b8; font-size: 0.85rem;">No events match this filter yet.</p>
        </div>`;
      if (paginationEl) paginationEl.innerHTML = '';
      return;
    }

    container.innerHTML = userActivityState.items.map(activity => `
      <div class="activity-item">
        <div class="activity-icon">
          ${getActivitySvg(activity.type)}
        </div>
        <div class="activity-content">
          <div class="activity-text">${escapeHtml(activity.description)}</div>
          ${buildActivityMetaPills(activity)}
          <div class="activity-time">${formatDate(activity.created_at)}</div>
        </div>
      </div>
    `).join('');

    if (paginationEl) {
      if (data.has_more) {
        paginationEl.innerHTML = `<button type="button" class="btn btn-secondary btn-sm" onclick="loadUserActivity(${Number(userId)}, '${escapeHtml(data.filter || filter)}', true)">Load More (${userActivityState.items.length} of ${Number(data.total || userActivityState.items.length)})</button>`;
      } else {
        paginationEl.innerHTML = `<span style="font-size:0.78rem;color:#94a3b8;">Showing all ${userActivityState.items.length} of ${Number(data.total || userActivityState.items.length)} event(s)</span>`;
      }
    }
  } catch (err) {
    if (!append) {
      container.innerHTML = `<div class="error-state"><p>Failed to load activity</p></div>`;
    } else if (typeof showToast === 'function') {
      showToast('Failed to load more activity', 'error');
    }
  }
}

window.loadUserActivity = loadUserActivity;

function getActivitySvg(type) {
  switch (type) {
    case 'signup':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>`;
    case 'login':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>`;
    case 'password_reset_request':
    case 'password_reset_used':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#d97706" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
    case 'subject_create':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`;
    case 'media_upload':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#9333ea" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;
    case 'like':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#e11d48" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;
    case 'comment':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0284c7" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
    case 'subject_follow':
    case 'user_follow':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0d9488" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><polyline points="17 11 19 13 23 9"/></svg>`;
    case 'share':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#4f46e5" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`;
    case 'face_alert':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#dc2626" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
    case 'profile_update':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#d97706" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
    default:
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;
  }
}

async function loadUserMedia(userId) {
  const container = document.getElementById('user-media-grid');
  container.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading media...</p></div>';
  
  try {
    const data = await api(`/api/admin/users/${userId}/media`);
    
    if (!data.media || data.media.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1; padding: 36px 20px; text-align: center;">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
            <circle cx="8.5" cy="8.5" r="1.5"/>
            <polyline points="21 15 16 10 5 21"/>
          </svg>
          <h3 style="margin-top: 10px; font-size: 1rem; color: #475569;">No Media Uploaded</h3>
          <p style="color: #94a3b8; font-size: 0.85rem;">User has not uploaded any photos or videos yet</p>
        </div>`;
      return;
    }
    
    container.innerHTML = data.media.map(item => `
      <div class="user-media-item" onclick="showMediaDetail(${item.id})">
        <img src="${escapeHtml(item.thumb_url || item.url)}" alt="" loading="lazy">
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="error-state"><p>Failed to load media</p></div>`;
  }
}

async function loadUserSubjects(userId) {
  const container = document.getElementById('user-subjects-list');
  container.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading subjects...</p></div>';
  
  try {
    const data = await api(`/api/admin/users/${userId}/subjects`);
    
    if (!data.subjects || data.subjects.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding: 36px 20px; text-align: center;">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14,2 14,8 20,8"/>
          </svg>
          <h3 style="margin-top: 10px; font-size: 1rem; color: #475569;">No Profiles Found</h3>
          <p style="color: #94a3b8; font-size: 0.85rem;">User has not created any profiles yet</p>
        </div>`;
      return;
    }
    
    container.innerHTML = data.subjects.map(subject => `
      <div class="user-subject-item">
        <img src="${escapeHtml(subject.avatar_url || '/favicon.ico')}" onerror="this.src='/favicon.ico'; this.onerror=null;" alt="" class="user-subject-avatar">
        <div class="user-subject-info">
          <div class="user-subject-name">${escapeHtml(subject.name)}</div>
          <div class="user-subject-meta">${subject.media_count || 0} media items • ${subject.is_active ? 'Active' : 'Inactive'}</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" onclick="window.location.href='/admin/subject-form.html?id=${subject.id}'">Edit</button>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="error-state"><p>Failed to load subjects</p></div>`;
  }
}

// Update navigation to load media when view changes
const originalShowView = showView;
showView = function(viewName) {
  originalShowView(viewName);
  if (viewName === 'media-library') {
    // Restore view preference
    const savedView = localStorage.getItem('admin_media_view');
    if (savedView) state.mediaView = savedView;
    updateMediaView();
    loadMedia();
    loadSubjectFilterOptions();
  } else if (viewName === 'ai-config') {
    loadAISettings();
    loadAIAlerts();
    loadSchedulerPairSettings();
  }
};

// ─── AI Configuration & Intelligence ───────────────────
let imglinkAccountsState = [];
let imglinkPoolStatsMap = {};
let imglinkKeyVisibleMap = {};

function syncImgLinkRowsFromDOM() {
  const rows = document.querySelectorAll('#imglink-accounts-list .imglink-account-row');
  if (!rows || rows.length === 0) return;
  rows.forEach((row) => {
    const idx = parseInt(row.dataset.index, 10);
    if (Number.isNaN(idx) || !imglinkAccountsState[idx]) return;
    const labelInput = row.querySelector('.imglink-label-input');
    const keyInput = row.querySelector('.imglink-key-input');
    if (labelInput) imglinkAccountsState[idx].label = labelInput.value.trim() || `Account ${idx + 1}`;
    if (keyInput) {
      imglinkAccountsState[idx].api_key = keyInput.value.trim();
      imglinkAccountsState[idx].has_key = Boolean(imglinkAccountsState[idx].api_key);
    }
  });
}

function renderImgLinkAccountsList() {
  const container = $('#imglink-accounts-list');
  const summaryEl = $('#imglink-pool-summary');
  if (!container) return;

  if (!Array.isArray(imglinkAccountsState) || imglinkAccountsState.length === 0) {
    imglinkAccountsState = [{ id: 'acct_1', label: 'Account 1 (Primary)', api_key: '', enabled: true }];
  }

  let activeCount = 0;
  const html = imglinkAccountsState.map((acc, idx) => {
    const poolStat = imglinkPoolStatsMap[acc.id] || {};
    const hasKey = Boolean((acc.api_key && acc.api_key.trim()) || poolStat.has_key);
    const enabled = acc.enabled !== false;
    if (enabled && hasKey) activeCount += 1;

    const used = Number(poolStat.used_last_hour || 0);
    const safeLimit = Number(poolStat.safe_limit || 85);
    const hardLimit = Number(poolStat.hourly_limit || 100);
    const pct = Math.min(100, Math.round((used / Math.max(1, safeLimit)) * 100));
    const fillClass = used >= safeLimit ? 'full' : (used >= Math.floor(safeLimit * 0.8) ? 'warn' : '');
    const subjectCount = Number(poolStat.subject_count || 0);
    const identity = acc.account_identity || poolStat.account_identity || '';
    const cooldownUntil = poolStat.cooldown_until_ms && poolStat.cooldown_until_ms > Date.now()
      ? new Date(poolStat.cooldown_until_ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';
    const isVisible = Boolean(imglinkKeyVisibleMap[acc.id]);
    const canRemove = imglinkAccountsState.length > 1;

    return `
      <div class="imglink-account-row ${enabled ? '' : 'is-disabled'}" data-index="${idx}" data-account-id="${escapeHtml(acc.id || '')}">
        <div class="imglink-row-top">
          <div class="imglink-row-label-wrap">
            <input type="text" class="form-input imglink-label-input" value="${escapeHtml(acc.label || `Account ${idx + 1}`)}" placeholder="Account label">
            <span class="imglink-meta-pill" title="Profiles pinned to this account">${subjectCount} profile${subjectCount === 1 ? '' : 's'}</span>
            ${identity ? `<span class="imglink-meta-pill identity" title="Detected ImgLink account">${escapeHtml(identity)}</span>` : ''}
          </div>
          <div class="imglink-row-controls">
            <button type="button" role="switch" aria-checked="${enabled ? 'true' : 'false'}" class="imglink-switch-btn ${enabled ? '' : 'off'}" onclick="toggleImgLinkAccount(${idx})" title="${enabled ? 'Active for new profiles (click to disable new assignments)' : 'Disabled for new profiles (pinned profiles still upload & delete)'}">
              <span class="imglink-switch-dot"></span>
              <span>${enabled ? 'Active' : 'Disabled'}</span>
            </button>
            ${canRemove ? `<button type="button" class="btn btn-ghost btn-sm" style="color: #ef4444;" onclick="removeImgLinkAccount(${idx})" title="Remove API key row">Remove</button>` : ''}
          </div>
        </div>
        <div class="imglink-row-inputs">
          <input type="${isVisible ? 'text' : 'password'}" class="form-input imglink-key-input" value="${escapeHtml(acc.api_key || '')}" placeholder="Enter ImgLink API Key for ${escapeHtml(acc.label || `Account ${idx + 1}`)}">
          <button type="button" class="btn btn-ghost btn-sm" onclick="toggleImgLinkRowKeyVisibility(${idx})">${isVisible ? 'Hide' : 'Show'}</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-test-imglink-${idx}" onclick="testImgLinkAccountRow(${idx})">Test</button>
          <span class="test-result-indicator" id="test-imglink-result-${idx}"></span>
        </div>
        <div class="imglink-row-footer">
          <div class="imglink-quota-wrap">
            <span>Last 1h: <strong>${used} / ${safeLimit}</strong> safe (${hardLimit} max)</span>
            <div class="imglink-quota-bar"><div class="imglink-quota-fill ${fillClass}" style="width: ${pct}%;"></div></div>
          </div>
          <div>
            ${cooldownUntil ? `<span style="color: #f59e0b; font-weight: 600;">429 Cooldown until ${escapeHtml(cooldownUntil)}</span>` : (enabled ? 'Accepting new profiles' : 'Paused for new profiles (pinned uploads active)')}
          </div>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = html;
  if (summaryEl) {
    summaryEl.textContent = activeCount > 0
      ? `${activeCount} active account${activeCount === 1 ? '' : 's'} • ${activeCount * 85}/hr safe capacity (${activeCount * 100}/hr max)`
      : 'No active ImgLink accounts configured';
  }
}

function addImgLinkAccountRow() {
  syncImgLinkRowsFromDOM();
  let nextNum = imglinkAccountsState.length + 1;
  const existingIds = new Set(imglinkAccountsState.map(a => a.id));
  while (existingIds.has(`acct_${nextNum}`)) {
    nextNum += 1;
  }
  imglinkAccountsState.push({
    id: `acct_${nextNum}`,
    label: `Account ${nextNum}`,
    api_key: '',
    enabled: true
  });
  renderImgLinkAccountsList();
  const list = $('#imglink-accounts-list');
  const lastInput = list?.querySelector('.imglink-account-row:last-child .imglink-key-input');
  if (lastInput) lastInput.focus();
}

function toggleImgLinkAccount(idx) {
  syncImgLinkRowsFromDOM();
  if (!imglinkAccountsState[idx]) return;
  imglinkAccountsState[idx].enabled = imglinkAccountsState[idx].enabled === false;
  renderImgLinkAccountsList();
}

function removeImgLinkAccount(idx) {
  syncImgLinkRowsFromDOM();
  if (imglinkAccountsState.length <= 1) {
    showToast('Keep at least one ImgLink account slot (you can clear its key or toggle Disabled).', 'warning');
    return;
  }
  const acc = imglinkAccountsState[idx];
  const stat = acc ? imglinkPoolStatsMap[acc.id] : null;
  const subjectCount = Number(stat?.subject_count || 0);
  if (subjectCount > 0) {
    const ok = confirm(
      `${subjectCount} profile(s) are currently pinned to "${acc.label || acc.id}". Removing this API key will block further uploads and remote CDN deletions for those profiles. Prefer toggling Disabled instead.\n\nRemove anyway?`
    );
    if (!ok) return;
  }
  imglinkAccountsState.splice(idx, 1);
  renderImgLinkAccountsList();
}

function toggleImgLinkRowKeyVisibility(idx) {
  syncImgLinkRowsFromDOM();
  const acc = imglinkAccountsState[idx];
  if (!acc) return;
  imglinkKeyVisibleMap[acc.id] = !imglinkKeyVisibleMap[acc.id];
  renderImgLinkAccountsList();
}

async function testImgLinkAccountRow(idx) {
  syncImgLinkRowsFromDOM();
  const acc = imglinkAccountsState[idx];
  if (!acc) return;
  const btn = $(`#btn-test-imglink-${idx}`);
  const indicator = $(`#test-imglink-result-${idx}`);
  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Testing...';
  }
  try {
    const res = await api('/api/admin/ai/test-imglink', {
      method: 'POST',
      body: JSON.stringify({ account_id: acc.id, api_key: acc.api_key || '' })
    });
    if (res.success) {
      if (res.account_identity) {
        acc.account_identity = res.account_identity;
      }
      if (indicator) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.account_identity ? `OK (${res.account_identity})` : 'Connected');
      }
      showToast(res.message || 'Connected to ImgLink!', 'success');
      if (res.account_identity) renderImgLinkAccountsList();
    } else {
      if (indicator) {
        indicator.className = 'test-result-indicator error';
        indicator.textContent = '✗ ' + (res.error || 'Failed');
      }
      showToast(res.error || 'Connection failed', 'error');
    }
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
    }
    showToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function refreshImgLinkPoolStatus() {
  try {
    const res = await api('/api/admin/imglink/pool-status');
    const nextMap = {};
    for (const acc of (res.accounts || [])) {
      nextMap[acc.id] = acc;
    }
    imglinkPoolStatsMap = nextMap;
    renderImgLinkAccountsList();
  } catch (err) {
    console.warn('Could not refresh ImgLink pool status:', err);
  }
}

async function loadAISettings() {
  try {
    const res = await api('/api/admin/ai/settings');
    const s = res.settings;
    if (!s) return;

    if ($('#llm-endpoint')) $('#llm-endpoint').value = s.llm_endpoint || '';
    if ($('#llm-api-key')) $('#llm-api-key').value = s.llm_api_key || '';
    if ($('#llm-model')) $('#llm-model').value = s.llm_model || 'llama3.2-vision';
    if ($('#llm-prompt')) $('#llm-prompt').value = s.llm_prompt || '';

    // Auto-detect preset dropdown selection from endpoint & model
    if ($('#llm-preset')) {
      const ep = (s.llm_endpoint || '').toLowerCase();
      const m = (s.llm_model || '').toLowerCase();
      let matchedPreset = 'custom';
      if (ep.includes('nvidia.com')) {
        if (m.includes('step-5')) matchedPreset = 'nvidia-stepfun';
        else if (m.includes('llama')) matchedPreset = 'nvidia-llama';
        else matchedPreset = 'nvidia-nemotron';
      } else if (ep.includes('openrouter.ai')) {
        matchedPreset = 'openrouter';
      } else if (ep.includes('groq.com')) {
        matchedPreset = 'groq';
      } else if (ep.includes('openai.com')) {
        matchedPreset = 'openai';
      } else if (ep.includes('11434')) {
        matchedPreset = 'ollama';
      } else if (ep.includes('1234')) {
        matchedPreset = 'lmstudio';
      }
      $('#llm-preset').value = matchedPreset;
      if (typeof updateModelChips === 'function') updateModelChips(matchedPreset);
    }

    if ($('#face-endpoint')) $('#face-endpoint').value = s.face_api_endpoint || 'oxrynajtae/FaceComparision';
    if ($('#face-api-key')) $('#face-api-key').value = s.face_api_key || '';

    const dupThresh = s.face_duplicate_threshold || 75;
    if ($('#face-duplicate-threshold')) {
      $('#face-duplicate-threshold').value = dupThresh;
      if ($('#val-dup-thresh')) $('#val-dup-thresh').textContent = dupThresh + '%';
    }

    const consThresh = s.face_consistency_threshold || 60;
    if ($('#face-consistency-threshold')) {
      $('#face-consistency-threshold').value = consThresh;
      if ($('#val-cons-thresh')) $('#val-cons-thresh').textContent = consThresh + '%';
    }

    if ($('#ai-auto-check')) {
      $('#ai-auto-check').checked = s.auto_check_enabled !== 0;
    }

    // Cloud storage & Supabase settings
    if ($('#storage-provider')) $('#storage-provider').value = s.storage_provider || 'cloud';
    if ($('#streamtape-login')) $('#streamtape-login').value = s.streamtape_login || '';
    if ($('#streamtape-key')) $('#streamtape-key').value = s.streamtape_key || '';
    if ($('#catbox-userhash')) $('#catbox-userhash').value = s.catbox_userhash || '';

    if (Array.isArray(s.imglink_api_keys) && s.imglink_api_keys.length > 0) {
      imglinkAccountsState = s.imglink_api_keys.map((a, idx) => ({
        id: a.id || `acct_${idx + 1}`,
        label: a.label || (idx === 0 ? 'Account 1 (Primary)' : `Account ${idx + 1}`),
        api_key: a.api_key || '',
        enabled: a.enabled !== false,
        account_identity: a.account_identity || ''
      }));
    } else {
      imglinkAccountsState = [{
        id: 'acct_1',
        label: 'Account 1 (Primary)',
        api_key: s.imglink_api_key || '',
        enabled: true
      }];
    }
    renderImgLinkAccountsList();
    refreshImgLinkPoolStatus();

    const rawDbProv = String(s.database_provider || 'local').toLowerCase();
    const uiDbProv = (rawDbProv === 'local' || rawDbProv === 'sqlite') ? 'local' : 'cloud';
    if ($('#database-provider')) $('#database-provider').value = uiDbProv;
    if ($('#supabase-connection-string')) $('#supabase-connection-string').value = s.supabase_connection_string || '';

    applyEmailSettingsToUI(s);
  } catch (err) {
    showToast('Failed to load AI settings: ' + err.message, 'error');
  }
}

let emailBaseUrlState = {
  pinned: '',
  detected: '',
  userCleared: false,
};

function isLocalhostUrl(urlStr) {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch (_) {
    return false;
  }
}

function renderEmailBaseUrlUI() {
  const input = $('#email-base-url');
  const hint = $('#email-base-url-hint');
  const clearBtn = $('#btn-clear-email-base-url');
  const pinBtn = $('#btn-pin-email-base-url');

  const detected = emailBaseUrlState.detected || window.location.origin;
  const pinned = emailBaseUrlState.pinned || '';

  if (input) {
    input.value = pinned || detected;
  }
  if (clearBtn) {
    clearBtn.style.display = pinned ? 'inline-flex' : 'none';
  }
  if (pinBtn) {
    pinBtn.style.display = (!pinned || pinned !== detected) ? 'inline-flex' : 'none';
  }
  if (hint) {
    if (pinned) {
      hint.innerHTML = `<strong style="color:#10b981;">Pinned in DB:</strong> <code>${escapeHtml(pinned)}</code> • Detected host: <code>${escapeHtml(detected)}</code>`;
    } else {
      hint.innerHTML = `Auto-detected from hosting: <code>${escapeHtml(detected)}</code>. Click <strong>Pin Host</strong> on production to lock this URL in the database (safe against Host Header spoofing).`;
    }
  }
}

function applyEmailSettingsToUI(s) {
  if (!s) return;

  if ($('#email-enabled')) {
    $('#email-enabled').checked = s.email_enabled !== 0 && s.email_enabled !== false;
  }
  if ($('#mailjet-sender-email')) {
    $('#mailjet-sender-email').value = s.mailjet_sender_email || '';
  }
  if ($('#mailjet-sender-name')) {
    $('#mailjet-sender-name').value = s.mailjet_sender_name || '';
  }
  if ($('#mailjet-api-base-url')) {
    $('#mailjet-api-base-url').value = s.mailjet_api_base_url || 'https://api.mailjet.com';
  }
  if ($('#password-reset-token-ttl')) {
    $('#password-reset-token-ttl').value = s.password_reset_token_ttl_min || 30;
  }

  emailBaseUrlState.pinned = (s.email_base_url || '').trim();
  emailBaseUrlState.detected = (s.detected_base_url || window.location.origin).trim();
  emailBaseUrlState.userCleared = false;
  renderEmailBaseUrlUI();

  const statusBox = $('#email-env-status-box');
  if (statusBox) {
    const provider = escapeHtml(s.email_provider || 'mailjet');
    const keyOk = Boolean(s.mailjet_api_key_configured);
    const secretOk = Boolean(s.mailjet_secret_key_configured);
    const dotColor = (keyOk && secretOk) ? '#10b981' : '#ef4444';
    statusBox.innerHTML =
      `<span style="display:inline-flex;align-items:center;gap:6px;font-weight:600;color:${dotColor};">` +
      `<span style="width:8px;height:8px;border-radius:50%;background:${dotColor};display:inline-block;"></span>` +
      `Provider (.env): <code>${provider}</code></span> • ` +
      `API Key: <strong style="color:${keyOk ? '#10b981' : '#ef4444'};">${keyOk ? 'Configured' : 'Missing'}</strong> • ` +
      `Secret Key: <strong style="color:${secretOk ? '#10b981' : '#ef4444'};">${secretOk ? 'Configured' : 'Missing'}</strong>`;
  }
}

function copyEmailBaseUrl() {
  const input = $('#email-base-url');
  if (!input || !input.value) return;
  navigator.clipboard?.writeText(input.value).then(() => {
    showToast('Site Base URL copied to clipboard!', 'success');
  }).catch(() => {
    input.select();
    document.execCommand('copy');
    showToast('Site Base URL copied!', 'success');
  });
}

function pinDetectedEmailBaseUrl() {
  const detected = emailBaseUrlState.detected || window.location.origin;
  emailBaseUrlState.pinned = detected;
  emailBaseUrlState.userCleared = false;
  renderEmailBaseUrlUI();
  showToast('Host URL staged — click Save Configuration to persist.', 'info');
}

function clearPinnedEmailBaseUrl() {
  emailBaseUrlState.pinned = '';
  emailBaseUrlState.userCleared = true;
  renderEmailBaseUrlUI();
  showToast('Switched back to auto-detected URL — click Save Configuration to persist.', 'info');
}

async function sendAdminTestEmail() {
  const btn = $('#btn-test-email');
  const indicator = $('#test-email-result');
  const to = $('#test-email-recipient')?.value?.trim() || '';

  if (!to) {
    showToast('Enter a recipient email address first.', 'error');
    return;
  }

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Sending test email...';
  }

  try {
    const res = await api('/api/admin/email/test', {
      method: 'POST',
      body: JSON.stringify({
        to,
        sender_email: $('#mailjet-sender-email')?.value?.trim() || '',
        sender_name: $('#mailjet-sender-name')?.value?.trim() || '',
        api_base_url: $('#mailjet-api-base-url')?.value?.trim() || '',
        base_url: emailBaseUrlState.pinned || emailBaseUrlState.detected || window.location.origin,
      })
    });
    if (indicator) {
      indicator.className = 'test-result-indicator success';
      indicator.textContent = `✓ ${res.message || 'Test email sent!'}`;
    }
    showToast(res.message || 'Test email sent!', 'success');
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = `✗ ${err.message}`;
    }
    showToast(err.message || 'Test email failed', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function saveAISettings() {
  const saveBtn = $('#btn-save-ai-config');
  const originalHtml = saveBtn ? saveBtn.innerHTML : '';
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = `Saving...`;
  }

  syncImgLinkRowsFromDOM();
  const validAccounts = imglinkAccountsState
    .filter(a => a && a.api_key && a.api_key.trim().length > 0)
    .map((a, idx) => ({
      id: a.id || `acct_${idx + 1}`,
      label: a.label || (idx === 0 ? 'Account 1 (Primary)' : `Account ${idx + 1}`),
      api_key: a.api_key.trim(),
      enabled: a.enabled !== false,
      account_identity: a.account_identity || ''
    }));
  const primaryAccount = validAccounts.find(a => a.enabled) || validAccounts[0] || null;

  const payload = {
    llm_endpoint: $('#llm-endpoint')?.value?.trim(),
    llm_api_key: $('#llm-api-key')?.value?.trim(),
    llm_model: $('#llm-model')?.value?.trim(),
    llm_prompt: $('#llm-prompt')?.value?.trim(),
    face_api_endpoint: $('#face-endpoint')?.value?.trim() || 'oxrynajtae/FaceComparision',
    face_api_key: $('#face-api-key')?.value?.trim(),
    face_duplicate_threshold: parseFloat($('#face-duplicate-threshold')?.value || 75),
    face_consistency_threshold: parseFloat($('#face-consistency-threshold')?.value || 60),
    auto_check_enabled: $('#ai-auto-check')?.checked ? 1 : 0,
    storage_provider: $('#storage-provider')?.value || 'cloud',
    streamtape_login: $('#streamtape-login')?.value?.trim() || '',
    streamtape_key: $('#streamtape-key')?.value?.trim() || '',
    imglink_api_key: primaryAccount ? primaryAccount.api_key : '',
    imglink_api_keys: validAccounts,
    catbox_userhash: $('#catbox-userhash')?.value?.trim() || '',
    database_provider: $('#database-provider')?.value || 'local',
    supabase_connection_string: $('#supabase-connection-string')?.value?.trim() || '',
    email_enabled: $('#email-enabled')?.checked ? 1 : 0,
    mailjet_sender_email: $('#mailjet-sender-email')?.value?.trim() || '',
    mailjet_sender_name: $('#mailjet-sender-name')?.value?.trim() || '',
    mailjet_api_base_url: $('#mailjet-api-base-url')?.value?.trim() || 'https://api.mailjet.com',
    password_reset_token_ttl_min: parseInt($('#password-reset-token-ttl')?.value || '30', 10) || 30,
    email_base_url:
      emailBaseUrlState.pinned ||
      (!emailBaseUrlState.userCleared && emailBaseUrlState.detected && !isLocalhostUrl(emailBaseUrlState.detected)
        ? emailBaseUrlState.detected
        : '')
  };

  try {
    const res = await api('/api/admin/ai/settings', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.success) {
      if (res.settings) applyEmailSettingsToUI(res.settings);
      if (Array.isArray(res.settings?.imglink_api_keys) && res.settings.imglink_api_keys.length > 0) {
        imglinkAccountsState = res.settings.imglink_api_keys.map((a, idx) => ({
          id: a.id || `acct_${idx + 1}`,
          label: a.label || (idx === 0 ? 'Account 1 (Primary)' : `Account ${idx + 1}`),
          api_key: a.api_key || '',
          enabled: a.enabled !== false,
          account_identity: a.account_identity || ''
        }));
      }
      await refreshImgLinkPoolStatus();
      if (typeof loadSchedulerPairSettings === 'function') {
        loadSchedulerPairSettings();
      }
      showToast('Configuration saved successfully!', 'success');
    }
  } catch (err) {
    showToast('Failed to save AI configuration: ' + err.message, 'error');
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = originalHtml;
    }
  }
}

const LLM_PRESETS = {
  'nvidia-nemotron': {
    endpoint: 'https://integrate.api.nvidia.com/v1',
    model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    placeholder: 'nvapi-...',
    models: [
      { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', label: 'Nemotron Omni (Reasoning)' },
      { id: 'meta/llama-3.2-11b-vision-instruct', label: 'Llama 3.2 11B Vision' },
      { id: 'stepfun-ai/step-5-preview', label: 'StepFun Step-5' },
      { id: 'microsoft/phi-3.5-vision-instruct', label: 'Phi-3.5 Vision' }
    ]
  },
  'nvidia-llama': {
    endpoint: 'https://integrate.api.nvidia.com/v1',
    model: 'meta/llama-3.2-11b-vision-instruct',
    placeholder: 'nvapi-...',
    models: [
      { id: 'meta/llama-3.2-11b-vision-instruct', label: 'Llama 3.2 11B Vision' },
      { id: 'meta/llama-3.2-90b-vision-instruct', label: 'Llama 3.2 90B Vision' },
      { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', label: 'Nemotron Omni' }
    ]
  },
  'nvidia-stepfun': {
    endpoint: 'https://integrate.api.nvidia.com/v1',
    model: 'stepfun-ai/step-5-preview',
    placeholder: 'nvapi-...',
    models: [
      { id: 'stepfun-ai/step-5-preview', label: 'StepFun Step-5' },
      { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', label: 'Nemotron Omni' },
      { id: 'meta/llama-3.2-11b-vision-instruct', label: 'Llama 3.2 11B Vision' }
    ]
  },
  'openrouter': {
    endpoint: 'https://openrouter.ai/api/v1',
    model: 'meta-llama/llama-3.2-11b-vision-instruct',
    placeholder: 'sk-or-v1-...',
    models: [
      { id: 'meta-llama/llama-3.2-11b-vision-instruct', label: 'Llama 3.2 11B Vision' },
      { id: 'google/gemini-2.0-flash-exp:free', label: 'Gemini 2.0 Flash (Free)' },
      { id: 'qwen/qwen-2.5-vl-72b-instruct', label: 'Qwen 2.5 VL 72B' }
    ]
  },
  'groq': {
    endpoint: 'https://api.groq.com/openai/v1',
    model: 'llama-3.2-11b-vision-preview',
    placeholder: 'gsk_...',
    models: [
      { id: 'llama-3.2-11b-vision-preview', label: 'Llama 3.2 11B Vision' },
      { id: 'llama-3.2-90b-vision-preview', label: 'Llama 3.2 90B Vision' }
    ]
  },
  'openai': {
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    placeholder: 'sk-proj-...',
    models: [
      { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
      { id: 'gpt-4o', label: 'GPT-4o' }
    ]
  },
  'ollama': {
    endpoint: 'http://localhost:11434/v1',
    model: 'llama3.2-vision',
    placeholder: 'Leave empty for local Ollama',
    models: [
      { id: 'llama3.2-vision', label: 'Llama 3.2 Vision' },
      { id: 'llava', label: 'LLaVA' },
      { id: 'minicpm-v', label: 'MiniCPM-V' }
    ]
  },
  'lmstudio': {
    endpoint: 'http://localhost:1234/v1',
    model: 'qwen2.5-vl-7b-instruct',
    placeholder: 'Leave empty for local LM Studio',
    models: [
      { id: 'qwen2.5-vl-7b-instruct', label: 'Qwen 2.5 VL 7B' },
      { id: 'llama-3.2-11b-vision-instruct', label: 'Llama 3.2 11B Vision' }
    ]
  }
};

function applyLLMPreset(preset) {
  const ep = $('#llm-endpoint');
  const model = $('#llm-model');
  const keyInput = $('#llm-api-key');
  if (!ep || !model) return;

  const p = LLM_PRESETS[preset];
  if (p) {
    ep.value = p.endpoint;
    model.value = p.model;
    if (keyInput && p.placeholder) keyInput.placeholder = p.placeholder;
    updateModelChips(preset);
  } else if (preset === 'custom') {
    updateModelChips('custom');
  }
}

function updateModelChips(presetKey) {
  const container = document.getElementById('llm-model-chips');
  if (!container) return;
  const p = LLM_PRESETS[presetKey];
  if (!p || !p.models || p.models.length === 0) {
    container.innerHTML = '';
    return;
  }
  container.innerHTML = p.models.map(m => `
    <button type="button" class="btn btn-ghost btn-sm" onclick="selectModelChip('${m.id}')" style="font-size: 11px; padding: 2px 8px; border-radius: 12px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.18); cursor: pointer;" title="Use ${m.id}">
      + ${m.label}
    </button>
  `).join('');
}
window.updateModelChips = updateModelChips;

function selectModelChip(modelId) {
  const modelInput = document.getElementById('llm-model');
  if (modelInput) {
    modelInput.value = modelId;
    if (typeof showToast === 'function') showToast(`Model set to: ${modelId}`, 'info');
  }
}
window.selectModelChip = selectModelChip;

function togglePasswordVisibility(id) {
  const input = document.getElementById(id);
  if (!input) return;
  input.type = input.type === 'password' ? 'text' : 'password';
}

async function loadSchedulerPairSettings() {
  try {
    const res = await api('/api/admin/scheduler-pair/settings');
    if (!res || !res.settings) return;
    const s = res.settings;
    const rules = res.rules || {};

    if ($('#scheduler-server-url')) {
      $('#scheduler-server-url').value = s.server_url || window.location.origin;
    }
    if ($('#scheduler-pair-enabled')) {
      $('#scheduler-pair-enabled').checked = Boolean(s.enabled);
    }
    if ($('#scheduler-pair-password')) {
      $('#scheduler-pair-password').value = '';
      $('#scheduler-pair-password').placeholder = s.has_password
        ? 'Password configured (enter new password to rotate)'
        : 'Set connection password (min 6 chars)';
    }
    if ($('#scheduler-pair-status-hint')) {
      const lastConn = s.last_connected_at ? new Date(s.last_connected_at).toLocaleString() : 'Never';
      const dotColor = s.enabled ? '#10b981' : '#ef4444';
      const stateLabel = s.enabled ? 'Sharing Enabled' : 'Sharing Disabled';
      $('#scheduler-pair-status-hint').innerHTML =
        `<span style="display:inline-flex;align-items:center;gap:6px;font-weight:600;color:${dotColor};">` +
        `<span style="width:8px;height:8px;border-radius:50%;background:${dotColor};display:inline-block;"></span>` +
        `${stateLabel}</span> • Password: ${s.has_password ? 'Configured' : 'Not set'} • Last connected: ${lastConn}`;
    }

    const box = $('#scheduler-cloud-readiness-box');
    if (box) {
      if (rules.storage_provider !== 'cloud') {
        box.innerHTML = `<strong style="color: #38bdf8;">Local Storage Mode:</strong> Cloud rate limits inactive; scheduler uploads directly to local server disk.`;
      } else if (rules.authenticated_ready) {
        const acctCount = Number(rules.imglink?.account_count || 1);
        const totalSafe = Number(rules.imglink?.total_safe_limit || (acctCount * 85));
        const totalMax = Number(rules.imglink?.total_hourly_limit || (acctCount * 100));
        box.innerHTML = `<strong style="color: #10b981;">✓ Authenticated Cloud Ready:</strong> ${acctCount} ImgLink account${acctCount === 1 ? '' : 's'} (${totalSafe}/hr safe, ${totalMax}/hr max), Streamtape &amp; Catbox keys configured (anonymous uploads disabled).`;
      } else {
        const missing = (rules.missing_credentials || []).join(', ');
        box.innerHTML = `<strong style="color: #ef4444;">⚠ Missing Authenticated Cloud Keys:</strong> ${missing}. Anonymous uploads are disabled, so the scheduler will hold until these keys are saved.`;
      }
    }
  } catch (err) {
    console.warn('Failed to load scheduler pairing settings:', err);
  }
}

async function saveSchedulerPairSettings() {
  const btn = $('#btn-save-scheduler-pair');
  const indicator = $('#scheduler-pair-result');
  const enabled = Boolean($('#scheduler-pair-enabled')?.checked);
  const password = $('#scheduler-pair-password')?.value?.trim() || '';

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Saving...';
  }

  try {
    const token = state.user?.token || localStorage.getItem('admin_token');
    const resp = await fetch('/api/admin/scheduler-pair/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` })
      },
      body: JSON.stringify({ enabled, password })
    });
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(res.error || res.message || `HTTP ${resp.status}`);
    }

    if (indicator) {
      indicator.className = 'test-result-indicator success';
      indicator.textContent = '✓ Saved';
    }
    showToast(res.message || 'Scheduler pairing settings saved', 'success');
    await loadSchedulerPairSettings();
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
    }
    showToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function copySchedulerServerUrl() {
  const input = $('#scheduler-server-url');
  if (!input || !input.value) return;
  navigator.clipboard?.writeText(input.value).then(() => {
    showToast('Content Share URL copied to clipboard!', 'success');
  }).catch(() => {
    input.select();
    document.execCommand('copy');
    showToast('Content Share URL copied!', 'success');
  });
}
window.loadSchedulerPairSettings = loadSchedulerPairSettings;
window.saveSchedulerPairSettings = saveSchedulerPairSettings;
window.copySchedulerServerUrl = copySchedulerServerUrl;
window.copyEmailBaseUrl = copyEmailBaseUrl;
window.pinDetectedEmailBaseUrl = pinDetectedEmailBaseUrl;
window.clearPinnedEmailBaseUrl = clearPinnedEmailBaseUrl;
window.sendAdminTestEmail = sendAdminTestEmail;

async function testLLMConnection() {
  const btn = $('#btn-test-llm');
  const indicator = $('#test-llm-result');
  const endpoint = $('#llm-endpoint')?.value?.trim();
  const apiKey = $('#llm-api-key')?.value?.trim();
  const model = $('#llm-model')?.value?.trim();

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Testing connection...';
  }

  try {
    const res = await api('/api/admin/ai/test-llm', {
      method: 'POST',
      body: JSON.stringify({ endpoint, api_key: apiKey, model })
    });

    if (indicator) {
      if (res.success) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.message || 'Connected successfully!');
        showToast(res.message, 'success');
      } else {
        indicator.className = 'test-result-indicator error';
        indicator.textContent = '✗ ' + (res.error || 'Connection failed');
        showToast(res.error, 'error');
      }
    }
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
      showToast(err.message, 'error');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function testFaceConnection() {
  const btn = $('#btn-test-face');
  const indicator = $('#test-face-result');
  const endpoint = $('#face-endpoint')?.value?.trim();
  const apiKey = $('#face-api-key')?.value?.trim();

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Testing connection...';
  }

  try {
    const res = await api('/api/admin/ai/test-face', {
      method: 'POST',
      body: JSON.stringify({ endpoint, api_key: apiKey })
    });

    if (indicator) {
      if (res.success && res.warning) {
        indicator.className = 'test-result-indicator warning';
        indicator.textContent = '⚠ ' + (res.message || 'Face API partially degraded');
        showToast(res.message, 'warning');
      } else if (res.success) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.message || 'Connected to Face API!');
        showToast(res.message, 'success');
      } else {
        indicator.className = 'test-result-indicator error';
        indicator.textContent = '✗ ' + (res.error || 'Connection failed');
        showToast(res.error, 'error');
      }
    }
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
      showToast(err.message, 'error');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function testImgLinkConnection(index = 0) {
  return testImgLinkAccountRow(index);
}

async function testCatboxConnection() {
  const btn = $('#btn-test-catbox');
  const indicator = $('#test-storage-result');
  const userhash = $('#catbox-userhash')?.value?.trim();

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Testing Catbox...';
  }

  try {
    const res = await api('/api/admin/ai/test-catbox', {
      method: 'POST',
      body: JSON.stringify({ userhash })
    });
    if (indicator) {
      if (res.success) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.message || 'Connected to Catbox!');
        showToast(res.message, 'success');
      } else {
        indicator.className = 'test-result-indicator error';
        indicator.textContent = '✗ ' + (res.error || 'Connection failed');
        showToast(res.error, 'error');
      }
    }
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
      showToast(err.message, 'error');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function testStreamtapeConnection() {
  const btn = $('#btn-test-streamtape');
  const indicator = $('#test-storage-result');
  const login = $('#streamtape-login')?.value?.trim();
  const key = $('#streamtape-key')?.value?.trim();

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Testing Streamtape...';
  }

  try {
    const res = await api('/api/admin/ai/test-streamtape', {
      method: 'POST',
      body: JSON.stringify({ login, key })
    });
    if (indicator) {
      if (res.success) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.message || 'Connected to Streamtape!');
        showToast(res.message, 'success');
      } else {
        indicator.className = 'test-result-indicator error';
        indicator.textContent = '✗ ' + (res.error || 'Connection failed');
        showToast(res.error, 'error');
      }
    }
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
      showToast(err.message, 'error');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function testSupabaseConnection() {
  const btn = $('#btn-test-supabase');
  const indicator = $('#test-supabase-result');
  const connStr = $('#supabase-connection-string')?.value?.trim();

  if (!connStr) {
    showToast('Please enter a Supabase connection string to test', 'warning');
    return;
  }

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Testing Supabase connection...';
  }

  try {
    const res = await api('/api/admin/ai/test-supabase', {
      method: 'POST',
      body: JSON.stringify({ connection_string: connStr })
    });
    if (indicator) {
      if (res.success) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.message || 'Connected to Supabase!');
        showToast(res.message, 'success');
      } else {
        indicator.className = 'test-result-indicator error';
        indicator.textContent = '✗ ' + (res.error || 'Connection failed');
        showToast(res.error, 'error');
      }
    }
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
      showToast(err.message, 'error');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function syncSupabaseSchema() {
  const btn = $('#btn-sync-supabase');
  const indicator = $('#test-supabase-result');
  const connStr = $('#supabase-connection-string')?.value?.trim();

  if (!connStr) {
    showToast('Please enter a Supabase connection string to run schema migrations', 'warning');
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Syncing Schema...';
  }
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Running Supabase migrations...';
  }

  try {
    const res = await api('/api/admin/ai/sync-supabase', {
      method: 'POST',
      body: JSON.stringify({ connection_string: connStr })
    });
    if (indicator) {
      if (res.success) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.message || 'Cloud PostgreSQL schema synchronized!');
        if ($('#database-provider')) $('#database-provider').value = 'cloud';
        showToast(res.message || 'Cloud PostgreSQL schema synced successfully!', 'success');
      } else {
        indicator.className = 'test-result-indicator error';
        indicator.textContent = '✗ ' + (res.error || 'Migration failed');
        showToast(res.error, 'error');
      }
    }
  } catch (err) {
    if (indicator) {
      indicator.className = 'test-result-indicator error';
      indicator.textContent = '✗ ' + err.message;
      showToast(err.message, 'error');
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 21h5v-5"/></svg> Run / Sync Schema`;
    }
  }
}

async function triggerDuplicateScan() {
  try {
    const res = await api('/api/admin/ai/scan-duplicates', { method: 'POST' });
    showToast(res.message || 'Started duplication scan', 'success');
    const refresh = () => {
      if (state.view === 'alerts' && typeof loadFacialAlerts === 'function') loadFacialAlerts(alertsPage);
      else if (typeof updateAlertsBadge === 'function') updateAlertsBadge();
      if (state.view === 'ai-config' && typeof loadAIAlerts === 'function') loadAIAlerts();
    };
    setTimeout(refresh, 2500);
    setTimeout(refresh, 8000);
  } catch (err) {
    showToast('Failed to start scan: ' + err.message, 'error');
  }
}

async function triggerConsistencyScan() {
  try {
    const res = await api('/api/admin/ai/scan-consistency', { method: 'POST' });
    showToast(res.message || 'Started consistency scan', 'success');
    const refresh = () => {
      if (state.view === 'alerts' && typeof loadFacialAlerts === 'function') loadFacialAlerts(alertsPage);
      else if (typeof updateAlertsBadge === 'function') updateAlertsBadge();
      if (state.view === 'ai-config' && typeof loadAIAlerts === 'function') loadAIAlerts();
    };
    setTimeout(refresh, 2500);
    setTimeout(refresh, 8000);
  } catch (err) {
    showToast('Failed to start scan: ' + err.message, 'error');
  }
}

async function loadAIAlerts() {
  const container = $('#ai-alerts-container');
  if (!container) return;

  try {
    const res = await api('/api/admin/ai/alerts?page=1&limit=50');
    const alerts = res.alerts || [];
    const total = res.total ?? alerts.length;

    if (alerts.length === 0) {
      container.innerHTML = `<div class="empty-state" style="padding: 1.5rem;"><p>No active alerts. All profiles and media are consistent.</p></div>`;
      return;
    }

    const overflowNote = total > alerts.length
      ? `<div style="padding: 0.65rem 0.9rem; margin-bottom: 0.75rem; border-radius: 8px; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.25); font-size: 0.85rem; display: flex; justify-content: space-between; align-items: center;">
           <span>Showing latest <strong>${alerts.length}</strong> of <strong>${total}</strong> active alerts.</span>
           <a href="#alerts" onclick="showView('alerts'); return false;" style="font-weight: 600; color: var(--primary);">View all in Facial Alerts &rarr;</a>
         </div>`
      : '';

    container.innerHTML = overflowNote + alerts.map(a => {
      const isDuplicate = a.type === 'duplicate_profile';
      const simPercent = Math.round(a.similarity_percent);
      return `
        <div class="ai-alert-item" data-id="${a.id}">
          <div class="ai-alert-left">
            <div class="ai-alert-avatars">
              <img src="${a.subject_avatar || '/uploads/avatars/default.svg'}" class="ai-alert-avatar" alt="${escapeHtml(a.subject_name || '')}">
              ${isDuplicate ? `
                <span class="ai-alert-vs">VS</span>
                <img src="${a.matched_subject_avatar || '/uploads/avatars/default.svg'}" class="ai-alert-avatar" alt="${escapeHtml(a.matched_subject_name || '')}">
              ` : `
                <img src="${a.media_thumb || a.media_url || '/uploads/avatars/default.svg'}" class="ai-alert-avatar" style="border-radius: 4px;" alt="Media">
              `}
            </div>
            <div class="ai-alert-info">
              <div class="ai-alert-title">
                ${isDuplicate 
                  ? `Potential Duplicate: <strong>${escapeHtml(a.subject_name || 'Profile')}</strong> vs <strong>${escapeHtml(a.matched_subject_name || 'Profile')}</strong>`
                  : `Inconsistent Media in <strong>${escapeHtml(a.subject_name || 'Profile')}</strong>`
                }
              </div>
              <div class="ai-alert-meta">
                Similarity Match: <strong style="color: ${isDuplicate ? '#d97706' : '#ef4444'}">${simPercent}%</strong> · Detected ${formatDate(a.created_at)}
              </div>
            </div>
          </div>
          <div>
            <button class="btn btn-ghost btn-sm" onclick="dismissAIAlert(${a.id})">Dismiss</button>
            <a href="/admin/subject-form.html?id=${a.subject_id}" class="btn btn-secondary btn-sm" style="margin-left: 6px;">View Profile</a>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = `<p class="error-text">Failed to load alerts: ${err.message}</p>`;
  }
}

async function dismissAIAlert(id) {
  try {
    await api(`/api/admin/ai/alerts/${id}/dismiss`, { method: 'POST' });
    document.querySelector(`.ai-alert-item[data-id="${id}"]`)?.remove();
    showToast('Alert dismissed', 'success');
    updateAlertsBadge();
  } catch (err) {
    showToast('Failed to dismiss alert: ' + err.message, 'error');
  }
}

// ─── Facial Alerts View Management ──────────────────────
let currentAlertFilter = 'all';
let alertsPage = 1;
const alertsLimit = 50;
let cachedAlertsData = null;

function mapAlertFilterToApiType(filterType) {
  if (filterType === 'duplicate') return 'duplicate_profile';
  if (filterType === 'inconsistency') return 'media_inconsistency';
  return 'all';
}

async function loadFacialAlerts(page = 1) {
  const container = document.getElementById('facial-alerts-list');
  if (!container) return;
  alertsPage = Math.max(1, parseInt(page, 10) || 1);
  container.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading facial consistency alerts...</p></div>';

  loadEmbeddingStats().catch(() => {});

  try {
    const apiType = mapAlertFilterToApiType(currentAlertFilter);
    const data = await api(`/api/admin/ai/alerts?page=${alertsPage}&limit=${alertsLimit}&type=${encodeURIComponent(apiType)}`);
    if (data.pagination && alertsPage > data.pagination.pages && data.pagination.pages >= 1) {
      return loadFacialAlerts(data.pagination.pages);
    }
    cachedAlertsData = data;
    renderFacialAlerts(currentAlertFilter);
    renderFacialAlertsPagination(data.pagination);
    updateAlertStats(data);
    updateAlertsBadge(data.total ?? 0);
  } catch (err) {
    container.innerHTML = `<div class="error-state"><p>Failed to load alerts: ${escapeHtml(err.message)}</p></div>`;
  }
}

let embeddingPollTimer = null;

function stopEmbeddingPollTimer() {
  if (embeddingPollTimer) {
    clearInterval(embeddingPollTimer);
    embeddingPollTimer = null;
  }
}

function ensureEmbeddingPollTimer() {
  if (embeddingPollTimer) return;
  embeddingPollTimer = setInterval(() => {
    const alertsView = document.getElementById('view-alerts');
    if (!alertsView || !alertsView.classList.contains('active')) {
      stopEmbeddingPollTimer();
      return;
    }
    loadEmbeddingStats().catch(() => {});
  }, 2500);
}

async function loadEmbeddingStats() {
  const card = document.getElementById('embedding-diagnostics-card');
  if (!card) return;
  try {
    const data = await api('/api/admin/ai/embedding-stats');
    renderEmbeddingStats(data);
  } catch (err) {
    const pill = document.getElementById('emb-worker-status-pill');
    if (pill) {
      pill.textContent = 'Stats error';
      pill.className = 'embedding-status-pill is-cooldown';
    }
  }
}

function renderEmbeddingStats(data) {
  const stats = data?.stats || {};
  const subjects = stats.subjects || {};
  const images = stats.images || {};
  const videos = stats.videos || {};
  const media = stats.media || {};
  const errors = stats.errors || {};
  const worker = data?.worker || {};
  const backfill = data?.backfill || {};

  const savedTotal = Number(subjects.embedded || 0) + Number(media.embedded || 0);
  const totalWithPossibleFaces = Number(subjects.with_avatar || 0) + Number(media.total || 0);
  const savedEl = document.getElementById('emb-stat-saved');
  const savedSubEl = document.getElementById('emb-stat-saved-sub');
  if (savedEl) savedEl.textContent = savedTotal.toLocaleString();
  if (savedSubEl) {
    savedSubEl.textContent =
      `Profiles: ${(subjects.embedded || 0).toLocaleString()}/${(subjects.with_avatar || 0).toLocaleString()} • ` +
      `Images: ${(images.embedded || 0).toLocaleString()}/${(images.total || 0).toLocaleString()} • ` +
      `Videos: ${(videos.embedded || 0).toLocaleString()}/${(videos.total || 0).toLocaleString()} (${totalWithPossibleFaces ? Math.round((savedTotal / totalWithPossibleFaces) * 100) : 0}%)`;
  }

  const missingWithFaceTotal = Number(stats.recalculable_with_face || 0);
  const missingEl = document.getElementById('emb-stat-missing-face');
  const missingSubEl = document.getElementById('emb-stat-missing-face-sub');
  if (missingEl) missingEl.textContent = missingWithFaceTotal.toLocaleString();
  if (missingSubEl) {
    missingSubEl.textContent =
      `Profiles: ${(subjects.missing_embedding || 0).toLocaleString()} • ` +
      `Images w/ Face: ${(images.missing_with_face || 0).toLocaleString()} (M:${images.missing_matched || 0} / Mis:${images.missing_mismatch || 0}) • ` +
      `Videos w/ Face: ${(videos.missing_with_face || 0).toLocaleString()} • Pending: ${(media.missing_pending || 0).toLocaleString()}`;
  }

  const noFaceTotal = Number(subjects.no_face || 0) + Number(media.no_face || 0) + Number(media.frame_extract_failed || 0) + Number(media.no_avatar || 0);
  const noFaceEl = document.getElementById('emb-stat-no-face');
  const noFaceSubEl = document.getElementById('emb-stat-no-face-sub');
  if (noFaceEl) noFaceEl.textContent = noFaceTotal.toLocaleString();
  if (noFaceSubEl) {
    noFaceSubEl.textContent =
      `Profiles No-Face: ${(subjects.no_face || 0).toLocaleString()} • ` +
      `Images No-Face: ${(images.no_face || 0).toLocaleString()} • ` +
      `Videos No-Face: ${(videos.no_face || 0).toLocaleString()} • ` +
      `Video Frame Fail: ${(videos.frame_extract_failed || 0).toLocaleString()} • ` +
      `No-Avatar: ${(media.no_avatar || 0).toLocaleString()}`;
  }

  const totalErrs = Number(errors.total || 0);
  const unresolvedErrs = Number(errors.unresolved || 0);
  const errsEl = document.getElementById('emb-stat-errors');
  const errsSubEl = document.getElementById('emb-stat-errors-sub');
  if (errsEl) errsEl.textContent = totalErrs.toLocaleString();
  if (errsSubEl) {
    const latestMsg = worker.lastError || errors.recent_logs?.[0]?.message || backfill.lastError || '';
    errsSubEl.textContent = latestMsg
      ? `Unresolved: ${unresolvedErrs} • Backoff: ${worker.backoffCount || 0} • Latest: ${latestMsg.slice(0, 72)}`
      : `Unresolved: ${unresolvedErrs} • Backoff queue: ${worker.backoffCount || 0}`;
  }

  const pill = document.getElementById('emb-worker-status-pill');
  if (pill) {
    if (backfill.running) {
      pill.textContent = `Recalculating (${backfill.processed || 0}/${backfill.totalQueued || 0})`;
      pill.className = 'embedding-status-pill is-running';
    } else if (worker.detectFacesInCooldown) {
      pill.textContent = 'detect_faces Cooldown';
      pill.className = 'embedding-status-pill is-cooldown';
    } else if (worker.isProcessing) {
      pill.textContent = `Worker Active (Queue: ${worker.queueLength || 0})`;
      pill.className = 'embedding-status-pill is-running';
    } else {
      pill.textContent = 'detect_faces Healthy';
      pill.className = 'embedding-status-pill is-healthy';
    }
  }

  const recalcBtn = document.getElementById('btn-recalculate-embeddings');
  const stopBtn = document.getElementById('btn-stop-recalculate-embeddings');
  if (recalcBtn) {
    recalcBtn.disabled = Boolean(backfill.running);
    recalcBtn.style.opacity = backfill.running ? '0.65' : '1';
  }
  if (stopBtn) {
    stopBtn.style.display = backfill.running ? 'inline-flex' : 'none';
  }

  const progressBox = document.getElementById('emb-progress-box');
  if (progressBox) {
    if (backfill.running || (backfill.totalQueued > 0 && backfill.finishedAt)) {
      progressBox.style.display = 'block';
      const totalQ = Math.max(1, Number(backfill.totalQueued || 0));
      const proc = Number(backfill.processed || 0);
      const pct = Math.min(100, Math.round((proc / totalQ) * 100));
      const txtEl = document.getElementById('emb-progress-text');
      const cntEl = document.getElementById('emb-progress-counts');
      const fillEl = document.getElementById('emb-progress-fill');
      const metaEl = document.getElementById('emb-progress-meta');
      if (txtEl) {
        txtEl.textContent = backfill.running
          ? `Recalculating ${backfill.currentItem || '...'}`
          : (backfill.stopRequested ? 'Recalculation stopped' : 'Last recalculation complete');
      }
      if (cntEl) cntEl.textContent = `${proc.toLocaleString()} / ${Number(backfill.totalQueued || 0).toLocaleString()} (${pct}%)`;
      if (fillEl) fillEl.style.width = `${pct}%`;
      if (metaEl) {
        metaEl.textContent = `Saved: ${backfill.succeeded || 0} • Confirmed No-Face: ${backfill.noFaceCount || 0} • Errors: ${backfill.errorCount || 0}`;
      }
    } else {
      progressBox.style.display = 'none';
    }
  }

  if (backfill.running) {
    ensureEmbeddingPollTimer();
  } else {
    stopEmbeddingPollTimer();
  }

  const combinedErrors = [
    ...((backfill.recentErrors || []).map(e => ({
      title: `${e.label || e.targetType || 'Backfill'} (Live Batch)`,
      time: e.timestamp,
      message: e.error
    }))),
    ...((errors.recent_logs || []).map(e => ({
      title: `Log #${e.id} • ${e.path || 'face_api'} (${e.status || 'unresolved'})`,
      time: e.created_at,
      message: e.message
    })))
  ].slice(0, 20);

  const badge = document.getElementById('emb-recent-error-badge');
  if (badge) {
    badge.textContent = String(combinedErrors.length);
    badge.className = `embedding-error-badge${combinedErrors.length > 0 ? ' has-errors' : ''}`;
  }

  const list = document.getElementById('emb-errors-list');
  if (list) {
    if (combinedErrors.length === 0) {
      list.innerHTML = '<p class="embedding-errors-empty">No Face API or embedding calculation errors recorded.</p>';
    } else {
      list.innerHTML = combinedErrors.map(item => `
        <div class="embedding-error-row">
          <div class="embedding-error-row-head">
            <span>${escapeHtml(item.title)}</span>
            <span>${item.time ? escapeHtml(new Date(item.time).toLocaleString()) : ''}</span>
          </div>
          <div>${escapeHtml(item.message || '')}</div>
        </div>
      `).join('');
    }
  }
}

async function triggerEmbeddingRecalculation() {
  const includeNoFace = Boolean(document.getElementById('emb-retry-no-face')?.checked);
  const btn = document.getElementById('btn-recalculate-embeddings');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/admin/ai/recalculate-embeddings', {
      method: 'POST',
      body: JSON.stringify({
        includeNoFace,
        includePending: true,
        includeSubjects: true,
        includeMedia: true
      })
    });
    showToast(res.message || 'Embedding recalculation started', res.started ? 'success' : 'info');
    await loadEmbeddingStats();
    if (res.started) ensureEmbeddingPollTimer();
  } catch (err) {
    showToast(err.message || 'Failed to start embedding recalculation', 'error');
    if (btn) btn.disabled = false;
  }
}

async function stopEmbeddingRecalculation() {
  try {
    await api('/api/admin/ai/recalculate-embeddings/stop', { method: 'POST' });
    showToast('Stopping embedding recalculation after current item...', 'info');
    await loadEmbeddingStats();
  } catch (err) {
    showToast(err.message || 'Failed to stop recalculation', 'error');
  }
}

function updateAlertStats(data) {
  const total = data.total ?? (data.alerts ? data.alerts.length : 0);
  const duplicates = data.duplicateCount ?? (data.duplicates ? data.duplicates.length : 0);
  const media = data.inconsistencyCount ?? (data.mediaInconsistencies ? data.mediaInconsistencies.length : 0);

  const totalEl = document.getElementById('alert-stat-total');
  const dupEl = document.getElementById('alert-stat-duplicates');
  const mediaEl = document.getElementById('alert-stat-media');
  const pillAll = document.getElementById('pill-count-all');
  const pillDup = document.getElementById('pill-count-dup');
  const pillMedia = document.getElementById('pill-count-media');
  const dismissAllBtn = document.getElementById('btn-dismiss-all-alerts');

  if (totalEl) totalEl.textContent = total;
  if (dupEl) dupEl.textContent = duplicates;
  if (mediaEl) mediaEl.textContent = media;
  if (pillAll) pillAll.textContent = total;
  if (pillDup) pillDup.textContent = duplicates;
  if (pillMedia) pillMedia.textContent = media;
  if (dismissAllBtn) dismissAllBtn.style.display = total > 0 ? 'inline-flex' : 'none';
}

async function updateAlertsBadge(count) {
  const badge = document.getElementById('alerts-nav-badge');
  if (!badge) return;
  
  if (count === undefined) {
    try {
      const data = await api('/api/admin/ai/alerts?page=1&limit=1');
      count = data.total ?? 0;
      updateAlertStats(data);
    } catch (e) {
      count = 0;
    }
  }

  if (count > 0) {
    badge.textContent = count;
    badge.style.display = 'inline-flex';
  } else {
    badge.style.display = 'none';
  }
}

function filterFacialAlerts(filterType) {
  currentAlertFilter = filterType;
  alertsPage = 1;
  document.querySelectorAll('#alerts-filter-pills .filter-pill').forEach(pill => {
    pill.classList.toggle('active', pill.dataset.filter === filterType);
  });
  loadFacialAlerts(1);
}

function renderFacialAlertsPagination(p) {
  const container = document.getElementById('facial-alerts-pagination');
  if (!container) return;
  if (!p || p.total <= 0 || p.pages <= 1) {
    container.style.display = 'none';
    container.innerHTML = '';
    return;
  }
  const start = (p.page - 1) * p.limit + 1;
  const end = Math.min(p.page * p.limit, p.total);
  container.style.display = 'flex';
  container.innerHTML = `
    <button type="button" class="pagination-btn" ${p.page <= 1 ? 'disabled' : ''} onclick="loadFacialAlerts(${p.page - 1})">
      &laquo; Prev
    </button>
    <span class="pagination-info">Showing ${start}–${end} of ${p.total} alerts (Page ${p.page} of ${p.pages})</span>
    <button type="button" class="pagination-btn" ${p.page >= p.pages ? 'disabled' : ''} onclick="loadFacialAlerts(${p.page + 1})">
      Next &raquo;
    </button>
  `;
}

function renderFacialAlerts(filterType = 'all') {
  const container = document.getElementById('facial-alerts-list');
  if (!container || !cachedAlertsData) return;

  let list = cachedAlertsData.alerts || [];
  if (filterType === 'duplicate') {
    list = list.filter(a => a.type === 'duplicate_profile');
  } else if (filterType === 'inconsistency') {
    list = list.filter(a => a.type === 'media_inconsistency');
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: 48px 20px; text-align: center; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0;">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          <polyline points="9 12 11 14 15 10"/>
        </svg>
        <h3 style="margin-top: 12px; font-size: 1.1rem; color: #0f172a;">All Clear! No Active Alerts</h3>
        <p style="color: #64748b; font-size: 0.88rem; max-width: 440px; margin: 6px auto 0;">All profile avatars and uploaded media pass facial recognition consistency checks.</p>
      </div>`;
    return;
  }

  container.innerHTML = list.map(a => {
    const isDup = a.type === 'duplicate_profile';
    const simPercent = Math.round(a.similarity_percent);
    const scoreClass = simPercent >= 85 ? 'high' : simPercent >= 60 ? 'med' : 'low';

    return `
      <div class="facial-alert-card" data-id="${a.id}">
        <div class="facial-alert-main">
          <div class="facial-alert-comparison">
            <img src="${a.subject_avatar || '/favicon.ico'}" onerror="this.src='/favicon.ico'" class="facial-alert-avatar" alt="${escapeHtml(a.subject_name || '')}" title="${escapeHtml(a.subject_name || '')}">
            <span class="facial-alert-vs">VS</span>
            ${isDup ? `
              <img src="${a.matched_subject_avatar || '/favicon.ico'}" onerror="this.src='/favicon.ico'" class="facial-alert-avatar" alt="${escapeHtml(a.matched_subject_name || '')}" title="${escapeHtml(a.matched_subject_name || '')}">
            ` : `
              <img src="${a.media_thumb || a.media_url || '/favicon.ico'}" onerror="this.src='/favicon.ico'" class="facial-alert-media-thumb" alt="Uploaded Media">
            `}
          </div>
          <div class="facial-alert-details">
            <span class="facial-alert-badge ${isDup ? 'dup' : 'media'}">
              ${isDup ? 'Duplicate Profile (Avatar vs Avatar)' : 'Media Consistency Mismatch'}
            </span>
            <div class="facial-alert-heading">
              ${isDup 
                ? `Avatar of <strong>${escapeHtml(a.subject_name || 'Profile')}</strong> matches with <strong>${escapeHtml(a.matched_subject_name || 'Profile')}</strong>`
                : `Media in <strong>${escapeHtml(a.subject_name || 'Subject')}</strong> does not match profile avatar`
              }
            </div>
            <div class="facial-alert-meta">
              <span>Similarity Match: <span class="facial-alert-match-score ${scoreClass}">${simPercent}%</span></span>
              ${isDup ? `<span>•</span><span>Uniqueness: <strong style="color: ${100 - simPercent >= 70 ? '#10b981' : 100 - simPercent >= 40 ? '#d97706' : '#ef4444'};">${Math.round((100 - simPercent) * 10) / 10}%</strong></span>` : ''}
              <span>•</span>
              <span>Detected ${formatDate(a.created_at)}</span>
              ${a.media_type ? `<span>•</span><span style="text-transform: capitalize;">Type: ${escapeHtml(a.media_type)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="facial-alert-actions">
          <a href="/admin/subject-form.html?id=${a.subject_id}" class="btn btn-secondary btn-sm">Inspect #${a.subject_id}</a>
          ${isDup && a.matched_subject_id ? `<a href="/admin/subject-form.html?id=${a.matched_subject_id}" class="btn btn-secondary btn-sm">Inspect #${a.matched_subject_id}</a>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" onclick="dismissFacialAlert(${a.id})">Dismiss</button>
        </div>
      </div>
    `;
  }).join('');
}

async function dismissFacialAlert(id) {
  try {
    await api(`/api/admin/ai/alerts/${id}/dismiss`, { method: 'POST' });
    showToast('Alert dismissed', 'success');
    loadFacialAlerts(alertsPage);
  } catch (err) {
    showToast('Failed to dismiss alert: ' + err.message, 'error');
  }
}

async function dismissAllFacialAlerts() {
  const apiType = mapAlertFilterToApiType(currentAlertFilter);
  const label = apiType === 'duplicate_profile'
    ? 'all duplicate profile alerts'
    : (apiType === 'media_inconsistency' ? 'all media inconsistency alerts' : 'all active facial alerts');
  if (!confirm(`Dismiss ${label}?`)) return;
  try {
    const res = await api('/api/admin/ai/alerts/dismiss-all', {
      method: 'POST',
      body: JSON.stringify({ type: apiType })
    });
    showToast(`Dismissed ${res.changes || 0} alert(s)`, 'success');
    loadFacialAlerts(1);
  } catch (err) {
    showToast('Failed to dismiss alerts: ' + err.message, 'error');
  }
}

// ─── User Messages Management (Admin -> User) ───────────
async function loadUserMessages(userId) {
  const container = document.getElementById('user-messages-list');
  const countBadge = document.getElementById('user-messages-count');
  if (!container) return;
  container.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading messages...</p></div>';

  try {
    const data = await api(`/api/admin/users/${userId}/messages`);
    const messages = data.messages || [];

    if (countBadge) countBadge.textContent = `${messages.length} message${messages.length === 1 ? '' : 's'}`;

    if (messages.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding: 24px; text-align: center;">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
          <p style="margin-top: 8px; color: #94a3b8; font-size: 0.85rem;">No messages sent to this user yet.</p>
        </div>`;
      return;
    }

    container.innerHTML = messages.map(msg => `
      <div class="user-msg-item" data-id="${msg.id}">
        <div class="user-msg-content-wrap">
          <div class="user-msg-top">
            <span class="user-msg-title">${escapeHtml(msg.title || 'Admin Notification')}</span>
            <span class="user-msg-status ${msg.is_read ? 'read' : 'unread'}">${msg.is_read ? 'Read by user' : 'Unread'}</span>
          </div>
          <div class="user-msg-text">${escapeHtml(msg.message)}</div>
          <div class="user-msg-time">${formatDate(msg.created_at)}</div>
        </div>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick="deleteUserMessage(${userId}, ${msg.id})" title="Delete message">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
        </button>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="error-state"><p>Failed to load messages: ${escapeHtml(err.message)}</p></div>`;
  }
}

async function sendUserMessage() {
  if (!currentUserDetail) return;
  const userId = typeof currentUserDetail === 'object' ? currentUserDetail.id : currentUserDetail;
  const titleInput = document.getElementById('user-msg-title');
  const contentInput = document.getElementById('user-msg-content');
  const sendBtn = document.getElementById('user-msg-send-btn');

  const title = titleInput?.value.trim() || 'Admin Notification';
  const message = contentInput?.value.trim();

  if (!message) {
    showToast('Please enter a message for the user', 'error');
    contentInput?.focus();
    return;
  }

  sendBtn.disabled = true;
  sendBtn.textContent = 'Sending...';

  try {
    const res = await api(`/api/admin/users/${userId}/message`, {
      method: 'POST',
      body: JSON.stringify({ title, message })
    });

    showToast(res.message || 'Notification sent successfully!', 'success');
    if (contentInput) contentInput.value = '';
    if (titleInput) titleInput.value = '';
    loadUserMessages(userId);
  } catch (err) {
    showToast('Failed to send message: ' + err.message, 'error');
  } finally {
    sendBtn.disabled = false;
    sendBtn.innerHTML = `
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="22" y1="2" x2="11" y2="13"/>
        <polygon points="22 2 15 22 11 13 2 9 22 2"/>
      </svg>
      Send Notification
    `;
  }
}

async function deleteUserMessage(userId, messageId) {
  if (!confirm('Are you sure you want to delete this sent notification?')) return;
  try {
    await api(`/api/admin/users/${userId}/messages/${messageId}`, {
      method: 'DELETE'
    });
    showToast('Message deleted', 'success');
    loadUserMessages(userId);
  } catch (err) {
    showToast('Failed to delete message: ' + err.message, 'error');
  }
}

// ============================================
// UI SETTINGS LOGIC
// ============================================

let uiRedirectLinks = [];

const REDIRECT_ICON_PRESETS = [
  { icon: 'fas fa-globe', title: 'Website / Globe' },
  { icon: 'fas fa-external-link-alt', title: 'External Link' },
  { icon: 'fas fa-fire', title: 'Trending / Fire' },
  { icon: 'fas fa-star', title: 'Star / Featured' },
  { icon: 'fas fa-film', title: 'Videos / Film' },
  { icon: 'fas fa-video', title: 'Video Camera' },
  { icon: 'fas fa-camera', title: 'Photography' },
  { icon: 'fas fa-images', title: 'Gallery' },
  { icon: 'fas fa-heart', title: 'Favorites' },
  { icon: 'fas fa-gem', title: 'Premium / VIP' },
  { icon: 'fas fa-bolt', title: 'Flash / Fast' },
  { icon: 'fas fa-compass', title: 'Discover' },
  { icon: 'fas fa-rocket', title: 'Launch' },
  { icon: 'fas fa-shopping-bag', title: 'Store / Shop' },
  { icon: 'fas fa-music', title: 'Audio / Music' },
  { icon: 'fas fa-gamepad', title: 'Games' }
];

async function loadUISettings() {
  try {
    const res = await api('/api/admin/ui-settings');
    if (!res || !res.settings) return;
    const s = res.settings;

    // App Name
    const appNameInput = $('#ui-setting-app-name');
    if (appNameInput) appNameInput.value = s.app_name || 'MediaShare';
    if (window.MediaWatermark) window.MediaWatermark.setSiteName(s.app_name || 'MediaShare');

    // Footer Text
    const footerInput = $('#ui-setting-footer-text');
    if (footerInput) footerInput.value = s.footer_text || '© 2026 MediaShare';

    // App Icon
    const iconUrlInput = $('#ui-setting-icon-url');
    if (iconUrlInput) iconUrlInput.value = s.app_icon_url || '';
    renderAppIconPreview(s.app_icon_url);

    // Accent Color
    const accentInput = $('#ui-setting-accent-color');
    if (accentInput) accentInput.value = s.accent_color || '#e1306c';
    $$('.color-swatch-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.color === (s.accent_color || '#e1306c'));
    });

    // Grid Layout & Columns
    const gridLayoutInput = $('#ui-setting-grid-layout');
    if (gridLayoutInput) gridLayoutInput.value = s.grid_layout || '4x5';

    const colsSelect = $('#ui-setting-grid-cols');
    if (colsSelect) colsSelect.value = String(s.grid_columns || 4);

    const perPageInput = $('#ui-setting-profiles-per-page');
    if (perPageInput) perPageInput.value = s.profiles_per_page || 20;

    const aspectSelect = $('#ui-setting-card-aspect');
    if (aspectSelect) aspectSelect.value = s.card_aspect_ratio || 'portrait';

    const enablePagInput = $('#ui-setting-enable-pagination');
    if (enablePagInput) enablePagInput.checked = s.enable_pagination !== 0;

    const showTrendingInput = $('#ui-setting-show-trending');
    if (showTrendingInput) showTrendingInput.checked = s.show_trending_banner !== 0;

    const showTopNotifInput = $('#ui-setting-show-top-notif');
    if (showTopNotifInput) showTopNotifInput.checked = s.show_top_notification_bar !== 0;

    const topNotifMsgInput = $('#ui-setting-top-notif-message');
    if (topNotifMsgInput) topNotifMsgInput.value = s.top_notification_message || '';

    // Redirect Links
    uiRedirectLinks = Array.isArray(s.redirect_links)
      ? s.redirect_links.map(item => ({
          label: item.label || 'Sister Site',
          url: item.url || '',
          icon: item.icon || 'fas fa-external-link-alt',
          icon_url: item.icon_url || '',
          new_tab: item.new_tab !== false
        }))
      : [];
    renderRedirectLinksEditor();

    // Highlight Preset Button
    highlightPresetButton(s.grid_layout || '4x5');

    // Update live simulator
    updateLiveBrandingPreview();
  } catch (err) {
    console.error('Failed to load UI settings:', err);
    showToast('Failed to load UI settings: ' + err.message, 'error');
  }
}

function renderAppIconPreview(iconUrl) {
  const previewImg = $('#appIconPreviewImg');
  const defaultSvg = $('#appIconDefaultSvg');
  const simIconBox = $('#simAppIconBox');

  if (iconUrl && iconUrl.trim()) {
    if (previewImg) {
      previewImg.src = iconUrl;
      previewImg.style.display = 'block';
    }
    if (defaultSvg) defaultSvg.style.display = 'none';

    if (simIconBox) {
      simIconBox.innerHTML = `<img src="${iconUrl}" alt="Icon">`;
    }
  } else {
    if (previewImg) {
      previewImg.src = '';
      previewImg.style.display = 'none';
    }
    if (defaultSvg) defaultSvg.style.display = 'block';

    if (simIconBox) {
      simIconBox.innerHTML = `
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
          <circle cx="8.5" cy="8.5" r="1.5"/>
          <polyline points="21 15 16 10 5 21"/>
        </svg>
      `;
    }
  }
}

function updateLiveBrandingPreview() {
  const appName = $('#ui-setting-app-name')?.value.trim() || 'MediaShare';
  const simTitle = $('#simAppNameText');
  if (simTitle) simTitle.textContent = appName;

  const footerText = $('#ui-setting-footer-text')?.value.trim() || '© 2026 MediaShare';
  const simFooter = $('#simFooterText');
  if (simFooter) simFooter.textContent = footerText;

  const iconUrl = $('#ui-setting-icon-url')?.value.trim();
  renderAppIconPreview(iconUrl);
  renderNavbarSimRedirects();
  updateTopNotifPreview();
}

function updateTopNotifPreview() {
  const bar = $('#simTopNotifBar');
  const textEl = $('#simTopNotifText');
  const hiddenNote = $('#simTopNotifHiddenNote');
  if (!bar || !textEl) return;

  const enabled = $('#ui-setting-show-top-notif')?.checked !== false;
  const msg = $('#ui-setting-top-notif-message')?.value.trim() || '';
  const accent = $('#ui-setting-accent-color')?.value || '#e1306c';

  bar.style.boxShadow = `inset 0 2px 0 ${accent}`;
  const icon = bar.querySelector('.fa-bullhorn');
  if (icon) icon.style.color = accent;

  if (enabled && msg) {
    textEl.textContent = msg;
    bar.style.opacity = '1';
    if (hiddenNote) hiddenNote.style.display = 'none';
  } else {
    textEl.textContent = msg || 'No notification message set yet';
    bar.style.opacity = '0.45';
    if (hiddenNote) hiddenNote.style.display = 'block';
  }
}

function renderNavbarSimRedirects() {
  const simRedirects = $('#simRedirectButtons');
  if (!simRedirects) return;

  const valid = uiRedirectLinks.filter(item => item && item.url && item.url.trim());
  simRedirects.innerHTML = valid.map(item => {
    const label = escapeHtml(item.label || 'Link');
    if (item.icon_url && item.icon_url.trim()) {
      return `<span class="sim-redirect-btn" title="${label}"><img src="${escapeHtml(item.icon_url)}" alt="${label}"></span>`;
    }
    const iconCls = escapeHtml(item.icon || 'fas fa-external-link-alt');
    return `<span class="sim-redirect-btn" title="${label}"><i class="${iconCls}"></i></span>`;
  }).join('');
}

function renderRedirectLinksEditor() {
  const listEl = $('#ui-redirect-links-list');
  if (!listEl) return;

  if (!uiRedirectLinks || uiRedirectLinks.length === 0) {
    listEl.innerHTML = `
      <div class="redirect-links-empty">
        <i class="fas fa-link"></i>
        <p style="margin:0; font-weight:600; color:#334155;">No sister website buttons configured yet</p>
        <p style="margin:0; font-size:0.82rem;">Click <strong>Add Redirect Button</strong> above to add icon shortcuts before the Home button.</p>
      </div>
    `;
    renderNavbarSimRedirects();
    return;
  }

  listEl.innerHTML = uiRedirectLinks.map((item, idx) => {
    const iconPreviewHtml = (item.icon_url && item.icon_url.trim())
      ? `<img src="${escapeHtml(item.icon_url)}" alt="${escapeHtml(item.label || 'Icon')}">`
      : `<i class="${escapeHtml(item.icon || 'fas fa-globe')}"></i>`;

    const presetsHtml = REDIRECT_ICON_PRESETS.map(p => {
      const isActive = !item.icon_url && (item.icon || 'fas fa-external-link-alt') === p.icon;
      return `
        <button type="button" class="redirect-preset-btn ${isActive ? 'active' : ''}" title="${escapeHtml(p.title)}" onclick="selectRedirectPresetIcon(${idx}, '${p.icon}')">
          <i class="${p.icon}"></i>
        </button>
      `;
    }).join('');

    return `
      <div class="redirect-link-row" data-index="${idx}">
        <div class="redirect-icon-preview-col">
          <div class="redirect-icon-preview-box" title="Navbar button preview">
            ${iconPreviewHtml}
          </div>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer; font-size:0.72rem; padding:4px 8px;" title="Upload custom PNG/SVG/JPG icon">
            <i class="fas fa-upload"></i> Icon
            <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" style="display:none;" onchange="handleRedirectIconUpload(${idx}, event)">
          </label>
          ${item.icon_url ? `<button type="button" class="btn btn-ghost btn-sm" style="font-size:0.7rem; padding:2px 6px;" onclick="clearRedirectCustomIcon(${idx})">Use Vector</button>` : ''}
        </div>

        <div class="redirect-row-fields">
          <div class="redirect-row-top-grid">
            <div>
              <label class="form-label" style="font-size:0.76rem; margin-bottom:4px;">Button Tooltip / Name</label>
              <input type="text" class="form-input" placeholder="e.g. Sister Site" value="${escapeHtml(item.label || '')}" oninput="updateRedirectLinkField(${idx}, 'label', this.value)">
            </div>
            <div>
              <label class="form-label" style="font-size:0.76rem; margin-bottom:4px;">Target Redirect URL</label>
              <input type="url" class="form-input" placeholder="https://sister-website.com" value="${escapeHtml(item.url || '')}" oninput="updateRedirectLinkField(${idx}, 'url', this.value)">
            </div>
          </div>

          <div>
            <label class="form-label" style="font-size:0.76rem; margin-bottom:6px;">Select Icon Preset or Enter Custom Icon Class / Image URL</label>
            <div class="redirect-icon-config-row">
              <div class="redirect-icon-presets">
                ${presetsHtml}
              </div>
            </div>
            <div class="redirect-row-top-grid" style="margin-top:8px;">
              <input type="text" class="form-input" style="font-size:0.8rem;" placeholder="FontAwesome class (e.g. fas fa-globe)" value="${escapeHtml(item.icon || 'fas fa-external-link-alt')}" oninput="updateRedirectLinkField(${idx}, 'icon', this.value)">
              <input type="url" class="form-input" style="font-size:0.8rem;" placeholder="Or paste custom icon image URL (optional)" value="${escapeHtml(item.icon_url || '')}" oninput="updateRedirectLinkField(${idx}, 'icon_url', this.value)">
            </div>
          </div>
        </div>

        <div class="redirect-row-actions">
          <div class="redirect-order-btns">
            <button type="button" class="btn btn-ghost btn-sm" onclick="moveRedirectLink(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} title="Move Left / Up">
              <i class="fas fa-arrow-up"></i>
            </button>
            <button type="button" class="btn btn-ghost btn-sm" onclick="moveRedirectLink(${idx}, 1)" ${idx === uiRedirectLinks.length - 1 ? 'disabled' : ''} title="Move Right / Down">
              <i class="fas fa-arrow-down"></i>
            </button>
            <button type="button" class="btn btn-ghost btn-sm" style="color:#ef4444;" onclick="removeRedirectLink(${idx})" title="Delete Button">
              <i class="fas fa-trash-alt"></i>
            </button>
          </div>
          <label style="display:flex; align-items:center; gap:6px; font-size:0.78rem; color:#475569; cursor:pointer; margin-top:6px;">
            <input type="checkbox" ${item.new_tab !== false ? 'checked' : ''} onchange="updateRedirectLinkField(${idx}, 'new_tab', this.checked)">
            Open in new tab
          </label>
        </div>
      </div>
    `;
  }).join('');

  renderNavbarSimRedirects();
}

function addRedirectLink() {
  if (uiRedirectLinks.length >= 20) {
    showToast('Maximum 20 redirect buttons allowed.', 'warning');
    return;
  }
  uiRedirectLinks.push({
    label: `Sister Site ${uiRedirectLinks.length + 1}`,
    url: '',
    icon: 'fas fa-globe',
    icon_url: '',
    new_tab: true
  });
  renderRedirectLinksEditor();
}

function removeRedirectLink(idx) {
  uiRedirectLinks.splice(idx, 1);
  renderRedirectLinksEditor();
}

function moveRedirectLink(idx, delta) {
  const target = idx + delta;
  if (target < 0 || target >= uiRedirectLinks.length) return;
  const [moved] = uiRedirectLinks.splice(idx, 1);
  uiRedirectLinks.splice(target, 0, moved);
  renderRedirectLinksEditor();
}

function updateRedirectLinkField(idx, field, value) {
  if (!uiRedirectLinks[idx]) return;
  uiRedirectLinks[idx][field] = value;
  if (field === 'icon' || field === 'icon_url' || field === 'label') {
    const row = document.querySelector(`.redirect-link-row[data-index="${idx}"]`);
    const previewBox = row?.querySelector('.redirect-icon-preview-box');
    if (previewBox) {
      const item = uiRedirectLinks[idx];
      previewBox.innerHTML = (item.icon_url && item.icon_url.trim())
        ? `<img src="${escapeHtml(item.icon_url)}" alt="${escapeHtml(item.label || 'Icon')}">`
        : `<i class="${escapeHtml(item.icon || 'fas fa-globe')}"></i>`;
    }
  }
  renderNavbarSimRedirects();
}

function selectRedirectPresetIcon(idx, iconClass) {
  if (!uiRedirectLinks[idx]) return;
  uiRedirectLinks[idx].icon = iconClass;
  uiRedirectLinks[idx].icon_url = '';
  renderRedirectLinksEditor();
}

function clearRedirectCustomIcon(idx) {
  if (!uiRedirectLinks[idx]) return;
  uiRedirectLinks[idx].icon_url = '';
  renderRedirectLinksEditor();
}

async function handleRedirectIconUpload(idx, e) {
  const file = e.target.files?.[0];
  if (!file || !uiRedirectLinks[idx]) return;

  const formData = new FormData();
  formData.append('avatar', file);

  try {
    showToast('Uploading button icon...', 'info');
    const res = await fetch('/api/admin/ui-settings/redirect-icon', {
      method: 'POST',
      credentials: 'include',
      body: formData
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Icon upload failed');
    }
    uiRedirectLinks[idx].icon_url = data.icon_url;
    renderRedirectLinksEditor();
    showToast('Button icon uploaded!', 'success');
  } catch (err) {
    console.error('Redirect icon upload error:', err);
    showToast('Failed to upload icon: ' + err.message, 'error');
  }
}

async function handleAppIconSelected(e) {
  const file = e.target.files?.[0];
  if (!file) return;

  const formData = new FormData();
  formData.append('avatar', file);

  try {
    showToast('Uploading custom app icon...', 'info');
    const res = await fetch('/api/admin/ui-settings/icon', {
      method: 'POST',
      credentials: 'include',
      body: formData
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Icon upload failed');
    }

    const iconUrl = data.app_icon_url;
    const iconUrlInput = $('#ui-setting-icon-url');
    if (iconUrlInput) iconUrlInput.value = iconUrl;
    renderAppIconPreview(iconUrl);
    showToast('App icon uploaded successfully!', 'success');
  } catch (err) {
    console.error('App icon upload error:', err);
    showToast('Failed to upload app icon: ' + err.message, 'error');
  }
}

async function resetAppIcon() {
  try {
    const res = await api('/api/admin/ui-settings/reset-icon', { method: 'POST' });
    const iconUrlInput = $('#ui-setting-icon-url');
    if (iconUrlInput) iconUrlInput.value = '';
    renderAppIconPreview('');
    showToast('App icon reset to default!', 'success');
  } catch (err) {
    showToast('Failed to reset app icon: ' + err.message, 'error');
  }
}

function selectAccentColor(color, btnElement) {
  const colorInput = $('#ui-setting-accent-color');
  if (colorInput) colorInput.value = color;

  $$('.color-swatch-btn').forEach(b => b.classList.remove('active'));
  if (btnElement) {
    btnElement.classList.add('active');
  } else {
    const match = $(`.color-swatch-btn[data-color="${color}"]`);
    if (match) match.classList.add('active');
  }

  const simIcon = $('#simAppIconBox');
  if (simIcon) simIcon.style.color = color;
  updateTopNotifPreview();
}

function highlightPresetButton(presetName) {
  $$('.grid-preset-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.preset === presetName);
  });
}

function applyGridPreset(preset, cols, limit) {
  const layoutInput = $('#ui-setting-grid-layout');
  if (layoutInput) layoutInput.value = preset;

  const colsSelect = $('#ui-setting-grid-cols');
  if (colsSelect) colsSelect.value = String(cols);

  const perPageInput = $('#ui-setting-profiles-per-page');
  if (perPageInput) perPageInput.value = limit;

  highlightPresetButton(preset);
}

function selectCustomGrid() {
  const layoutInput = $('#ui-setting-grid-layout');
  if (layoutInput) layoutInput.value = 'custom';
  highlightPresetButton('custom');
}

function onCustomGridParamChange() {
  const cols = Number($('#ui-setting-grid-cols')?.value) || 4;
  const limit = Number($('#ui-setting-profiles-per-page')?.value) || 20;

  let matched = false;
  $$('.grid-preset-btn').forEach(btn => {
    if (btn.dataset.preset !== 'custom') {
      const pCols = Number(btn.dataset.cols);
      const pLimit = Number(btn.dataset.limit);
      if (pCols === cols && pLimit === limit) {
        btn.classList.add('active');
        const layoutInput = $('#ui-setting-grid-layout');
        if (layoutInput) layoutInput.value = btn.dataset.preset;
        matched = true;
      } else {
        btn.classList.remove('active');
      }
    }
  });

  if (!matched) {
    selectCustomGrid();
  }
}

async function saveUISettings() {
  const saveBtn = $('#btn-save-ui-settings');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = '<span class="spinner" style="width:16px;height:16px;border-width:2px;"></span> Saving...';
  }

  try {
    const payload = {
      app_name: $('#ui-setting-app-name')?.value.trim() || 'MediaShare',
      app_icon_url: $('#ui-setting-icon-url')?.value.trim() || '',
      grid_layout: $('#ui-setting-grid-layout')?.value || '4x5',
      grid_columns: Number($('#ui-setting-grid-cols')?.value) || 4,
      profiles_per_page: Number($('#ui-setting-profiles-per-page')?.value) || 20,
      card_aspect_ratio: $('#ui-setting-card-aspect')?.value || 'portrait',
      enable_pagination: $('#ui-setting-enable-pagination')?.checked ? 1 : 0,
      show_trending_banner: $('#ui-setting-show-trending')?.checked ? 1 : 0,
      show_top_notification_bar: $('#ui-setting-show-top-notif')?.checked ? 1 : 0,
      top_notification_message: $('#ui-setting-top-notif-message')?.value.trim() || '',
      accent_color: $('#ui-setting-accent-color')?.value || '#e1306c',
      footer_text: $('#ui-setting-footer-text')?.value.trim() || '© 2026 MediaShare',
      redirect_links: uiRedirectLinks
    };

    const res = await api('/api/admin/ui-settings', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (res && res.success) {
      showToast('UI & Dashboard Settings successfully saved!', 'success');
      if (window.MediaWatermark) {
        window.MediaWatermark.setSiteName(res.settings?.app_name || payload.app_name || 'MediaShare');
      }
      try {
        localStorage.setItem('ui_settings', JSON.stringify(res.settings));
      } catch (e) {}
    } else {
      throw new Error(res?.error || 'Failed to save settings');
    }
  } catch (err) {
    console.error('Error saving UI settings:', err);
    showToast('Failed to save UI settings: ' + err.message, 'error');
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
          <polyline points="17 21 17 13 7 13 7 21"/>
          <polyline points="7 3 7 8 15 8"/>
        </svg>
        Save Settings
      `;
    }
  }
}

// ─── Traffic Monitoring & Analytics ──────────────────────────────
let trafficState = {
  period: '7d',
  country: '',
  referrer: '',
  subjectId: '',
  ip: '',
  search: '',
  page: 1,
  limit: 20,
  countriesData: [],
  countriesPage: 1,
  countriesLimit: 5,
  referrersData: [],
  referrersPage: 1,
  referrersLimit: 5,
  profilesData: [],
  profilesPage: 1,
  profilesLimit: 5
};

// Flag emoji lookup from country code
function getCountryFlagEmoji(code) {
  if (!code || code === 'XX' || code === 'UNKNOWN') return '🌐';
  if (code === 'LOC') return '💻';
  try {
    const codePoints = code
      .toUpperCase()
      .split('')
      .map(c => 127397 + c.charCodeAt());
    return String.fromCodePoint(...codePoints);
  } catch (e) {
    return '🌐';
  }
}

// Icon for referral websites & platforms
function getReferrerIcon(domain) {
  const d = (domain || '').toLowerCase();
  if (d.includes('google')) return '🔍';
  if (d.includes('instagram')) return '📸';
  if (d.includes('twitter') || d.includes('t.co') || d.includes('x.com')) return '🐦';
  if (d.includes('youtube')) return '▶️';
  if (d.includes('facebook') || d.includes('fb.com')) return '👤';
  if (d.includes('reddit')) return '🤖';
  if (d.includes('tiktok')) return '🎵';
  if (d.includes('pinterest')) return '📌';
  if (d.includes('linkedin')) return '💼';
  if (d.includes('bing') || d.includes('yahoo') || d.includes('duckduckgo')) return '🔎';
  if (d.includes('direct') || d.includes('none') || d.includes('internal')) return '🔗';
  return '🌐';
}

async function loadTrafficAnalytics() {
  const period = $('#traffic-period-select')?.value || trafficState.period;
  trafficState.period = period;

  // 1. Fetch summary
  try {
    const params = new URLSearchParams({
      period: trafficState.period,
      country: trafficState.country,
      subject_id: trafficState.subjectId,
      ip: trafficState.ip
    });
    const summaryRes = await api(`/api/admin/traffic/summary?${params.toString()}`);
    if (summaryRes.success && summaryRes.summary) {
      const s = summaryRes.summary;
      if ($('#stat-traffic-views')) $('#stat-traffic-views').textContent = (s.total_views || 0).toLocaleString();
      if ($('#stat-traffic-visitors')) $('#stat-traffic-visitors').textContent = (s.unique_visitors || 0).toLocaleString();
      if ($('#stat-traffic-countries')) $('#stat-traffic-countries').textContent = (s.total_countries || 0).toLocaleString();
      if ($('#stat-traffic-top-country')) {
        if (s.top_country) {
          const flag = getCountryFlagEmoji(s.top_country.code);
          $('#stat-traffic-top-country').innerHTML = `<span style="font-size: 1.1em; margin-right: 4px;">${flag}</span> ${escapeHtml(s.top_country.name)} <span style="font-size: 12px; color: var(--color-text-secondary);">(${s.top_country.count})</span>`;
        } else {
          $('#stat-traffic-top-country').textContent = 'None yet';
        }
      }
      if ($('#stat-traffic-top-referrer')) {
        if (s.top_referrer) {
          const icon = getReferrerIcon(s.top_referrer.domain);
          $('#stat-traffic-top-referrer').innerHTML = `<span style="font-size: 1.1em; margin-right: 4px;">${icon}</span> ${escapeHtml(s.top_referrer.domain)} <span style="font-size: 12px; color: var(--color-text-secondary);">(${s.top_referrer.count})</span>`;
        } else {
          $('#stat-traffic-top-referrer').textContent = 'None yet';
        }
      }
    }
  } catch (err) {
    console.warn('Error loading traffic summary:', err);
  }

  // 2. Fetch country distribution
  try {
    const countryParams = new URLSearchParams({
      period: trafficState.period,
      subject_id: trafficState.subjectId
    });
    const cRes = await api(`/api/admin/traffic/countries?${countryParams.toString()}`);
    if (cRes.success && cRes.countries) {
      renderCountryDistribution(cRes.countries);
      populateCountryFilterDropdown(cRes.countries);
    }
  } catch (err) {
    console.warn('Error loading country distribution:', err);
  }

  // 3. Fetch referral websites distribution
  try {
    const refParams = new URLSearchParams({
      period: trafficState.period,
      subject_id: trafficState.subjectId
    });
    const rRes = await api(`/api/admin/traffic/referrers?${refParams.toString()}`);
    if (rRes.success && rRes.referrers) {
      renderReferrerDistribution(rRes.referrers);
    }
  } catch (err) {
    console.warn('Error loading referrer distribution:', err);
  }

  // 4. Fetch per-profile bifurcation
  try {
    const profileParams = new URLSearchParams({
      period: trafficState.period,
      country: trafficState.country
    });
    const pRes = await api(`/api/admin/traffic/profiles?${profileParams.toString()}`);
    if (pRes.success && pRes.profiles) {
      renderProfileBifurcation(pRes.profiles);
      populateProfileFilterDropdown(pRes.profiles);
    }
  } catch (err) {
    console.warn('Error loading profile bifurcation:', err);
  }

  // 5. Fetch visitor access logs
  await loadTrafficLogs();
}

function renderCountryDistribution(countries) {
  trafficState.countriesData = countries || [];
  trafficState.countriesPage = 1;
  const countBadge = $('#traffic-country-count-badge');
  if (countBadge) countBadge.textContent = `${trafficState.countriesData.length} Countries`;
  renderCountryPage();
}

function renderCountryPage() {
  const container = $('#traffic-country-bars');
  const pag = $('#traffic-country-pagination');
  const info = $('#traffic-country-pagination-info');
  const indicator = $('#traffic-country-page-indicator');
  const prevBtn = $('#traffic-country-prev');
  const nextBtn = $('#traffic-country-next');
  if (!container) return;

  const data = trafficState.countriesData || [];
  const total = data.length;
  const limit = trafficState.countriesLimit || 5;
  const maxPage = Math.max(1, Math.ceil(total / limit));
  if (trafficState.countriesPage > maxPage) trafficState.countriesPage = maxPage;
  const page = trafficState.countriesPage || 1;

  if (total === 0) {
    container.innerHTML = `
      <div class="traffic-empty-state">
        <div class="traffic-empty-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"/>
            <line x1="2" y1="12" x2="22" y2="12"/>
            <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
          </svg>
        </div>
        <h4 class="traffic-empty-title">No Geographic Traffic Yet</h4>
        <p class="traffic-empty-desc">Profile views will automatically be mapped here by country origin in real time.</p>
      </div>
    `;
    if (pag) pag.style.display = 'none';
    return;
  }

  if (pag) pag.style.display = 'flex';
  const startIdx = (page - 1) * limit;
  const endIdx = Math.min(startIdx + limit, total);
  const pageItems = data.slice(startIdx, endIdx);

  container.innerHTML = pageItems.map(c => {
    const flag = getCountryFlagEmoji(c.country_code);
    const isSelected = trafficState.country === c.country_code;
    return `
      <div class="country-bar-item ${isSelected ? 'active-filter' : ''}" onclick="filterTrafficByCountry('${escapeHtml(c.country_code)}')">
        <div class="country-bar-info">
          <div class="country-bar-name">
            <span class="country-flag">${flag}</span>
            <span class="country-text">${escapeHtml(c.country_name)}</span>
            <span class="country-code-pill">${escapeHtml(c.country_code)}</span>
          </div>
          <div class="country-bar-count">
            <strong>${c.count.toLocaleString()}</strong> views (${c.percent}%)
          </div>
        </div>
        <div class="country-bar-track">
          <div class="country-bar-fill" style="width: ${Math.max(c.percent, 3)}%;"></div>
        </div>
      </div>
    `;
  }).join('');

  if (info) info.textContent = `Showing ${startIdx + 1}-${endIdx} of ${total} countries`;
  if (indicator) indicator.textContent = `Page ${page} of ${maxPage}`;
  if (prevBtn) prevBtn.disabled = page <= 1;
  if (nextBtn) nextBtn.disabled = page >= maxPage;
}

function changeCountryPage(delta) {
  const total = (trafficState.countriesData || []).length;
  const limit = trafficState.countriesLimit || 5;
  const maxPage = Math.max(1, Math.ceil(total / limit));
  const newPage = (trafficState.countriesPage || 1) + delta;
  if (newPage >= 1 && newPage <= maxPage) {
    trafficState.countriesPage = newPage;
    renderCountryPage();
  }
}

function renderReferrerDistribution(referrers) {
  trafficState.referrersData = referrers || [];
  trafficState.referrersPage = 1;
  const countBadge = $('#traffic-referrer-count-badge');
  if (countBadge) countBadge.textContent = `${trafficState.referrersData.length} Sources`;
  renderReferrerPage();
}

function renderReferrerPage() {
  const container = $('#traffic-referrer-bars');
  const pag = $('#traffic-referrer-pagination');
  const info = $('#traffic-referrer-pagination-info');
  const indicator = $('#traffic-referrer-page-indicator');
  const prevBtn = $('#traffic-referrer-prev');
  const nextBtn = $('#traffic-referrer-next');
  if (!container) return;

  const data = trafficState.referrersData || [];
  const total = data.length;
  const limit = trafficState.referrersLimit || 5;
  const maxPage = Math.max(1, Math.ceil(total / limit));
  if (trafficState.referrersPage > maxPage) trafficState.referrersPage = maxPage;
  const page = trafficState.referrersPage || 1;

  if (total === 0) {
    container.innerHTML = `
      <div class="traffic-empty-state">
        <div class="traffic-empty-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
          </svg>
        </div>
        <h4 class="traffic-empty-title">No Referral Sources Yet</h4>
        <p class="traffic-empty-desc">Websites, search engines, and platforms referring visitors will automatically be mapped here in real time.</p>
      </div>
    `;
    if (pag) pag.style.display = 'none';
    return;
  }

  if (pag) pag.style.display = 'flex';
  const startIdx = (page - 1) * limit;
  const endIdx = Math.min(startIdx + limit, total);
  const pageItems = data.slice(startIdx, endIdx);

  container.innerHTML = pageItems.map(r => {
    const icon = getReferrerIcon(r.domain);
    const isSelected = trafficState.referrer === r.domain;
    return `
      <div class="country-bar-item ${isSelected ? 'active-filter' : ''}" onclick="filterTrafficByReferrer('${escapeHtml(r.domain)}')">
        <div class="country-bar-info">
          <div class="country-bar-name">
            <span class="country-flag">${icon}</span>
            <span class="country-text">${escapeHtml(r.domain)}</span>
          </div>
          <div class="country-bar-count">
            <strong>${r.count.toLocaleString()}</strong> views (${r.percent}%)
          </div>
        </div>
        <div class="country-bar-track">
          <div class="country-bar-fill" style="width: ${Math.max(r.percent, 3)}%; background: linear-gradient(90deg, #0ea5e9, #6366f1);"></div>
        </div>
      </div>
    `;
  }).join('');

  if (info) info.textContent = `Showing ${startIdx + 1}-${endIdx} of ${total} sources`;
  if (indicator) indicator.textContent = `Page ${page} of ${maxPage}`;
  if (prevBtn) prevBtn.disabled = page <= 1;
  if (nextBtn) nextBtn.disabled = page >= maxPage;
}

function changeReferrerPage(delta) {
  const total = (trafficState.referrersData || []).length;
  const limit = trafficState.referrersLimit || 5;
  const maxPage = Math.max(1, Math.ceil(total / limit));
  const newPage = (trafficState.referrersPage || 1) + delta;
  if (newPage >= 1 && newPage <= maxPage) {
    trafficState.referrersPage = newPage;
    renderReferrerPage();
  }
}

function filterTrafficByReferrer(domain) {
  if (trafficState.referrer === domain) {
    trafficState.referrer = ''; // Toggle off
    if (typeof showToast === 'function') showToast('Cleared referral website filter', 'info');
  } else {
    trafficState.referrer = domain;
    if (typeof showToast === 'function') showToast(`Filtering traffic from: ${domain}`, 'info');
  }
  trafficState.page = 1;
  loadTrafficLogs();
}

function renderProfileBifurcation(profiles) {
  trafficState.profilesData = profiles || [];
  trafficState.profilesPage = 1;
  renderProfileBifurcationPage();
}

function renderProfileBifurcationPage() {
  const tbody = $('#traffic-profiles-tbody');
  const wrap = $('#traffic-profiles-wrap');
  const empty = $('#traffic-profiles-empty');
  const pag = $('#traffic-profiles-pagination');
  const info = $('#traffic-profiles-pagination-info');
  const indicator = $('#traffic-profiles-page-indicator');
  const prevBtn = $('#traffic-profiles-prev');
  const nextBtn = $('#traffic-profiles-next');
  if (!tbody) return;

  const data = trafficState.profilesData || [];
  const total = data.length;
  const limit = trafficState.profilesLimit || 5;
  const maxPage = Math.max(1, Math.ceil(total / limit));
  if (trafficState.profilesPage > maxPage) trafficState.profilesPage = maxPage;
  const page = trafficState.profilesPage || 1;

  if (total === 0) {
    if (wrap) wrap.style.display = 'none';
    if (empty) empty.style.display = 'flex';
    if (pag) pag.style.display = 'none';
    tbody.innerHTML = '';
    return;
  }

  if (wrap) wrap.style.display = 'block';
  if (empty) empty.style.display = 'none';
  if (pag) pag.style.display = 'flex';

  const startIdx = (page - 1) * limit;
  const endIdx = Math.min(startIdx + limit, total);
  const pageItems = data.slice(startIdx, endIdx);

  tbody.innerHTML = pageItems.map(p => {
    const avatar = p.avatar_url || '/uploads/avatars/default.svg';
    const hasViews = (p.views || 0) > 0;
    
    // Country bifurcation badges
    let countryBadgesHtml = '';
    if (p.countries && p.countries.length > 0) {
      countryBadgesHtml = `
        <div class="bifurcation-badges-wrapper">
          ${p.countries.map(c => `
            <span class="bifurcation-pill" title="${escapeHtml(c.country_name)}: ${c.count} views (${c.percent}%)" onclick="filterTrafficByCountry('${escapeHtml(c.country_code)}')">
              ${getCountryFlagEmoji(c.country_code)} ${escapeHtml(c.country_code)}: <strong>${c.percent}%</strong>
            </span>
          `).join('')}
        </div>
      `;
    } else {
      countryBadgesHtml = `<span style="color: var(--color-text-secondary); font-size: 13px;">No views in period</span>`;
    }

    return `
      <tr>
        <td>
          <div class="traffic-profile-cell">
            <img src="${escapeHtml(avatar)}" alt="${escapeHtml(p.name)}" class="traffic-profile-avatar" onerror="this.src='/uploads/avatars/default.svg'">
            <div class="traffic-profile-meta">
              <a href="/subjects/${encodeURIComponent(p.slug)}" target="_blank" class="traffic-profile-name" title="Open Public Profile">
                ${escapeHtml(p.name)}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-left: 4px; vertical-align: middle;">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                  <polyline points="15 3 21 3 21 9"/>
                  <line x1="10" y1="14" x2="21" y2="3"/>
                </svg>
              </a>
              <span class="traffic-profile-slug">/${escapeHtml(p.slug)}</span>
            </div>
          </div>
        </td>
        <td>
          <span class="badge ${hasViews ? 'badge-primary' : 'badge-neutral'}" style="font-size: 13px; font-weight: 600;">
            ${(p.views || 0).toLocaleString()}
          </span>
        </td>
        <td>
          <span style="font-size: 13px; color: var(--color-text-secondary);">
            ${(p.all_time_views || 0).toLocaleString()}
          </span>
        </td>
        <td>
          ${countryBadgesHtml}
        </td>
      </tr>
    `;
  }).join('');

  if (info) info.textContent = `Showing ${startIdx + 1}-${endIdx} of ${total} profiles`;
  if (indicator) indicator.textContent = `Page ${page} of ${maxPage}`;
  if (prevBtn) prevBtn.disabled = page <= 1;
  if (nextBtn) nextBtn.disabled = page >= maxPage;
}

function changeProfileBifurcationPage(delta) {
  const total = (trafficState.profilesData || []).length;
  const limit = trafficState.profilesLimit || 5;
  const maxPage = Math.max(1, Math.ceil(total / limit));
  const newPage = (trafficState.profilesPage || 1) + delta;
  if (newPage >= 1 && newPage <= maxPage) {
    trafficState.profilesPage = newPage;
    renderProfileBifurcationPage();
  }
}

async function loadTrafficLogs() {
  const tbody = $('#traffic-logs-tbody');
  const wrap = $('#traffic-logs-wrap');
  const empty = $('#traffic-logs-empty');
  if (wrap) wrap.style.display = 'block';
  if (empty) empty.style.display = 'none';
  if (tbody) tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 25px;">Loading logs...</td></tr>`;

  try {
    const params = new URLSearchParams({
      page: trafficState.page,
      limit: trafficState.limit,
      period: trafficState.period,
      country: trafficState.country,
      referrer: trafficState.referrer,
      subject_id: trafficState.subjectId,
      ip: trafficState.ip,
      search: trafficState.search
    });

    const res = await api(`/api/admin/traffic/logs?${params.toString()}`);
    if (res.success) {
      renderTrafficLogs(res.logs || [], res.pagination);
    }
  } catch (err) {
    console.error('Failed to load traffic logs:', err);
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--color-error); padding: 20px;">Failed to load logs: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function renderTrafficLogs(logs, pagination) {
  const tbody = $('#traffic-logs-tbody');
  const wrap = $('#traffic-logs-wrap');
  const empty = $('#traffic-logs-empty');
  if (!tbody) return;

  if (!logs || logs.length === 0) {
    if (wrap) wrap.style.display = 'none';
    if (empty) empty.style.display = 'flex';
    tbody.innerHTML = '';
    updateTrafficPagination(0, 0, 1, 1);
    return;
  }

  if (wrap) wrap.style.display = 'block';
  if (empty) empty.style.display = 'none';

  tbody.innerHTML = logs.map(l => {
    const flag = getCountryFlagEmoji(l.country_code);
    const dateFormatted = new Date(l.created_at).toLocaleString([], {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const deviceBadgeClass = l.device_type === 'mobile' ? 'badge-warning' : (l.device_type === 'tablet' ? 'badge-info' : 'badge-neutral');
    
    return `
      <tr>
        <td style="font-size: 12px; color: var(--color-text-secondary); white-space: nowrap;">
          ${escapeHtml(dateFormatted)}
        </td>
        <td>
          <div style="display: flex; align-items: center; gap: 8px;">
            <img src="${escapeHtml(l.subject_avatar || '/uploads/avatars/default.svg')}" alt="" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover;">
            <a href="/subjects/${encodeURIComponent(l.subject_slug || '')}" target="_blank" style="font-weight: 500; color: var(--color-primary); text-decoration: none;">
              ${escapeHtml(l.subject_name || 'Deleted Profile')}
            </a>
          </div>
        </td>
        <td>
          <span class="traffic-ip-badge" onclick="filterTrafficByIp('${escapeHtml(l.ip_address)}')" title="Click to filter by this IP">
            <code>${escapeHtml(l.ip_address)}</code>
          </span>
        </td>
        <td>
          ${l.referrer_domain && l.referrer_domain !== 'Direct / None' ? `
            <span class="traffic-ip-badge" onclick="filterTrafficByReferrer('${escapeHtml(l.referrer_domain)}')" title="Referrer: ${escapeHtml(l.referrer || l.referrer_domain)}">
              <span style="font-size: 1.05em; margin-right: 3px;">${getReferrerIcon(l.referrer_domain)}</span>
              <span style="font-size: 12px; font-weight: 500;">${escapeHtml(l.referrer_domain)}</span>
            </span>
          ` : `
            <span style="font-size: 12px; color: var(--color-text-secondary); display: inline-flex; align-items: center; gap: 4px;">
              <span>🔗</span> Direct / None
            </span>
          `}
        </td>
        <td>
          <span style="cursor: pointer;" onclick="filterTrafficByCountry('${escapeHtml(l.country_code)}')">
            <span style="font-size: 1.1em; margin-right: 4px;">${flag}</span>
            ${escapeHtml(l.country_name || l.country_code || 'Unknown')}
          </span>
        </td>
        <td>
          <span style="font-size: 13px; color: var(--color-text-secondary);">
            ${escapeHtml(l.city || '-')}
          </span>
        </td>
        <td>
          <span class="badge ${deviceBadgeClass}" style="text-transform: capitalize; font-size: 11px;">
            ${escapeHtml(l.device_type || 'desktop')}
          </span>
        </td>
        <td>
          <button class="btn btn-ghost btn-sm" onclick="filterTrafficByIp('${escapeHtml(l.ip_address)}')" title="Filter by this IP">
            Filter IP
          </button>
        </td>
      </tr>
    `;
  }).join('');

  if (pagination) {
    updateTrafficPagination(pagination.total, logs.length, pagination.page, pagination.totalPages);
  }
}

function updateTrafficPagination(total, pageCount, currentPage, totalPages) {
  const start = total === 0 ? 0 : (currentPage - 1) * trafficState.limit + 1;
  const end = total === 0 ? 0 : Math.min(start + pageCount - 1, total);
  
  if ($('#traffic-logs-pagination-info')) {
    $('#traffic-logs-pagination-info').textContent = `Showing ${start}-${end} of ${total} visits`;
  }
  if ($('#traffic-logs-page-indicator')) {
    $('#traffic-logs-page-indicator').textContent = `Page ${currentPage} of ${totalPages || 1}`;
  }
  if ($('#traffic-logs-prev')) {
    $('#traffic-logs-prev').disabled = currentPage <= 1;
  }
  if ($('#traffic-logs-next')) {
    $('#traffic-logs-next').disabled = currentPage >= totalPages;
  }
}

function changeTrafficLogsPage(delta) {
  trafficState.page = Math.max(1, trafficState.page + delta);
  loadTrafficLogs();
}

function searchTrafficLogs() {
  trafficState.search = $('#traffic-search-input')?.value?.trim() || $('#traffic-log-search')?.value?.trim() || '';
  trafficState.page = 1;
  loadTrafficLogs();
}

function populateCountryFilterDropdown(countries) {
  const select = $('#traffic-filter-country');
  if (!select) return;
  const currentVal = trafficState.country;
  select.innerHTML = '<option value="">All Countries</option>' +
    countries.map(c => `
      <option value="${escapeHtml(c.country_code)}" ${currentVal === c.country_code ? 'selected' : ''}>
        ${getCountryFlagEmoji(c.country_code)} ${escapeHtml(c.country_name)} (${c.count})
      </option>
    `).join('');
}

function populateProfileFilterDropdown(profiles) {
  const select = $('#traffic-filter-profile');
  if (!select) return;
  const currentVal = trafficState.subjectId;
  select.innerHTML = '<option value="">All Profiles</option>' +
    profiles.map(p => `
      <option value="${p.id}" ${String(currentVal) === String(p.id) ? 'selected' : ''}>
        ${escapeHtml(p.name)} (${p.views || 0} views)
      </option>
    `).join('');
}

function applyTrafficFilters() {
  trafficState.search = $('#traffic-search-input')?.value?.trim() || $('#traffic-log-search')?.value?.trim() || '';
  trafficState.country = $('#traffic-filter-country')?.value || '';
  trafficState.subjectId = $('#traffic-filter-profile')?.value || '';
  trafficState.ip = $('#traffic-filter-ip')?.value?.trim() || '';
  trafficState.page = 1;
  loadTrafficAnalytics();
}

function resetTrafficFilters() {
  trafficState.country = '';
  trafficState.referrer = '';
  trafficState.subjectId = '';
  trafficState.ip = '';
  trafficState.search = '';
  trafficState.page = 1;
  if ($('#traffic-search-input')) $('#traffic-search-input').value = '';
  if ($('#traffic-filter-country')) $('#traffic-filter-country').value = '';
  if ($('#traffic-filter-profile')) $('#traffic-filter-profile').value = '';
  if ($('#traffic-filter-ip')) $('#traffic-filter-ip').value = '';
  if ($('#traffic-log-search')) $('#traffic-log-search').value = '';
  loadTrafficAnalytics();
}

function filterTrafficByCountry(countryCode) {
  if (trafficState.country === countryCode) {
    trafficState.country = ''; // Toggle off
  } else {
    trafficState.country = countryCode;
  }
  if ($('#traffic-filter-country')) $('#traffic-filter-country').value = trafficState.country;
  trafficState.page = 1;
  loadTrafficAnalytics();
}

function filterTrafficByIp(ip) {
  trafficState.ip = ip;
  if ($('#traffic-filter-ip')) $('#traffic-filter-ip').value = ip;
  trafficState.page = 1;
  loadTrafficAnalytics();
  showToast(`Filtering traffic by IP: ${ip}`, 'info');
}

// Global bindings for inline event handlers
window.loadTrafficAnalytics = loadTrafficAnalytics;
window.applyTrafficFilters = applyTrafficFilters;
window.resetTrafficFilters = resetTrafficFilters;
window.searchTrafficLogs = searchTrafficLogs;
window.changeTrafficLogsPage = changeTrafficLogsPage;
window.filterTrafficByCountry = filterTrafficByCountry;
window.filterTrafficByIp = filterTrafficByIp;
window.filterTrafficByReferrer = filterTrafficByReferrer;
window.testStreamtapeConnection = testStreamtapeConnection;
window.openUserDetail = openUserDetail;
window.openSubjectModal = openSubjectModal;
window.clearSelection = clearSelection;
window.handleCheckboxChange = handleCheckboxChange;
window.handleSelectAll = handleSelectAll;
window.executeBulkAction = executeBulkAction;
window.showView = showView;
window.logout = logout;
window.loadAISettings = loadAISettings;
window.saveAISettings = saveAISettings;
window.applyLLMPreset = applyLLMPreset;
window.togglePasswordVisibility = togglePasswordVisibility;
window.testLLMConnection = testLLMConnection;
window.testFaceConnection = testFaceConnection;
window.testImgLinkConnection = testImgLinkConnection;
window.addImgLinkAccountRow = addImgLinkAccountRow;
window.toggleImgLinkAccount = toggleImgLinkAccount;
window.removeImgLinkAccount = removeImgLinkAccount;
window.toggleImgLinkRowKeyVisibility = toggleImgLinkRowKeyVisibility;
window.testImgLinkAccountRow = testImgLinkAccountRow;
window.refreshImgLinkPoolStatus = refreshImgLinkPoolStatus;
window.testCatboxConnection = testCatboxConnection;
window.testSupabaseConnection = testSupabaseConnection;
window.syncSupabaseSchema = syncSupabaseSchema;
window.triggerDuplicateScan = triggerDuplicateScan;
window.triggerConsistencyScan = triggerConsistencyScan;
window.dismissAIAlert = dismissAIAlert;
window.loadFacialAlerts = loadFacialAlerts;
window.filterFacialAlerts = filterFacialAlerts;
window.dismissFacialAlert = dismissFacialAlert;
window.dismissAllFacialAlerts = dismissAllFacialAlerts;
window.sendUserMessage = sendUserMessage;
window.deleteUserMessage = deleteUserMessage;
window.loadUISettings = loadUISettings;
window.saveUISettings = saveUISettings;
window.handleAppIconSelected = handleAppIconSelected;
window.resetAppIcon = resetAppIcon;
window.selectAccentColor = selectAccentColor;
window.applyGridPreset = applyGridPreset;
window.selectCustomGrid = selectCustomGrid;
window.onCustomGridParamChange = onCustomGridParamChange;
window.updateLiveBrandingPreview = updateLiveBrandingPreview;
window.addRedirectLink = addRedirectLink;
window.removeRedirectLink = removeRedirectLink;
window.moveRedirectLink = moveRedirectLink;
window.updateRedirectLinkField = updateRedirectLinkField;
window.selectRedirectPresetIcon = selectRedirectPresetIcon;
window.clearRedirectCustomIcon = clearRedirectCustomIcon;
window.handleRedirectIconUpload = handleRedirectIconUpload;
window.changeCountryPage = changeCountryPage;
window.changeReferrerPage = changeReferrerPage;
window.changeProfileBifurcationPage = changeProfileBifurcationPage;

// Start
document.addEventListener('DOMContentLoaded', init);