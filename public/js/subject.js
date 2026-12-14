/**
 * Subject Profile Page - Instagram Dashboard Style
 * Three Tabs: Posts (Scrollable Feed), Photos (Grid), Videos (Grid)
 * Top 50 Rank Badge & Dynamic Performance Highlights
 */

class SubjectProfile {
  constructor() {
    this.slug = null;
    this.subject = null;
    this.media = [];
    this.activeTab = 'posts'; // Default tab: Posts (Scrollable Feed)
    this.state = {
      loading: true,
      error: null
    };
  }

  /**
   * Initialize the profile page
   */
  async init() {
    // Get slug from URL
    const pathParts = window.location.pathname.split('/');
    if ((pathParts[1] === 's' || pathParts[1] === 'profile') && pathParts[2]) {
      this.slug = pathParts[2];
    } else {
      this.slug = document.querySelector('meta[name="subject-slug"]')?.content;
    }

    if (!this.slug) {
      this.showError('Invalid profile URL');
      return;
    }

    document.title = 'Loading... — MediaShare';

    // Initialize auth state immediately so navbar reflects logged-in status
    if (window.Auth) {
      await Auth.init();
      Auth.updateAuthUI();
    }

    // Load profile data
    await this.load();

    // Load UI settings (branding & footer text)
    this.loadUISettings();

    // Setup event listeners
    this.setupEventListeners();

    // Open media from URL if present
    const urlParams = new URLSearchParams(window.location.search);
    const mediaId = urlParams.get('media');
    if (mediaId) {
      setTimeout(() => this.openMedia(mediaId), 100);
    }
  }

  /**
   * Load UI settings (branding, theme, footer text)
   */
  async loadUISettings() {
    try {
      const cached = localStorage.getItem('ui_settings');
      if (cached) {
        this.applyUISettings(JSON.parse(cached));
      }
      const res = await fetch('/api/public/ui-settings');
      if (res.ok) {
        const data = await res.json();
        if (data.settings) {
          if (window.MediaWatermark) window.MediaWatermark._fetchedFromServer = true;
          this.applyUISettings(data.settings);
          try { localStorage.setItem('ui_settings', JSON.stringify(data.settings)); } catch (e) {}
        }
      }
    } catch (err) {
      console.warn('Could not load UI settings on profile page:', err);
    }
  }

  applyUISettings(s) {
    if (s.footer_text) {
      const footerEl = document.getElementById('footer-text') || document.querySelector('.footer p');
      if (footerEl) footerEl.textContent = s.footer_text;
    }
    if (s.app_name) {
      const brandText = document.querySelector('.nav-brand');
      if (brandText) {
        const svg = brandText.querySelector('svg');
        brandText.innerHTML = (svg ? svg.outerHTML : '') + ' ' + this.escapeHtml(s.app_name);
      }
    }
    if (window.MediaWatermark) {
      window.MediaWatermark.setSiteName(s.app_name || 'MediaShare');
    }
    if (s.accent_color) {
      document.documentElement.style.setProperty('--primary', s.accent_color);
      document.documentElement.style.setProperty('--ig-accent-pink', s.accent_color);
    }
  }

  /**
   * Load subject profile data
   */
  async load() {
    this.state.loading = true;
    this.state.error = null;
    this.showLoading();

    try {
      const response = await fetch(`/api/public/subjects/${this.slug}`, {
        credentials: 'include'
      });
      
      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('Subject not found');
        }
        throw new Error('Failed to load profile');
      }

      const data = await response.json();
      this.subject = data.subject;
      this.media = (data.media || []).sort((a, b) => {
        const tA = a.created_at ? new Date(String(a.created_at).replace(' ', 'T')).getTime() : 0;
        const tB = b.created_at ? new Date(String(b.created_at).replace(' ', 'T')).getTime() : 0;
        if (!isNaN(tA) && !isNaN(tB) && tB !== tA) {
          return tB - tA;
        }
        return (b.id || 0) - (a.id || 0);
      });

      // Update page title
      document.title = `${this.subject.name} — MediaShare`;

      // Update page meta
      this.updateMeta();

