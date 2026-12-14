/**
 * Modal & Lightbox System — Media Share Platform
 * Provides accessible modal dialogs and media lightbox
 */

const Modal = {
  activeModal: null,
  previousFocus: null,
  focusableSelectors: 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',

  /**
   * Open a modal with content
   * @param {Object} options - Modal configuration
   */
  open(options = {}) {
    const {
      content = '',
      title = '',
      className = '',
      onClose = null,
      showClose = true,
      closeOnBackdrop = true,
      closeOnEscape = true,
    } = options;

    // Store current focus for restoration
    this.previousFocus = document.activeElement;

    // Create backdrop
    const backdrop = document.createElement('div');
    backdrop.className = `modal-backdrop${className ? ' ' + className : ''}`;
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', title ? 'modal-title' : undefined);

    // Create modal container
    const modal = document.createElement('div');
    modal.className = 'modal-content';

    // Build modal structure
    let modalHTML = '';
    
    if (title || showClose) {
      modalHTML += `
        <div class="modal-header">
          ${title ? `<h2 id="modal-title" class="modal-title">${this.escapeHtml(title)}</h2>` : ''}
          ${showClose ? `
            <button class="modal-close" aria-label="Close modal">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          ` : ''}
        </div>
      `;
    }

    modalHTML += `<div class="modal-body">${content}</div>`;
    
    modal.innerHTML = modalHTML;
    backdrop.appendChild(modal);

    // Event handlers
    const closeModal = () => this.close();

    if (showClose) {
      modal.querySelector('.modal-close')?.addEventListener('click', closeModal);
    }

    if (closeOnBackdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
      });
    }

    if (closeOnEscape) {
      this.escapeHandler = (e) => {
        if (e.key === 'Escape' && this.activeModal) closeModal();
      };
      document.addEventListener('keydown', this.escapeHandler);
    }

    // Trap focus
    this.trapFocusHandler = (e) => this.trapFocus(e, modal);
    modal.addEventListener('keydown', this.trapFocusHandler);

    // Add to DOM and animate
    document.body.appendChild(backdrop);
    document.body.style.overflow = 'hidden';
    
    this.activeModal = { backdrop, modal, onClose, closeOnBackdrop };

    // Trigger animation
    requestAnimationFrame(() => {
      backdrop.classList.add('modal-backdrop-visible');
      modal.classList.add('modal-content-visible');
    });

    // Focus first focusable element
    const firstFocusable = modal.querySelector(this.focusableSelectors);
    (firstFocusable || modal).focus();

    return backdrop;
  },

  /**
   * Close the active modal
   */
  close() {
    if (!this.activeModal) return;

    const { backdrop, modal, onClose } = this.activeModal;

    // Remove escape handler
    if (this.escapeHandler) {
      document.removeEventListener('keydown', this.escapeHandler);
      this.escapeHandler = null;
    }

    // Remove focus trap
    if (this.trapFocusHandler) {
      modal.removeEventListener('keydown', this.trapFocusHandler);
      this.trapFocusHandler = null;
    }

    // Animate out
    backdrop.classList.remove('modal-backdrop-visible');
    modal.classList.remove('modal-content-visible');

    // Remove after animation
    const cleanup = () => {
      backdrop.remove();
      document.body.style.overflow = '';
      this.activeModal = null;
      
      // Restore focus
      if (this.previousFocus) {
        this.previousFocus.focus();
        this.previousFocus = null;
      }

      // Call onClose callback
      if (onClose) onClose();
    };

    modal.addEventListener('animationend', cleanup, { once: true });
  },

  /**
   * Trap focus within modal
   */
  trapFocus(e, modal) {
    const focusableElements = modal.querySelectorAll(this.focusableSelectors);
    if (focusableElements.length === 0) return;

    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];

    if (e.key === 'Tab') {
      if (e.shiftKey && document.activeElement === firstElement) {
        e.preventDefault();
        lastElement.focus();
      } else if (!e.shiftKey && document.activeElement === lastElement) {
        e.preventDefault();
        firstElement.focus();
      }
    }
  },

  /**
   * Show a confirmation dialog
   */
  confirm(message, options = {}) {
    return new Promise((resolve) => {
      const {
        title = 'Confirm',
        confirmText = 'Confirm',
        cancelText = 'Cancel',
        confirmClass = 'btn-primary',
        cancelClass = 'btn-ghost',
        danger = false,
      } = options;

      const content = `
        <div class="modal-confirm-content">
          <p class="modal-confirm-message">${this.escapeHtml(message)}</p>
          <div class="modal-confirm-actions">
            <button class="btn ${cancelClass}" data-action="cancel">${this.escapeHtml(cancelText)}</button>
            <button class="btn ${confirmClass}${danger ? ' btn-danger' : ''}" data-action="confirm">${this.escapeHtml(confirmText)}</button>
          </div>
        </div>
      `;

      const modal = this.open({
        title,
        content,
        showClose: false,
        closeOnBackdrop: false,
        closeOnEscape: false,
      });

      const handleAction = (e) => {
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (action) {
          this.close();
          resolve(action === 'confirm');
        }
      };

      modal.querySelector('.modal-body').addEventListener('click', handleAction);
    });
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

// ─── Lightbox ──────────────────────────────────────────────────────────────────

const Lightbox = {
  active: false,
  currentIndex: 0,
  items: [],
  container: null,

  /**
   * Open lightbox with media items
   */
  open(items, startIndex = 0) {
    if (!items || items.length === 0) return;

    this.items = items;
    this.currentIndex = startIndex;
    this.active = true;

    // Create lightbox
    const lightbox = document.createElement('div');
    lightbox.className = 'lightbox';
    lightbox.setAttribute('role', 'dialog');
    lightbox.setAttribute('aria-label', 'Media lightbox');
    lightbox.setAttribute('aria-modal', 'true');

    lightbox.innerHTML = `
      <div class="lightbox-backdrop"></div>
      <div class="lightbox-content">
        <button class="lightbox-close" aria-label="Close lightbox">
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
        <button class="lightbox-prev" aria-label="Previous">
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"/>
          </svg>
        </button>
        <div class="lightbox-media-container">
          <div class="lightbox-media"></div>
        </div>
        <button class="lightbox-next" aria-label="Next">
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6"/>
          </svg>
        </button>
        <div class="lightbox-counter">
          <span class="lightbox-current">${this.currentIndex + 1}</span>
          <span class="lightbox-separator">/</span>
          <span class="lightbox-total">${this.items.length}</span>
        </div>
      </div>
    `;

    document.body.appendChild(lightbox);
    this.container = lightbox;
    document.body.style.overflow = 'hidden';

    // Event listeners
    lightbox.querySelector('.lightbox-close').addEventListener('click', () => this.close());
    lightbox.querySelector('.lightbox-backdrop').addEventListener('click', () => this.close());
    
    const prevBtn = lightbox.querySelector('.lightbox-prev');
    const nextBtn = lightbox.querySelector('.lightbox-next');
    
    prevBtn.addEventListener('click', () => this.prev());
    nextBtn.addEventListener('click', () => this.next());

    // Keyboard navigation
    this.keyHandler = (e) => this.handleKey(e);
    document.addEventListener('keydown', this.keyHandler);

    // Render first item
    this.render();

    // Animate in
    requestAnimationFrame(() => {
      lightbox.classList.add('lightbox-visible');
    });
  },

  /**
   * Close lightbox
   */
  close() {
    if (!this.container) return;

    document.removeEventListener('keydown', this.keyHandler);
    
    this.container.classList.remove('lightbox-visible');
    document.body.style.overflow = '';

    this.container.addEventListener('animationend', () => {
      this.container?.remove();
      this.container = null;
      this.active = false;
      this.items = [];
    }, { once: true });
  },

  /**
   * Go to previous item
   */
  prev() {
    if (this.currentIndex > 0) {
      this.currentIndex--;
      this.render();
    }
  },

  /**
   * Go to next item
   */
  next() {
    if (this.currentIndex < this.items.length - 1) {
      this.currentIndex++;
      this.render();
    }
  },

  /**
   * Render current media item
   */
  render() {
    if (!this.container) return;

    const item = this.items[this.currentIndex];
    const mediaContainer = this.container.querySelector('.lightbox-media');
    const counter = this.container.querySelector('.lightbox-current');
    const prevBtn = this.container.querySelector('.lightbox-prev');
    const nextBtn = this.container.querySelector('.lightbox-next');

    // Update counter
    counter.textContent = this.currentIndex + 1;

    // Update navigation visibility
    prevBtn.style.opacity = this.currentIndex === 0 ? '0.3' : '1';
    prevBtn.style.pointerEvents = this.currentIndex === 0 ? 'none' : 'auto';
    nextBtn.style.opacity = this.currentIndex === this.items.length - 1 ? '0.3' : '1';
    nextBtn.style.pointerEvents = this.currentIndex === this.items.length - 1 ? 'none' : 'auto';

    // Render media
    if (item.type?.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(item.filename || '')) {
      mediaContainer.innerHTML = `
        <div style="position: relative; display: inline-flex; max-width: 100%;">
          <video src="/uploads/originals/${item.filename}" controls autoplay>
            Your browser does not support video playback.
          </video>
          ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--video') : ''}
        </div>
      `;
    } else {
      mediaContainer.innerHTML = `
        <div style="position: relative; display: inline-flex; max-width: 100%;">
          <img src="/uploads/originals/${item.filename}" alt="${this.escapeHtml(item.title || '')}" />
          ${window.MediaWatermark ? MediaWatermark.renderHtml('') : ''}
        </div>
      `;
    }
  },

  /**
   * Handle keyboard navigation
   */
  handleKey(e) {
    switch (e.key) {
      case 'Escape':
        this.close();
        break;
      case 'ArrowLeft':
        this.prev();
        break;
      case 'ArrowRight':
        this.next();
        break;
    }
  },

  /**
   * Escape HTML
   */
  escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  },
};

