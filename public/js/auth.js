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
   * Generate initials avatar URL (gravatar-style)
   */
  getInitialsAvatar(name) {
    const initials = name.slice(0, 2).toUpperCase();
    const colors = ['e1306c', '553c9a', '2563eb', '059669', 'd97706'];
    const colorIndex = name.charCodeAt(0) % colors.length;
    const color = colors[colorIndex];
    
    // Simple colored background with initials (no external service)
    return `data:image/svg+xml,${encodeURIComponent(`
      <svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
        <rect width="40" height="40" rx="20" fill="#${color}"/>
        <text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" 
              fill="white" font-family="Inter, sans-serif" font-size="14" font-weight="600">
          ${initials}
        </text>
      </svg>
    `)}`;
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
      const error = await res.json();
      throw new Error(error.message || 'Registration failed');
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
      const error = await res.json();
      throw new Error(error.message || 'Login failed');
    }
    
    const data = await res.json();
    this.setUser(data.user);
    return data.user;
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
