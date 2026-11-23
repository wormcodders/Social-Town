/**
 * Toast Notification System — Media Share Platform
 * Lightweight, non-blocking notifications for user feedback
 * 
 * Usage:
 *   Toast.show('uploaded. looking good 🎬');
 *   Toast.success('saved successfully');
 *   Toast.error('couldn\'t load that. try again?');
 *   Toast.info('new comments available');
 */

class Toast {
  constructor() {
    this.container = null;
    this.toasts = new Map();
    this.init();
  }

  init() {
    // Create container if not exists
    if (!document.getElementById('toast-container')) {
      this.container = document.createElement('div');
      this.container.id = 'toast-container';
      this.container.setAttribute('role', 'status');
      this.container.setAttribute('aria-live', 'polite');
      this.container.setAttribute('aria-atomic', 'true');
      document.body.appendChild(this.container);
    } else {
      this.container = document.getElementById('toast-container');
    }

    // Inject styles if not already present
    if (!document.getElementById('toast-styles')) {
      this.injectStyles();
    }
  }

  injectStyles() {
    const styles = document.createElement('style');
    styles.id = 'toast-styles';
    styles.textContent = `
      #toast-container {
        position: fixed;
        top: 20px;
        right: 20px;
        z-index: 9999;
        display: flex;
        flex-direction: column;
        gap: 8px;
        pointer-events: none;
      }

      .toast {
        pointer-events: auto;
        min-width: 280px;
        max-width: 400px;
        padding: 14px 18px;
        border-radius: var(--radius-md, 12px);
        font-size: 14px;
        font-weight: 500;
        line-height: 1.5;
        color: var(--text, #fafafa);
        background: var(--surface-2, rgba(255,255,255,0.08));
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        border: 1px solid var(--border, rgba(255,255,255,0.08));
        box-shadow: 
          0 4px 24px rgba(0,0,0,0.3),
          0 0 0 1px rgba(255,255,255,0.05) inset;
        display: flex;
        align-items: flex-start;
        gap: 12px;
        transform: translateX(100%);
        opacity: 0;
        transition: 
          transform 300ms var(--ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
          opacity 200ms ease;
      }

      .toast.show {
        transform: translateX(0);
        opacity: 1;
      }

      .toast.hide {
        transform: translateX(100%);
        opacity: 0;
      }

      .toast-icon {
        flex-shrink: 0;
        width: 20px;
        height: 20px;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .toast-icon svg {
        width: 100%;
        height: 100%;
      }

      .toast-content {
        flex: 1;
        word-break: break-word;
      }

      .toast-close {
        flex-shrink: 0;
        width: 20px;
        height: 20px;
        padding: 0;
        margin: -2px -4px -2px 0;
        border: none;
        background: transparent;
        color: var(--text-3, #a1a1aa);
        cursor: pointer;
        border-radius: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: color 150ms ease, background 150ms ease;
      }

      .toast-close:hover {
        color: var(--text, #fafafa);
        background: rgba(255,255,255,0.1);
      }

      .toast-close svg {
        width: 14px;
        height: 14px;
      }

      /* Toast types */
      .toast--success {
        border-color: rgba(34, 197, 94, 0.3);
        background: linear-gradient(135deg, rgba(34, 197, 94, 0.15), var(--surface-2, rgba(255,255,255,0.08)));
      }

      .toast--success .toast-icon {
        color: #22c55e;
      }

      .toast--error {
        border-color: rgba(239, 68, 68, 0.3);
        background: linear-gradient(135deg, rgba(239, 68, 68, 0.15), var(--surface-2, rgba(255,255,255,0.08)));
      }

      .toast--error .toast-icon {
        color: #ef4444;
      }

      .toast--info {
        border-color: rgba(59, 130, 246, 0.3);
        background: linear-gradient(135deg, rgba(59, 130, 246, 0.15), var(--surface-2, rgba(255,255,255,0.08)));
      }

      .toast--info .toast-icon {
        color: #3b82f6;
      }

      /* Progress bar */
      .toast-progress {
        position: absolute;
        bottom: 0;
        left: 0;
        height: 2px;
        background: currentColor;
        opacity: 0.3;
        border-radius: 0 0 0 var(--radius-md, 12px);
        transition: width linear;
      }

      /* Mobile responsive */
      @media (max-width: 480px) {
        #toast-container {
          top: auto;
          bottom: 20px;
          left: 20px;
          right: 20px;
        }

        .toast {
          min-width: auto;
          max-width: none;
        }
      }

      /* Reduced motion */
      @media (prefers-reduced-motion: reduce) {
        .toast {
          transition: opacity 100ms ease;
        }
      }
    `;
    document.head.appendChild(styles);
  }