      // Render profile
      this.render();

    } catch (error) {
      console.error('Error loading subject:', error);
      this.state.error = error.message;
      this.showError(error.message);
    }
  }

  /**
   * Update meta tags for SEO
   */
  updateMeta() {
    let ogTitle = document.querySelector('meta[property="og:title"]');
    if (!ogTitle) {
      ogTitle = document.createElement('meta');
      ogTitle.setAttribute('property', 'og:title');
      document.head.appendChild(ogTitle);
    }
    ogTitle.setAttribute('content', this.subject.name);

    let ogDesc = document.querySelector('meta[property="og:description"]');
    if (!ogDesc) {
      ogDesc = document.createElement('meta');
      ogDesc.setAttribute('property', 'og:description');
      document.head.appendChild(ogDesc);
    }
    ogDesc.setAttribute('content', this.subject.bio || `${this.subject.name}'s profile on MediaShare`);

    if (this.subject.avatar_url) {
      let ogImage = document.querySelector('meta[property="og:image"]');
      if (!ogImage) {
        ogImage = document.createElement('meta');
        ogImage.setAttribute('property', 'og:image');
        document.head.appendChild(ogImage);
      }
      ogImage.setAttribute('content', this.subject.avatar_url);
    }
  }

  /**
   * Render the profile UI
   */
  render() {
    this.renderHeader();
    this.renderHighlights();
    this.renderTabContent();
    this.hideLoading();
  }

  /**
   * Render profile header with Top 50 Rank Badge
   */
  renderHeader() {
    const nameEl = document.getElementById('subject-name');
    const nameTextEl = nameEl.querySelector('.name-text');
    const bioEl = document.getElementById('subject-bio');
    const avatarEl = document.getElementById('subject-avatar');
    const placeholderEl = document.getElementById('avatar-placeholder');
    const avatarRingEl = document.getElementById('avatar-ring');
    const avatarShimmerEl = document.getElementById('avatar-shimmer');
    const mediaCountEl = document.getElementById('media-count');
    const followersCountEl = document.getElementById('followers-count');
    const followBtn = document.getElementById('follow-btn');
    const verifiedBadge = document.getElementById('verified-badge');
    const rankBadgeEl = document.getElementById('profile-rank-badge');

    // Set name
    nameTextEl.textContent = this.subject.name || 'Unknown';

    // Show verified badge
    if (this.subject.is_featured) {
      verifiedBadge.classList.remove('hidden');
    }

    // Set bio and demographic tags
    if (this.subject.bio || this.subject.country) {
      let bioHtml = this.escapeHtml(this.subject.bio || '');
      if (this.subject.country || this.subject.age) {
        const demoParts = [];
        if (this.subject.country) demoParts.push(`📍 ${this.escapeHtml(this.subject.country)}`);
        if (this.subject.age) demoParts.push(`🎂 ${this.subject.age} yrs`);
        bioHtml = `<span style="display:inline-block; margin-bottom:4px; color:var(--ig-accent-blue); font-weight:500;">${demoParts.join(' · ')}</span><br>${bioHtml}`;
      }
      bioEl.innerHTML = bioHtml;
      bioEl.classList.remove('hidden');
    } else {
      bioEl.classList.add('hidden');
    }

    // Set avatar with shimmer loading transition until image resolves
    const finishAvatarLoad = (showPlaceholder = false) => {
      avatarRingEl?.classList.remove('is-loading');
      avatarRingEl?.classList.add('avatar-loaded');
      avatarShimmerEl?.classList.add('is-hidden');
      if (showPlaceholder) {
        avatarEl.classList.add('hidden');
        avatarEl.classList.remove('loaded');
        placeholderEl.classList.remove('hidden');
      } else {
        placeholderEl.classList.add('hidden');
        avatarEl.classList.remove('hidden');
        avatarEl.classList.add('loaded');
      }
    };

    if (this.subject.avatar_url) {
      if (this.subject.media_count > 0) {
        avatarRingEl.classList.remove('no-stories');
      } else {
        avatarRingEl.classList.add('no-stories');
      }

      avatarEl.classList.remove('hidden', 'loaded');
      placeholderEl.classList.add('hidden');
      avatarEl.alt = this.subject.name || '';
      avatarEl.onload = () => finishAvatarLoad(false);
      avatarEl.onerror = () => finishAvatarLoad(true);
      avatarEl.src = this.subject.avatar_url;

      if (avatarEl.complete && avatarEl.naturalWidth > 0) {
        finishAvatarLoad(false);
      }
    } else {
      avatarRingEl.classList.add('no-stories');
      finishAvatarLoad(true);
    }

    // Set Profile Rank Badge (Sticky at Avatar Circle Edge at Top Right)
    if (rankBadgeEl) {
      const rank = this.subject.profile_rank;
      if (rank && rank <= 50) {
        let tierClass = 'rank-top50';
        let icon = '🔥';
        let rankLabel = `#${rank}`;

        if (rank === 1) {
          tierClass = 'rank-1';
          icon = '👑';
          rankLabel = '#1';
        } else if (rank === 2) {
          tierClass = 'rank-2';
          icon = '🥈';
          rankLabel = '#2';
        } else if (rank === 3) {
          tierClass = 'rank-3';
          icon = '🥉';
          rankLabel = '#3';
        } else if (rank <= 10) {
          tierClass = 'rank-top10';
          icon = '⭐';
          rankLabel = `#${rank}`;
        }

        rankBadgeEl.className = `profile-rank-badge ${tierClass}`;
        rankBadgeEl.innerHTML = `<span class="rank-icon">${icon}</span> <span class="rank-num">${rankLabel}</span>`;
        rankBadgeEl.title = `Rank ${rankLabel} Top Creator (${this.subject.total_engagement || 0} Total Engagements)`;
        rankBadgeEl.classList.remove('hidden');
      } else {
        rankBadgeEl.classList.add('hidden');
      }
    }

    // Set counts (Instagram style: posts and followers only)
    mediaCountEl.textContent = this.formatCount(this.subject.media_count || 0);
    followersCountEl.textContent = this.formatCount(this.subject.follower_count || 0);

    // Show Download button only when at least one valid download link is configured
    const downloadBtn = document.getElementById('profile-download-btn');
    if (downloadBtn) {
      const validDownloads = this.getValidDownloadLinks();
      downloadBtn.classList.toggle('hidden', validDownloads.length === 0);
    }

    // Setup follow button
    if (followBtn) {
      const isFollowing = this.subject.is_following || false;
      followBtn.textContent = isFollowing ? 'Following' : 'Follow';
      followBtn.classList.toggle('following', isFollowing);
      
      const newFollowBtn = followBtn.cloneNode(true);
      followBtn.parentNode.replaceChild(newFollowBtn, followBtn);
      
      newFollowBtn.addEventListener('click', async () => {
        await this.toggleFollow();
      });
    }
  }

  /**
   * Render dynamic story highlights (Most Liked, Most Commented, Most Shared)
   */
  renderHighlights() {
    const highlightsRow = document.getElementById('highlights-row');
    if (!highlightsRow) return;

    let highlights = this.subject.highlights;

    // Fallback if not returned by server
    if (!highlights || !highlights.length) {
      const sortedByLikes = [...this.media].sort((a, b) => (b.like_count || 0) - (a.like_count || 0));
      const sortedByComments = [...this.media].sort((a, b) => (b.comment_count || 0) - (a.comment_count || 0));
      const sortedByShares = [...this.media].sort((a, b) => (b.share_count || 0) - (a.share_count || 0));

      highlights = [];
      if (sortedByLikes.length > 0) {
        highlights.push({
          name: 'Most Liked',
          badge: '🔥',
          count: sortedByLikes[0].like_count || 0,
          media_id: sortedByLikes[0].id,
          thumb_url: sortedByLikes[0].thumb_url || sortedByLikes[0].thumbnail_url || sortedByLikes[0].url
        });
      }
      if (sortedByComments.length > 0) {
        let item = sortedByComments.find(m => m.id !== highlights[0]?.media_id && (m.comment_count || 0) > 0) || sortedByComments[0];
        highlights.push({
          name: 'Most Commented',
          badge: '💬',
          count: item.comment_count || 0,
          media_id: item.id,
          thumb_url: item.thumb_url || item.thumbnail_url || item.url
        });
      }
      if (sortedByShares.length > 0) {
        let item = sortedByShares.find(m => m.id !== highlights[0]?.media_id && m.id !== highlights[1]?.media_id && (m.share_count || 0) > 0) || sortedByShares[0];
        highlights.push({
          name: 'Most Shared',
          badge: '↗️',
          count: item.share_count || 0,
          media_id: item.id,
          thumb_url: item.thumb_url || item.thumbnail_url || item.url
        });
      }
      if (this.media.length > 0) {
        const sortedByNew = [...this.media].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        highlights.push({
          name: 'New',
          badge: '✨',
          count: 'Latest',
          media_id: sortedByNew[0].id,
          thumb_url: sortedByNew[0].thumb_url || sortedByNew[0].thumbnail_url || sortedByNew[0].url
        });
      }
    }

    if (!highlights.length) {
      document.querySelector('.ig-highlights-section')?.classList.add('hidden');
      return;
    }

    document.querySelector('.ig-highlights-section')?.classList.remove('hidden');

    const highlightsHTML = highlights.map(h => `
      <div class="ig-highlight" data-media-id="${h.media_id}" title="Click to view ${this.escapeHtml(h.name)}">
        <div class="ig-highlight-ring">
          <div class="ig-highlight-cover">
            <img src="${h.thumb_url || '/uploads/avatars/default.svg'}" alt="${this.escapeHtml(h.name)}" onerror="this.src='/uploads/avatars/default.svg'" draggable="false">
          </div>
          <span class="ig-highlight-badge">${h.badge}</span>
        </div>
        <span class="ig-highlight-name">${this.escapeHtml(h.name)}</span>
        <span class="ig-highlight-stat">${h.badge} ${typeof h.count === 'number' ? this.formatCount(h.count) : h.count}</span>
      </div>
    `).join('');

    highlightsRow.innerHTML = highlightsHTML;

    // Clicking highlight opens that media in Lightbox
    highlightsRow.querySelectorAll('.ig-highlight').forEach(h => {
      h.addEventListener('click', () => {
        const mediaId = h.dataset.mediaId;
        if (mediaId) {
          this.openMedia(mediaId);
        }
      });
    });
  }

  /**
   * Render Tab Content (Posts feed, Photos grid, Videos grid)
   */
  renderTabContent() {
    const feedEl = document.getElementById('posts-feed');
    const gridEl = document.getElementById('media-grid');
    const emptyEl = document.getElementById('empty-state');
    const emptyTitle = document.getElementById('empty-title');
    const emptyDesc = document.getElementById('empty-desc');

    if (this.activeTab === 'posts') {
      gridEl.classList.add('hidden');
      feedEl.classList.remove('hidden');
      this.renderPostsFeed();
    } else if (this.activeTab === 'photos') {
      feedEl.classList.add('hidden');
      gridEl.classList.remove('hidden');
      const photos = this.media.filter(m => m.type !== 'video' && !/\.(mp4|webm|mov)$/i.test(m.url || m.original_url || ''));
      if (photos.length === 0) {
        gridEl.innerHTML = '';
        emptyTitle.textContent = 'No photos yet';
        emptyDesc.textContent = `${this.subject.name} has not uploaded any photos yet`;
        emptyEl.classList.remove('hidden');
      } else {
        emptyEl.classList.add('hidden');
        this.renderTileGrid(photos);
      }
    } else if (this.activeTab === 'videos') {
      feedEl.classList.add('hidden');
      gridEl.classList.remove('hidden');
      const videos = this.media.filter(m => m.type === 'video' || /\.(mp4|webm|mov)$/i.test(m.url || m.original_url || ''));
      if (videos.length === 0) {
        gridEl.innerHTML = '';
        emptyTitle.textContent = 'No videos yet';
        emptyDesc.textContent = `${this.subject.name} has not uploaded any videos yet`;
        emptyEl.classList.remove('hidden');
      } else {
        emptyEl.classList.add('hidden');
        this.renderTileGrid(videos);
      }
    }
  }

  /**
   * Disconnect active progressive render observer when switching tabs
   */
  disconnectChunkObserver() {
    if (this._chunkObserver) {
      this._chunkObserver.disconnect();
      this._chunkObserver = null;
    }
    document.getElementById('progressive-scroll-sentinel')?.remove();
  }

  /**
   * Bind event handlers to a specific list/NodeList of .ig-feed-card elements
   */
  bindFeedCards(cards) {
    cards.forEach(card => {
      if (card.dataset.bound === '1') return;
      card.dataset.bound = '1';
      window.Auth?.hydrateAvatarShimmers?.(card);

      const mediaId = card.dataset.id;
      const mediaWrap = card.querySelector('.feed-media-wrap');
      const likeBtn = card.querySelector('.feed-like-btn');
      const commentBtn = card.querySelector('.feed-comment-btn');
      const shareBtn = card.querySelector('.feed-share-btn');
      const viewCommentsBtn = card.querySelector('.feed-view-comments-btn');
      const commentInput = card.querySelector('.feed-comment-input');
      const commentForm = card.querySelector('.feed-comment-form');
      const quickEmojis = card.querySelectorAll('.quick-emoji-btn');
      const heartBurst = card.querySelector('.heart-burst');

      // Video Play / Pause interaction
      const video = card.querySelector('.feed-video');
      const playOverlay = card.querySelector('.feed-video-play-overlay');

      if (video && playOverlay) {
        const togglePlay = (e) => {
          if (e) {
            e.stopPropagation();
          }
          // If video was deferred lazy, load its src immediately upon clicking play
          if (!video.src && video.dataset.src) {
            this.loadLazyElement(video, mediaWrap);
          }
          if (video.paused) {
            video.play().catch(err => console.log('Video play prevented:', err));
          } else {
            video.pause();
          }
        };

        playOverlay.addEventListener('click', togglePlay);
        video.addEventListener('click', togglePlay);

        video.addEventListener('play', () => {
          playOverlay.classList.add('hidden');
        });

        video.addEventListener('pause', () => {
          playOverlay.classList.remove('hidden');
        });

        video.addEventListener('ended', () => {
          playOverlay.classList.remove('hidden');
        });
      }

      // Double-click on media to like with burst
      mediaWrap?.addEventListener('dblclick', (e) => {
        if (e.target.tagName !== 'BUTTON') {
          this.toggleFeedLike(mediaId, likeBtn, heartBurst);
        }
      });

      // Like button click
      likeBtn?.addEventListener('click', () => {
        this.toggleFeedLike(mediaId, likeBtn, heartBurst);
      });

      // Comment button click -> focus input
      commentBtn?.addEventListener('click', () => {
        commentInput?.focus();
        commentInput?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });

      // Share button click
      shareBtn?.addEventListener('click', () => {
        this.triggerShareModal(mediaId);
      });

      // View all comments click -> opens lightbox
      viewCommentsBtn?.addEventListener('click', () => {
        this.openMedia(mediaId);
      });

      // Quick Emoji reactions
      quickEmojis.forEach(btn => {
        btn.addEventListener('click', () => {
          const emoji = btn.dataset.emoji;
          if (emoji) {
            this.submitFeedComment(mediaId, emoji, card);
          }
        });
      });

      // Inline comment submission
      commentForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = commentInput.value.trim();
        if (text) {
          this.submitFeedComment(mediaId, text, card);
          commentInput.value = '';
        }
      });
    });
  }

  /**
   * Append subsequent batches incrementally as user scrolls near bottom
   */
  setupProgressiveScroll(container, totalItems, batchSize, renderBatchFn) {
    this.disconnectChunkObserver();
    if (totalItems <= batchSize || !('IntersectionObserver' in window)) return;

    let renderedCount = batchSize;
    const sentinel = document.createElement('div');
    sentinel.id = 'progressive-scroll-sentinel';
    sentinel.style.cssText = 'height: 2px; width: 100%; grid-column: 1 / -1;';
    container.insertAdjacentElement('afterend', sentinel);

    this._chunkObserver = new IntersectionObserver((entries) => {
      if (!entries.some(e => e.isIntersecting)) return;
      const nextEnd = Math.min(renderedCount + batchSize, totalItems);
      renderBatchFn(renderedCount, nextEnd);
      renderedCount = nextEnd;
      if (renderedCount >= totalItems) {
        this.disconnectChunkObserver();
      }
    }, { rootMargin: '600px 0px', threshold: 0.01 });

    this._chunkObserver.observe(sentinel);
  }

  /**
   * Render Scrollable Feed (Posts tab - Instagram Style, progressively chunked)
   */
  renderPostsFeed() {
    this.disconnectChunkObserver();
    const feedEl = document.getElementById('posts-feed');
    const emptyEl = document.getElementById('empty-state');

    if (this.media.length === 0) {
      feedEl.innerHTML = '';
      emptyEl.classList.remove('hidden');
      return;
    }

    emptyEl.classList.add('hidden');

    const batchSize = ('IntersectionObserver' in window) ? 20 : this.media.length;
    const firstBatch = this.media.slice(0, batchSize);
    feedEl.innerHTML = firstBatch.map((item, index) => this.renderFeedCard(item, index)).join('');
    this.bindFeedCards(feedEl.querySelectorAll('.ig-feed-card'));

    // Initialize auto-pause on scroll, mutual exclusion, and lazy loading
    this.setupVideoScrollObserver();
    this.setupSingleVideoPlayback();
    this.setupFeedLazyLoading();

    this.setupProgressiveScroll(feedEl, this.media.length, batchSize, (start, end) => {
      const slice = this.media.slice(start, end);
      const html = slice.map((item, idx) => this.renderFeedCard(item, start + idx)).join('');
      const prevCount = feedEl.children.length;
      feedEl.insertAdjacentHTML('beforeend', html);
      const added = Array.from(feedEl.children).slice(prevCount);
      this.bindFeedCards(added);
      added.forEach(card => {
        const wrap = card.querySelector('.feed-media-wrap');
        if (wrap && wrap.querySelector('.lazy-media') && this._feedLazyObserver) {
          this._feedLazyObserver.observe(wrap);
        }
        const vid = card.querySelector('.feed-video');
        if (vid && this._videoObserver) {
          this._videoObserver.observe(vid);
        }
      });
    });
  }

  /**
   * Render single Instagram feed card
   */
  renderFeedCard(item, index = 0) {
    const isVideo = item.type === 'video' || /\.(mp4|webm|mov)$/i.test(item.url || item.original_url || '');
    const mediaUrl = item.original_url || item.url || item.thumb_url || '';
    const isValidPoster = (u) => u && typeof u === 'string' && !/\.(mp4|webm|mov)$/i.test(u) && !/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(u);
    const posterUrl = isValidPoster(item.thumb_url) ? item.thumb_url : (isValidPoster(item.thumbnail_url) ? item.thumbnail_url : '');
    const posterAttr = posterUrl ? `poster="${posterUrl}"` : '';
    const titleText = item.title || item.caption || '';
    const avatarSrc = this.subject.avatar_url || '/uploads/avatars/default.svg';

    // Instagram Lazy Loading algorithm:
    // First 2 posts visible in viewport load immediately; all subsequent posts defer media network requests until scrolled near.
    const isImmediate = index < 2;

    let mediaHTML = '';
    if (isVideo) {
      const stSource = item.streamtape_url || mediaUrl;
      const isStreamtape = item.streamtape_id || (stSource && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(stSource));
      const stId = item.streamtape_id || (stSource && stSource.match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/)?.[1]);
      const stEmbedUrl = stId ? `https://streamta.pe/e/${stId}` : (isStreamtape ? String(stSource).replace('streamtape.com', 'streamta.pe') : '');
      const backupUrl = item.backup_url || '';

      if (isStreamtape && stEmbedUrl) {
        // Streamtape is the primary default video player on the public profile feed
        mediaHTML = `
          <div class="streamtape-feed-wrap" id="streamtape-feed-${item.id}" style="position: relative; width: 100%; height: 100%; min-height: 380px; max-height: 700px; background: #000; border-radius: 8px; overflow: hidden; display: flex; align-items: center; justify-content: center;">
            ${!isImmediate ? '<div class="media-placeholder-shimmer"><i class="fas fa-film"></i></div>' : ''}
            <iframe 
              id="feed-iframe-${item.id}"
              ${isImmediate ? `src="${stEmbedUrl}"` : `data-src="${stEmbedUrl}" class="lazy-media"`} 
              width="100%" 
              height="100%" 
              allow="autoplay; encrypted-media; fullscreen" 
              frameborder="0" 
              scrolling="no"
              loading="${isImmediate ? 'eager' : 'lazy'}"
              style="width: 100%; height: 100%; min-height: 380px; border: none; display: block;"
            ></iframe>
            ${this.renderMirrorDropdown(item.id, stId, backupUrl, posterUrl, stEmbedUrl, 'mirror1')}
          </div>
        `;
      } else if (backupUrl) {
        // Backup / Direct video fallback
        mediaHTML = `
          ${!isImmediate ? '<div class="media-placeholder-shimmer"><i class="fas fa-film"></i></div>' : ''}
          <video 
            ${isImmediate ? `src="${backupUrl}"` : `data-src="${backupUrl}"`} 
            ${posterAttr} 
            data-backup="${backupUrl}" 
            data-streamtape="${stEmbedUrl}" 
            class="feed-video ${isImmediate ? 'loaded' : 'lazy-media'}" 
            playsinline 
            preload="${isImmediate ? 'metadata' : 'none'}" 
            loop 
            controls 
            controlsList="nodownload nofullscreen noremoteplayback" 
            disablePictureInPicture 
            oncontextmenu="return false;" 
            draggable="false"
            style="width: 100%; height: 100%; max-height: 700px; object-fit: contain; display: block;"
          ></video>
          <div class="feed-video-play-overlay" title="Play Video">
            <div class="video-play-circle"><i class="fas fa-play"></i></div>
          </div>
          ${stEmbedUrl ? `
            <div class="video-provider-badge-wrap" style="position: absolute; top: 10px; right: 10px; z-index: 10;">
              <button type="button" class="btn btn-sm btn-streamtape-toggle" onclick="Subject.toggleStreamtape('${item.id}', '${stEmbedUrl}', '${backupUrl}', '${posterUrl}')" style="background: rgba(15,23,42,0.85); color: #fff; font-size: 11px; padding: 4px 8px; border: 1px solid rgba(255,255,255,0.25); border-radius: 6px; cursor: pointer; backdrop-filter: blur(4px); display: flex; align-items: center; gap: 4px;">
                <span>⚡ Streamtape</span>
              </button>
            </div>
          ` : ''}
        `;
      } else if (isImmediate) {
        mediaHTML = `
          <video src="${mediaUrl}" ${posterAttr} class="feed-video loaded" playsinline preload="metadata" loop controls controlsList="nodownload nofullscreen noremoteplayback" disablePictureInPicture oncontextmenu="return false;" draggable="false" style="width: 100%; height: 100%; max-height: 700px; object-fit: contain; display: block;"></video>
          <div class="feed-video-play-overlay" title="Play Video">
            <div class="video-play-circle"><i class="fas fa-play"></i></div>
          </div>
        `;
      } else {
        mediaHTML = `
          ${!posterUrl ? '<div class="media-placeholder-shimmer"><i class="fas fa-film"></i></div>' : ''}
          <video data-src="${mediaUrl}" ${posterAttr} class="feed-video ${posterUrl ? 'loaded' : 'lazy-media'}" playsinline preload="none" loop controls controlsList="nodownload nofullscreen noremoteplayback" disablePictureInPicture oncontextmenu="return false;" draggable="false" style="width: 100%; height: 100%; max-height: 700px; object-fit: contain; display: block;"></video>
          <div class="feed-video-play-overlay" title="Play Video">
            <div class="video-play-circle"><i class="fas fa-play"></i></div>
          </div>
        `;
      }
    } else {
      if (isImmediate) {
        mediaHTML = `
          <img src="${mediaUrl}" alt="${this.escapeHtml(titleText) || 'Post'}" class="feed-image loaded" draggable="false" oncontextmenu="return false;" />
        `;
      } else {
        mediaHTML = `
          <div class="media-placeholder-shimmer"><i class="fas fa-image"></i></div>
          <img data-src="${mediaUrl}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E" alt="${this.escapeHtml(titleText) || 'Post'}" class="feed-image lazy-media" draggable="false" oncontextmenu="return false;" />
        `;
      }
    }

    return `
      <article class="ig-feed-card protected-media" data-id="${item.id}">
        <!-- Card Header -->
        <header class="feed-card-header">
          <div class="feed-author-info">
            <div class="feed-avatar-wrap">
              ${window.Auth?.avatarShimmerMarkup?.({ tight: false, small: true }) || ''}
              <img src="${avatarSrc}" alt="${this.escapeHtml(this.subject.name)}" class="feed-author-avatar avatar-img-reveal" draggable="false" />
            </div>
            <div class="feed-author-meta">
              <div class="feed-author-name-row">
                <a href="/profile/${this.subject.slug}" class="feed-author-name">${this.escapeHtml(this.subject.name)}</a>
                ${this.subject.is_featured ? '<i class="fas fa-check-circle verified-badge" title="Verified"></i>' : ''}
                <span class="feed-dot">·</span>
                <span class="feed-time">${this.formatTimeAgo(item.created_at)}</span>
              </div>
              ${this.subject.country ? `<span class="feed-location">📍 ${this.escapeHtml(this.subject.country)}</span>` : ''}
            </div>
          </div>
          <button class="feed-more-btn" aria-label="More options" onclick="Subject.openMedia(${item.id})"><i class="fas fa-ellipsis-h"></i></button>
        </header>

        <!-- Media Container -->
        <div class="feed-media-wrap protected-media ${isVideo ? 'has-feed-video' : ''} ${isImmediate ? 'media-loaded' : ''}">
          ${mediaHTML}
          ${window.MediaWatermark ? MediaWatermark.renderHtml(isVideo ? 'media-watermark--video' : '') : ''}
          <div class="media-shield"></div>
          <div class="heart-burst"></div>
        </div>

        <!-- Action Bar -->
        <div class="feed-actions-bar">
          <div class="feed-actions-left">
            <button class="feed-action-btn feed-like-btn ${item.is_liked ? 'liked' : ''}" data-id="${item.id}" aria-label="Like">
              <span class="fire-icon ${item.is_liked ? 'active' : ''}">🔥</span>
              <span class="action-count">${item.like_count || 0}</span>
            </button>
            <button class="feed-action-btn feed-comment-btn" data-id="${item.id}" aria-label="Comment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
              </svg>
              <span class="action-count">${item.comment_count || 0}</span>
            </button>
            <button class="feed-action-btn feed-share-btn" data-id="${item.id}" aria-label="Share">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="22" y1="2" x2="11" y2="13"></line>
                <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
              </svg>
              <span class="action-count">${item.share_count || 0}</span>
            </button>
          </div>
          <div class="feed-views-stat">
            <span>👁️ ${item.view_count || 1} views</span>
          </div>
        </div>

        <!-- Details & Captions -->
        <div class="feed-details">
          <div class="feed-likes-summary">
            🔥 <strong>${item.like_count || 0}</strong> likes
          </div>
          ${titleText ? `
            <div class="feed-caption-row">
              <span class="caption-username">${this.escapeHtml(this.subject.name)}</span>
              <span class="caption-text">${this.escapeHtml(titleText)}</span>
            </div>
          ` : ''}

          <!-- Comments Preview (At most 3 recent comments) -->
          <button class="feed-view-comments-btn ${(item.comment_count || 0) > 3 ? '' : 'hidden'}" data-id="${item.id}">
            View all ${item.comment_count || 0} comments
          </button>
          <div class="feed-comments-preview" id="feed-comments-preview-${item.id}">
            ${(item.recent_comments || []).slice(0, 3).map(c => `
              <div class="feed-comment-row">
                <img src="${c.avatar_url || '/uploads/avatars/default.svg'}" alt="${this.escapeHtml(c.username || 'Viewer')}" class="comment-avatar" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'" />
                <span class="comment-author">${this.escapeHtml(c.username || 'Viewer')}</span>
                <span class="comment-text">${this.escapeHtml(c.text || c.content || '')}</span>
              </div>
            `).join('')}
          </div>
        </div>

        <!-- Quick Reactions & Inline Comment -->
        <div class="feed-card-footer">
          <div class="feed-quick-emojis" data-id="${item.id}" title="1-tap quick reactions">
            <button type="button" class="quick-emoji-btn" data-emoji="🔥">🔥</button>
            <button type="button" class="quick-emoji-btn" data-emoji="❤️">❤️</button>
            <button type="button" class="quick-emoji-btn" data-emoji="😍">😍</button>
            <button type="button" class="quick-emoji-btn" data-emoji="👏">👏</button>
            <button type="button" class="quick-emoji-btn" data-emoji="🚀">🚀</button>
          </div>
          <form class="feed-comment-form" data-id="${item.id}">
            <input type="text" class="feed-comment-input" placeholder="Add a comment..." required />
            <button type="submit" class="feed-comment-submit" aria-label="Submit comment">➡️</button>
          </form>
        </div>
      </article>
    `;
  }

  /**
   * Render 3-column tile grid (for Photos and Videos tabs, progressively chunked)
   */
  renderTileGrid(items) {
    this.disconnectChunkObserver();
    const gridEl = document.getElementById('media-grid');
    const batchSize = ('IntersectionObserver' in window) ? 30 : items.length;
    const firstBatch = items.slice(0, batchSize);
    gridEl.innerHTML = firstBatch.map((item, index) => this.renderTile(item, index)).join('');
    this.setupLazyLoading();
    this.setupHoverInteractions();

    this.setupProgressiveScroll(gridEl, items.length, batchSize, (start, end) => {
      const slice = items.slice(start, end);
      const html = slice.map((item, idx) => this.renderTile(item, start + idx)).join('');
      const prevCount = gridEl.children.length;
      gridEl.insertAdjacentHTML('beforeend', html);
      const added = Array.from(gridEl.children).slice(prevCount);
      this.setupHoverInteractions(added);
      added.forEach(tile => {
        const lazyImg = tile.querySelector('.ig-tile-image.lazy-tile');
        if (lazyImg && this._tileObserver) {
          this._tileObserver.observe(lazyImg);
        }
      });
    });
  }

  /**
   * Render a single media tile (Photos & Videos tabs)
   */
  renderTile(item, index) {
    const isVideo = item.type === 'video' || /\.(mp4|webm|mov)$/i.test(item.url || item.original_url || '');
    const isValidImage = (u) => u && typeof u === 'string' && !/\.(mp4|webm|mov)$/i.test(u) && !/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(u);
    
    let thumbUrl = isValidImage(item.thumb_url) ? item.thumb_url : (isValidImage(item.thumbnail_url) ? item.thumbnail_url : '');
    let isVideoFile = false;

    if (!thumbUrl) {
      if (item.backup_url && /\.(mp4|webm|mov)$/i.test(item.backup_url)) {
        thumbUrl = item.backup_url;
        isVideoFile = true;
      } else if (item.original_url && /\.(mp4|webm|mov)$/i.test(item.original_url)) {
        thumbUrl = item.original_url;
        isVideoFile = true;
      } else {
        thumbUrl = item.original_url || item.url || '';
      }
    }
    const placeholderColor = this.getPlaceholderColor(index);
    const titleText = item.title || item.caption || '';

    const isImmediate = index < 6;

    let mediaContent = '';
    if (isVideo && isVideoFile) {
      mediaContent = `<video src="${thumbUrl}#t=0.001" preload="metadata" muted playsinline class="ig-tile-image loaded" style="object-fit:cover; width:100%; height:100%; pointer-events:none;"></video>`;
    } else {
      mediaContent = isImmediate ? `
        <img 
          src="${thumbUrl}" 
          alt="${this.escapeHtml(titleText) || 'Media content'}" 
          class="ig-tile-image loaded"
          draggable="false"
          onload="this.classList.add('loaded')"
          onerror="console.error('Tile load error:', this.src); this.parentElement.classList.add('img-error')"
        >
      ` : `
        <img 
          data-src="${thumbUrl}" 
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E"
          alt="${this.escapeHtml(titleText) || 'Media content'}" 
          class="ig-tile-image lazy-tile"
          draggable="false"
          onerror="console.error('Tile load error:', this.src); this.parentElement.classList.add('img-error')"
        >
      `;
    }

    return `
      <article class="ig-media-tile protected-media" data-id="${item.id}" data-type="${item.type}" tabindex="0" role="button" aria-label="View ${this.escapeHtml(titleText) || 'media'}" style="animation-delay: ${Math.min(index, 12) * 0.03}s">
        <div class="ig-tile-media" style="background-color: ${placeholderColor}">
          ${mediaContent}
          ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--sm') : ''}
          <div class="media-shield"></div>
          ${isVideo ? `
            <div class="ig-video-indicator">
              <i class="fas fa-play"></i>
            </div>
          ` : ''}
          <div class="ig-tile-overlay">
            <div class="ig-tile-overlay-content">
              ${titleText ? `<div class="ig-tile-title">${this.escapeHtml(titleText)}</div>` : ''}
              <div class="ig-tile-stats">
                <span class="ig-tile-stat" title="Likes"><span class="stat-icon">🔥</span> <span class="stat-val">${this.formatCount(item.like_count || 0)}</span></span>
                <span class="ig-tile-stat" title="Views"><span class="stat-icon">👁️</span> <span class="stat-val">${this.formatCount(item.view_count || 0)}</span></span>
                <span class="ig-tile-stat" title="Comments"><span class="stat-icon">💬</span> <span class="stat-val">${this.formatCount(item.comment_count || 0)}</span></span>
                <span class="ig-tile-stat" title="Shares"><span class="stat-icon">↗️</span> <span class="stat-val">${this.formatCount(item.share_count || 0)}</span></span>
              </div>
            </div>
          </div>
        </div>
      </article>
    `;
  }

  /**
   * Render mirror selector dropdown with Backup placed as the last option
   */
  renderMirrorDropdown(mediaId, stId, backupUrl, posterUrl, streamtapeUrl, activeVal = 'mirror1') {
    return `
      <div class="video-provider-badge-wrap" style="position: absolute; top: 10px; right: 10px; z-index: 20;">
        <select 
          class="video-source-select" 
          aria-label="Select Video Mirror or Backup"
          onchange="Subject.onSourceSelectChange(this, '${mediaId}', '${stId}', '${backupUrl}', '${posterUrl}', '${streamtapeUrl}')" 
          style="background: rgba(15,23,42,0.88); color: #f8fafc; font-size: 11px; font-weight: 500; padding: 5px 24px 5px 10px; border: 1px solid rgba(255,255,255,0.25); border-radius: 6px; cursor: pointer; backdrop-filter: blur(6px); outline: none; appearance: none; -webkit-appearance: none; background-image: url('data:image/svg+xml;charset=US-ASCII,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22292.4%22%20height%3D%22292.4%22%3E%3Cpath%20fill%3D%22%2394a3b8%22%20d%3D%22M287%2069.4a17.6%2017.6%200%200%200-13-5.4H18.4c-5%200-9.3%201.8-12.9%205.4A17.6%2017.6%200%200%200%200%2082.2c0%205%201.8%209.3%205.4%2012.9l128%20127.9c3.6%203.6%207.8%205.4%2012.8%205.4s9.2-1.8%2012.8-5.4L287%2095c3.5-3.5%205.4-7.8%205.4-12.8%200-5-1.9-9.2-5.5-12.8z%22%2F%3E%3C%2Fsvg%3E'); background-repeat: no-repeat; background-position: right 8px center; background-size: 8px auto;"
        >
          <option value="mirror1" ${activeVal === 'mirror1' ? 'selected' : ''} style="background: #0f172a; color: #fff;">🔄 Mirror 1 (Streamtape)</option>
          <option value="mirror2" ${activeVal === 'mirror2' ? 'selected' : ''} style="background: #0f172a; color: #fff;">🔄 Mirror 2 (Strcloud)</option>
          ${backupUrl ? `<option value="backup" ${activeVal === 'backup' ? 'selected' : ''} style="background: #0f172a; color: #fff;">📁 Backup (Catbox)</option>` : ''}
        </select>
      </div>
    `;
  }

  /**
   * Handle mirror or backup selection change in feed card
   */
  onSourceSelectChange(selectEl, mediaId, stId, backupUrl, posterUrl, streamtapeUrl) {
    const val = selectEl.value;
    const card = document.querySelector(`.ig-feed-card[data-id="${mediaId}"]`);
    if (!card) return;
    const mediaWrap = card.querySelector('.feed-media-wrap');
    if (!mediaWrap) return;

    if (val === 'backup') {
      this.switchToBackup(mediaId, backupUrl, posterUrl, streamtapeUrl, stId);
    } else {
      const targetDomain = val === 'mirror2' ? 'strcloud.link' : 'streamta.pe';
      const cleanEmbed = stId ? `https://${targetDomain}/e/${stId}` : streamtapeUrl;
      const iframe = mediaWrap.querySelector(`iframe#feed-iframe-${mediaId}`);
      if (iframe) {
        iframe.src = cleanEmbed;
        // Update select value in case of mirror switch
        selectEl.value = val;
      } else {
        this.toggleStreamtape(mediaId, cleanEmbed, backupUrl, posterUrl, stId, val);
      }
    }
  }

  /**
   * Switch feed card to Streamtape iframe player
   */
  toggleStreamtape(mediaId, streamtapeUrl, backupUrl, posterUrl, stId = '', selectedMirror = 'mirror1') {
    const card = document.querySelector(`.ig-feed-card[data-id="${mediaId}"]`);
    if (!card) return;
    const mediaWrap = card.querySelector('.feed-media-wrap');
    if (!mediaWrap) return;

    // Pause any playing native video
    const existingVid = mediaWrap.querySelector('video');
    if (existingVid && !existingVid.paused) {
      existingVid.pause();
    }

    const match = String(streamtapeUrl).match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i);
    const resolvedStId = stId || (match ? match[1] : '');
    const isMirror2 = selectedMirror === 'mirror2' || String(streamtapeUrl).includes('strcloud.link');
    const cleanEmbed = resolvedStId ? `https://${isMirror2 ? 'strcloud.link' : 'streamta.pe'}/e/${resolvedStId}` : streamtapeUrl;

    mediaWrap.innerHTML = `
      <div class="streamtape-feed-wrap" style="position: relative; width: 100%; height: 100%; min-height: 380px; max-height: 700px; background: #000; border-radius: 8px; overflow: hidden; display: flex; align-items: center; justify-content: center;">
        <iframe 
          id="feed-iframe-${mediaId}"
          src="${cleanEmbed}" 
          width="100%" 
          height="100%" 
          allow="autoplay; encrypted-media; fullscreen" 
          frameborder="0" 
          scrolling="no"
          style="width: 100%; height: 100%; min-height: 380px; border: none; display: block;"
        ></iframe>
        ${this.renderMirrorDropdown(mediaId, resolvedStId, backupUrl, posterUrl, cleanEmbed, isMirror2 ? 'mirror2' : 'mirror1')}
      </div>
      ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--video') : ''}
      <div class="media-shield"></div>
      <div class="heart-burst"></div>
    `;
  }

  /**
   * Switch Streamtape feed mirror between streamta.pe and strcloud.link
   */
  switchFeedMirror(mediaId, stId) {
    const iframe = document.getElementById(`feed-iframe-${mediaId}`);
    if (!iframe) return;
    const currentSrc = iframe.src || '';
    if (currentSrc.includes('strcloud.link')) {
      iframe.src = `https://streamta.pe/e/${stId}`;
    } else {
      iframe.src = `https://strcloud.link/e/${stId}`;
    }
  }

  /**
   * Switch feed card to Direct / Backup HTML5 video player (contained cleanly)
   */
  switchToBackup(mediaId, backupUrl, posterUrl, streamtapeUrl, stId = '') {
    const card = document.querySelector(`.ig-feed-card[data-id="${mediaId}"]`);
    if (!card) return;
    const mediaWrap = card.querySelector('.feed-media-wrap');
    if (!mediaWrap) return;

    const posterAttr = posterUrl ? `poster="${posterUrl}"` : '';

    mediaWrap.innerHTML = `
      <div style="position: relative; width: 100%; height: 100%; max-height: 700px; display: flex; align-items: center; justify-content: center; background: #000; overflow: hidden; border-radius: 8px;">
        <video 
          src="${backupUrl}" 
          ${posterAttr} 
          controls 
          autoplay 
          playsinline 
          class="feed-video loaded" 
          style="max-width: 100%; max-height: 700px; width: auto; height: auto; object-fit: contain; border-radius: 8px; display: block; margin: 0 auto;"
        ></video>
        ${this.renderMirrorDropdown(mediaId, stId, backupUrl, posterUrl, streamtapeUrl, 'backup')}
      </div>
      ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--video') : ''}
      <div class="media-shield"></div>
      <div class="heart-burst"></div>
    `;
  }

  /**
   * Launch Streamtape embed player inside feed card on user play click
   */
  playStreamtapeInFeed(mediaId, embedUrl) {
    const wrap = document.getElementById(`streamtape-feed-${mediaId}`);
    if (!wrap) return;
    const match = String(embedUrl).match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i);
    const cleanEmbed = match ? `https://streamta.pe/e/${match[1]}` : embedUrl;
    wrap.innerHTML = `
      <iframe 
        src="${cleanEmbed}" 
        width="100%" 
        height="100%" 
        allow="autoplay; encrypted-media; fullscreen" 
        frameborder="0" 
        scrolling="no"
        style="width: 100%; height: 100%; min-height: 360px; max-height: 700px; border: none; display: block;"
      ></iframe>
    `;
    const mediaWrap = wrap.closest('.feed-media-wrap') || wrap;
    if (window.MediaWatermark) {
      window.MediaWatermark.ensure(mediaWrap, 'media-watermark--video');
    }
  }

  /**
   * Toggle like on feed post
   */
  async toggleFeedLike(mediaId, btnEl, heartBurstEl) {
    const item = this.media.find(m => m.id == mediaId);
    if (!item) return;

    const isLiked = btnEl ? btnEl.classList.contains('liked') : item.is_liked;
    const newLiked = !isLiked;

    // Optimistic UI updates
    item.is_liked = newLiked;
    item.like_count = newLiked ? (item.like_count || 0) + 1 : Math.max(0, (item.like_count || 0) - 1);

    if (btnEl) {
      btnEl.classList.toggle('liked', newLiked);
      const fireIcon = btnEl.querySelector('.fire-icon');
      if (fireIcon) fireIcon.classList.toggle('active', newLiked);
      const countEl = btnEl.querySelector('.action-count');
      if (countEl) countEl.textContent = item.like_count;
    }

    const card = document.querySelector(`.ig-feed-card[data-id="${mediaId}"]`);
    if (card) {
      const likesSummary = card.querySelector('.feed-likes-summary strong');
      if (likesSummary) likesSummary.textContent = item.like_count;
    }

    if (newLiked && heartBurstEl) {
      this.animateHeartBurst(heartBurstEl);
    }

    // Call API
    try {
      const res = await fetch(`/api/public/media/${mediaId}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ liked: newLiked })
      });
      if (res.ok) {
        const data = await res.json();
        item.like_count = data.like_count;
        item.is_liked = data.liked;
        if (btnEl) {
          const countEl = btnEl.querySelector('.action-count');
          if (countEl) countEl.textContent = data.like_count;
        }
        if (card) {
          const likesSummary = card.querySelector('.feed-likes-summary strong');
          if (likesSummary) likesSummary.textContent = data.like_count;
        }
      }
    } catch (err) {
      console.error('Like error:', err);
    }
  }

  /**
   * Submit inline comment from feed card (No confirmation popup)
   */
  async submitFeedComment(mediaId, text, cardEl) {
    if (!text || !mediaId) return;
    const targetCard = cardEl || document.querySelector(`.ig-feed-card[data-id="${mediaId}"]`);

    try {
      const res = await fetch(`/api/public/media/${mediaId}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ text, content: text })
      });

      if (!res.ok) throw new Error('Failed to post comment');

      const data = await res.json();
      const item = this.media.find(m => m.id == mediaId);
      const nextCount = data.comment_count !== undefined
        ? Number(data.comment_count)
        : ((item?.comment_count || 0) + 1);
      const createdComment = data.comment || { username: 'Viewer', text };

      if (item) {
        item.comment_count = nextCount;
        if (!item.recent_comments) item.recent_comments = [];
        item.recent_comments.unshift(createdComment);
      }

      // Update card UI immediately
      if (targetCard) {
        const countEl = targetCard.querySelector('.feed-comment-btn .action-count');
        if (countEl) countEl.textContent = nextCount;

        const detailsEl = targetCard.querySelector('.feed-details');
        let viewCommentsBtn = targetCard.querySelector('.feed-view-comments-btn');
        if (!viewCommentsBtn && detailsEl) {
          viewCommentsBtn = document.createElement('button');
          viewCommentsBtn.className = 'feed-view-comments-btn hidden';
          viewCommentsBtn.dataset.id = mediaId;
          viewCommentsBtn.addEventListener('click', () => this.openMedia(mediaId));
          detailsEl.appendChild(viewCommentsBtn);
        }
        if (viewCommentsBtn) {
          viewCommentsBtn.textContent = `View all ${nextCount} comments`;
          if (nextCount > 3) {
            viewCommentsBtn.classList.remove('hidden');
          } else {
            viewCommentsBtn.classList.add('hidden');
          }
        }

        let previewContainer = targetCard.querySelector('.feed-comments-preview');
        if (!previewContainer && detailsEl) {
          previewContainer = document.createElement('div');
          previewContainer.className = 'feed-comments-preview';
          previewContainer.id = `feed-comments-preview-${mediaId}`;
          detailsEl.appendChild(previewContainer);
        }
        if (previewContainer) {
          const newRow = document.createElement('div');
          newRow.className = 'feed-comment-row';
          const authorAvatar = createdComment.avatar_url || '/uploads/avatars/default.svg';
          const authorName = createdComment.username || 'Viewer';
          newRow.innerHTML = `
            <img src="${authorAvatar}" alt="${this.escapeHtml(authorName)}" class="comment-avatar" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'" />
            <span class="comment-author">${this.escapeHtml(authorName)}</span>
            <span class="comment-text">${this.escapeHtml(createdComment.text || createdComment.content || text)}</span>
          `;
          previewContainer.prepend(newRow);

          // Keep only 3 recent comments in preview
          const rows = previewContainer.querySelectorAll('.feed-comment-row');
          if (rows.length > 3) {
            rows[rows.length - 1].remove();
          }
        }
      }
      // NO toast confirmation notification as requested!
    } catch (err) {
      console.error('Feed comment error:', err);
      if (window.Toast) {
        Toast.error('Failed to post comment. Please try again.');
      }
    }
  }

  /**
   * Open media in Lightbox
   */
  openMedia(mediaId) {
    let list = this.media;
    if (this.activeTab === 'videos') {
      list = this.media.filter(m => m.type === 'video' || /\.(mp4|webm|mov)$/i.test(m.url || m.original_url || ''));
    } else if (this.activeTab === 'photos') {
      list = this.media.filter(m => m.type !== 'video' && !/\.(mp4|webm|mov)$/i.test(m.url || m.original_url || ''));
    }

    const index = list.findIndex(m => m.id == mediaId);
    if (index === -1) return;

    fetch(`/api/public/media/${mediaId}/view`, { method: 'POST' }).catch(() => {});
    if (list[index]) {
      list[index].view_count = (list[index].view_count || 0) + 1;
    }

    if (window.lightbox) {
      window.lightbox.open(list, index);
    }
  }

  /**
   * Trigger social share modal (media or whole profile)
   */
  triggerShareModal(mediaId = null) {
    let shareUrl = `${window.location.origin}/profile/${this.subject.slug}`;
    let shareTitle = `Check out ${this.subject.name}'s profile on MediaShare!`;

    if (mediaId) {
      const item = this.media.find(m => m.id == mediaId);
      if (item) {
        shareUrl = `${window.location.origin}/profile/${this.subject.slug}?media=${mediaId}`;
        shareTitle = item.title || item.caption || `Check out this post by ${this.subject.name} on MediaShare`;

        // Increment share count
        fetch(`/api/public/media/${mediaId}/share`, { method: 'POST', credentials: 'include' }).catch(() => {});
        item.share_count = (item.share_count || 0) + 1;

        // Update count in card
        const card = document.querySelector(`.ig-feed-card[data-id="${mediaId}"]`);
        if (card) {
          const shareCountEl = card.querySelector('.feed-share-btn .action-count');
          if (shareCountEl) shareCountEl.textContent = item.share_count;
        }
      }
    } else if (this.subject?.id) {
      fetch(`/api/public/subjects/${this.subject.id}/share`, { method: 'POST', credentials: 'include' }).catch(() => {});
    }

    const modalOverlay = document.getElementById('share-modal-overlay');
    if (modalOverlay) {
      const modalHeading = modalOverlay.querySelector('.share-modal-header h3');
      if (modalHeading) modalHeading.textContent = mediaId ? 'Share Post' : 'Share Profile';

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

      const copyBtn = document.getElementById('share-copy-btn');
      if (copyBtn && !copyBtn.dataset.bound) {
        copyBtn.dataset.bound = 'true';
        copyBtn.addEventListener('click', () => {
          if (navigator.clipboard) {
            navigator.clipboard.writeText(shareUrl).then(() => {
              if (window.Toast) Toast.success('Link copied to clipboard!');
            });
          }
        });
      }

      const closeBtn = document.getElementById('share-close-btn');
      if (closeBtn && !closeBtn.dataset.bound) {
        closeBtn.dataset.bound = 'true';
        closeBtn.addEventListener('click', () => modalOverlay.classList.add('hidden'));
        modalOverlay.addEventListener('click', (e) => {
          if (e.target === modalOverlay) modalOverlay.classList.add('hidden');
        });
      }
    }
  }

  /**
   * Animate floating fire burst on double click
   */
  animateHeartBurst(container) {
    if (!container) return;
    container.innerHTML = '';
    const fires = ['🔥', '💥', '✨', '🔥', '⚡', '💫', '🔥'];

    for (let i = 0; i < 8; i++) {
      const fire = document.createElement('span');
      fire.className = 'heart-particle';
      fire.textContent = fires[i % fires.length];
      fire.style.setProperty('--i', i);
      container.appendChild(fire);
    }

    setTimeout(() => {
      container.innerHTML = '';
    }, 1000);
  }

  /**
   * Toggle follow/unfollow
   */
  async toggleFollow() {
    if (!window.Auth || !Auth.currentUser) {
      window.location.href = '/login.html';
      return;
    }

    try {
      const endpoint = `/api/user/subjects/${this.subject.id}/follow`;
      const method = this.subject.is_following ? 'DELETE' : 'POST';
      
      const response = await fetch(endpoint, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': Auth.csrfToken || ''
        },
        credentials: 'include'
      });

      if (response.ok) {
        this.subject.is_following = !this.subject.is_following;
        this.subject.follower_count = (this.subject.follower_count || 0) + (this.subject.is_following ? 1 : -1);
        this.renderHeader();
      }
    } catch (error) {
      console.error('Follow error:', error);
    }
  }

  /**
   * Setup hover interactions for tiles (Photos and Videos grid)
   */
  setupHoverInteractions(tileList = null) {
    const tiles = tileList || document.querySelectorAll('.ig-media-tile');
    tiles.forEach(tile => {
      if (tile.dataset.bound === '1') return;
      tile.dataset.bound = '1';
      tile.addEventListener('click', () => {
        this.openMedia(tile.dataset.id);
      });
      tile.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.openMedia(tile.dataset.id);
        }
      });
    });
  }

  /**
   * Instagram-Style Media Lazy Loading for feed cards
   */
  setupFeedLazyLoading() {
    if (this._feedLazyObserver) {
      this._feedLazyObserver.disconnect();
    }

    if (!('IntersectionObserver' in window)) {
      document.querySelectorAll('.feed-media-wrap .lazy-media').forEach(el => this.loadLazyElement(el));
      return;
    }

    this._feedLazyObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const wrap = entry.target;
          const lazyEl = wrap.querySelector('.lazy-media');
          if (lazyEl) {
            this.loadLazyElement(lazyEl, wrap);
          }
          observer.unobserve(wrap);
        }
      });
    }, {
      root: null, // viewport
      rootMargin: '350px 0px 350px 0px', // Instagram anticipatory scroll lookahead
      threshold: 0.01
    });

    document.querySelectorAll('.feed-media-wrap').forEach(wrap => {
      if (wrap.querySelector('.lazy-media')) {
        this._feedLazyObserver.observe(wrap);
      }
    });
  }

  /**
   * Load deferred media element (image or video) and smoothly reveal
   */
  loadLazyElement(el, wrap) {
    if (!wrap) wrap = el.closest('.feed-media-wrap');
    const src = el.dataset.src;
    if (!src) return;

    if (el.tagName === 'IMG') {
      el.src = src;
      el.removeAttribute('data-src');
      const onDone = () => {
        el.classList.add('loaded');
        wrap?.classList.add('media-loaded');
      };
      if (el.complete && el.naturalWidth > 0) {
        onDone();
      } else {
        el.onload = onDone;
        el.onerror = onDone;
      }
    } else if (el.tagName === 'VIDEO') {
      el.src = src;
      el.preload = 'metadata';
      el.removeAttribute('data-src');
      const onVideoDone = () => {
        el.classList.add('loaded');
        wrap?.classList.add('media-loaded');
      };
      el.addEventListener('loadeddata', onVideoDone, { once: true });
      el.addEventListener('error', onVideoDone, { once: true });

      // Track newly loaded video in scroll auto-pause observer
      if (this._videoObserver) {
        this._videoObserver.observe(el);
      }
    } else if (el.tagName === 'IFRAME') {
      el.src = src;
      el.removeAttribute('data-src');
      const onIframeDone = () => {
        el.classList.add('loaded');
        wrap?.classList.add('media-loaded');
      };
      el.onload = onIframeDone;
      el.onerror = onIframeDone;
    }
  }

  /**
   * Setup lazy loading for 3-column media grid tiles
   */
  setupLazyLoading() {
    if (!('IntersectionObserver' in window)) {
      document.querySelectorAll('.ig-tile-image.lazy-tile').forEach(img => {
        if (img.dataset.src) {
          img.src = img.dataset.src;
          img.classList.add('loaded');
        }
      });
      return;
    }

    if (this._tileObserver) {
      this._tileObserver.disconnect();
    }

    const tileObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const img = entry.target;
          if (img.dataset.src) {
            img.src = img.dataset.src;
            img.onload = () => img.classList.add('loaded');
            img.removeAttribute('data-src');
          }
          observer.unobserve(img);
        }
      });
    }, { rootMargin: '250px 0px', threshold: 0.01 });

    this._tileObserver = tileObserver;

    document.querySelectorAll('.ig-tile-image.lazy-tile').forEach(img => {
      tileObserver.observe(img);
    });
  }

  /**
   * Setup event listeners (Tab switching: Posts, Photos, Videos)
   */
  setupEventListeners() {
    const tabBtns = document.querySelectorAll('.ig-tab');
    tabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        tabBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.activeTab = btn.dataset.tab;

        // Pause any playing videos when switching tabs
        document.querySelectorAll('video').forEach(v => {
          if (!v.paused) v.pause();
        });

        // Smooth transition
        const container = document.querySelector('.ig-grid-section .ig-container');
        if (container) {
          container.style.opacity = '0';
          setTimeout(() => {
            this.renderTabContent();
            container.style.transition = 'opacity 0.25s ease';
            container.style.opacity = '1';
          }, 120);
        } else {
          this.renderTabContent();
        }
      });
    });

    const profileShareBtn = document.getElementById('profile-share-btn');
    if (profileShareBtn) {
      profileShareBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.triggerShareModal(null);
      });
    }

    const profileDownloadBtn = document.getElementById('profile-download-btn');
    if (profileDownloadBtn) {
      profileDownloadBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openDownloadModal();
      });
    }

    const downloadCloseBtn = document.getElementById('download-close-btn');
    const downloadOverlay = document.getElementById('download-modal-overlay');
    if (downloadCloseBtn) {
      downloadCloseBtn.addEventListener('click', () => this.closeDownloadModal());
    }
    if (downloadOverlay) {
      downloadOverlay.addEventListener('click', (e) => {
        if (e.target === downloadOverlay) {
          this.closeDownloadModal();
        }
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && downloadOverlay && !downloadOverlay.classList.contains('hidden')) {
        this.closeDownloadModal();
      }
    });
  }

  getValidDownloadLinks() {
    const raw = this.subject?.download_links;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => {
      if (!item || typeof item.url !== 'string') return false;
      const u = item.url.trim();
      return (u.startsWith('/') && !u.startsWith('//')) || /^https?:\/\//i.test(u);
    });
  }

  getDownloadHostLabel(rawUrl) {
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      return parsed.hostname.replace(/^www\./i, '');
    } catch (_) {
      return rawUrl;
    }
  }

  openDownloadModal() {
    const overlay = document.getElementById('download-modal-overlay');
    const titleEl = document.getElementById('download-modal-title');
    const subtitleEl = document.getElementById('download-modal-subtitle');
    const listEl = document.getElementById('download-links-container');
    if (!overlay || !listEl) return;

    const links = this.getValidDownloadLinks();
    if (links.length === 0) return;

    const typeMeta = {
      videos: { icon: 'fa-film', fallbackLabel: 'Profile Videos' },
      images_zip: { icon: 'fa-file-archive', fallbackLabel: 'Images Archive (ZIP)' },
      archive: { icon: 'fa-box-open', fallbackLabel: 'Full Archive' },
      other: { icon: 'fa-download', fallbackLabel: 'Download Link' }
    };

    if (titleEl) {
      titleEl.textContent = `Download — ${this.subject?.name || 'Profile'}`;
    }
    if (subtitleEl) {
      subtitleEl.textContent = `${links.length} available ${links.length === 1 ? 'link' : 'links'}`;
    }

    listEl.innerHTML = links.map((link, idx) => {
      const type = typeMeta[link.type] ? link.type : 'other';
      const meta = typeMeta[type];
      const label = this.escapeHtml(link.label || meta.fallbackLabel);
      const noteHtml = link.note ? `<span class="download-link-note">${this.escapeHtml(link.note)}</span>` : '';
      const host = this.escapeHtml(this.getDownloadHostLabel(link.url));
      const safeHref = this.escapeHtml(link.url);

      return `
        <div class="download-link-card" data-download-index="${idx}">
          <div class="download-link-main">
            <div class="download-link-icon type-${type}">
              <i class="fas ${meta.icon}" aria-hidden="true"></i>
            </div>
            <div class="download-link-meta">
              <div class="download-link-title-row">
                <span class="download-link-label" title="${label}">${label}</span>
                ${noteHtml}
              </div>
              <div class="download-link-domain" title="${safeHref}">${host}</div>
            </div>
          </div>
          <div class="download-link-actions">
            <button type="button" class="download-copy-btn" data-copy-url="${safeHref}" title="Copy link" aria-label="Copy link for ${label}">
              <i class="fas fa-copy" aria-hidden="true"></i>
            </button>
            <a class="download-go-btn" href="${safeHref}" target="_blank" rel="noopener noreferrer">
              <i class="fas fa-external-link-alt" aria-hidden="true"></i>
              <span>Open</span>
            </a>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.download-copy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.getAttribute('data-copy-url');
        if (url && navigator.clipboard) {
          navigator.clipboard.writeText(url).then(() => {
            if (window.Toast) Toast.success('Download link copied!');
          }).catch(() => {});
        }
      });
    });

    overlay.classList.remove('hidden');
  }

  closeDownloadModal() {
    document.getElementById('download-modal-overlay')?.classList.add('hidden');
  }

  /**
   * Automatically pause feed video when it scrolls off-screen
   */
  setupVideoScrollObserver() {
    if (this._videoObserver) {
      this._videoObserver.disconnect();
    }

    this._videoObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        const video = entry.target;
        // As soon as the video leaves the main screen (less than 20% visible or not intersecting)
        if (!entry.isIntersecting || entry.intersectionRatio < 0.2) {
          if (!video.paused) {
            video.pause();
          }
        }
      });
    }, {
      root: null, // viewport
      threshold: [0, 0.1, 0.25, 0.5, 0.8]
    });

    document.querySelectorAll('.feed-video').forEach(video => {
      this._videoObserver.observe(video);
    });

    // Supplementary scroll listener for immediate viewport checking
    if (!window._videoScrollHandlerAttached) {
      window._videoScrollHandlerAttached = true;
      let scrollDebounce;
      window.addEventListener('scroll', () => {
        if (scrollDebounce) return;
        scrollDebounce = setTimeout(() => {
          scrollDebounce = null;
          document.querySelectorAll('.feed-video').forEach(video => {
            if (!video.paused) {
              const rect = video.getBoundingClientRect();
              const vh = window.innerHeight || document.documentElement.clientHeight;
              // If video is scrolled off-screen
              if (rect.bottom < 50 || rect.top > vh - 50) {
                video.pause();
              }
            }
          });
        }, 80);
      }, { passive: true });
    }
  }

  /**
   * Mutual exclusive playback: Stop the first video as soon as a second video starts playing
   */
  setupSingleVideoPlayback() {
    if (window._singleVideoListenerAttached) return;
    window._singleVideoListenerAttached = true;

    document.addEventListener('play', (e) => {
      if (e.target && e.target.tagName === 'VIDEO') {
        const currentVideo = e.target;
        document.querySelectorAll('video').forEach(v => {
          if (v !== currentVideo && !v.paused) {
            v.pause();
          }
        });
      }
    }, true);
  }

  /**
   * Helper formatting functions
   */
  formatCount(num) {
    if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    return num.toString();
  }

  formatTimeAgo(dateStr) {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const now = new Date();
    const diff = Math.max(0, (now - date) / 1000);

    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  getPlaceholderColor(index) {
    const colors = ['#2b1016', '#0f2430', '#20102e', '#0d281e', '#321f0b', '#131b30'];
    return colors[index % colors.length];
  }

  showLoading() {
    const ringEl = document.getElementById('avatar-ring');
    const shimmerEl = document.getElementById('avatar-shimmer');
    const avatarEl = document.getElementById('subject-avatar');
    const placeholderEl = document.getElementById('avatar-placeholder');
    ringEl?.classList.add('is-loading');
    ringEl?.classList.remove('avatar-loaded');
    shimmerEl?.classList.remove('is-hidden');
    avatarEl?.classList.add('hidden');
    avatarEl?.classList.remove('loaded');
    placeholderEl?.classList.add('hidden');

    document.getElementById('posts-feed')?.classList.remove('hidden');
    document.getElementById('media-grid')?.classList.add('hidden');
    document.getElementById('empty-state')?.classList.add('hidden');
    document.getElementById('error-state')?.classList.add('hidden');
  }

  hideLoading() {
    // Loaded
  }

  showError(message) {
    const ringEl = document.getElementById('avatar-ring');
    const shimmerEl = document.getElementById('avatar-shimmer');
    ringEl?.classList.remove('is-loading');
    ringEl?.classList.add('no-stories', 'avatar-loaded');
    shimmerEl?.classList.add('is-hidden');
    document.getElementById('subject-avatar')?.classList.add('hidden');
    document.getElementById('avatar-placeholder')?.classList.remove('hidden');

    document.getElementById('posts-feed')?.classList.add('hidden');
    document.getElementById('media-grid')?.classList.add('hidden');
    document.getElementById('empty-state')?.classList.add('hidden');
    const errorEl = document.getElementById('error-state');
    const errorMsgEl = document.getElementById('error-message');
    if (errorEl) errorEl.classList.remove('hidden');
    if (errorMsgEl) errorMsgEl.textContent = message || "Couldn't load this profile";
  }
}

// Global instance
const Subject = new SubjectProfile();
window.Subject = Subject;

document.addEventListener('DOMContentLoaded', () => {
  Subject.init();
});
