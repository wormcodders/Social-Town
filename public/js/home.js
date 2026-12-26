/**
 * Home Page JavaScript - Universal Dashboard
 * Features:
 * 1. Top 20 Horizontal Moving Fire Banner (Past 24h like counts with 🔥 emoji, seamless infinite marquee)
 * 2. Community Profiles Grid with unified Profile Cards (demographics country & age, no bio, identical to User Dashboard)
 * 3. Subtabs: Trending Profiles (🔥) vs All Profiles (🌐)
 * 4. Trending Subbar: Popularity sorting (Trending Hot, Most Followed, Most Liked, Newest)
 * 5. All Profiles Subbar: Country dropdown, Age group pills (18-27, 28-35, 36-45, 46+), Sort dropdown (Popularity + A-Z/Z-A)
 * 6. Search input with debouncing (synced with navbar search)
 * 7. Entire card click navigates to /s/${slug}; Follow button toggles follow with stopPropagation
 * 8. Long name / username ellipsis truncation with tooltip title
 */

class HomePage {
  constructor() {
    this.currentSubtab = 'trending'; // 'trending' or 'all'
    this.trendingSort = 'trending';
    this.allSort = 'trending';
    this.selectedCountry = '';
    this.selectedAgeGroup = '';
    this.searchQuery = '';
    this.page = 1;
    this.uiSettings = null;
    this.subjects = [];
    this.trendingSubjects = [];
    this.searchDebounceTimer = null;
  }

  /**
   * Initialize the home page
   */
  async init() {
    // Load & apply UI Settings (branding, grid layout, colors)
    await this.loadAndApplyUISettings();

    // Initialize auth state
    if (window.Auth) {
      await Auth.init();
      Auth.updateAuthUI();
    }

    // Load trending fire banner (universal dashboard only)
    if (!this.uiSettings || this.uiSettings.show_trending_banner !== 0) {
      this.loadTrendingBanner();
    } else {
      const banner = document.getElementById('trending-fire-section');
      if (banner) banner.style.display = 'none';
    }

    // Load country list for filter dropdown
    this.loadCountries();

    // Setup event listeners for tabs, filters, sorting & search
    this.setupEventListeners();

    // Initialize shared face / image search controller
    this.initFaceSearch();

    // Load initial profiles grid
    await this.loadProfiles();
  }

  /**
   * Load and apply UI Settings from API or Cache
   */
  async loadAndApplyUISettings() {
    try {
      let cached = null;
      try {
        const raw = localStorage.getItem('ui_settings');
        if (raw) cached = JSON.parse(raw);
      } catch (e) {}

      if (cached) {
        this.applyUISettings(cached);
      }

      const res = await fetch('/api/public/ui-settings');
      if (res.ok) {
        const data = await res.json();
        if (data.settings) {
          if (window.MediaWatermark) window.MediaWatermark._fetchedFromServer = true;
          this.applyUISettings(data.settings);
          try {
            localStorage.setItem('ui_settings', JSON.stringify(data.settings));
          } catch (e) {}
        }
      }
    } catch (err) {
      console.warn('Could not load UI settings:', err);
    }
  }