// ─── Heart Animation ────────────────────────────────────────────────────────────

const HeartAnimation = {
  /**
   * Trigger heart burst animation on an element
   * @param {HTMLElement} target - Element to animate
   * @param {Object} options - Animation options
   */
  burst(target, options = {}) {
    const {
      particleCount = 8,
      spread = 45,
      duration = 600,
    } = options;

    // Create heart particles
    const rect = target.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    for (let i = 0; i < particleCount; i++) {
      const particle = document.createElement('div');
      particle.className = 'heart-particle';
      
      const angle = (i / particleCount) * spread - spread / 2 + 90;
      const distance = 30 + Math.random() * 20;
      const x = Math.cos(angle * Math.PI / 180) * distance;
      const y = Math.sin(angle * Math.PI / 180) * distance;
      
      particle.style.cssText = `
        left: ${centerX}px;
        top: ${centerY}px;
        --tx: ${x}px;
        --ty: ${y}px;
        animation: heartBurst ${duration}ms cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
      `;
      
      particle.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
        </svg>
      `;

      document.body.appendChild(particle);
      
      particle.addEventListener('animationend', () => particle.remove());
    }

    // Scale animation on target
    target.style.transform = 'scale(1.2)';
    target.style.transition = 'transform 150ms ease-out';
    
    setTimeout(() => {
      target.style.transform = 'scale(1)';
    }, 150);
  },

  /**
   * Toggle like with optimistic update
   */
  async toggleLike(button, mediaId) {
    const isLiked = button.classList.toggle('liked');
    const countEl = button.querySelector('.like-count');
    let count = parseInt(countEl?.textContent || '0', 10);
    
    // Optimistic update
    countEl.textContent = isLiked ? count + 1 : count - 1;
    
    if (isLiked) {
      this.burst(button);
    }

    try {
      const res = await fetch(`/api/media/${mediaId}/like`, {
        method: isLiked ? 'POST' : 'DELETE',
        credentials: 'include',
      });
      
      if (!res.ok) {
        // Revert on error
        button.classList.toggle('liked');
        countEl.textContent = isLiked ? count : count + 1;
      }
    } catch {
      // Revert on error
      button.classList.toggle('liked');
      countEl.textContent = isLiked ? count : count + 1;
    }
  },
};

// ─── Stagger Reveal ─────────────────────────────────────────────────────────────

const StaggerReveal = {
  /**
   * Apply staggered reveal animation to elements
   * @param {string|NodeList} elements - CSS selector or NodeList
   * @param {Object} options - Animation options
   */
  apply(elements, options = {}) {
    const {
      delay = 12,      // ms delay between items
      maxDelay = 144,  // max total delay
      duration = 400,  // animation duration
      threshold = 0.1, // intersection ratio
    } = options;

    const items = typeof elements === 'string' 
      ? document.querySelectorAll(elements) 
      : elements;

    items.forEach((item, index) => {
      const itemDelay = Math.min(index * delay, maxDelay);
      item.style.setProperty('--stagger-delay', `${itemDelay}ms`);
      item.classList.add('stagger-item');
    });

    // Use Intersection Observer for scroll-triggered animations
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add('stagger-visible');
              observer.unobserve(entry.target);
            }
          });
        },
        { threshold }
      );

      items.forEach((item) => observer.observe(item));

      return () => observer.disconnect();
    } else {
      // Fallback for older browsers
      items.forEach((item) => item.classList.add('stagger-visible'));
    }
  },
};

// ─── Double Tap Like ───────────────────────────────────────────────────────────

const DoubleTapLike = {
  lastTap: 0,
  timeout: null,

  /**
   * Attach double-tap to like to an element
   * @param {HTMLElement} element - Element to watch
   * @param {Function} onDoubleTap - Callback on double tap
   */
  attach(element, onDoubleTap) {
    element.addEventListener('click', (e) => {
      const now = Date.now();
      const timeDiff = now - this.lastTap;

      if (timeDiff < 300 && timeDiff > 0) {
        // Double tap detected
        clearTimeout(this.timeout);
        onDoubleTap(e);
      } else {
        // Single tap - wait to see if double tap follows
        this.timeout = setTimeout(() => {
          // Single tap action could go here
        }, 300);
      }

      this.lastTap = now;
    });
  },
};

// ─── Export ─────────────────────────────────────────────────────────────────────

window.Modal = Modal;
window.Lightbox = Lightbox;
window.HeartAnimation = HeartAnimation;
window.StaggerReveal = StaggerReveal;
window.DoubleTapLike = DoubleTapLike;

export { Modal, Lightbox, HeartAnimation, StaggerReveal, DoubleTapLike };