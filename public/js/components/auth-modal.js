/**
 * Auth Modal — Login/Register Modal Component
 * Reusable modal for authentication flows
 */
class AuthModal {
  constructor() {
    this.isOpen = false;
    this.activeTab = 'login'; // 'login' | 'register'
    this.onSuccess = null; // Callback after successful auth
    
    this.el = this._createModal();
    document.body.appendChild(this.el);
    
    this._bindEvents();
  }
  
  _createModal() {
    const modal = document.createElement('div');
    modal.id = 'auth-modal';
    modal.className = 'modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'auth-modal-title');
    
    modal.innerHTML = `
      <div class="modal-backdrop" id="auth-modal-backdrop"></div>
      <div class="modal-content auth-modal-content">
        <button class="modal-close" id="auth-modal-close" aria-label="Close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
        
        <div class="auth-modal-header">
          <h2 id="auth-modal-title">Welcome back</h2>
          <p class="auth-modal-subtitle">Sign in to like and comment</p>
        </div>
        
        <div class="auth-tabs" role="tablist">
          <button class="auth-tab active" data-tab="login" role="tab" aria-selected="true">Sign In</button>
          <button class="auth-tab" data-tab="register" role="tab" aria-selected="false">Create Account</button>
        </div>
        
        <form class="auth-form" id="auth-login-form">
          <div class="form-group">
            <label for="login-email">Email</label>
            <input type="email" id="login-email" name="email" placeholder="you@example.com" required autocomplete="email">
          </div>
          <div class="form-group">
            <label for="login-password">Password</label>
            <input type="password" id="login-password" name="password" placeholder="••••••••" required autocomplete="current-password">
          </div>
          <div class="form-error" id="login-error"></div>
          <button type="submit" class="btn-primary btn-full">
            <span class="btn-text">Sign In</span>
            <span class="btn-loading" hidden>
              <svg class="spinner" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none" stroke-dasharray="31.4 31.4" />
              </svg>
            </span>
          </button>
        </form>
        
        <form class="auth-form hidden" id="auth-register-form">
          <div class="form-group">
            <label for="register-username">Username</label>
            <input type="text" id="register-username" name="username" placeholder="cooluser123" required 
                   pattern="[a-zA-Z0-9_]+" minlength="3" maxlength="20" autocomplete="username">
            <span class="form-hint">3-20 characters, letters, numbers, underscore</span>
          </div>
          <div class="form-group">
            <label for="register-email">Email</label>
            <input type="email" id="register-email" name="email" placeholder="you@example.com" required autocomplete="email">
          </div>
          <div class="form-group">
            <label for="register-password">Password</label>
            <input type="password" id="register-password" name="password" placeholder="••••••••" required 
                   minlength="8" autocomplete="new-password">
            <span class="form-hint">At least 8 characters</span>
          </div>
          <div class="form-error" id="register-error"></div>
          <button type="submit" class="btn-primary btn-full">
            <span class="btn-text">Create Account</span>
            <span class="btn-loading" hidden>
              <svg class="spinner" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none" stroke-dasharray="31.4 31.4" />
              </svg>
            </span>
          </button>
        </form>
        
        <div class="auth-divider">
          <span>or continue as guest</span>
        </div>
        <button class="btn-secondary btn-full" id="auth-guest-btn">Browse Without Account</button>
      </div>
    `;
    
    return modal;
  }
  
  _bindEvents() {
    // Close button
    document.getElementById('auth-modal-close')?.addEventListener('click', () => this.hide());
    
    // Backdrop click
    document.getElementById('auth-modal-backdrop')?.addEventListener('click', () => this.hide());
    
    // Escape key
    this._escapeHandler = (e) => {
      if (e.key === 'Escape' && this.isOpen) this.hide();
    };
    document.addEventListener('keydown', this._escapeHandler);
    
    // Tab switching
    this.el.querySelectorAll('.auth-tab').forEach(tab => {
      tab.addEventListener('click', () => this._switchTab(tab.dataset.tab));
    });
    
    // Form submissions
    document.getElementById('auth-login-form')?.addEventListener('submit', (e) => this._handleLogin(e));
    document.getElementById('auth-register-form')?.addEventListener('submit', (e) => this._handleRegister(e));
    
    // Guest button
    document.getElementById('auth-guest-btn')?.addEventListener('click', () => this.hide());
    
    // Focus trap
    this.el.addEventListener('keydown', (e) => this._trapFocus(e));
  }
  