  applyUISettings(s) {
    this.uiSettings = s;

    // App Name
    if (s.app_name) {
      document.title = `${s.app_name} — Profiles & Media`;
      const logoText = document.querySelector('.logo span');
      if (logoText) logoText.textContent = s.app_name;
    }

    if (window.MediaWatermark) {
      window.MediaWatermark.setSiteName(s.app_name || 'MediaShare');
    }

    // App Icon
    const logoLink = document.querySelector('.logo');
    if (logoLink) {
      if (s.app_icon_url && s.app_icon_url.trim()) {
        const existingSvg = logoLink.querySelector('svg');
        let img = logoLink.querySelector('.brand-custom-logo-img');
        if (!img) {
          img = document.createElement('img');
          img.className = 'brand-custom-logo-img';
          img.style.width = '28px';
          img.style.height = '28px';
          img.style.objectFit = 'contain';
          img.style.borderRadius = '6px';
          logoLink.insertBefore(img, logoLink.firstChild);
        }
        img.src = s.app_icon_url;
        img.alt = s.app_name || 'Logo';
        if (existingSvg) existingSvg.style.display = 'none';
      } else {
        const img = logoLink.querySelector('.brand-custom-logo-img');
        if (img) img.remove();
        const existingSvg = logoLink.querySelector('svg');
        if (existingSvg) existingSvg.style.display = 'block';
      }
    }

    // Grid Columns
    if (s.grid_columns) {
      document.documentElement.style.setProperty('--profile-grid-cols', s.grid_columns);
    }

    // Accent Color
    if (s.accent_color) {
      document.documentElement.style.setProperty('--accent-pink', s.accent_color);
      document.documentElement.style.setProperty('--primary', s.accent_color);
    }

    // Trending Banner
    const banner = document.getElementById('trending-fire-section');
    if (banner && s.show_trending_banner === 0) {
      banner.style.display = 'none';
      document.body.classList.add('no-trending-banner');
    } else if (banner && s.show_trending_banner !== 0) {
      banner.style.display = 'block';
      document.body.classList.remove('no-trending-banner');
    }

    // Thin Top Notification Bar (Dashboard Only)
    if (window.TopNotificationBar) {
      window.TopNotificationBar.apply(s);
    }

    // Footer Text
    if (s.footer_text) {
      const footerTextEl = document.getElementById('footer-text') || document.querySelector('.footer p');
      if (footerTextEl) footerTextEl.textContent = s.footer_text;
    }

    // Top-right Redirect Buttons (right before Home button)
    this.renderRedirectLinks(s.redirect_links);
  }

  /**
   * Render configurable URL redirect icon buttons before the Home button
   */
  renderRedirectLinks(links) {
    let container = document.getElementById('nav-redirect-links');
    if (!container) {
      const navActions = document.querySelector('.nav-actions');
      const homeBtn = navActions?.querySelector('a.nav-btn[title="Home"]');
      if (navActions && homeBtn) {
        container = document.createElement('div');
        container.id = 'nav-redirect-links';
        container.className = 'nav-redirect-links';
        navActions.insertBefore(container, homeBtn);
      }
    }
    if (!container) return;

    const list = Array.isArray(links) ? links : [];
    const safeLinks = list.filter(item => {
      if (!item || typeof item.url !== 'string') return false;
      const u = item.url.trim();
      if (!u || /^(?:javascript|vbscript|file|data):/i.test(u)) return false;
      return /^https?:\/\//i.test(u) || (u.startsWith('/') && !u.startsWith('//'));
    });

    container.innerHTML = safeLinks.map(item => {
      const url = this.escapeHtml(item.url.trim());
      const label = this.escapeHtml(item.label || 'Visit site');
      const newTabAttrs = item.new_tab !== false ? ' target="_blank" rel="noopener noreferrer"' : '';

      let iconHtml = '';
      const rawIconUrl = typeof item.icon_url === 'string' ? item.icon_url.trim() : '';
      if (rawIconUrl && !/^(?:javascript|vbscript|file):/i.test(rawIconUrl)) {
        iconHtml = `<img src="${this.escapeHtml(rawIconUrl)}" alt="${label}" class="nav-redirect-icon-img">`;
      } else {
        const iconCls = /^[a-z0-9\s-]{2,60}$/i.test(item.icon || '') ? item.icon.trim() : 'fas fa-external-link-alt';
        iconHtml = `<i class="${this.escapeHtml(iconCls)}" aria-hidden="true"></i>`;
      }

      return `<a href="${url}" class="nav-btn nav-redirect-btn" title="${label}" aria-label="${label}"${newTabAttrs}>${iconHtml}</a>`;
    }).join('');
  }

  /**
   * Fetch distinct countries list
   */
  async loadCountries() {
    const select = document.getElementById('countrySelect');
    if (!select) return;

    try {
      const res = await fetch('/api/public/countries');
      if (!res.ok) return;

      const data = await res.json();
      const countries = data.countries || [];

      select.innerHTML = '<option value="">All Countries</option>' +
        countries.map(c => `<option value="${this.escapeHtml(c)}">${this.escapeHtml(c)}</option>`).join('');
    } catch (err) {
      console.error('Error loading countries:', err);
    }
  }

