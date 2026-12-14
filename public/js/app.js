/**
 * app.js — Client-side entry point
 * Handles navigation state, auth state, and data fetching for the public shell.
 */

const API_BASE = '/api';

// ─── CSRF Token Management ───────────────────────────────────────────────────

let csrfToken = null;

async function fetchCsrfToken() {
  try {
    const res = await fetch(`${API_BASE}/public/csrf-token`);
    if (!res.ok) return null;
    const data = await res.json();
    csrfToken = data.token || data.csrfToken || null;
    return csrfToken;
  } catch {
    return null;
  }
}

function getCsrfToken() {
  return csrfToken;
}

// ─── Auth State ──────────────────────────────────────────────────────────────

let currentUser = null;
const authListeners = new Set();

async function fetchCurrentUser() {
  try {
    const res = await fetch(`${API_BASE}/public/me`);
    if (!res.ok) return null;
    const data = await res.json();
    currentUser = data.user || null;
    return currentUser;
  } catch {
    return null;
  }
}

function isLoggedIn() {
  return currentUser !== null;
}

function getCurrentUser() {
  return currentUser;
}

function setUser(user) {
  currentUser = user || null;
  // Notify all listeners
  authListeners.forEach(cb => cb(currentUser));
}

function onAuthChange(callback) {
  authListeners.add(callback);
  return () => authListeners.delete(callback);
}

async function logout() {
  try {
    await fetch(`${API_BASE}/user/logout`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': getCsrfToken() },
      credentials: 'same-origin',
    });
  } finally {
    setUser(null);
  }
}

function updateAuthUI(user) {
  const navLinks = document.querySelector('.nav-links');
  if (!navLinks) return;

  // Update nav links based on auth state
  const profileLink = navLinks.querySelector('a[href="/profile"]');
  if (profileLink) {
    if (user) {
      profileLink.textContent = user.displayName || 'Profile';
      profileLink.href = `/profile/${user.id}`;
    } else {
      profileLink.textContent = 'Sign In';
      profileLink.href = '/login';
    }
  }

  // Show/hide admin link
  const adminLink = navLinks.querySelector('a[href="/admin"]');
  if (adminLink) {
    adminLink.style.display = (user && user.role) ? '' : 'none';
  }
}

// ─── Media Cards ─────────────────────────────────────────────────────────────

function renderMediaCard(media, index, mediaArray) {
  const isVideo = media.type?.startsWith('video') || /\.(mp4|webm|mov)$/i.test(media.original_url || '');
  const thumbSrc = media.thumb_url || media.original_url;

  const card = document.createElement('div');
  card.className = 'card';
  card.onclick = () => {
    if (window.lightbox && mediaArray) {
      window.lightbox.open(mediaArray, index);
    } else {
      window.location.href = `/media/${media.id}`;
    }
  };

  card.innerHTML = `
    <div class="card-thumb" style="position: relative;">
      ${thumbSrc && !thumbSrc.includes('streamtape')
        ? `<img src="${thumbSrc}" alt="${escapeHtml(media.title || 'Media')}" loading="lazy" style="width:100%;height:100%;object-fit:cover;">`
        : ''
      }
      ${isVideo
        ? `<div class="card-thumb-icon">
             <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>
           </div>`
        : (!thumbSrc ? `<img src="/uploads/avatars/default.svg" alt="Placeholder" style="width:100%;height:100%;object-fit:cover;">` : '')
      }
      ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--sm') : ''}
      <div class="card-overlay">
        <span class="card-overlay-stat">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          ${media.likeCount || 0}
        </span>
        <span class="card-overlay-stat">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          ${media.commentCount || 0}
        </span>
      </div>
    </div>
    <div class="card-body">
      <div class="card-title">${escapeHtml(media.title || 'Untitled')}</div>
      <div class="card-meta">${escapeHtml(media.subjectName || 'Uncategorized')} · ${timeAgo(media.createdAt)}</div>
    </div>
  `;

  return card;
}

function renderSubjectCard(subject) {
  const card = document.createElement('div');
  card.className = 'card';
  card.onclick = () => window.location.href = `/s/${subject.slug}`;

  const coverSrc = subject.coverFilename
    ? `/uploads/thumbs/${subject.coverFilename}`
    : null;

  card.innerHTML = `
    <div class="card-thumb">
      ${coverSrc
        ? `<img src="${coverSrc}" alt="${escapeHtml(subject.name)}" loading="lazy" style="width:100%;height:100%;object-fit:cover;">`
        : `<div class="card-thumb-icon">
             <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
           </div>`
      }
    </div>
    <div class="card-body">
      <div class="card-title">${escapeHtml(subject.name)}</div>
      <div class="card-meta">${subject.mediaCount || 0} items</div>
    </div>
  `;

  return card;
}

