/**
 * Auth State Management — Media Share Platform
 * Handles currentUser state via /api/public/me
 */

const Auth = {
  currentUser: null,
  csrfToken: null,
  
  /**
   * Restore cached user from localStorage immediately to prevent UI flash
   */
  restoreCachedUser() {
    try {
      const cached = localStorage.getItem('currentUser');
      if (cached) {
        this.currentUser = JSON.parse(cached);
      }
    } catch (e) {
      this.currentUser = null;
    }
  },

  /**
   * Initialize auth state by fetching current user
   * Call this on every page load
   */
  async init() {
    try {
      const res = await fetch('/api/public/me', { credentials: 'include' });
      const data = await res.json();
      this.currentUser = data.user || null;
      this.csrfToken = data.csrf || null;
      if (this.currentUser) {
        try { localStorage.setItem('currentUser', JSON.stringify(this.currentUser)); } catch (e) {}
      } else {
        try { localStorage.removeItem('currentUser'); } catch (e) {}
      }
    } catch (err) {
      console.error('Auth init failed:', err);
      this.currentUser = null;
      try { localStorage.removeItem('currentUser'); } catch (e) {}
    }
    this.updateAuthUI();
    return this.currentUser;
  },
  
  /**
   * Check if user is logged in
   */
  isLoggedIn() {
    return this.currentUser !== null;
  },
  
  /**
   * Get current user data
   */
  getUser() {
    return this.currentUser;
  },
  
  /**
   * Get CSRF token for mutations
   */
  getCsrfToken() {
    return this.csrfToken;
  },
  
  /**
   * Set current user (called after login/register)
   */
  setUser(user) {
    this.currentUser = user || null;
    try {
      if (this.currentUser) {
        localStorage.setItem('currentUser', JSON.stringify(this.currentUser));
      } else {
        localStorage.removeItem('currentUser');
      }
    } catch (e) {}
    this.updateAuthUI();
  },
  
  /**
   * Clear user (called on logout)
   */
  clearUser() {
    this.currentUser = null;
    try { localStorage.removeItem('currentUser'); } catch (e) {}
    this.updateAuthUI();
  },
  
  /**
   * Update auth-related UI elements
   * Call this after login/logout or init
   */
  updateAuthUI() {
    // Update header auth state across all matching elements
    const authButtons = document.querySelectorAll('.auth-buttons');
    const userMenus = document.querySelectorAll('.user-menu');
    const userDashBtns = document.querySelectorAll('.user-dashboard-btn, #tabUserDashboard');
    const loggedIn = this.isLoggedIn();
    
    userDashBtns.forEach(btn => {
      if (loggedIn) {
        btn.classList.remove('hidden');
      } else {
        btn.classList.add('hidden');
      }
    });

    authButtons.forEach(btnContainer => {
      if (loggedIn) {
        btnContainer.classList.add('hidden');
      } else {
        btnContainer.classList.remove('hidden');
      }
    });

    userMenus.forEach(userMenu => {
      if (loggedIn) {
        userMenu.classList.remove('hidden');
        
        // Update avatar and username
        const userAvatar = userMenu.querySelector('.user-avatar');
        const userName = userMenu.querySelector('.user-name');
        
        if (userAvatar && this.currentUser) {
          userAvatar.src = this.currentUser.avatar_url || this.currentUser.avatar_path || this.getInitialsAvatar(this.currentUser.username || 'User');
          userAvatar.alt = this.currentUser.username || 'User';
        }
        if (userName && this.currentUser) {
          userName.textContent = this.currentUser.username || 'User';
        }

        // Show admin dashboard link if admin
        const adminLink = userMenu.querySelector('.admin-only');
        if (adminLink) {
          adminLink.classList.toggle('hidden', !this.isAdmin());
        }

        // Setup user menu toggle
        const userMenuBtn = userMenu.querySelector('.user-menu-btn') || userMenu.querySelector('.user-menu-trigger') || userMenu.querySelector('#userMenuTrigger');
        if (userMenuBtn && !userMenuBtn.dataset.bound) {
          userMenuBtn.dataset.bound = 'true';
          userMenuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            userMenu.classList.toggle('active');
          });
          document.addEventListener('click', () => {
            userMenu.classList.remove('active');
          });
        }

        // Setup logout button
        const logoutBtn = userMenu.querySelector('.logout-btn') || userMenu.querySelector('#logoutBtn');
        if (logoutBtn && !logoutBtn.dataset.bound) {
          logoutBtn.dataset.bound = 'true';
          logoutBtn.addEventListener('click', async () => {
            await this.logout();
            window.location.reload();
          });
        }
      } else {
        userMenu.classList.add('hidden');
      }
    });
  },
  
  /**
   * Generate initials avatar URL (gravatar-style) for users or anonymous viewers
   */
  getInitialsAvatar(name, size = 64) {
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

    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  },
  
  /**
   * Register a new user
   */
  async register(username, email, password) {
    const res = await fetch('/api/user/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': this.csrfToken
      },
      credentials: 'include',
      body: JSON.stringify({ username, email, password })
    });
    
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.error || error.message || 'Registration failed');
    }
    
    const data = await res.json();
    this.setUser(data.user);
    return data.user;
  },
  
  /**
   * Login user
   */
  async login(email, password) {
    const res = await fetch('/api/user/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': this.csrfToken
      },
      credentials: 'include',
      body: JSON.stringify({ email, password })
    });
    
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.error || error.message || 'Login failed');
    }
    
    const data = await res.json();
    this.setUser(data.user);
    return data.user;
  },

  /**
   * Request a password reset link by email
   */
  async requestPasswordReset(email) {
    const res = await fetch('/api/user/forgot-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': this.csrfToken
      },
      credentials: 'include',
      body: JSON.stringify({ email })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || data.message || 'Could not process reset request');
    }
    return data;
  },

  /**
   * Validate a password reset token without consuming it
   */
  async validateResetToken(token) {
    const res = await fetch(`/api/user/reset-password/validate?token=${encodeURIComponent(token || '')}`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store'
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || data.message || 'This password reset link is invalid or has expired.');
    }
    return data;
  },

  /**
   * Complete password reset using a valid reset token
   */
  async resetPassword(token, newPassword) {
    const res = await fetch('/api/user/reset-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': this.csrfToken
      },
      credentials: 'include',
      body: JSON.stringify({ token, new_password: newPassword })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || data.message || 'Could not reset password');
    }
    this.clearUser();
    return data;
  },
  
  /**
   * Logout user
   */
  async logout() {
    const res = await fetch('/api/user/logout', {
      method: 'POST',
      headers: {
        'x-csrf-token': this.csrfToken
      },
      credentials: 'include'
    });
    
    this.clearUser();
    return res.ok;
  },
  
  /**
   * Check if user is admin
   */
  isAdmin() {
    return this.currentUser?.role === 'admin';
  },

  /**
   * Render a circular shimmer overlay behind an avatar image while it loads
   */
  avatarShimmerMarkup({ tight = true, small = true } = {}) {
    const classes = ['avatar-loading-shimmer'];
    if (tight) classes.push('avatar-loading-shimmer--tight');
    if (small) classes.push('avatar-loading-shimmer--sm');
    return `<span class="${classes.join(' ')}" aria-hidden="true"><i class="fas fa-user"></i></span>`;
  },

  /**
   * Bind reveal-on-load behavior for circular avatars inside a root node
   */
  hydrateAvatarShimmers(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    root.querySelectorAll('img.avatar-img-reveal').forEach((img) => {
      const markLoaded = () => {
        img.classList.add('loaded');
        img.parentElement?.classList.add('avatar-loaded');
      };

      if (img.dataset.avatarBound !== '1') {
        img.dataset.avatarBound = '1';
        img.addEventListener('load', markLoaded);
        img.addEventListener('error', () => {
          if (!img.onerror) markLoaded();
        });
      }

      if (img.complete) {
        if (img.naturalWidth > 0) markLoaded();
        else if (!img.onerror) markLoaded();
      }
    });
  },
  
  /**
   * Require authentication - returns promise that resolves if logged in, rejects if not
   * Can be used with auth modal to prompt login
   */
  requireAuth() {
    return new Promise((resolve, reject) => {
      if (this.isLoggedIn()) {
        resolve(this.currentUser);
      } else {
        reject(new Error('Authentication required'));
      }
    });
  }
};

// Export for use in other modules
window.Auth = Auth;

// Immediately restore cached user and update UI if present to prevent visual flash
Auth.restoreCachedUser();
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    Auth.updateAuthUI();
  });
} else {
  Auth.updateAuthUI();
}