  /**
   * Fetch and render top 20 trending banner in infinite loop
   */
  async loadTrendingBanner() {
    const track = document.getElementById('trending-track');
    if (!track) return;

    try {
      const res = await fetch('/api/public/subjects/trending-banner');
      if (!res.ok) throw new Error('Failed to load trending banner');

      const data = await res.json();
      this.trendingSubjects = data.subjects || [];

      if (this.trendingSubjects.length === 0) {
        document.getElementById('trending-fire-section')?.classList.add('hidden');
        return;
      }

      // Render items (duplicate array for infinite CSS marquee scroll)
      const renderItem = (s) => {
        const likes24h = Number(s.likes_24h || 0);
        const comments24h = Number(s.comments_24h || 0);
        const shares24h = Number(s.shares_24h || 0);
        const engagement24h = Number(
          s.trending_count_24h ?? s.engagement_24h ?? s.like_count ?? (likes24h + comments24h + shares24h)
        ) || 0;
        const badgeTitle = `${engagement24h} interactions in 24h (${likes24h} likes, ${comments24h} comments, ${shares24h} shares)`;
        return `
        <a href="/s/${s.slug}" class="trending-item" title="${this.escapeHtml(s.name)} (@${s.slug})">
          <div class="trending-avatar-box">
            ${s.avatar_url ? `
              ${window.Auth?.avatarShimmerMarkup?.({ tight: false, small: true }) || ''}
              <img src="${s.avatar_url}" alt="${this.escapeHtml(s.name)}" class="avatar-img-reveal" loading="lazy" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">
            ` : `
              <div class="trending-placeholder-avatar">
                <i class="fas fa-user"></i>
              </div>
            `}
            <div class="trending-fire-badge" title="${badgeTitle}">
              <span>🔥</span>
              <span>${this.formatCount(engagement24h)}</span>
            </div>
          </div>
          <span class="trending-item-name">${this.escapeHtml(s.name)}</span>
        </a>
      `;
      };

      const itemsHtml = this.trendingSubjects.map(renderItem).join('');

      // If 5 or fewer profiles, show each profile exactly once without scrolling
      // If 6 or more profiles, duplicate the list for seamless continuous infinite marquee
      if (this.trendingSubjects.length <= 5) {
        track.classList.add('no-marquee');
        track.innerHTML = itemsHtml;
      } else {
        track.classList.remove('no-marquee');
        track.innerHTML = itemsHtml + itemsHtml;
      }
      window.Auth?.hydrateAvatarShimmers?.(track);

    } catch (err) {
      console.error('Trending banner error:', err);
      document.getElementById('trending-fire-section')?.classList.add('hidden');
    }
  }

