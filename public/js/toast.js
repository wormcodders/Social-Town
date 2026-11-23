/**
 * Toast Notification System — Media Share Platform
 * Provides non-blocking feedback to user actions
 */

const Toast = {
  container: null,
  queue: [],
  isProcessing: false,

  /**
   * Initialize toast container
   */
  init() {
    if (this.container && document.body.contains(this.container)) return;
    this.container = document.getElementById('toast-container');
    if (!this.container) {
      this.container = document.createElement('div');
      this.container.id = 'toast-container';
      this.container.className = 'toast-container';
      this.container.setAttribute('aria-live', 'polite');
      this.container.setAttribute('aria-label', 'Notifications');
      document.body.appendChild(this.container);
    } else {
      this.container.className = 'toast-container';
    }
  },

  /**
   * Show a toast notification
   * @param {string} message - The message to display
   * @param {Object} options - Configuration options
   */
  show(message, options = {}) {
    this.init();
    if (typeof options === 'string') {
      options = { type: options };
    }
    
    const {
      type = 'info',      // info | success | error | warning
      duration = 4000,    // Auto-dismiss time in ms
      dismissible = true,  // Show close button
      action = null,       // { label, onClick } for action button
    } = options;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', 'alert');
    
    // Icon based on type
    const icons = {
      info: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="16" y2="12"/><line x1="12" x2="12.01" y1="8" y2="8"/></svg>',
      success: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
      error: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" x2="9" y1="9" y2="15"/><line x1="9" x2="15" y1="9" y2="15"/></svg>',
      warning: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" x2="12" y1="9" y2="13"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>',
    };

    let toastContent = `
      <span class="toast-icon">${icons[type]}</span>
      <span class="toast-message">${this.escapeHtml(message)}</span>
    `;

    if (action) {
      toastContent += `
        <button class="toast-action" data-action="true">
          ${this.escapeHtml(action.label)}
        </button>
      `;
    }

    if (dismissible) {
      toastContent += `
        <button class="toast-close" aria-label="Dismiss notification">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" x2="6" y1="6" y2="18"/><line x1="6" x2="18" y1="6" y2="18"/></svg>
        </button>
      `;
    }

    toast.innerHTML = toastContent;

    // Event handlers
    if (dismissible) {
      toast.querySelector('.toast-close').addEventListener('click', () => this.dismiss(toast));
    }

    if (action) {
      toast.querySelector('.toast-action').addEventListener('click', () => {
        action.onClick?.();
        this.dismiss(toast);
      });
    }

    // Add to container with animation
    this.container.appendChild(toast);
    
    // Trigger animation
    requestAnimationFrame(() => {
      toast.classList.add('toast-visible');
    });

    // Auto-dismiss
    if (duration > 0) {
      setTimeout(() => this.dismiss(toast), duration);
    }

    return toast;
  },

  /**
   * Dismiss a toast
   */
  dismiss(toast) {
    if (!toast || !toast.parentNode) return;
    
    toast.classList.remove('toast-visible');
    toast.classList.add('toast-exit');
    
    let removed = false;
    const removeFn = () => {
      if (!removed && toast.parentNode) {
        removed = true;
        toast.remove();
      }
    };

    toast.addEventListener('animationend', removeFn, { once: true });
    setTimeout(removeFn, 350);
  },

  /**
   * Convenience methods
   */
  success(message, options = {}) {
    return this.show(message, { ...options, type: 'success' });
  },

  error(message, options = {}) {
    return this.show(message, { ...options, type: 'error', duration: options.duration || 6000 });
  },

  warning(message, options = {}) {
    return this.show(message, { ...options, type: 'warning', duration: options.duration || 5000 });
  },

  info(message, options = {}) {
    return this.show(message, { ...options, type: 'info' });
  },

  /**
   * Escape HTML to prevent XSS
   */
  escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  },
};

// ─── Usage Examples ────────────────────────────────────────────────────────────
// Toast.success('Media uploaded. looking good 🎬');
// Toast.error('Something went wrong. Please try again.');
// Toast.warning('Your session will expire soon.');
// Toast.info('New features are available!');
//
// With action:
// Toast.success('Post published!', {
//   action: { label: 'View', onClick: () => window.location.href = '/post/123' }
// });

// Export for use in other modules
window.Toast = Toast;