  /**
   * Create a toast element
   */
  createToast(message, type = 'default', duration = 4000) {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const toast = document.createElement('div');
    toast.id = id;
    toast.className = `toast toast--${type}`;
    toast.setAttribute('role', 'alert');

    const iconSvg = this.getIconSvg(type);
    const closeSvg = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
    `;

    toast.innerHTML = `
      ${iconSvg ? `<div class="toast-icon">${iconSvg}</div>` : ''}
      <div class="toast-content">${this.escapeHtml(message)}</div>
      <button class="toast-close" aria-label="Dismiss notification">${closeSvg}</button>
      ${duration > 0 ? `<div class="toast-progress" style="width: 100%;"></div>` : ''}
    `;

    // Close button handler
    const closeBtn = toast.querySelector('.toast-close');
    closeBtn.addEventListener('click', () => this.dismiss(id));

    // Dismiss on click (except close button)
    toast.addEventListener('click', (e) => {
      if (e.target !== closeBtn && !closeBtn.contains(e.target)) {
        this.dismiss(id);
      }
    });

    // Pause progress on hover
    let progressInterval;
    let remainingTime = duration;
    let startTime = Date.now();

    if (duration > 0) {
      const progressBar = toast.querySelector('.toast-progress');
      
      const updateProgress = () => {
        const elapsed = Date.now() - startTime;
        const remaining = Math.max(0, remainingTime - elapsed);
        const pct = (remaining / duration) * 100;
        if (progressBar) progressBar.style.width = `${pct}%`;
        
        if (remaining <= 0) {
          clearInterval(progressInterval);
          this.dismiss(id);
        }
      };

      progressInterval = setInterval(updateProgress, 16);

      toast.addEventListener('mouseenter', () => {
        clearInterval(progressInterval);
        remainingTime -= Date.now() - startTime;
      });

      toast.addEventListener('mouseleave', () => {
        startTime = Date.now();
        progressInterval = setInterval(updateProgress, 16);
      });
    }

    return { id, toast, progressInterval };
  }

  /**
   * Get icon SVG for toast type
   */
  getIconSvg(type) {
    const icons = {
      success: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
          <polyline points="22 4 12 14.01 9 11.01"></polyline>
        </svg>
      `,
      error: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="15" y1="9" x2="9" y2="15"></line>
          <line x1="9" y1="9" x2="15" y2="15"></line>
        </svg>
      `,
      info: `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="12" y1="16" x2="12" y2="12"></line>
          <line x1="12" y1="8" x2="12.01" y2="8"></line>
        </svg>
      `,
    };
    return icons[type] || null;
  }

  /**
   * Escape HTML to prevent XSS
   */
  escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  /**
   * Show a toast notification
   * @param {string} message - Message to display
   * @param {Object} options - { type: 'default'|'success'|'error'|'info', duration: ms }
   * @returns {string} toast id
   */
  show(message, options = {}) {
    const { type = 'default', duration = 4000 } = options;
    const { id, toast, progressInterval } = this.createToast(message, type, duration);

    this.toasts.set(id, { toast, progressInterval });
    this.container.appendChild(toast);

    // Trigger animation
    requestAnimationFrame(() => {
      toast.classList.add('show');
    });

    return id;
  }

  /**
   * Dismiss a specific toast
   */
  dismiss(id) {
    const toastData = this.toasts.get(id);
    if (!toastData) return;

    const { toast, progressInterval } = toastData;
    clearInterval(progressInterval);

    toast.classList.remove('show');
    toast.classList.add('hide');

    setTimeout(() => {
      toast.remove();
      this.toasts.delete(id);
    }, 300);
  }

  /**
   * Clear all toasts
   */
  clear() {
    this.toasts.forEach((_, id) => this.dismiss(id));
  }

  // Convenience methods
  static success(message, duration) {
    return window.toastInstance?.show(message, { type: 'success', duration });
  }

  static error(message, duration) {
    return window.toastInstance?.show(message, { type: 'error', duration });
  }

  static info(message, duration) {
    return window.toastInstance?.show(message, { type: 'info', duration });
  }

  static show(message, options) {
    return window.toastInstance?.show(message, options);
  }

  static dismiss(id) {
    window.toastInstance?.dismiss(id);
  }

  static clear() {
    window.toastInstance?.clear();
  }
}

// Initialize global instance
window.toastInstance = new Toast();
window.Toast = Toast;