  /**
   * Setup controls, subtabs, filter pills, dropdowns, and search listeners
   */
  setupEventListeners() {
    // Subtabs: Trending Profiles vs All Profiles
    const tabTrending = document.getElementById('tabTrendingProfiles');
    const tabAll = document.getElementById('tabAllProfiles');
    const trendingSubbar = document.getElementById('universalTrendingSubbar');
    const allSubbar = document.getElementById('universalAllSubbar');

    tabTrending?.addEventListener('click', () => {
      this.currentSubtab = 'trending';
      this.page = 1;
      tabTrending.classList.add('active');
      tabAll?.classList.remove('active');
      trendingSubbar?.classList.remove('hidden');
      allSubbar?.classList.add('hidden');
      if (this.faceSearch?.isActive) {
        this.faceSearch.rerunWithCurrentState();
      } else {
        this.loadProfiles();
      }
    });

    tabAll?.addEventListener('click', () => {
      this.currentSubtab = 'all';
      this.page = 1;
      tabAll.classList.add('active');
      tabTrending?.classList.remove('active');
      allSubbar?.classList.remove('hidden');
      trendingSubbar?.classList.add('hidden');
      if (this.faceSearch?.isActive) {
        this.faceSearch.rerunWithCurrentState();
      } else {
        this.loadProfiles();
      }
    });

    // Trending Subbar Sort Pills
    const pills = document.querySelectorAll('#universalTrendingSubbar .filter-pill');
    pills.forEach(pill => {
      pill.addEventListener('click', () => {
        pills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        this.trendingSort = pill.dataset.sort || 'trending';
        this.page = 1;
        if (this.faceSearch?.isActive) {
          window.Toast?.show('Face search results are sorted by highest match %', { type: 'info' });
          return;
        }
        if (this.currentSubtab === 'trending') {
          this.loadProfiles();
        }
      });
    });

    // All Profiles Country Select
    const countrySelect = document.getElementById('countrySelect');
    countrySelect?.addEventListener('change', (e) => {
      this.selectedCountry = e.target.value;
      this.page = 1;
      if (this.faceSearch?.isActive && this.currentSubtab === 'all') {
        this.faceSearch.rerunWithCurrentState();
      } else if (this.currentSubtab === 'all') {
        this.loadProfiles();
      }
    });

    // All Profiles Age Group Pills
    const agePills = document.querySelectorAll('#universalAllSubbar .age-pill');
    agePills.forEach(pill => {
      pill.addEventListener('click', () => {
        agePills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        this.selectedAgeGroup = pill.dataset.age || '';
        this.page = 1;
        if (this.faceSearch?.isActive && this.currentSubtab === 'all') {
          this.faceSearch.rerunWithCurrentState();
        } else if (this.currentSubtab === 'all') {
          this.loadProfiles();
        }
      });
    });

    // All Profiles Sort Select (Popularity + A-Z)
    const sortSelect = document.getElementById('sortSelect');
    sortSelect?.addEventListener('change', (e) => {
      this.allSort = e.target.value;
      this.page = 1;
      if (this.faceSearch?.isActive) {
        window.Toast?.show('Face search results are sorted by highest match %', { type: 'info' });
        return;
      }
      if (this.currentSubtab === 'all') {
        this.loadProfiles();
      }
    });

    // Universal search input (synced with top navbar search)
    const universalSearchInput = document.getElementById('universalSearchInput');
    const navSearchInput = document.getElementById('search-input');

    const handleSearch = (val) => {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = setTimeout(() => {
        this.searchQuery = val.trim();
        this.page = 1;
        if (universalSearchInput && universalSearchInput.value !== val) {
          universalSearchInput.value = val;
        }
        if (navSearchInput && navSearchInput.value !== val) {
          navSearchInput.value = val;
        }
        if (this.searchQuery && this.faceSearch?.isActive) {
          this.faceSearch.clear({ triggerCallback: false });
        }
        if (!this.faceSearch?.isActive) {
          this.loadProfiles();
        }
      }, 300);
    };

    if (universalSearchInput) {
      universalSearchInput.addEventListener('input', (e) => handleSearch(e.target.value));
    }

    if (navSearchInput) {
      navSearchInput.addEventListener('input', (e) => handleSearch(e.target.value));
    }
  }

