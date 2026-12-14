/**
 * Profile Page — View and edit current user's profile
 */
(function() {
  'use strict';

  // State
  let currentUser = null;
  let csrfToken = null;
  let isEditing = false;

  // DOM Elements
  const elements = {
    // Header
    authButtons: document.querySelector('.auth-buttons'),
    userMenu: document.querySelector('.user-menu'),
    userAvatar: document.querySelector('.user-avatar'),
    userName: document.querySelector('.user-name'),
    logoutBtn: document.getElementById('logoutBtn'),
    loginBtn: document.getElementById('loginBtn'),
    registerBtn: document.getElementById('registerBtn'),
    
    // Profile
    profileAvatar: document.getElementById('profileAvatar'),
    profileUsername: document.getElementById('profileUsername'),
    profileEmail: document.getElementById('profileEmail'),
    profileBio: document.getElementById('profileBio'),
    statLikes: document.getElementById('statLikes'),
    statComments: document.getElementById('statComments'),
    statJoined: document.getElementById('statJoined'),
    
    // Edit profile
    editProfileBtn: document.getElementById('editProfileBtn'),
    editSection: document.getElementById('editSection'),
    editProfileForm: document.getElementById('editProfileForm'),
    editDisplayName: document.getElementById('editDisplayName'),
    editBio: document.getElementById('editBio'),
    bioCount: document.getElementById('bioCount'),
    cancelEditBtn: document.getElementById('cancelEditBtn'),
    
    // Avatar
    avatarEditBtn: document.getElementById('avatarEditBtn'),
    avatarInput: document.getElementById('avatarInput'),
    
    // Password
    changePasswordForm: document.getElementById('changePasswordForm'),
    
    // Activity
    activityTabs: document.querySelectorAll('.activity-tab'),
    likesList: document.getElementById('likesList'),
    commentsList: document.getElementById('commentsList'),
    
    // Auth modal
    authModal: document.getElementById('authModal'),
    modalClose: document.getElementById('modalClose'),
    modalTabs: document.querySelectorAll('.modal-tab'),
    tabContents: document.querySelectorAll('.tab-content'),
    loginForm: document.getElementById('loginForm'),
    registerForm: document.getElementById('registerForm'),
    
    // Toast
    toastContainer: document.getElementById('toastContainer')
  };

  /**
   * Initialize the profile page
   */
  async function init() {
    // Initialize auth
    await Auth.init();
    currentUser = Auth.getUser();
    csrfToken = Auth.getCsrfToken();

    // Check if user is logged in
    if (!currentUser) {
      showAuthModal();
      return;
    }

    // Update UI
    updateHeaderUI();
    await loadProfile();
    setupEventListeners();
  }

  /**
   * Update header with user info
   */
  function updateHeaderUI() {
    if (Auth.isLoggedIn()) {
      elements.authButtons.classList.add('hidden');
      elements.userMenu.classList.remove('hidden');
      
      const hasCustom = currentUser.avatar_url && !currentUser.avatar_url.includes('default.svg') && !currentUser.avatar_url.includes('placeholder-avatar');
      const avatar = hasCustom ? currentUser.avatar_url : Auth.getInitialsAvatar(currentUser.username);
      elements.userAvatar.src = avatar;
      elements.userName.textContent = currentUser.username;
      
      // Show admin link if admin
      const adminLink = document.querySelector('.admin-only');
      if (adminLink && currentUser.role === 'admin') {
        adminLink.classList.remove('hidden');
      }
    } else {
      elements.authButtons.classList.remove('hidden');
      elements.userMenu.classList.add('hidden');
    }
  }

  /**
   * Load user profile data
   */
  async function loadProfile() {
    try {
      const res = await fetch('/api/user/me', {
        credentials: 'include'
      });

      if (!res.ok) {
        if (res.status === 401) {
          Auth.clearUser();
          showAuthModal();
          return;
        }
        throw new Error('Failed to load profile');
      }

      const data = await res.json();
      currentUser = data.user;
      renderProfile(currentUser);
      await loadActivity();
    } catch (err) {
      console.error('Load profile error:', err);
      showToast('Failed to load profile', 'error');
    }
  }

  /**
   * Render profile data
   */
  function renderProfile(user) {
    const hasCustom = user.avatar_url && !user.avatar_url.includes('default.svg') && !user.avatar_url.includes('placeholder-avatar');
    const avatar = hasCustom ? user.avatar_url : Auth.getInitialsAvatar(user.username);
    const avatarImg = elements.profileAvatar;
    const shimmer = document.getElementById('profileAvatarShimmer');
    const revealProfileAvatar = () => {
      avatarImg.classList.remove('hidden');
      avatarImg.classList.add('loaded');
      shimmer?.classList.add('is-hidden');
    };
    avatarImg.classList.remove('hidden', 'loaded');
    avatarImg.onload = revealProfileAvatar;
    avatarImg.onerror = function() {
      this.onerror = null;
      this.onload = revealProfileAvatar;
      this.src = Auth.getInitialsAvatar(user.username);
    };
    avatarImg.src = avatar;
    if (avatarImg.complete && avatarImg.naturalWidth > 0) {
      revealProfileAvatar();
    }
    if (user.display_name) {
      elements.profileUsername.innerHTML = `${escapeHtml(user.display_name)} <span style="font-size: 0.95rem; font-weight: normal; color: var(--text-muted, #94a3b8); margin-left: 6px;">@${escapeHtml(user.username)}</span>`;
    } else {
      elements.profileUsername.textContent = user.username;
    }
    elements.profileEmail.textContent = user.email;
    elements.profileBio.textContent = user.bio || 'No bio yet';
    elements.statJoined.textContent = formatDate(user.created_at);
    
    // Pre-fill edit form
    elements.editDisplayName.value = user.display_name || '';
    elements.editBio.value = user.bio || '';
    elements.bioCount.textContent = (user.bio || '').length;
  }

  /**
   * Load user activity (likes and comments)
   */
  async function loadActivity() {
    // Load likes
    try {
      const likesRes = await fetch('/api/user/likes', {
        credentials: 'include'
      });
      if (likesRes.ok) {
        const likesData = await likesRes.json();
        elements.statLikes.textContent = likesData.total || 0;
        renderLikes(likesData.likes || []);
      } else {
        elements.statLikes.textContent = 0;
        renderLikes([]);
      }
    } catch (err) {
      console.error('Load likes error:', err);
      elements.statLikes.textContent = 0;
      renderLikes([]);
    }

    // Load comments
    try {
      const commentsRes = await fetch('/api/user/comments', {
        credentials: 'include'
      });
      if (commentsRes.ok) {
        const commentsData = await commentsRes.json();
        elements.statComments.textContent = commentsData.total || 0;
        renderComments(commentsData.comments || []);
      } else {
        elements.statComments.textContent = 0;
        renderComments([]);
      }
    } catch (err) {
      console.error('Load comments error:', err);
      elements.statComments.textContent = 0;
      renderComments([]);
    }
  }

  /**
   * Render liked media
   */
  function renderLikes(likes) {
    if (!likes || likes.length === 0) {
      elements.likesList.innerHTML = `
        <div class="activity-empty">
          <svg class="icon" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
          </svg>
          <p>No likes yet</p>
          <span>Double-tap media in Explore or Feed to show some love ❤️</span>
        </div>
      `;
      return;
    }

    elements.likesList.innerHTML = likes.map(like => {
      const thumb = like.thumb_path || '/uploads/avatars/default.svg';
      const caption = like.caption || 'Untitled photo';
      const subjectName = like.subject_name || 'Community Profile';
      const subjectSlug = like.subject_slug || '';
      return `
        <a href="/s/${subjectSlug}?media=${like.media_id}" class="activity-item">
          <div class="activity-thumbnail protected-media">
            <img src="${thumb}" alt="" loading="lazy" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">
            ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--xs') : ''}
          </div>
          <div class="activity-details">
            <span class="activity-subject">${escapeHtml(subjectName)}</span>
            <span class="activity-caption">${escapeHtml(caption)}</span>
            <span class="activity-date">${formatDate(like.created_at)}</span>
          </div>
        </a>
      `;
    }).join('');
  }

  /**
   * Render user comments
   */
  function renderComments(comments) {
    if (!comments || comments.length === 0) {
      elements.commentsList.innerHTML = `
        <div class="activity-empty">
          <svg class="icon" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          </svg>
          <p>No comments yet</p>
          <span>Join the conversation on community posts 💬</span>
        </div>
      `;
      return;
    }

    elements.commentsList.innerHTML = comments.map(comment => {
      const thumb = comment.thumb_path || '/uploads/avatars/default.svg';
      const subjectName = comment.subject_name || 'Community Profile';
      const subjectSlug = comment.subject_slug || '';
      return `
        <div class="activity-item comment-item" data-comment-id="${comment.id}">
          <div class="activity-thumbnail protected-media">
            <a href="/s/${subjectSlug}?media=${comment.media_id}">
              <img src="${thumb}" alt="" loading="lazy" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">
            </a>
            ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--xs') : ''}
          </div>
          <div class="activity-details">
            <a href="/s/${subjectSlug}?media=${comment.media_id}" class="activity-subject">
              ${escapeHtml(subjectName)}
            </a>
            <p class="comment-content">${escapeHtml(comment.content)}</p>
            <div class="comment-footer">
              <span class="activity-date">${formatDate(comment.created_at)}</span>
              <button class="delete-comment-btn" data-comment-id="${comment.id}" title="Delete comment" type="button">
                <svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="3 6 5 6 21 6"></polyline>
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                </svg>
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  /**
   * Setup event listeners
   */
  function setupEventListeners() {
    // Logout
    elements.logoutBtn?.addEventListener('click', handleLogout);
    
    // Login/Register buttons
    elements.loginBtn?.addEventListener('click', () => showAuthModal('login'));
    elements.registerBtn?.addEventListener('click', () => showAuthModal('register'));
    
    // Auth modal
    elements.modalClose?.addEventListener('click', hideAuthModal);
    elements.authModal?.addEventListener('click', (e) => {
      if (e.target === elements.authModal) hideAuthModal();
    });
    
    // Modal tabs
    elements.modalTabs.forEach(tab => {
      tab.addEventListener('click', () => switchAuthTab(tab.dataset.tab));
    });
    
    // Login form
    elements.loginForm?.addEventListener('submit', handleLogin);
    
    // Register form
    elements.registerForm?.addEventListener('submit', handleRegister);
    
    // Edit profile
    elements.editProfileBtn?.addEventListener('click', showEditSection);
    elements.cancelEditBtn?.addEventListener('click', hideEditSection);
    elements.editProfileForm?.addEventListener('submit', handleProfileUpdate);
    
    // Bio character count
    elements.editBio?.addEventListener('input', () => {
      elements.bioCount.textContent = elements.editBio.value.length;
    });
    
    // Avatar upload
    elements.avatarEditBtn?.addEventListener('click', () => elements.avatarInput?.click());
    elements.avatarInput?.addEventListener('change', handleAvatarUpload);
    
    // Change password
    elements.changePasswordForm?.addEventListener('submit', handlePasswordChange);
    
    // Activity tabs
    elements.activityTabs.forEach(tab => {
      tab.addEventListener('click', () => switchActivityTab(tab.dataset.tab));
    });
    
    // Delete comment (delegated)
    elements.commentsList?.addEventListener('click', handleDeleteComment);

    // User dropdown toggle
    const userMenuTrigger = document.getElementById('userMenuTrigger');
    if (userMenuTrigger && elements.userMenu) {
      userMenuTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        elements.userMenu.classList.toggle('active');
      });
      document.addEventListener('click', (e) => {
        if (!elements.userMenu.contains(e.target)) {
          elements.userMenu.classList.remove('active');
        }
      });
    }
  }

  /**
   * Handle logout
   */
  async function handleLogout() {
    try {
      await Auth.logout();
      showToast('Logged out successfully', 'success');
      setTimeout(() => {
        window.location.href = '/';
      }, 500);
    } catch (err) {
      showToast('Logout failed', 'error');
    }
  }

  /**
   * Handle login form submission
   */
  async function handleLogin(e) {
    e.preventDefault();
    const form = e.target;
    const email = form.email.value;
    const password = form.password.value;

    try {
      await Auth.login(email, password);
      hideAuthModal();
      showToast('Welcome back!', 'success');
      await loadProfile();
      updateHeaderUI();
    } catch (err) {
      showToast(err.message || 'Login failed', 'error');
    }
  }

  /**
   * Handle register form submission
   */
  async function handleRegister(e) {
    e.preventDefault();
    const form = e.target;
    const username = form.username.value;
    const email = form.email.value;
    const password = form.password.value;

    try {
      await Auth.register(username, email, password);
      hideAuthModal();
      showToast('Account created! Welcome!', 'success');
      await loadProfile();
      updateHeaderUI();
    } catch (err) {
      showToast(err.message || 'Registration failed', 'error');
    }
  }

  /**
   * Show edit profile section
   */
  function showEditSection() {
    isEditing = true;
    elements.editSection.classList.remove('hidden');
    elements.editProfileBtn.disabled = true;
    elements.editDisplayName.focus();
  }

  /**
   * Hide edit profile section
   */
  function hideEditSection() {
    isEditing = false;
    elements.editSection.classList.add('hidden');
    elements.editProfileBtn.disabled = false;
    
    // Reset form
    elements.editDisplayName.value = currentUser.display_name || '';
    elements.editBio.value = currentUser.bio || '';
    elements.bioCount.textContent = (currentUser.bio || '').length;
  }

  /**
   * Handle profile update
   */
  async function handleProfileUpdate(e) {
    e.preventDefault();
    
    const displayName = elements.editDisplayName.value.trim();
    const bio = elements.editBio.value.trim();

    try {
      const res = await fetch('/api/user/me', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': csrfToken
        },
        credentials: 'include',
        body: JSON.stringify({ display_name: displayName, bio })
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || 'Update failed');
      }

      const data = await res.json();
      currentUser = data.user;
      renderProfile(currentUser);
      hideEditSection();
      showToast('Profile updated!', 'success');
    } catch (err) {
      showToast(err.message || 'Update failed', 'error');
    }
  }

  /**
   * Handle avatar upload
   */
  async function handleAvatarUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file type
    if (!file.type.startsWith('image/')) {
      showToast('Please select an image file', 'error');
      return;
    }

    // Validate file size (max 2MB)
    if (file.size > 2 * 1024 * 1024) {
      showToast('Image must be smaller than 2MB', 'error');
      return;
    }

    const formData = new FormData();
    formData.append('avatar', file);

    try {
      const res = await fetch('/api/user/me/avatar', {
        method: 'POST',
        headers: {
          'x-csrf-token': csrfToken
        },
        credentials: 'include',
        body: formData
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || 'Upload failed');
      }

      const data = await res.json();
      currentUser = data.user;
      renderProfile(currentUser);
      const hasCustomNew = data.user.avatar_url && !data.user.avatar_url.includes('default.svg') && !data.user.avatar_url.includes('placeholder-avatar');
      elements.userAvatar.src = hasCustomNew ? data.user.avatar_url : Auth.getInitialsAvatar(currentUser.username);
      showToast('Avatar updated!', 'success');
    } catch (err) {
      showToast(err.message || 'Upload failed', 'error');
    }

    // Reset input
    e.target.value = '';
  }

  /**
   * Handle password change
   */
  async function handlePasswordChange(e) {
    e.preventDefault();
    const form = e.target;
    const currentPassword = form.current_password.value;
    const newPassword = form.new_password.value;
    const confirmPassword = form.confirm_password.value;

    if (newPassword !== confirmPassword) {
      showToast('Passwords do not match', 'error');
      return;
    }

    if (newPassword.length < 8) {
      showToast('Password must be at least 8 characters', 'error');
      return;
    }

    try {
      const res = await fetch('/api/user/me/password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': csrfToken
        },
        credentials: 'include',
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword })
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || 'Password change failed');
      }

      form.reset();
      showToast('Password updated!', 'success');
    } catch (err) {
      showToast(err.message || 'Password change failed', 'error');
    }
  }

  /**
   * Handle delete comment
   */
  async function handleDeleteComment(e) {
    const deleteBtn = e.target.closest('.delete-comment-btn');
    if (!deleteBtn) return;

    const commentId = deleteBtn.dataset.commentId;
    if (!confirm('Delete this comment?')) return;

    try {
      const res = await fetch(`/api/user/comment/${commentId}`, {
        method: 'DELETE',
        headers: {
          'x-csrf-token': csrfToken
        },
        credentials: 'include'
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || 'Delete failed');
      }

      // Remove from UI
      const commentItem = deleteBtn.closest('.comment-item');
      commentItem?.remove();

      // Update stat count
      const currentCount = parseInt(elements.statComments.textContent) || 0;
      elements.statComments.textContent = Math.max(0, currentCount - 1);

      // Check if comments list is now empty
      if (elements.commentsList && elements.commentsList.querySelectorAll('.comment-item').length === 0) {
        renderComments([]);
      }

      showToast('Comment deleted', 'success');
    } catch (err) {
      showToast(err.message || 'Delete failed', 'error');
    }
  }

  /**
   * Switch activity tab
   */
  function switchActivityTab(tab) {
    elements.activityTabs.forEach(t => {
      t.classList.toggle('active', t.dataset.tab === tab);
    });
    
    elements.likesList.classList.toggle('hidden', tab !== 'likes');
    elements.commentsList.classList.toggle('hidden', tab !== 'comments');
  }

  /**
   * Show auth modal
   */
  function showAuthModal(defaultTab = 'login') {
    elements.authModal.classList.add('active');
    document.body.style.overflow = 'hidden';
    switchAuthTab(defaultTab);
  }

  /**
   * Hide auth modal
   */
  function hideAuthModal() {
    elements.authModal.classList.remove('active');
    document.body.style.overflow = '';
    
    // Reset forms
    elements.loginForm?.reset();
    elements.registerForm?.reset();
  }

  /**
   * Switch auth modal tab
   */
  function switchAuthTab(tab) {
    elements.modalTabs.forEach(t => {
      t.classList.toggle('active', t.dataset.tab === tab);
    });
    
    elements.tabContents.forEach(content => {
      content.classList.toggle('active', content.id === `${tab}Tab`);
    });
  }

  /**
   * Show toast notification
   */
  function showToast(message, type = 'info') {
    if (typeof Toast !== 'undefined') {
      Toast.show(message, type);
    } else {
      alert(message);
    }
  }

  /**
   * Format date
   */
  function formatDate(dateStr) {
    if (!dateStr) return '—';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  /**
   * Escape HTML
   */
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();