  _trapFocus(e) {
    if (e.key !== 'Tab' || !this.isOpen) return;
    
    const focusable = this.el.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (!focusable.length) return;
    
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
  
  _switchTab(tab) {
    this.activeTab = tab;
    
    // Update tab buttons
    this.el.querySelectorAll('.auth-tab').forEach(t => {
      const isActive = t.dataset.tab === tab;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-selected', isActive);
    });
    
    // Update forms
    const loginForm = document.getElementById('auth-login-form');
    const registerForm = document.getElementById('auth-register-form');
    
    if (tab === 'login') {
      loginForm?.classList.remove('hidden');
      registerForm?.classList.add('hidden');
    } else {
      loginForm?.classList.add('hidden');
      registerForm?.classList.remove('hidden');
      registerForm?.querySelector('input')?.focus();
    }
    
    // Clear errors
    this._clearErrors();
  }
  
  _clearErrors() {
    document.getElementById('login-error')!.textContent = '';
    document.getElementById('register-error')!.textContent = '';
  }
  
  _showLoading(form, show) {
    const btn = form.querySelector('button[type="submit"]');
    const text = btn?.querySelector('.btn-text');
    const loading = btn?.querySelector('.btn-loading');
    
    if (btn) btn.disabled = show;
    if (text) text.hidden = show;
    if (loading) loading.hidden = !show;
  }
  
  _showError(formId, message) {
    const errorEl = document.getElementById(formId);
    if (errorEl) errorEl.textContent = message;
  }
  
  async _handleLogin(e) {
    e.preventDefault();
    const form = e.target;
    const email = form.querySelector('input[name="email"]')?.value;
    const password = form.querySelector('input[name="password"]')?.value;
    
    this._clearErrors();
    this._showLoading(form, true);
    
    try {
      const res = await fetch('/api/user/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': Auth.getCsrfToken()
        },
        credentials: 'include',
        body: JSON.stringify({ email, password })
      });
      
      const data = await res.json();
      
      if (!res.ok) {
        throw new Error(data.message || 'Login failed');
      }
      
      // Success
      Auth.setUser(data.user);
      Toast.show('Welcome back!', 'success');
      this.hide();
      
      if (this.onSuccess) this.onSuccess(data.user);
      
    } catch (err) {
      this._showError('login-error', err.message);
    } finally {
      this._showLoading(form, false);
    }
  }
  
  async _handleRegister(e) {
    e.preventDefault();
    const form = e.target;
    const username = form.querySelector('input[name="username"]')?.value;
    const email = form.querySelector('input[name="email"]')?.value;
    const password = form.querySelector('input[name="password"]')?.value;
    
    this._clearErrors();
    this._showLoading(form, true);
    
    try {
      const res = await fetch('/api/user/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': Auth.getCsrfToken()
        },
        credentials: 'include',
        body: JSON.stringify({ username, email, password })
      });
      
      const data = await res.json();
      
      if (!res.ok) {
        throw new Error(data.message || 'Registration failed');
      }
      
      // Success
      Auth.setUser(data.user);
      Toast.show('Account created! Welcome 🎉', 'success');
      this.hide();
      
      if (this.onSuccess) this.onSuccess(data.user);
      
    } catch (err) {
      this._showError('register-error', err.message);
    } finally {
      this._showLoading(form, false);
    }
  }
  
  /**
   * Show the auth modal
   * @param {Object} options
   * @param {string} options.defaultTab - 'login' or 'register' (default: 'login')
   * @param {Function} options.onSuccess - Callback after successful auth
   */
  show(options = {}) {
    if (options.defaultTab) {
      this._switchTab(options.defaultTab);
    }
    if (options.onSuccess) {
      this.onSuccess = options.onSuccess;
    }
    
    this.isOpen = true;
    this.el.classList.add('active');
    this.el.classList.add('visible');
    document.body.style.overflow = 'hidden';
    
    // Focus first input
    setTimeout(() => {
      const firstInput = this.el.querySelector('input:not(.hidden)');
      firstInput?.focus();
    }, 100);
  }
  
  /**
   * Hide the auth modal
   */
  hide() {
    this.isOpen = false;
    this.el.classList.remove('visible');
    
    setTimeout(() => {
      this.el.classList.remove('active');
      document.body.style.overflow = '';
      this._clearErrors();
    }, 200);
  }
  
  /**
   * Open modal with login tab
   */
  static show() {
    if (!window.authModalInstance) {
      window.authModalInstance = new AuthModal();
    }
    window.authModalInstance.show();
  }
  
  /**
   * Open modal with specific tab
   */
  static showTab(tab, onSuccess) {
    if (!window.authModalInstance) {
      window.authModalInstance = new AuthModal();
    }
    window.authModalInstance.show({ defaultTab: tab, onSuccess });
  }
}

// Global instance
window.authModalInstance = null;

// Export for use
window.AuthModal = AuthModal;