  /**
   * Initialize shared Face / Image Search controller
   */
  initFaceSearch() {
    if (!window.FaceSearchController) return;
    this.faceSearch = new window.FaceSearchController({
      endpoint: '/api/public/subjects/face-search',
      statusContainerId: 'faceSearchStatusBar',
      triggerSelectors: ['#universalFaceSearchBtn', '#navFaceSearchBtn'],
      pasteInputSelectors: ['#universalSearchInput', '#search-input'],
      getFilters: () => ({
        country: this.currentSubtab === 'all' ? this.selectedCountry : '',
        ageGroup: this.currentSubtab === 'all' ? this.selectedAgeGroup : '',
      }),
      onLoading: (loading, { deepSearch } = {}) => {
        if (!loading) return;
        const grid = document.getElementById('universalGrid');
        const emptyEl = document.getElementById('empty-state');
        const errorEl = document.getElementById('error-state');
        const paginationEl = document.getElementById('universalPagination');
        if (emptyEl) emptyEl.classList.add('hidden');
        if (errorEl) errorEl.classList.add('hidden');
        if (paginationEl) paginationEl.style.display = 'none';
        if (grid) {
          grid.innerHTML = `
            <div style="grid-column: 1 / -1; text-align: center; padding: 48px 20px; color: var(--dash-text-muted);">
              <i class="fas fa-spinner fa-spin fa-2x"></i>
              <p style="margin-top: 12px;">${deepSearch ? 'Deep searching avatars & gallery photos...' : 'Analyzing face & matching profiles...'}</p>
            </div>
          `;
        }
      },
      onResults: (data) => {
        // Clear text inputs so search mode stays unambiguous
        this.searchQuery = '';
        const universalSearchInput = document.getElementById('universalSearchInput');
        const navSearchInput = document.getElementById('search-input');
        if (universalSearchInput) universalSearchInput.value = '';
        if (navSearchInput) navSearchInput.value = '';

        const grid = document.getElementById('universalGrid');
        const emptyEl = document.getElementById('empty-state');
        const errorEl = document.getElementById('error-state');
        const paginationEl = document.getElementById('universalPagination');
        if (errorEl) errorEl.classList.add('hidden');
        if (paginationEl) paginationEl.style.display = 'none';

        this.subjects = data.subjects || [];
        if (!grid) return;

        if (this.subjects.length === 0) {
          if (emptyEl) emptyEl.classList.add('hidden');
          const deepCta = data.suggestDeepSearch
            ? `<button type="button" class="face-search-empty-deep-btn" id="homeEmptyDeepSearchBtn">
                 <i class="fas fa-layer-group"></i> Try Deep Search (Scan All Gallery Photos)
               </button>`
            : '';
          grid.innerHTML = `
            <div class="face-search-empty-card" style="grid-column: 1 / -1;">
              <i class="fas fa-user-slash"></i>
              <h3>No matching profiles found</h3>
              <p>${data.suggestDeepSearch
                ? 'No avatar matched 60% or higher. Try Deep Search to scan all saved gallery photos.'
                : 'Try a clearer front-facing photo or adjust your country/age filters.'}</p>
              <div class="face-search-empty-actions">
                ${deepCta}
                <button type="button" class="face-search-empty-clear-btn" id="homeEmptyFaceClearBtn">Clear Face Search</button>
              </div>
            </div>
          `;
          document.getElementById('homeEmptyDeepSearchBtn')?.addEventListener('click', () => {
            this.faceSearch.rerunWithCurrentState({ deepSearch: true });
          });
          document.getElementById('homeEmptyFaceClearBtn')?.addEventListener('click', () => {
            this.faceSearch.clear({ triggerCallback: true });
          });
          return;
        }

        if (emptyEl) emptyEl.classList.add('hidden');
        grid.innerHTML = this.subjects
          .map(s => window.FaceSearchController.wrapTileWithMatchHeader(this.renderUniversalProfileCard(s), s))
          .join('');
        this.bindUniversalCardEvents();
      },
      onError: () => {
        if (!this.faceSearch.isActive) {
          this.loadProfiles();
        }
      },
      onClear: () => {
        this.page = 1;
        this.loadProfiles();
      }
    });
  }

