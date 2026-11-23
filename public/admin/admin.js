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

function showView(viewName) {
  state.view = viewName;
  state.currentPage = viewName;
  if (window.location.hash !== '#' + viewName) {
    history.replaceState(null, '', '#' + viewName);
  }
  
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
  $('#' + modalId)?.classList.remove('active');
}

// ─── Data Loading ───────────────────────────────────────
async function loadViewData(viewName) {
  switch (viewName) {
    case 'overview':
      await loadStats();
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
    case 'ai-config':
      if (typeof loadAISettings === 'function') await loadAISettings();
      if (typeof loadAIAlerts === 'function') await loadAIAlerts();
      break;
    case 'ui-settings':
      if (typeof loadUISettings === 'function') await loadUISettings();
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
  } catch (err) {
    console.error('Failed to load stats:', err);
  }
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

  const avatar = subject.avatar_url 
    ? `<img class="data-avatar" src="${subject.avatar_url}" alt="${escapeHtml(subject.name)}" crossorigin="anonymous" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">`
    : `<div class="data-avatar-placeholder">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 2L2 7l10 5 10-5-10-5z"/>
          <path d="M2 17l10 5 10-5"/>
          <path d="M2 12l10 5 10-5"/>
        </svg>
      </div>`;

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
        ${subject.uniqueness_score !== null && subject.uniqueness_score !== undefined
          ? `<span class="badge-uniqueness ${subject.uniqueness_score >= 70 ? 'badge-uniq-high' : subject.uniqueness_score >= 40 ? 'badge-uniq-med' : 'badge-uniq-low'}" title="Uniqueness Score: ${subject.uniqueness_score}% (${Math.round((100 - subject.uniqueness_score) * 10) / 10}% match with Profile #${subject.duplicate_match_subject_id || 'another'})">
               ✨ ${subject.uniqueness_score}% Unique
             </span>`
          : ''}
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

  const avatar = user.avatar_url 
    ? `<img class="data-avatar" src="${user.avatar_url}" alt="${escapeHtml(user.username)}" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">`
    : `<div class="data-avatar-placeholder">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
          <circle cx="12" cy="7" r="4"/>
        </svg>
      </div>`;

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
function handleCheckboxChange(checkbox) {
  const id = String(checkbox.dataset.id);
  const type = checkbox.dataset.type;
  const selection = state.selection[type + 's'];
  
  if (checkbox.checked) {
    selection.add(id);
  } else {
    selection.delete(id);
    selection.delete(Number(id));
  }
  
  // Toggle row visual selected class
  const row = checkbox.closest('.data-item');
  if (row) {
    row.classList.toggle('selected', checkbox.checked);
  }

  // Keep select-all checkbox in sync
  const items = type === 'subject' ? state.subjects : state.users;
  const selectAll = $(type === 'media' ? '#select-all-media' : '#select-all-' + type + 's');
  if (selectAll && items.length > 0) {
    const allSelected = items.every(item => selection.has(String(item.id)) || selection.has(item.id));
    selectAll.checked = allSelected;
  }
  
  updateBulkActionBar(type);
}

function handleSelectAll(type, selectAllCheckbox) {
  const items = type === 'subject' ? state.subjects : state.users;
  const selection = state.selection[type + 's'];
  
  if (selectAllCheckbox.checked) {
    items.forEach(item => selection.add(String(item.id)));
  } else {
    selection.clear();
  }
  
  // Re-render the list to show updated selection state
  const render = type === 'subject' ? () => { renderSubjectsList(); updatePagination('subjects'); } : () => { renderUsersList(); updatePagination('users'); };
  render();
  updateBulkActionBar(type);
}

function updateBulkActionBar(type) {
  const selection = state.selection[type + 's'];
  const count = selection.size;
  const bar = $('#bulk-action-bar');
  const countEl = $('#bulk-selection-count');
  const typeEl = $('#bulk-selection-type');
  
  if (count > 0) {
    bar?.classList.add('show');
    if (countEl) countEl.textContent = count;
    if (typeEl) typeEl.textContent = count === 1 ? type : type + 's';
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
  type = type || (state.view === 'subjects' ? 'subject' : state.view === 'users' ? 'user' : 'media');
  if (!type || !state.selection[type + 's']) {
    Object.keys(state.selection).forEach(k => state.selection[k].clear());
    return;
  }
  // Clear selection for the specified type
  state.selection[type + 's'].clear();
  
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
  document.querySelectorAll(`[data-type="${type}"] .data-checkbox, .media-checkbox`).forEach(cb => {
    cb.checked = false;
  });
  
  // Uncheck select-all checkbox
  const selectAll = $(type === 'media' ? '#select-all-media' : '#select-all-' + type + 's');
  if (selectAll) selectAll.checked = false;
  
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
        showToast('success', `Successfully deleted ${result.deleted || ids.length} media item${ids.length === 1 ? '' : 's'}`);
        
        selection.clear();
        updateBulkActionBar('media');
        renderMedia();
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
  
  // Subject form
  $('#subject-form')?.addEventListener('submit', handleSubjectSubmit);
  
  // Checkbox handling for bulk actions
  $('#select-all-subjects')?.addEventListener('change', (e) => handleSelectAll('subject', e.target));
  $('#select-all-users')?.addEventListener('change', (e) => handleSelectAll('user', e.target));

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
    
    // Check URL hash for initial view
    const validViews = ['overview', 'subjects', 'users', 'media-library', 'alerts', 'ai-config'];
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
    const validViews = ['overview', 'subjects', 'users', 'media-library', 'alerts', 'ai-config'];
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
    const response = await api('/api/admin/subjects?limit=1000');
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
    const thumbnailUrl = media.thumb_url || media.original_url;
    const isImage = media.type === 'image';
    const filename = media.original_url ? media.original_url.split('/').pop() : 'media';
    
    return `
      <div class="media-grid-item" data-id="${media.id}" onclick="showMediaDetail(${media.id})">
        <div class="media-grid-thumbnail">
          <img src="${thumbnailUrl}" alt="${filename}" loading="lazy" onerror="this.src='/placeholder.png'">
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
    const thumbnailUrl = media.thumb_url || media.original_url;
    const filename = media.original_url ? media.original_url.split('/').pop() : 'media';
    
    return `
      <div class="media-list-item" data-id="${media.id}" onclick="showMediaDetail(${media.id})">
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

  const modal = document.createElement('div');
  modal.className = 'modal-overlay active media-detail-modal';
  modal.id = 'media-detail-modal';
  
  const isImage = media.type === 'image';
  const filename = media.original_url.split('/').pop();
  
  modal.innerHTML = `
    <div class="modal-content">
      <div class="modal-header">
        <h2>Media Detail</h2>
        <button class="btn btn-ghost btn-icon modal-close" data-close="media-detail-modal">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
      <div class="modal-body">
        <div class="media-detail-preview">
          ${isImage 
            ? `<img src="${media.original_url}" alt="${filename}">`
            : `<video src="${media.original_url}" controls></video>`
          }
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
            <div class="media-detail-meta-item">
              <span class="media-detail-meta-label">URL</span>
              <span class="media-detail-meta-value" style="word-break: break-all; font-size: 11px;">${media.original_url}</span>
            </div>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" onclick="closeModal('media-detail-modal')">Close</button>
        <button class="btn btn-danger" onclick="deleteMedia(${media.id}); closeModal('media-detail-modal')">Delete</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal('media-detail-modal');
  });
  
  modal.querySelector('.modal-close').addEventListener('click', () => {
    closeModal('media-detail-modal');
  });
}
window.showMediaDetail = showMediaDetail;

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
    updateBulkActionBar();
    loadMedia();
    loadStats();
  } catch (err) {
    showToast('Failed to delete media: ' + err.message, 'error');
  }
}

// Subject Selector Modal for Bulk Move
async function showSubjectSelector(mediaIds) {
  // Create modal
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.id = 'subject-selector-modal';
  
  // Load subjects for dropdown
  let subjectsHtml = '';
  try {
    const response = await fetch('/api/admin/subjects?limit=1000', {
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
    <div class="modal">
      <div class="modal-header">
        <h3 class="modal-title">Move ${mediaIds.length} Media Item${mediaIds.length === 1 ? '' : 's'} to Subject</h3>
        <button class="modal-close" onclick="closeModal('subject-selector-modal')">&times;</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label class="form-label">Select Subject</label>
          <select id="bulk-move-subject-select" class="form-select">
            <option value="">Choose a subject...</option>
            ${subjectsHtml}
          </select>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" onclick="closeModal('subject-selector-modal')">Cancel</button>
        <button class="btn btn-primary" onclick="executeBulkMove([${mediaIds.join(',')}])">Move</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal('subject-selector-modal');
  });
}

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
    showToast('success', `Successfully moved ${result.moved || mediaIds.length} media item${mediaIds.length === 1 ? '' : 's'}`);
    
    closeModal('subject-selector-modal');
    state.selection.media.clear();
    updateBulkActionBar();
    loadMedia();
  } catch (err) {
    console.error('Bulk move error:', err);
    showToast('error', err.message || 'Failed to move media');
  } finally {
    showLoading(false);
  }
}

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

async function loadUserActivity(userId) {
  const container = document.getElementById('user-activity-list');
  container.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading activity...</p></div>';
  
  try {
    const data = await api(`/api/admin/users/${userId}/activity`);
    
    if (!data.activities || data.activities.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding: 36px 20px; text-align: center;">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2">
            <circle cx="12" cy="12" r="10"/>
            <polyline points="12 6 12 12 16 14"/>
          </svg>
          <h3 style="margin-top: 10px; font-size: 1rem; color: #475569;">No Activity Yet</h3>
          <p style="color: #94a3b8; font-size: 0.85rem;">Recent logins, uploads and actions will appear here</p>
        </div>`;
      return;
    }
    
    container.innerHTML = data.activities.map(activity => `
      <div class="activity-item">
        <div class="activity-icon">
          ${getActivitySvg(activity.type)}
        </div>
        <div class="activity-content">
          <div class="activity-text">${escapeHtml(activity.description)}</div>
          <div class="activity-time">${formatDate(activity.created_at)}</div>
        </div>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="error-state"><p>Failed to load activity</p></div>`;
  }
}

function getActivitySvg(type) {
  switch (type) {
    case 'login':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>`;
    case 'subject_create':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`;
    case 'media_upload':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#9333ea" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;
    case 'like':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#e11d48" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;
    case 'comment':
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0284c7" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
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
  }
};

// ─── AI Configuration & Intelligence ───────────────────
async function loadAISettings() {
  try {
    const res = await api('/api/admin/ai/settings');
    const s = res.settings;
    if (!s) return;

    if ($('#llm-endpoint')) $('#llm-endpoint').value = s.llm_endpoint || '';
    if ($('#llm-api-key')) $('#llm-api-key').value = s.llm_api_key || '';
    if ($('#llm-model')) $('#llm-model').value = s.llm_model || 'llama3.2-vision';
    if ($('#llm-prompt')) $('#llm-prompt').value = s.llm_prompt || '';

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
    if ($('#imglink-api-key')) $('#imglink-api-key').value = s.imglink_api_key || '';
    if ($('#catbox-userhash')) $('#catbox-userhash').value = s.catbox_userhash || '';

    if ($('#database-provider')) $('#database-provider').value = s.database_provider || 'sqlite';
    if ($('#supabase-connection-string')) $('#supabase-connection-string').value = s.supabase_connection_string || '';
  } catch (err) {
    showToast('Failed to load AI settings: ' + err.message, 'error');
  }
}

async function saveAISettings() {
  const saveBtn = $('#btn-save-ai-config');
  const originalHtml = saveBtn ? saveBtn.innerHTML : '';
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = `Saving...`;
  }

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
    imglink_api_key: $('#imglink-api-key')?.value?.trim() || '',
    catbox_userhash: $('#catbox-userhash')?.value?.trim() || '',
    database_provider: $('#database-provider')?.value || 'sqlite',
    supabase_connection_string: $('#supabase-connection-string')?.value?.trim() || ''
  };

  try {
    const res = await api('/api/admin/ai/settings', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.success) {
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

function applyLLMPreset(preset) {
  const ep = $('#llm-endpoint');
  const model = $('#llm-model');
  if (!ep || !model) return;

  if (preset === 'ollama') {
    ep.value = 'http://localhost:11434/v1';
    model.value = 'llama3.2-vision';
  } else if (preset === 'lmstudio') {
    ep.value = 'http://localhost:1234/v1';
    model.value = 'llava';
  } else if (preset === 'openai') {
    ep.value = 'https://api.openai.com/v1';
    model.value = 'gpt-4o';
  }
}

function togglePasswordVisibility(id) {
  const input = document.getElementById(id);
  if (!input) return;
  input.type = input.type === 'password' ? 'text' : 'password';
}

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
      if (res.success) {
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

async function testImgLinkConnection() {
  const btn = $('#btn-test-imglink');
  const indicator = $('#test-storage-result');
  const apiKey = $('#imglink-api-key')?.value?.trim();

  if (btn) btn.disabled = true;
  if (indicator) {
    indicator.className = 'test-result-indicator';
    indicator.style.display = 'inline-block';
    indicator.textContent = 'Testing ImgLink...';
  }

  try {
    const res = await api('/api/admin/ai/test-imglink', {
      method: 'POST',
      body: JSON.stringify({ api_key: apiKey })
    });
    if (indicator) {
      if (res.success) {
        indicator.className = 'test-result-indicator success';
        indicator.textContent = '✓ ' + (res.message || 'Connected to ImgLink!');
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
        indicator.textContent = '✓ ' + (res.message || 'Supabase schema synchronized!');
        if ($('#database-provider')) $('#database-provider').value = 'supabase';
        showToast(res.message || 'Supabase schema synced successfully!', 'success');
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
    setTimeout(() => {
      if (typeof loadFacialAlerts === 'function') loadFacialAlerts();
      if (typeof loadAIAlerts === 'function') loadAIAlerts();
    }, 2500);
  } catch (err) {
    showToast('Failed to start scan: ' + err.message, 'error');
  }
}

async function triggerConsistencyScan() {
  try {
    const res = await api('/api/admin/ai/scan-consistency', { method: 'POST' });
    showToast(res.message || 'Started consistency scan', 'success');
    setTimeout(() => {
      if (typeof loadFacialAlerts === 'function') loadFacialAlerts();
      if (typeof loadAIAlerts === 'function') loadAIAlerts();
    }, 2500);
  } catch (err) {
    showToast('Failed to start scan: ' + err.message, 'error');
  }
}

async function loadAIAlerts() {
  const container = $('#ai-alerts-container');
  if (!container) return;

  try {
    const res = await api('/api/admin/ai/alerts');
    const alerts = res.alerts || [];

    if (alerts.length === 0) {
      container.innerHTML = `<div class="empty-state" style="padding: 1.5rem;"><p>No active alerts. All profiles and media are consistent.</p></div>`;
      return;
    }

    container.innerHTML = alerts.map(a => {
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
let cachedAlertsData = null;

async function loadFacialAlerts() {
  const container = document.getElementById('facial-alerts-list');
  if (!container) return;
  container.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading facial consistency alerts...</p></div>';

  try {
    const data = await api('/api/admin/ai/alerts');
    cachedAlertsData = data;
    renderFacialAlerts(currentAlertFilter);
    updateAlertStats(data);
    updateAlertsBadge(data.total || 0);
  } catch (err) {
    container.innerHTML = `<div class="error-state"><p>Failed to load alerts: ${escapeHtml(err.message)}</p></div>`;
  }
}

function updateAlertStats(data) {
  const total = data.total || (data.alerts ? data.alerts.length : 0);
  const duplicates = data.duplicates ? data.duplicates.length : 0;
  const media = data.mediaInconsistencies ? data.mediaInconsistencies.length : 0;

  const totalEl = document.getElementById('alert-stat-total');
  const dupEl = document.getElementById('alert-stat-duplicates');
  const mediaEl = document.getElementById('alert-stat-media');
  const pillAll = document.getElementById('pill-count-all');
  const pillDup = document.getElementById('pill-count-dup');
  const pillMedia = document.getElementById('pill-count-media');

  if (totalEl) totalEl.textContent = total;
  if (dupEl) dupEl.textContent = duplicates;
  if (mediaEl) mediaEl.textContent = media;
  if (pillAll) pillAll.textContent = total;
  if (pillDup) pillDup.textContent = duplicates;
  if (pillMedia) pillMedia.textContent = media;
}

async function updateAlertsBadge(count) {
  const badge = document.getElementById('alerts-nav-badge');
  if (!badge) return;
  
  if (count === undefined) {
    try {
      const data = await api('/api/admin/ai/alerts');
      cachedAlertsData = data;
      count = data.total || 0;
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
  document.querySelectorAll('#alerts-filter-pills .filter-pill').forEach(pill => {
    pill.classList.toggle('active', pill.dataset.filter === filterType);
  });
  renderFacialAlerts(filterType);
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
    loadFacialAlerts();
  } catch (err) {
    showToast('Failed to dismiss alert: ' + err.message, 'error');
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

async function loadUISettings() {
  try {
    const res = await api('/api/admin/ui-settings');
    if (!res || !res.settings) return;
    const s = res.settings;

    // App Name
    const appNameInput = $('#ui-setting-app-name');
    if (appNameInput) appNameInput.value = s.app_name || 'MediaShare';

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
      accent_color: $('#ui-setting-accent-color')?.value || '#e1306c',
      footer_text: $('#ui-setting-footer-text')?.value.trim() || '© 2026 MediaShare'
    };

    const res = await api('/api/admin/ui-settings', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (res && res.success) {
      showToast('UI & Dashboard Settings successfully saved!', 'success');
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

// Global bindings for inline event handlers
window.openUserDetail = openUserDetail;
window.openSubjectModal = openSubjectModal;
window.clearSelection = clearSelection;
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
window.testCatboxConnection = testCatboxConnection;
window.testSupabaseConnection = testSupabaseConnection;
window.syncSupabaseSchema = syncSupabaseSchema;
window.triggerDuplicateScan = triggerDuplicateScan;
window.triggerConsistencyScan = triggerConsistencyScan;
window.dismissAIAlert = dismissAIAlert;
window.loadFacialAlerts = loadFacialAlerts;
window.filterFacialAlerts = filterFacialAlerts;
window.dismissFacialAlert = dismissFacialAlert;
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

// Start
document.addEventListener('DOMContentLoaded', init);