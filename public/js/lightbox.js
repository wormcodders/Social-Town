/**
 * Lightbox Modal — Fullscreen media viewer with keyboard/swi
 */
class Lightbox {
  constructor() {
    this.isOpen = false;
    this.currentIndex = 0;
    this.mediaItems = [];
    this.focusTrap = null;
    this.lastFocusedElement = null;
    this.touchStartX = 0;
    this.touchEndX = 0;

    this.el = document.getElementById('lightbox');
    this.backdrop = document.getElementById('lightbox-backdrop');
    this.content = document.getElementById('lightbox-content');
    this.counter = document.getElementById('lightbox-counter');
    this.closeBtn = document.getElementById('lightbox-close');

    this._bindEvents();
  }

  _bindEvents() {
    // Close button
    this.closeBtn?.addEventListener('click', () => this.close());

    // Backdrop click
    this.backdrop?.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    // Keyboard navigation
    document.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;

      switch (e.key) {
        case 'Escape':
          e.preventDefault();
          this.close();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          this.prev();
          break;
        case 'ArrowRight':
          e.preventDefault();
          this.next();
          break;
      }
    });

    // Touch swipe
    this.el?.addEventListener('touchstart', (e) => {
      this.touchStartX = e.changedTouches[0].screenX;
    }, { passive: true });

    this.el?.addEventListener('touchend', (e) => {
      this.touchEndX = e.changedTouches[0].screenX;
      const delta = this.touchStartX - this.touchEndX;
      if (Math.abs(delta) > 50) {
        if (delta > 0) this.next();
        else this.prev();
      }
    }, { passive: true });

    // Double-tap to like (desktop fallback: click on media)
    this.content?.addEventListener('dblclick', (e) => {
      if (e.target.tagName !== 'BUTTON') {
        this._triggerLike();
      }
    });

    // Like button
    this.el?.addEventListener('click', (e) => {
      if (e.target.closest('.like-btn')) {
        this._triggerLike();
      }
      if (e.target.closest('.comment-btn')) {
        const input = this.content?.querySelector('.comment-input');
        if (input) {
          input.focus();
          input.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
      if (e.target.closest('.share-btn')) {
        this._triggerShare();
      }
      if (e.target.closest('.lightbox-nav')) {
        e.stopPropagation();
      }
    });

    // Nav buttons
    document.getElementById('lightbox-prev')?.addEventListener('click', () => this.prev());
    document.getElementById('lightbox-next')?.addEventListener('click', () => this.next());
  }

  /**
   * Open lightbox with media items starting at index
   * @param {Array} items - Array of { id, type, url, thumb_url, caption, like_count, comment_count, is_liked }
   * @param {number} startIndex
   */
  open(items, startIndex = 0) {
    if (!items?.length) return;

    this.mediaItems = items;
    this.currentIndex = startIndex;
    this.isOpen = true;

    // Save focus
    this.lastFocusedElement = document.activeElement;

    // Render first item
    this._renderCurrent();

    // Show lightbox
    this.el.classList.add('active');
    this.backdrop.classList.add('active');
    document.body.style.overflow = 'hidden';

    // Focus management
    setTimeout(() => this._trapFocus(), 100);

    // Animate in
    requestAnimationFrame(() => {
      this.el.classList.add('visible');
      this.backdrop.classList.add('visible');
    });
  }

  /**
   * Close lightbox
   */
  close() {
    this.isOpen = false;

    const video = this.el.querySelector('video');
    if (video && !video.paused) {
      video.pause();
    }

    this.el.classList.remove('visible');
    this.backdrop.classList.remove('visible');

    setTimeout(() => {
      this.el.classList.remove('active');
      this.backdrop.classList.remove('active');
      document.body.style.overflow = '';
    }, 300);

    // Return focus
    this.lastFocusedElement?.focus();
    this.lastFocusedElement = null;
  }

  /**
   * Navigate to previous media
   */
  prev() {
    if (this.currentIndex > 0) {
      this.currentIndex--;
      this._renderCurrent(true);
    }
  }

  /**
   * Navigate to next media
   */
  next() {
    if (this.currentIndex < this.mediaItems.length - 1) {
      this.currentIndex++;
      this._renderCurrent(true);
    }
  }

  /**
   * Render current media item
   * @param {boolean} animate - Whether to animate the transition
   */
  _renderCurrent(animate = false) {
    const item = this.mediaItems[this.currentIndex];
    if (!item) return;

    // Increment view count
    fetch(`/api/public/media/${item.id}/view`, { method: 'POST' }).catch(() => {});
    item.view_count = (item.view_count || 0) + 1;

    // Update counter
    if (this.counter) {
      this.counter.textContent = `${this.currentIndex + 1} / ${this.mediaItems.length}`;
    }

    // Hide nav buttons at bounds
    document.getElementById('lightbox-prev')?.classList.toggle('disabled', this.currentIndex === 0);
    document.getElementById('lightbox-next')?.classList.toggle('disabled', this.currentIndex === this.mediaItems.length - 1);

    // Build content
    const isVideo = item.type === 'video' || /\.(mp4|webm|mov)$/i.test(item.original_url || item.url || '');
    const mediaSrc = isVideo ? (item.original_url || item.url) : (item.url || item.original_url || item.thumb_url || '');
    const posterSrc = (item.thumb_url && !/\.(mp4|webm|mov)$/i.test(item.thumb_url)) ? item.thumb_url : (item.thumbnail_url || '');
    const mediaEl = isVideo
      ? `<video src="${mediaSrc}" ${posterSrc ? `poster="${posterSrc}"` : ''} controls autoplay playsinline controlsList="nodownload" oncontextmenu="return false;" draggable="false"></video>`
      : `<img src="${mediaSrc}" alt="${item.caption || 'Media'}" loading="lazy" draggable="false" oncontextmenu="return false;" />`;

    // Fire burst container
    const fireBurst = `<div class="heart-burst" id="heart-burst"></div>`;

    this.content.innerHTML = `
      <div class="lightbox-media-wrap ${animate ? 'animating' : ''} protected-media ${isVideo ? 'has-video' : ''}">
        ${mediaEl}
        <div class="media-shield"></div>
        ${fireBurst}
      </div>
      <div class="lightbox-sidebar">
        <div class="lightbox-author">
          <img src="${item.avatar_url || '/uploads/avatars/default.svg'}" alt="${item.username || ''}" class="avatar-sm" />
          <a href="/profile/${item.username || ''}" class="author-name">${item.username || ''}</a>
        </div>
        ${item.title ? `<h4 class="lightbox-title" style="margin-bottom:6px; color:#fff; font-size:1.05rem;">${item.title}</h4>` : ''}
        ${item.caption ? `<p class="lightbox-caption">${item.caption}</p>` : ''}
        <div class="lightbox-meta">
          <span class="meta-date">${this._formatDate(item.created_at)}</span>
          <span class="meta-views" style="margin-left: 12px; color: var(--text-2, #888); font-size: 0.8rem;">👁️ ${item.view_count || 1} views</span>
        </div>
        <div class="lightbox-actions">
          <button class="like-btn ${item.is_liked ? 'liked' : ''}" data-media-id="${item.id}" aria-label="${item.is_liked ? 'Unlike' : 'Like'}">
            <span class="fire-icon ${item.is_liked ? 'active' : ''}">🔥</span>
            <span class="like-count">${item.like_count || 0}</span>
          </button>
          <button class="comment-btn" aria-label="Comments">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
            </svg>
            <span class="comment-count">${item.comment_count || 0}</span>
          </button>
          <button class="share-btn" data-media-id="${item.id}" aria-label="Share">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="22" y1="2" x2="11" y2="13"></line>
              <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
            </svg>
            <span class="share-count">${item.share_count || 0}</span>
          </button>
        </div>
        <div class="lightbox-comments" id="lightbox-comments">
          <div class="comments-list" id="lightbox-comments-list"></div>
          <form class="comment-form" id="lightbox-comment-form" data-media-id="${item.id}">
            <input type="text" name="text" placeholder="Add a comment..." class="comment-input" required />
            <button type="submit" class="btn-comment" aria-label="Submit comment">➡️</button>
          </form>
        </div>
      </div>
    `;

    // Bind comment form
    document.getElementById('lightbox-comment-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this._submitComment();
    });

    // Load comments
    this._loadComments(item.id);

    // Trigger animation
    if (animate) {
      requestAnimationFrame(() => {
        this.content.querySelector('.lightbox-media-wrap')?.classList.add('animating');
      });
    }
  }

  /**
   * Trigger like action with fire burst animation
   */
  _triggerLike() {
    const likeBtn = this.content.querySelector('.like-btn');
    const heartBurst = document.getElementById('heart-burst');
    const likeCount = this.content.querySelector('.like-count');
    const item = this.mediaItems[this.currentIndex];

    if (!likeBtn || !item) return;

    const isLiked = likeBtn.classList.contains('liked');
    const newLiked = !isLiked;

    // Optimistic update
    likeBtn.classList.toggle('liked', newLiked);
    const fireIcon = likeBtn.querySelector('.fire-icon');
    if (fireIcon) fireIcon.classList.toggle('active', newLiked);

    const currentCount = parseInt(likeCount.textContent) || 0;
    likeCount.textContent = newLiked ? currentCount + 1 : Math.max(0, currentCount - 1);

    // Fire burst animation (only on like)
    if (newLiked && heartBurst) {
      this._animateHeartBurst(heartBurst);
    }

    // Update stored item
    item.is_liked = newLiked;
    item.like_count = parseInt(likeCount.textContent);

    // Update tile like count in DOM if present
    const tile = document.querySelector(`.ig-media-tile[data-id="${item.id}"]`);
    if (tile) {
      const tileLikes = tile.querySelector('.ig-tile-stat[title="Likes"] .stat-val');
      if (tileLikes) tileLikes.textContent = item.like_count;
    }

    // Call API
    this._toggleLike(item.id, newLiked);
  }

  /**
   * Trigger share action with modal or native share
   */
  _triggerShare() {
    const item = this.mediaItems[this.currentIndex];
    if (!item) return;

    const shareUrl = window.location.origin + (window.location.pathname.startsWith('/profile') || window.location.pathname.startsWith('/s/') ? window.location.pathname : `/profile/${item.username || ''}`) + `?media=${item.id}`;
    const shareTitle = item.title || item.caption || 'Check out this post on MediaShare';

    // Increment share count
    fetch(`/api/public/media/${item.id}/share`, { method: 'POST' }).catch(() => {});
    item.share_count = (item.share_count || 0) + 1;
    const shareCountEl = this.content.querySelector('.share-count');
    if (shareCountEl) shareCountEl.textContent = item.share_count;

    // Update tile share count in DOM if present
    const tile = document.querySelector(`.ig-media-tile[data-id="${item.id}"]`);
    if (tile) {
      const tileShares = tile.querySelector('.ig-tile-stat[title="Shares"] .stat-val');
      if (tileShares) tileShares.textContent = item.share_count;
    }

    // Check if share modal overlay exists
    const modalOverlay = document.getElementById('share-modal-overlay');
    if (modalOverlay) {
      const urlInput = document.getElementById('share-url-input');
      if (urlInput) urlInput.value = shareUrl;

      const whatsappBtn = document.getElementById('share-whatsapp');
      if (whatsappBtn) whatsappBtn.href = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareTitle + ' ' + shareUrl)}`;

      const twitterBtn = document.getElementById('share-twitter');
      if (twitterBtn) twitterBtn.href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareTitle)}&url=${encodeURIComponent(shareUrl)}`;

      const telegramBtn = document.getElementById('share-telegram');
      if (telegramBtn) telegramBtn.href = `https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shareTitle)}`;

      const facebookBtn = document.getElementById('share-facebook');
      if (facebookBtn) facebookBtn.href = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;

      modalOverlay.classList.remove('hidden');

      // Setup copy button
      const copyBtn = document.getElementById('share-copy-btn');
      if (copyBtn && !copyBtn.dataset.bound) {
        copyBtn.dataset.bound = 'true';
        copyBtn.addEventListener('click', () => {
          if (navigator.clipboard) {
            navigator.clipboard.writeText(shareUrl).then(() => {
              if (window.Toast) Toast.success('Link copied to clipboard!');
            });
          } else {
            urlInput?.select();
            document.execCommand('copy');
            if (window.Toast) Toast.success('Link copied to clipboard!');
          }
        });
      }

      // Setup close button
      const closeBtn = document.getElementById('share-close-btn');
      if (closeBtn && !closeBtn.dataset.bound) {
        closeBtn.dataset.bound = 'true';
        closeBtn.addEventListener('click', () => {
          modalOverlay.classList.add('hidden');
        });
        modalOverlay.addEventListener('click', (e) => {
          if (e.target === modalOverlay) modalOverlay.classList.add('hidden');
        });
      }
    } else if (navigator.share) {
      navigator.share({
        title: shareTitle,
        url: shareUrl
      }).catch(() => {});
    } else {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(shareUrl).then(() => {
          if (window.Toast) Toast.success('Link copied to clipboard!');
        });
      }
    }
  }

  /**
   * Animate fire burst effect
   * @param {HTMLElement} container
   */
  _animateHeartBurst(container) {
    container.innerHTML = '';
    const fires = ['🔥', '💥', '✨', '🔥', '⚡', '💫', '🔥'];

    for (let i = 0; i < 8; i++) {
      const fire = document.createElement('span');
      fire.className = 'heart-particle';
      fire.textContent = fires[i % fires.length];
      fire.style.setProperty('--i', i);
      container.appendChild(fire);
    }

    // Clean up after animation
    setTimeout(() => {
      container.innerHTML = '';
    }, 1000);
  }

  /**
   * Toggle like via API
   * @param {number} mediaId
   * @param {boolean} liked
   */
  async _toggleLike(mediaId, liked) {
    try {
      const res = await fetch(`/api/public/media/${mediaId}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ liked })
      });

      if (!res.ok) {
        throw new Error('Failed to update like status');
      }

      const data = await res.json();
      const item = this.mediaItems.find(m => m.id === mediaId);
      if (item) {
        item.is_liked = data.liked;
        item.like_count = data.like_count;
      }

      // Sync like button and count with server truth
      const likeBtn = this.content.querySelector(`.like-btn[data-media-id="${mediaId}"]`);
      if (likeBtn) {
        likeBtn.classList.toggle('liked', data.liked);
        const fireIcon = likeBtn.querySelector('.fire-icon');
        if (fireIcon) fireIcon.classList.toggle('active', data.liked);
        const countEl = likeBtn.querySelector('.like-count');
        if (countEl) countEl.textContent = data.like_count;
      }

      // Sync post tile on the profile grid if present
      const tile = document.querySelector(`.ig-media-tile[data-id="${mediaId}"]`);
      if (tile) {
        const tileLikes = tile.querySelector('.ig-tile-stat[title="Likes"] .stat-val');
        if (tileLikes) tileLikes.textContent = data.like_count;
      }
    } catch (err) {
      console.error('Like error:', err);
      this._revertLike(mediaId, !liked);
    }
  }

  /**
   * Revert like on error
   */
  _revertLike(mediaId, wasLiked) {
    const item = this.mediaItems.find(m => m.id === mediaId);
    if (!item) return;

    item.is_liked = wasLiked;
    const likeBtn = this.content.querySelector('.like-btn');
    const likeCount = this.content.querySelector('.like-count');

    if (likeBtn) {
      likeBtn.classList.toggle('liked', wasLiked);
      const fireIcon = likeBtn.querySelector('.fire-icon');
      if (fireIcon) fireIcon.classList.toggle('active', wasLiked);
    }

    if (likeCount) {
      const current = parseInt(likeCount.textContent) || 0;
      likeCount.textContent = wasLiked ? current + 1 : Math.max(0, current - 1);
    }
  }

  /**
   * Load comments for current media
   * @param {number} mediaId
   */
  async _loadComments(mediaId) {
    const listEl = document.getElementById('lightbox-comments-list');
    if (!listEl) return;

    try {
      const res = await fetch(`/api/public/media/${mediaId}`);
      if (!res.ok) throw new Error('Failed to load comments');

      const data = await res.json();
      this._renderComments(data.comments || []);
    } catch (err) {
      listEl.innerHTML = `<p class="comments-error">Couldn't load comments</p>`;
    }
  }

  /**
   * Render comments list
   * @param {Array} comments
   */
  _renderComments(comments) {
    const listEl = document.getElementById('lightbox-comments-list');
    if (!listEl) return;

    if (!comments || !comments.length) {
      listEl.innerHTML = `<p class="comments-empty">No comments yet. Be the first ✨</p>`;
      return;
    }

    listEl.innerHTML = comments.map(c => `
      <div class="comment-item">
        <img src="${c.avatar_url || '/uploads/avatars/default.svg'}" alt="${c.username || 'Viewer'}" class="avatar-xs" />
        <div class="comment-body">
          <span class="comment-author">${c.username || 'Viewer'}</span>
          <p class="comment-text">${c.text || c.content || ''}</p>
          <span class="comment-date">${this._formatDate(c.created_at)}</span>
        </div>
      </div>
    `).join('');
  }

  /**
   * Submit new comment
   */
  async _submitComment() {
    const form = document.getElementById('lightbox-comment-form');
    const input = form?.querySelector('input[name="text"]');
    const text = input?.value.trim();
    const mediaId = form?.dataset.mediaId;
    const commentCount = this.content.querySelector('.comment-count');

    if (!text || !mediaId) return;

    input.disabled = true;

    try {
      const res = await fetch(`/api/public/media/${mediaId}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ text, content: text }),
      });

      if (!res.ok) throw new Error('Failed to post comment');

      const data = await res.json();

      // Clear & re-enable input
      input.value = '';
      input.disabled = false;
      input.focus();

      // Update count
      const newCount = data.comment_count !== undefined ? data.comment_count : ((parseInt(commentCount?.textContent) || 0) + 1);
      if (commentCount) commentCount.textContent = newCount;

      // Update stored item
      const item = this.mediaItems[this.currentIndex];
      if (item) item.comment_count = newCount;

      // Update tile comment count on profile grid
      const tile = document.querySelector(`.ig-media-tile[data-id="${mediaId}"]`);
      if (tile) {
        const tileComments = tile.querySelector('.ig-tile-stat[title="Comments"] .stat-val');
        if (tileComments) tileComments.textContent = newCount;
      }

      // Prepend new comment
      const listEl = document.getElementById('lightbox-comments-list');
      const emptyMsg = listEl?.querySelector('.comments-empty');
      if (emptyMsg) emptyMsg.remove();

      const c = data.comment || {};
      const newComment = document.createElement('div');
      newComment.className = 'comment-item new';
      newComment.innerHTML = `
        <img src="${c.avatar_url || '/uploads/avatars/default.svg'}" alt="${c.username || 'Viewer'}" class="avatar-xs" />
        <div class="comment-body">
          <span class="comment-author">${c.username || 'Viewer'}</span>
          <p class="comment-text">${c.text || c.content || text}</p>
          <span class="comment-date">just now</span>
        </div>
      `;

      listEl?.prepend(newComment);
      setTimeout(() => newComment.classList.remove('new'), 500);
    } catch (err) {
      input.disabled = false;
      console.error('Comment submission error:', err);
      if (window.Toast) {
        Toast.error('Couldn\'t post comment. Please try again.');
      }
    }
  }

  /**
   * Format date string
   * @param {string} dateStr
   * @returns {string}
   */
  _formatDate(dateStr) {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const now = new Date();
    const diff = (now - date) / 1000;

    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;

    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  /**
   * Trap focus within lightbox
   */
  _trapFocus() {
    const focusableSelectors = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const focusableEls = this.el?.querySelectorAll(focusableSelectors);
    if (!focusableEls?.length) return;

    const firstEl = focusableEls[0];
    const lastEl = focusableEls[focusableEls.length - 1];

    const handler = (e) => {
      if (e.key !== 'Tab') return;

      if (e.shiftKey) {
        if (document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        }
      } else {
        if (document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };

    this.el?.addEventListener('keydown', handler);
    this.focusTrap = handler;
  }
}

// Global instance
window.lightbox = new Lightbox();