  /**
   * Load profiles grid based on active subtab and filters
   */
  async loadProfiles() {
    const grid = document.getElementById('universalGrid');
    const emptyEl = document.getElementById('empty-state');
    const errorEl = document.getElementById('error-state');
    const paginationEl = document.getElementById('universalPagination');

    if (emptyEl) emptyEl.classList.add('hidden');
    if (errorEl) errorEl.classList.add('hidden');

    if (grid) {
      grid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: var(--dash-text-muted);">
          <i class="fas fa-spinner fa-spin fa-2x"></i>
          <p style="margin-top: 10px;">Loading community profiles...</p>
        </div>
      `;
    }

    // Check pagination setting
    const isPaginationEnabled = this.uiSettings ? (this.uiSettings.enable_pagination !== 0) : true;
    const limit = isPaginationEnabled ? (this.uiSettings?.profiles_per_page || 20) : 24;

    // Build query params
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    if (isPaginationEnabled) {
      params.set('page', String(this.page || 1));
    }

    if (this.currentSubtab === 'trending') {
      params.set('sort', this.trendingSort);
    } else {
      params.set('sort', this.allSort);
      if (this.selectedCountry) params.set('country', this.selectedCountry);
      if (this.selectedAgeGroup) params.set('ageGroup', this.selectedAgeGroup);
    }

    if (this.searchQuery) {
      params.set('search', this.searchQuery);
    }

    try {
      const res = await fetch(`/api/public/subjects?${params.toString()}`, {
        credentials: 'include'
      });
      if (!res.ok) throw new Error('Failed to load profiles');

      const data = await res.json();
      this.subjects = data.subjects || [];

      if (!grid) return;

      if (this.subjects.length === 0) {
        grid.innerHTML = '';
        if (emptyEl) emptyEl.classList.remove('hidden');
        if (paginationEl) paginationEl.style.display = 'none';
        return;
      }

      grid.innerHTML = this.subjects.map(s => this.renderUniversalProfileCard(s)).join('');
      this.bindUniversalCardEvents();

      // Render Pagination
      if (isPaginationEnabled && paginationEl && data.total > 0 && limit > 0) {
        this.renderUniversalPagination(paginationEl, data.page || 1, data.pages || 1, data.total, limit);
      } else if (paginationEl) {
        paginationEl.style.display = 'none';
      }

    } catch (err) {
      console.error('Load profiles error:', err);
      if (grid) grid.innerHTML = '';
      if (errorEl) errorEl.classList.remove('hidden');
      if (paginationEl) paginationEl.style.display = 'none';
    }
  }

  renderUniversalPagination(container, page, pages, total, limit) {
    if (pages <= 1) {
      container.style.display = 'none';
      return;
    }

    const startIdx = (page - 1) * limit + 1;
    const endIdx = Math.min(page * limit, total);

    container.style.display = 'flex';
    container.innerHTML = `
      <div class="pagination-info">
        Showing <strong>${startIdx}–${endIdx}</strong> of <strong>${total}</strong> profiles
      </div>
      <div class="pagination-controls">
        <button type="button" class="pagination-btn" id="btnHomePrev" ${page <= 1 ? 'disabled' : ''}>
          <i class="fas fa-chevron-left"></i> Previous
        </button>
        <span class="pagination-page-indicator">Page ${page} of ${pages}</span>
        <button type="button" class="pagination-btn" id="btnHomeNext" ${page >= pages ? 'disabled' : ''}>
          Next <i class="fas fa-chevron-right"></i>
        </button>
      </div>
    `;

    document.getElementById('btnHomePrev')?.addEventListener('click', () => {
      if (this.page > 1) {
        this.page--;
        this.loadProfiles();
        window.scrollTo({ top: 300, behavior: 'smooth' });
      }
    });

    document.getElementById('btnHomeNext')?.addEventListener('click', () => {
      if (this.page < pages) {
        this.page++;
        this.loadProfiles();
        window.scrollTo({ top: 300, behavior: 'smooth' });
      }
    });
  }

  /**
   * Render universal profile card (identical to User Dashboard):
   * Includes demographics (country & age), NO bio, truncated name and handle
   */
  renderUniversalProfileCard(subject) {
    const avatar = subject.avatar_url || (window.Auth && Auth.getInitialsAvatar ? Auth.getInitialsAvatar(subject.name) : '/uploads/avatars/default.svg');
    const isFollowing = Boolean(subject.is_following);
    const displayName = this.escapeHtml(subject.name);
    const displaySlug = this.escapeHtml(subject.slug);

    // Creator badge
    const creatorBadge = subject.creator_username
      ? `<span class="profile-creator-tag" title="Created by @${this.escapeHtml(subject.creator_username)}"><i class="fas fa-user-edit"></i> @${this.escapeHtml(subject.creator_username)}</span>`
      : `<span class="profile-creator-tag official-tag" title="Official Community Profile"><i class="fas fa-check-circle"></i> Official</span>`;

    // Demographics (country and age) - NO BIO
    const demoItems = [];
    if (subject.country) {
      demoItems.push(`<span class="demo-item" title="${this.escapeHtml(subject.country)}"><i class="fas fa-map-marker-alt"></i> ${this.escapeHtml(subject.country)}</span>`);
    }
    if (subject.age) {
      demoItems.push(`<span class="demo-item"><i class="fas fa-user-clock"></i> ${subject.age} yrs</span>`);
    }
    const demoHtml = demoItems.length > 0
      ? `<div class="profile-card-demographics">${demoItems.join('<span class="demo-separator">&bull;</span>')}</div>`
      : `<div class="profile-card-demographics"><span class="demo-item"><i class="fas fa-globe"></i> Community Creator</span></div>`;

    // 3 preview thumbnails
    const previews = subject.preview_media || subject.media || [];
    let previewHtml = '';
    for (let i = 0; i < 3; i++) {
      const item = previews[i];
      if (item) {
        const thumb = item.thumb_url || item.thumbnail_url || item.original_url || item.url;
        const isVideo = item.type === 'video';
        previewHtml += `
          <div class="preview-thumb protected-media">
            <img src="${thumb}" alt="${this.escapeHtml(item.caption || subject.name)}" loading="lazy" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">
            ${isVideo ? '<span class="preview-thumb-video-badge"><i class="fas fa-play"></i></span>' : ''}
            ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--xs') : ''}
          </div>
        `;
      } else {
        previewHtml += `<div class="preview-empty"><i class="fas fa-image"></i></div>`;
      }
    }

    return `
      <article class="universal-profile-card" data-id="${subject.id}" data-slug="${subject.slug}" title="Click to view ${displayName}'s profile">
        <div class="profile-card-top">
          <div class="profile-card-avatar-wrap avatar-loading-box">
            ${window.Auth?.avatarShimmerMarkup?.({ tight: true, small: true }) || ''}
            <img src="${avatar}" alt="${displayName}" class="profile-card-avatar avatar-img-reveal" loading="lazy" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">
          </div>
          <div class="profile-card-meta">
            <h3 class="profile-card-name" title="${displayName}">
              <span class="profile-name-text">${displayName}</span>
            </h3>
            <div class="profile-card-slug">
              <span class="slug-text" title="@${displaySlug}">@${displaySlug}</span>
              ${creatorBadge}
            </div>
            ${demoHtml}
          </div>
        </div>

        <div class="profile-card-stats">
          <span><strong>${this.formatCount(subject.media_count || 0)}</strong> media</span>
          <span><strong>${this.formatCount(subject.follower_count || 0)}</strong> followers</span>
          <span><strong>${this.formatCount(subject.total_likes || subject.like_count || 0)}</strong> likes</span>
        </div>

        <div class="profile-card-previews">
          ${previewHtml}
        </div>

        <div class="profile-card-actions">
          <button type="button" class="btn-follow ${isFollowing ? 'following' : ''}" data-subject-id="${subject.id}">
            <i class="fas ${isFollowing ? 'fa-check' : 'fa-plus'}"></i>
            <span>${isFollowing ? 'Following' : 'Follow'}</span>
          </button>
          <span class="btn-view-profile">
            View Profile <i class="fas fa-arrow-right"></i>
          </span>
        </div>
      </article>
    `;
  }

  /**
   * Bind card events:
   * Clicking anywhere on the tile opens the profile page (/s/${slug});
   * Clicking the follow button toggles follow with stopPropagation.
   */
  bindUniversalCardEvents() {
    window.Auth?.hydrateAvatarShimmers?.(document.getElementById('universalGrid') || document);
    // Whole card click navigation
    document.querySelectorAll('.universal-profile-card').forEach(card => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.btn-follow')) return;
        const slug = card.dataset.slug;
        if (slug) {
          window.location.href = `/s/${slug}`;
        }
      });
    });

    // Follow button toggling
    document.querySelectorAll('.universal-profile-card .btn-follow').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const subjectId = btn.dataset.subjectId;
        await this.toggleFollowSubject(subjectId, btn);
      });
    });
  }

  /**
   * Toggle follow status for a subject
   */
  async toggleFollowSubject(subjectId, btnElement) {
    if (!window.Auth || !Auth.isLoggedIn()) {
      window.location.href = '/login.html';
      return;
    }

    const isCurrentlyFollowing = btnElement.classList.contains('following');
    const method = isCurrentlyFollowing ? 'DELETE' : 'POST';

    try {
      const res = await fetch(`/api/user/subjects/${subjectId}/follow`, {
        method,
        headers: {
          'Content-Type': 'application/json'
        },
        credentials: 'include'
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Action failed');
      }

      const nowFollowing = !isCurrentlyFollowing;
      btnElement.classList.toggle('following', nowFollowing);
      const textSpan = btnElement.querySelector('span');
      if (textSpan) textSpan.textContent = nowFollowing ? 'Following' : 'Follow';
      const icon = btnElement.querySelector('i');
      if (icon) icon.className = `fas ${nowFollowing ? 'fa-check' : 'fa-plus'}`;

      if (typeof Toast !== 'undefined') {
        Toast.show(nowFollowing ? 'Profile followed! Feed updated.' : 'Unfollowed profile.', {
          type: nowFollowing ? 'success' : 'info'
        });
      }
    } catch (err) {
      console.error('Follow error:', err);
      if (typeof Toast !== 'undefined') {
        Toast.show(err.message || 'Failed to update follow status', { type: 'error' });
      }
    }
  }

  /**
   * Format large numbers (1.2K, 3.4M)
   */
  formatCount(num) {
    const val = Number(num) || 0;
    if (val >= 1000000) {
      return (val / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    }
    if (val >= 1000) {
      return (val / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    }
    return val.toString();
  }

  /**
   * Escape HTML entities
   */
  escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
}

// Instantiate and initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.Home = new HomePage();
  Home.init();
});