// ─── Data Loading ────────────────────────────────────────────────────────────

async function loadRecentMedia() {
  const grid = document.getElementById('media-grid');
  if (!grid) return;

  try {
    const res = await fetch(`${API_BASE}/public/media?limit=8`);
    if (!res.ok) throw new Error('Failed to load media');
    const { media } = await res.json();

    grid.innerHTML = '';
    if (media.length === 0) {
      grid.innerHTML = '<p style="color:var(--text-3);font-size:14px;grid-column:1/-1;text-align:center;padding:40px 0;">no media yet. be the first to fill this grid ✨</p>';
    } else {
      media.forEach((m, i) => grid.appendChild(renderMediaCard(m, i, media)));
    }
  } catch {
    grid.innerHTML = '<p style="color:var(--text-3);font-size:14px;grid-column:1/-1;text-align:center;padding:40px 0;">couldn\'t load that. try again?</p>';
  }
}

async function loadSubjects() {
  const grid = document.getElementById('subjects-grid');
  if (!grid) return;

  try {
    const res = await fetch(`${API_BASE}/public/subjects?limit=6`);
    if (!res.ok) throw new Error('Failed to load subjects');
    const { subjects } = await res.json();

    grid.innerHTML = '';
    if (subjects.length === 0) {
      grid.innerHTML = '<p style="color:var(--text-3);font-size:14px;grid-column:1/-1;text-align:center;padding:40px 0;">no collections yet.</p>';
    } else {
      subjects.forEach(s => grid.appendChild(renderSubjectCard(s)));
    }
  } catch {
    grid.innerHTML = '<p style="color:var(--text-3);font-size:14px;grid-column:1/-1;text-align:center;padding:40px 0;">couldn\'t load that. try again?</p>';
  }
}

// ─── API Client ─────────────────────────────────────────────────────────────────

const api = {
  /**
   * GET request
   */
  async get(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Request failed' }));
      throw new Error(err.message);
    }
    return res.json();
  },

  /**
   * POST request with JSON body
   */
  async post(url, body = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Request failed' }));
      throw new Error(err.message);
    }
    return res.json();
  },

  /**
   * PUT request with JSON body
   */
  async put(url, body = {}) {
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Request failed' }));
      throw new Error(err.message);
    }
    return res.json();
  },

  /**
   * DELETE request
   */
  async delete(url, body = {}) {
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Request failed' }));
      throw new Error(err.message);
    }
    return res.json();
  },
};

// ─── Utilities ───────────────────────────────────────────────────────────────

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"');
}

function timeAgo(dateStr) {
  if (!dateStr) return '';
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ─── Auth Utility Object ─────────────────────────────────────────────────────

const Auth = {
  isLoggedIn,
  getCurrentUser,
  setUser,
  onAuthChange,
  logout,
  getCsrfToken,
  fetchCsrfToken,
};

// ─── Toast Notifications ───────────────────────────────────────────────────────

const Toast = {
  show(message, type = 'info') {
    // Create toast element
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      background: var(--surface-1);
      color: var(--text);
      padding: 12px 24px;
      border-radius: 8px;
      border: 1px solid var(--border);
      z-index: 9999;
      font-size: 14px;
      opacity: 0;
      transition: opacity 0.3s ease;
    `;
    
    document.body.appendChild(toast);
    
    // Animate in
    requestAnimationFrame(() => {
      toast.style.opacity = '1';
    });
    
    // Remove after delay
    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  },
  
  success(message) { this.show(message, 'success'); },
  error(message) { this.show(message, 'error'); },
  info(message) { this.show(message, 'info'); },
};

// ─── Auth Modal Stub ─────────────────────────────────────────────────────────

const AuthModal = {
  open() {
    // For now, redirect to login page
    window.location.href = '/login';
  },
  close() {},
};

// ─── Init ────────────────────────────────────────────────────────────────────

async function init() {
  // Fetch CSRF token early
  await fetchCsrfToken();
  
  // Load auth state and update nav
  currentUser = await fetchCurrentUser();
  updateAuthUI(currentUser);

  // Load page data
  await Promise.all([loadRecentMedia(), loadSubjects()]);
}

document.addEventListener('DOMContentLoaded', init);

// Make globals available for non-module scripts
window.Auth = Auth;
window.Toast = Toast;
window.AuthModal = AuthModal;

export { api, Auth, Toast, AuthModal };