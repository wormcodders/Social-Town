/**
 * User Dashboard Controller — MediaShare
 * Controls 3 tabs:
 * 1. Building button: Universal Dashboard
 * 2. Home button: Followed Profiles Feed + Right Suggestions Panel
 * 3. User Page Settings: Avatar management & Media-sharing profiles
 */

const Dashboard = {
  currentUser: null,
  activeTab: 'universal',
  universalSubtab: 'trending',
  universalTrendingSort: 'trending',
  universalAllSort: 'trending',
  universalCountry: '',
  universalAgeGroup: '',
  universalSearch: '',
  universalPage: 1,
  uiSettings: null,
  searchDebounceTimer: null,
  activeStudioSubjectId: null,

  // Feed Lazy Loading & Random-Latest State
  feedPage: 1,
  feedLimit: 6,
  feedSeed: null,
  feedHasMore: true,
  feedLoading: false,
  feedObserver: null,

  async init() {
    try {
      // Initialize Auth
      await Auth.init();
      if (!Auth.isLoggedIn()) {
        window.location.replace('/login.html?redirect=/dashboard');
        return;
      }

      this.currentUser = Auth.getUser();
      this.populateUserHeader();
      await this.loadAndApplyUISettings();
      this.bindTabNavigation();
      this.bindUserSettingsEvents();
      this.bindProfileManagementEvents();
      this.bindUniversalControls();
      this.initFaceSearch();
      this.loadCountries();
      this.bindRecommendationsEvents();
      this.initNotifications();

      // Check URL hash for initial tab
      const hash = window.location.hash.replace('#', '');
      if (['universal', 'home', 'settings'].includes(hash)) {
        this.switchTab(hash);
      } else {
        // Default to universal dashboard
        this.loadUniversalDashboard();
      }

      // Preload recommendations and user stats
      this.loadUserStats();
      this.loadRecommendations();

    } catch (err) {
      console.error('Dashboard init error:', err);
      if (typeof Toast !== 'undefined') {
        Toast.show('Failed to initialize dashboard. Please try refreshing.', { type: 'error' });
      }
    }
  },

  // -------------------------------------------------------------
  // USER HEADER & STATS
  // -------------------------------------------------------------
  async loadUserStats() {
    try {
      const res = await fetch('/api/user/me', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        if (data.user) {
          this.currentUser = { ...this.currentUser, ...data.user };
          this.populateUserHeader();
        }
      }
    } catch (err) {
      console.error('Failed to load user stats:', err);
    }
  },

  populateUserHeader() {
    const user = this.currentUser || {};
    const hasCustom = user.avatar_url && !user.avatar_url.includes('default.svg') && !user.avatar_url.includes('placeholder-avatar');
    const avatarUrl = hasCustom ? user.avatar_url : Auth.getInitialsAvatar(user.username || 'User');
    const displayName = user.display_name || user.username || 'Creator';
    const username = '@' + (user.username || 'user');
    const bio = user.bio || 'Share and discover extraordinary photos and videos.';

    // Welcome card
    const welcomeAvatar = document.getElementById('welcomeAvatar');
    if (welcomeAvatar) {
      welcomeAvatar.src = avatarUrl;
      welcomeAvatar.onerror = function() {
        this.onerror = null;
        this.src = Auth.getInitialsAvatar(user.username || 'User');
      };
    }

    const welcomeDisplayName = document.getElementById('welcomeDisplayName');
    if (welcomeDisplayName) welcomeDisplayName.textContent = displayName;

    const welcomeUsername = document.getElementById('welcomeUsername');
    if (welcomeUsername) welcomeUsername.textContent = username;

    const welcomeBio = document.getElementById('welcomeBio');
    if (welcomeBio) welcomeBio.textContent = bio;

    // Header mini badge
    const navUserAvatar = document.getElementById('navUserAvatar');
    if (navUserAvatar) {
      navUserAvatar.src = avatarUrl;
      navUserAvatar.onerror = function() {
        this.onerror = null;
        this.src = Auth.getInitialsAvatar(user.username || 'User');
      };
    }

    const navUsername = document.getElementById('navUsername');
    if (navUsername) navUsername.textContent = displayName;

    // Header user dropdown toggle
    const userAvatarBtn = document.getElementById('dashUserAvatarBtn');
    const userDropdown = document.getElementById('dashUserDropdown');
    const userMenuWrapper = document.getElementById('dashUserMenuWrapper');
    const adminLink = document.getElementById('dashNavAdminLink');

    if (adminLink) {
      adminLink.style.display = (user && user.is_admin) ? 'flex' : 'none';
    }

    if (userAvatarBtn && userDropdown && !userAvatarBtn.dataset.bound) {
      userAvatarBtn.dataset.bound = 'true';
      userAvatarBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = userDropdown.style.display !== 'none';
        userDropdown.style.display = isOpen ? 'none' : 'block';
        userMenuWrapper?.classList.toggle('active', !isOpen);
      });

      document.addEventListener('click', (e) => {
        if (!userMenuWrapper?.contains(e.target)) {
          userDropdown.style.display = 'none';
          userMenuWrapper?.classList.remove('active');
        }
      });
    }

    // Numbers
    const statMyProfiles = document.getElementById('statMyProfiles');
    if (statMyProfiles) statMyProfiles.textContent = user.subjects_count || 0;

    const statMyMedia = document.getElementById('statMyMedia');
    if (statMyMedia) statMyMedia.textContent = user.media_count || 0;

    const statFollowing = document.getElementById('statFollowing');
    if (statFollowing) statFollowing.textContent = user.following_subjects_count || user.following_count || 0;

    // Form inputs in Settings tab
    const settingsAvatarPreview = document.getElementById('settingsAvatarPreview');
    if (settingsAvatarPreview) {
      settingsAvatarPreview.src = avatarUrl;
      settingsAvatarPreview.onerror = function() {
        this.onerror = null;
        this.src = Auth.getInitialsAvatar(user.username || 'User');
      };
    }

    const settingsUsername = document.getElementById('settingsUsername');
    if (settingsUsername) settingsUsername.value = user.username || '';

    const settingsEmail = document.getElementById('settingsEmail');
    if (settingsEmail) settingsEmail.value = user.email || '';

    const settingsDisplayName = document.getElementById('settingsDisplayName');
    if (settingsDisplayName) settingsDisplayName.value = user.display_name || '';

    const settingsBio = document.getElementById('settingsBio');
    if (settingsBio) {
      settingsBio.value = user.bio || '';
      const bioCharCount = document.getElementById('bioCharCount');
      if (bioCharCount) bioCharCount.textContent = (user.bio || '').length;
    }
  },

  // -------------------------------------------------------------
  // TAB NAVIGATION
  // -------------------------------------------------------------
  bindTabNavigation() {
    const tabs = [
      { id: 'tabUniversalBtn', tab: 'universal', panel: 'panelUniversal' },
      { id: 'tabHomeBtn', tab: 'home', panel: 'panelHome' },
      { id: 'tabSettingsBtn', tab: 'settings', panel: 'panelSettings' }
    ];

    tabs.forEach(({ id, tab }) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener('click', () => this.switchTab(tab));
      }
    });

    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        await Auth.logout();
        window.location.replace('/');
      });
    }

    const exploreMoreRecsLink = document.getElementById('exploreMoreRecsLink');
    if (exploreMoreRecsLink) {
      exploreMoreRecsLink.addEventListener('click', (e) => {
        e.preventDefault();
        this.switchTab('universal');
      });
    }
  },

  switchTab(tab) {
    this.activeTab = tab;
    window.location.hash = tab;

    // Update tab buttons
    document.querySelectorAll('.dash-tab-btn').forEach(btn => {
      const isTarget = (
        (tab === 'universal' && btn.id === 'tabUniversalBtn') ||
        (tab === 'home' && btn.id === 'tabHomeBtn') ||
        (tab === 'settings' && btn.id === 'tabSettingsBtn')
      );
      btn.classList.toggle('active', isTarget);
      btn.setAttribute('aria-selected', String(isTarget));
    });

    // Update tab panels
    document.querySelectorAll('.dash-panel').forEach(panel => {
      const isTarget = (
        (tab === 'universal' && panel.id === 'panelUniversal') ||
        (tab === 'home' && panel.id === 'panelHome') ||
        (tab === 'settings' && panel.id === 'panelSettings')
      );
      panel.classList.toggle('active', isTarget);
    });

    // Load corresponding data
    if (tab === 'universal') {
      if (!this.faceSearch?.isActive) {
        this.loadUniversalDashboard();
      }
    } else if (tab === 'home') {
      this.loadHomeFeed();
      this.loadRecommendations();
    } else if (tab === 'settings') {
      this.loadMyProfiles();
    }
  },

  // -------------------------------------------------------------
  // TAB 1: UNIVERSAL DASHBOARD & UI SETTINGS
  // -------------------------------------------------------------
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
  },

  applyUISettings(s) {
    this.uiSettings = s;

    // App Name
    if (s.app_name) {
      document.title = `User Dashboard — ${s.app_name}`;
      const brandText = document.querySelector('.dash-brand span:last-child');
      if (brandText) brandText.textContent = s.app_name;
    }

    if (window.MediaWatermark) {
      window.MediaWatermark.setSiteName(s.app_name || 'MediaShare');
    }

    // App Icon
    const brandIcon = document.querySelector('.dash-brand-icon');
    if (brandIcon) {
      if (s.app_icon_url && s.app_icon_url.trim()) {
        brandIcon.innerHTML = `<img src="${s.app_icon_url}" alt="Logo" style="width:26px;height:26px;object-fit:contain;border-radius:6px;display:block;">`;
        brandIcon.style.background = 'transparent';
        brandIcon.style.boxShadow = 'none';
      } else {
        brandIcon.innerHTML = `<i class="fas fa-play"></i>`;
        brandIcon.style.background = 'linear-gradient(135deg, #3b82f6, #8b5cf6, #ec4899)';
      }
    }

    // Grid Columns
    if (s.grid_columns) {
      document.documentElement.style.setProperty('--profile-grid-cols', s.grid_columns);
    }

    // Accent Color
    if (s.accent_color) {
      document.documentElement.style.setProperty('--primary', s.accent_color);
      document.documentElement.style.setProperty('--dash-primary', s.accent_color);
    }

    // Footer Text
    if (s.footer_text) {
      const dashFooterEl = document.getElementById('dash-footer-text') || document.querySelector('.dash-footer p');
      if (dashFooterEl) dashFooterEl.textContent = s.footer_text;
    }

    // Thin Top Notification Bar (Dashboard Only)
    if (window.TopNotificationBar) {
      window.TopNotificationBar.apply(s);
    }
  },

  async loadCountries() {
    const select = document.getElementById('dashCountrySelect');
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
  },

  bindUniversalControls() {
    // Subtabs: Trending Profiles vs All Profiles
    const tabTrending = document.getElementById('dashTabTrendingProfiles');
    const tabAll = document.getElementById('dashTabAllProfiles');
    const trendingSubbar = document.getElementById('universalTrendingSubbar');
    const allSubbar = document.getElementById('universalAllSubbar');

    tabTrending?.addEventListener('click', () => {
      this.universalSubtab = 'trending';
      this.universalPage = 1;
      tabTrending.classList.add('active');
      tabAll?.classList.remove('active');
      trendingSubbar?.classList.remove('hidden');
      allSubbar?.classList.add('hidden');
      if (this.faceSearch?.isActive) {
        this.faceSearch.rerunWithCurrentState();
      } else {
        this.loadUniversalDashboard();
      }
    });

    tabAll?.addEventListener('click', () => {
      this.universalSubtab = 'all';
      this.universalPage = 1;
      tabAll.classList.add('active');
      tabTrending?.classList.remove('active');
      allSubbar?.classList.remove('hidden');
      trendingSubbar?.classList.add('hidden');
      if (this.faceSearch?.isActive) {
        this.faceSearch.rerunWithCurrentState();
      } else {
        this.loadUniversalDashboard();
      }
    });

    // Trending Subbar Sort Pills
    const pills = document.querySelectorAll('#universalTrendingSubbar .filter-pill');
    pills.forEach(pill => {
      pill.addEventListener('click', () => {
        pills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        this.universalTrendingSort = pill.dataset.sort || 'trending';
        this.universalPage = 1;
        if (this.faceSearch?.isActive) {
          if (typeof Toast !== 'undefined') {
            Toast.show('Face search results are sorted by highest match %', { type: 'info' });
          }
          return;
        }
        if (this.universalSubtab === 'trending') {
          this.loadUniversalDashboard();
        }
      });
    });

    // All Profiles Country Select
    const countrySelect = document.getElementById('dashCountrySelect');
    countrySelect?.addEventListener('change', (e) => {
      this.universalCountry = e.target.value;
      this.universalPage = 1;
      if (this.faceSearch?.isActive && this.universalSubtab === 'all') {
        this.faceSearch.rerunWithCurrentState();
      } else if (this.universalSubtab === 'all') {
        this.loadUniversalDashboard();
      }
    });

    // All Profiles Age Group Pills
    const agePills = document.querySelectorAll('#universalAllSubbar .age-pill');
    agePills.forEach(pill => {
      pill.addEventListener('click', () => {
        agePills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        this.universalAgeGroup = pill.dataset.age || '';
        this.universalPage = 1;
        if (this.faceSearch?.isActive && this.universalSubtab === 'all') {
          this.faceSearch.rerunWithCurrentState();
        } else if (this.universalSubtab === 'all') {
          this.loadUniversalDashboard();
        }
      });
    });

    // All Profiles Sort Select (Popularity + A-Z)
    const sortSelect = document.getElementById('dashSortSelect');
    sortSelect?.addEventListener('change', (e) => {
      this.universalAllSort = e.target.value;
      this.universalPage = 1;
      if (this.faceSearch?.isActive) {
        if (typeof Toast !== 'undefined') {
          Toast.show('Face search results are sorted by highest match %', { type: 'info' });
        }
        return;
      }
      if (this.universalSubtab === 'all') {
        this.loadUniversalDashboard();
      }
    });

    // Search input
    const searchInput = document.getElementById('universalSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        clearTimeout(this.searchDebounceTimer);
        this.searchDebounceTimer = setTimeout(() => {
          this.universalSearch = e.target.value.trim();
          this.universalPage = 1;
          if (this.universalSearch && this.faceSearch?.isActive) {
            this.faceSearch.clear({ triggerCallback: false });
          }
          if (!this.faceSearch?.isActive) {
            this.loadUniversalDashboard();
          }
        }, 300);
      });
    }
  },

  initFaceSearch() {
    if (!window.FaceSearchController) return;
    this.faceSearch = new window.FaceSearchController({
      endpoint: '/api/user/universal/face-search',
      statusContainerId: 'faceSearchStatusBar',
      triggerSelectors: ['#universalFaceSearchBtn'],
      pasteInputSelectors: ['#universalSearchInput'],
      getFilters: () => ({
        country: this.universalSubtab === 'all' ? this.universalCountry : '',
        ageGroup: this.universalSubtab === 'all' ? this.universalAgeGroup : '',
      }),
      onLoading: (loading, { deepSearch } = {}) => {
        if (!loading) return;
        const grid = document.getElementById('universalGrid');
        const paginationEl = document.getElementById('universalPagination');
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
        this.universalSearch = '';
        const searchInput = document.getElementById('universalSearchInput');
        if (searchInput) searchInput.value = '';

        const grid = document.getElementById('universalGrid');
        const paginationEl = document.getElementById('universalPagination');
        if (paginationEl) paginationEl.style.display = 'none';
        if (!grid) return;

        const subjects = data.subjects || [];
        if (subjects.length === 0) {
          const deepCta = data.suggestDeepSearch
            ? `<button type="button" class="face-search-empty-deep-btn" id="dashEmptyDeepSearchBtn">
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
                <button type="button" class="face-search-empty-clear-btn" id="dashEmptyFaceClearBtn">Clear Face Search</button>
              </div>
            </div>
          `;
          document.getElementById('dashEmptyDeepSearchBtn')?.addEventListener('click', () => {
            this.faceSearch.rerunWithCurrentState({ deepSearch: true });
          });
          document.getElementById('dashEmptyFaceClearBtn')?.addEventListener('click', () => {
            this.faceSearch.clear({ triggerCallback: true });
          });
          return;
        }

        grid.innerHTML = subjects
          .map(s => window.FaceSearchController.wrapTileWithMatchHeader(this.renderUniversalProfileCard(s), s))
          .join('');
        this.bindUniversalCardEvents();
      },
      onError: () => {
        if (!this.faceSearch.isActive) {
          this.loadUniversalDashboard();
        }
      },
      onClear: () => {
        this.universalPage = 1;
        this.loadUniversalDashboard();
      }
    });
  },

  async loadUniversalDashboard() {
    const grid = document.getElementById('universalGrid');
    const paginationEl = document.getElementById('universalPagination');
    if (!grid) return;

    grid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: var(--dash-text-muted);">
        <i class="fas fa-spinner fa-spin fa-2x"></i>
        <p style="margin-top: 10px;">Loading universal profiles...</p>
      </div>
    `;

    try {
      const sort = (this.universalSubtab === 'trending') ? this.universalTrendingSort : this.universalAllSort;
      const queryParams = new URLSearchParams({
        sort,
        search: this.universalSearch || ''
      });

      if (this.universalSubtab === 'all') {
        if (this.universalCountry) queryParams.set('country', this.universalCountry);
        if (this.universalAgeGroup) queryParams.set('ageGroup', this.universalAgeGroup);
      }

      // Check if pagination is enabled
      const isPaginationEnabled = this.uiSettings ? (this.uiSettings.enable_pagination !== 0) : true;
      const limit = isPaginationEnabled ? (this.uiSettings?.profiles_per_page || 20) : 0;

      if (isPaginationEnabled && limit > 0) {
        queryParams.set('page', String(this.universalPage || 1));
        queryParams.set('limit', String(limit));
      }

      const res = await fetch(`/api/user/universal?${queryParams.toString()}`, {
        credentials: 'include'
      });

      if (!res.ok) throw new Error('Failed to load universal profiles');
      const data = await res.json();
      const subjects = data.subjects || [];

      if (subjects.length === 0) {
        grid.innerHTML = `
          <div style="grid-column: 1 / -1; text-align: center; padding: 60px 20px; background: var(--dash-card); border-radius: var(--dash-radius-lg); border: 1px solid var(--dash-border);">
            <i class="fas fa-users-slash" style="font-size: 2.5rem; color: var(--dash-text-faint); margin-bottom: 14px;"></i>
            <h3 style="margin: 0 0 8px;">No profiles found</h3>
            <p style="color: var(--dash-text-muted); margin: 0 0 16px;">Try adjusting your search terms or create your own profile in User Page Settings!</p>
            <button class="btn-create-profile" onclick="Dashboard.switchTab('settings')">
              <i class="fas fa-plus-circle"></i> Create a Profile
            </button>
          </div>
        `;
        if (paginationEl) paginationEl.style.display = 'none';
        return;
      }

      grid.innerHTML = subjects.map(s => this.renderUniversalProfileCard(s)).join('');
      this.bindUniversalCardEvents();

      // Render Pagination
      if (isPaginationEnabled && paginationEl && data.total > 0 && limit > 0) {
        this.renderUniversalPagination(paginationEl, data.page || 1, data.pages || 1, data.total, limit);
      } else if (paginationEl) {
        paginationEl.style.display = 'none';
      }

    } catch (err) {
      console.error('Error loading universal profiles:', err);
      grid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: var(--dash-danger);">
          <i class="fas fa-exclamation-triangle fa-2x"></i>
          <p style="margin-top: 10px;">Could not load universal dashboard. Please try again.</p>
        </div>
      `;
      if (paginationEl) paginationEl.style.display = 'none';
    }
  },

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
        <button type="button" class="pagination-btn" id="btnUniversalPrev" ${page <= 1 ? 'disabled' : ''}>
          <i class="fas fa-chevron-left"></i> Previous
        </button>
        <span class="pagination-page-indicator">Page ${page} of ${pages}</span>
        <button type="button" class="pagination-btn" id="btnUniversalNext" ${page >= pages ? 'disabled' : ''}>
          Next <i class="fas fa-chevron-right"></i>
        </button>
      </div>
    `;

    document.getElementById('btnUniversalPrev')?.addEventListener('click', () => {
      if (this.universalPage > 1) {
        this.universalPage--;
        this.loadUniversalDashboard();
        window.scrollTo({ top: 300, behavior: 'smooth' });
      }
    });

    document.getElementById('btnUniversalNext')?.addEventListener('click', () => {
      if (this.universalPage < pages) {
        this.universalPage++;
        this.loadUniversalDashboard();
        window.scrollTo({ top: 300, behavior: 'smooth' });
      }
    });
  },

  renderUniversalProfileCard(subject) {
    const hasCustom = subject.avatar_url && !subject.avatar_url.includes('default.svg') && !subject.avatar_url.includes('placeholder-avatar');
    const avatar = hasCustom ? subject.avatar_url : Auth.getInitialsAvatar(subject.name);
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
    const previews = subject.preview_media || [];
    let previewHtml = '';
    for (let i = 0; i < 3; i++) {
      const item = previews[i];
      if (item) {
        const thumb = item.thumb_url || item.original_url;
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
            <img src="${avatar}" alt="${displayName}" class="profile-card-avatar avatar-img-reveal" loading="lazy" onerror="this.onerror=null;this.src=Auth.getInitialsAvatar('${this.escapeHtml(subject.name).replace(/'/g, "\\'")}')">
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
  },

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
  },

  async toggleFollowSubject(subjectId, btnElement) {
    const isCurrentlyFollowing = btnElement.classList.contains('following');
    const method = isCurrentlyFollowing ? 'DELETE' : 'POST';

    try {
      const res = await fetch(`/api/user/subjects/${subjectId}/follow`, {
        method,
        credentials: 'include'
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Action failed');
      }

      const nowFollowing = !isCurrentlyFollowing;
      btnElement.classList.toggle('following', nowFollowing);
      btnElement.querySelector('span').textContent = nowFollowing ? 'Following' : 'Follow';
      btnElement.querySelector('i').className = `fas ${nowFollowing ? 'fa-check' : 'fa-plus'}`;

      if (typeof Toast !== 'undefined') {
        Toast.show(nowFollowing ? 'Profile followed! Feed updated.' : 'Unfollowed profile.', {
          type: nowFollowing ? 'success' : 'info'
        });
      }

      // Update following count stat & recommendations
      this.loadUserStats();
      this.loadRecommendations();

    } catch (err) {
      console.error('Follow error:', err);
      if (typeof Toast !== 'undefined') {
        Toast.show(err.message || 'Could not update follow status', { type: 'error' });
      }
    }
  },

  // -------------------------------------------------------------
  // TAB 2: HOME FEED (FOLLOWED PROFILES FEED + RIGHT PANEL)
  // -------------------------------------------------------------
  async loadHomeFeed(resetSeed = true) {
    const feedStream = document.getElementById('feedStream');
    const followedRibbon = document.getElementById('followedRibbon');
    const avatarsTrack = document.getElementById('followedAvatarsTrack');

    if (!feedStream) return;

    if (this.feedObserver) {
      this.feedObserver.disconnect();
      this.feedObserver = null;
    }

    if (resetSeed || !this.feedSeed) {
      this.feedSeed = Math.floor(Math.random() * 1000000) + 1;
    }

    this.feedPage = 1;
    this.feedHasMore = true;
    this.feedLoading = false;

    feedStream.innerHTML = `
      <div style="text-align: center; padding: 48px 20px; color: var(--dash-text-muted);">
        <div class="feed-loading-spinner" style="margin-bottom: 12px;"></div>
        <p style="margin: 0;">Loading your random-latest feed...</p>
      </div>
    `;

    try {
      const res = await fetch(`/api/user/feed?page=1&limit=${this.feedLimit}&seed=${this.feedSeed}`, {
        credentials: 'include'
      });
      if (!res.ok) throw new Error('Failed to load feed');
      const data = await res.json();

      const mediaItems = data.media || [];
      const followedSubjects = data.followed_subjects || [];
      this.feedHasMore = data.pagination?.has_more === true;

      // Render top horizontal avatar ribbon
      if (followedSubjects.length > 0) {
        followedRibbon.style.display = 'flex';
        avatarsTrack.innerHTML = followedSubjects.map(s => {
          const hasCustom = s.avatar_url && !s.avatar_url.includes('default.svg') && !s.avatar_url.includes('placeholder-avatar');
          const av = hasCustom ? s.avatar_url : Auth.getInitialsAvatar(s.name);
          return `
          <a href="/s/${s.slug}" class="followed-avatar-item" title="${this.escapeHtml(s.name)}">
            <div class="followed-avatar-ring">
              ${window.Auth?.avatarShimmerMarkup?.({ tight: false, small: true }) || ''}
              <img src="${av}" alt="${this.escapeHtml(s.name)}" class="followed-avatar-img avatar-img-reveal" loading="lazy" onerror="this.onerror=null;this.src=Auth.getInitialsAvatar('${this.escapeHtml(s.name).replace(/'/g, "\\'")}')">
            </div>
            <span class="followed-avatar-name">${this.escapeHtml(s.name)}</span>
          </a>
        `}).join('');
        window.Auth?.hydrateAvatarShimmers?.(avatarsTrack);

        // Ensure shuffle button exists in ribbon
        let shuffleBtn = document.getElementById('btnShuffleFeed');
        if (!shuffleBtn) {
          const shuffleWrap = document.createElement('div');
          shuffleWrap.style.marginLeft = 'auto';
          shuffleWrap.style.flexShrink = '0';
          shuffleWrap.innerHTML = `
            <button type="button" class="btn-view-profile" id="btnShuffleFeed" style="padding: 6px 12px; font-size: 0.8rem; background: rgba(59, 130, 246, 0.1); border-color: rgba(59, 130, 246, 0.3); color: #60a5fa;" title="Shuffle new random-latest posts">
              <i class="fas fa-random"></i> Shuffle
            </button>
          `;
          followedRibbon.appendChild(shuffleWrap);
          shuffleBtn = document.getElementById('btnShuffleFeed');
          shuffleBtn.addEventListener('click', () => {
            this.loadHomeFeed(true);
            if (typeof Toast !== 'undefined') Toast.show('Shuffled random-latest followed posts!', { type: 'info' });
          });
        }
      } else {
        followedRibbon.style.display = 'none';
      }

      // Empty feed state
      if (mediaItems.length === 0) {
        feedStream.innerHTML = `
          <div class="feed-empty-card">
            <i class="fas fa-stream feed-empty-icon"></i>
            <h3 class="feed-empty-title">Your Feed is Empty</h3>
            <p class="feed-empty-desc">
              ${followedSubjects.length === 0
                ? "You aren't following any profiles yet! Follow suggested profiles from the right panel or explore the Universal Dashboard to see new photos and videos here."
                : "The profiles you follow haven't posted any media yet. Check back soon or explore more profiles!"}
            </p>
            <button class="btn-create-profile" onclick="Dashboard.switchTab('universal')">
              <i class="fas fa-building"></i> Explore Universal Dashboard
            </button>
          </div>
        `;
        return;
      }

      // Render initial batch of posts
      feedStream.innerHTML = mediaItems.map(item => this.renderFeedPost(item)).join('');
      this.bindFeedPostEvents(feedStream);

      // Lazy loading sentinel element
      if (this.feedHasMore) {
        const sentinel = document.createElement('div');
        sentinel.id = 'feedSentinel';
        sentinel.className = 'feed-sentinel';
        sentinel.innerHTML = `<span class="feed-loading-spinner"></span> <span>Loading more posts...</span>`;
        feedStream.appendChild(sentinel);

        this.setupFeedIntersectionObserver(sentinel);
      } else {
        const endBanner = document.createElement('div');
        endBanner.className = 'feed-end-banner';
        endBanner.innerHTML = `<i class="fas fa-check-circle"></i> You're all caught up! You've seen all posts from your followed profiles.`;
        feedStream.appendChild(endBanner);
      }

    } catch (err) {
      console.error('Error loading home feed:', err);
      feedStream.innerHTML = `
        <div class="feed-empty-card" style="color: var(--dash-danger);">
          <i class="fas fa-exclamation-triangle feed-empty-icon"></i>
          <h3 class="feed-empty-title">Could not load feed</h3>
          <p class="feed-empty-desc">An error occurred while loading your feed. Please try again.</p>
          <button class="btn-view-profile" onclick="Dashboard.loadHomeFeed(true)">Retry</button>
        </div>
      `;
    }
  },

  setupFeedIntersectionObserver(sentinel) {
    if (this.feedObserver) {
      this.feedObserver.disconnect();
    }

    this.feedObserver = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.isIntersecting) {
        this.loadMoreFeed();
      }
    }, {
      rootMargin: '400px 0px', // Fetch early before user hits the bottom
      threshold: 0.1
    });

    this.feedObserver.observe(sentinel);
  },

  async loadMoreFeed() {
    if (this.feedLoading || !this.feedHasMore) return;
    this.feedLoading = true;

    const sentinel = document.getElementById('feedSentinel');
    if (sentinel) {
      sentinel.style.visibility = 'visible';
    }

    try {
      const nextPage = this.feedPage + 1;
      const res = await fetch(`/api/user/feed?page=${nextPage}&limit=${this.feedLimit}&seed=${this.feedSeed}`, {
        credentials: 'include'
      });

      if (!res.ok) throw new Error('Failed to load more posts');
      const data = await res.json();
      const newItems = data.media || [];

      this.feedPage = nextPage;
      this.feedHasMore = data.pagination?.has_more === true;

      const feedStream = document.getElementById('feedStream');
      if (feedStream && sentinel) {
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = newItems.map(item => this.renderFeedPost(item)).join('');

        const newCards = Array.from(tempDiv.children);
        newCards.forEach(card => {
          feedStream.insertBefore(card, sentinel);
        });

        // Bind events on new cards
        newCards.forEach(card => this.bindSinglePostEvents(card));
        window.Auth?.hydrateAvatarShimmers?.(feedStream);

        if (!this.feedHasMore) {
          if (this.feedObserver) {
            this.feedObserver.disconnect();
            this.feedObserver = null;
          }
          sentinel.outerHTML = `
            <div class="feed-end-banner">
              <i class="fas fa-check-circle"></i> You're all caught up! You've seen all posts from your followed profiles.
            </div>
          `;
        }
      }

    } catch (err) {
      console.error('Error in feed lazy loading:', err);
    } finally {
      this.feedLoading = false;
    }
  },

  renderFeedMirrorDropdown(mediaId, stId, backupUrl, posterUrl, streamtapeUrl, activeVal = 'mirror1') {
    return `
      <div class="video-provider-badge-wrap" style="position: absolute; top: 10px; right: 10px; z-index: 20;">
        <select
          class="video-source-select"
          aria-label="Select Video Mirror or Backup"
          data-media-id="${this.escapeHtml(mediaId)}"
          data-st-id="${this.escapeHtml(stId)}"
          data-backup-url="${this.escapeHtml(backupUrl)}"
          data-poster-url="${this.escapeHtml(posterUrl)}"
          data-streamtape-url="${this.escapeHtml(streamtapeUrl)}"
          style="background: rgba(15,23,42,0.88); color: #f8fafc; font-size: 11px; font-weight: 500; padding: 5px 24px 5px 10px; border: 1px solid rgba(255,255,255,0.25); border-radius: 6px; cursor: pointer; backdrop-filter: blur(6px); outline: none; appearance: none; -webkit-appearance: none; background-image: url('data:image/svg+xml;charset=US-ASCII,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22292.4%22%20height%3D%22292.4%22%3E%3Cpath%20fill%3D%22%2394a3b8%22%20d%3D%22M287%2069.4a17.6%2017.6%200%200%200-13-5.4H18.4c-5%200-9.3%201.8-12.9%205.4A17.6%2017.6%200%200%200%200%2082.2c0%205%201.8%209.3%205.4%2012.9l128%20127.9c3.6%203.6%207.8%205.4%2012.8%205.4s9.2-1.8%2012.8-5.4L287%2095c3.5-3.5%205.4-7.8%205.4-12.8%200-5-1.9-9.2-5.5-12.8z%22%2F%3E%3C%2Fsvg%3E'); background-repeat: no-repeat; background-position: right 8px center; background-size: 8px auto;"
        >
          <option value="mirror1" ${activeVal === 'mirror1' ? 'selected' : ''} style="background: #0f172a; color: #fff;">🔄 Mirror 1 (Streamtape)</option>
          <option value="mirror2" ${activeVal === 'mirror2' ? 'selected' : ''} style="background: #0f172a; color: #fff;">🔄 Mirror 2 (Strcloud)</option>
          ${backupUrl ? `<option value="backup" ${activeVal === 'backup' ? 'selected' : ''} style="background: #0f172a; color: #fff;">📁 Backup (Catbox)</option>` : ''}
        </select>
      </div>
    `;
  },

  renderFeedCommentRow(c, isNew = false) {
    const authorName = c.username || c.guest_name || 'Viewer';
    const hasCustom = c.avatar_url && !c.avatar_url.includes('default.svg') && !c.avatar_url.includes('placeholder-avatar');
    const avatar = hasCustom ? c.avatar_url : Auth.getInitialsAvatar(authorName);
    const text = c.text || c.content || '';
    const timeLabel = c.created_at ? this.formatTimeAgo(c.created_at) : 'Just now';
    return `
      <div class="post-comment-row${isNew ? ' new-comment-highlight' : ''}">
        <img src="${avatar}" alt="${this.escapeHtml(authorName)}" class="post-comment-avatar" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">
        <div class="post-comment-content">
          <span class="post-comment-author">${this.escapeHtml(authorName)}</span>
          <span class="post-comment-text">${this.escapeHtml(text)}</span>
        </div>
        <span class="post-comment-time">${this.escapeHtml(timeLabel)}</span>
      </div>
    `;
  },

  renderFeedPost(post) {
    const hasCustom = post.subject_avatar && !post.subject_avatar.includes('default.svg') && !post.subject_avatar.includes('placeholder-avatar');
    const avatar = hasCustom ? post.subject_avatar : Auth.getInitialsAvatar(post.subject_name);
    const mediaUrl = post.original_url || post.url || '';
    const isVideo = post.type === 'video' || /\.(mp4|webm|mov)$/i.test(mediaUrl) || Boolean(post.streamtape_id || post.streamtape_url);
    const isLiked = Boolean(post.liked_by_me);
    const commentCount = Number(post.comment_count || 0);
    const recentComments = Array.isArray(post.recent_comments) ? post.recent_comments.slice(0, 3) : [];

    let mediaInnerHtml = '';
    if (isVideo) {
      const isValidPoster = (u) => u && typeof u === 'string' && !/\.(mp4|webm|mov)$/i.test(u) && !/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(u);
      const posterUrl = isValidPoster(post.thumb_url) ? post.thumb_url : (isValidPoster(post.thumbnail_url) ? post.thumbnail_url : '');
      const stMatch = String(post.streamtape_url || mediaUrl).match(/(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)\/(?:e|v)\/([a-zA-Z0-9_-]+)/i);
      const stId = post.streamtape_id || (stMatch ? stMatch[1] : '');
      const isStreamtape = Boolean(stId || (post.streamtape_url && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(post.streamtape_url)) || (mediaUrl && /(?:streamtape\.(?:com|to|net)|streamta\.pe|strcloud\.link)/i.test(mediaUrl)));
      const stEmbedUrl = stId
        ? `https://streamta.pe/e/${stId}`
        : (isStreamtape ? String(post.streamtape_url || mediaUrl).replace(/streamtape\.(?:com|to|net)/i, 'streamta.pe') : '');
      const backupUrl = post.catbox_status === 'failed'
        ? ''
        : (post.backup_url || (!isStreamtape && /catbox/i.test(mediaUrl) ? mediaUrl : ''));

      if (isStreamtape && stEmbedUrl) {
        mediaInnerHtml = `
          <div class="streamtape-feed-wrap dash-video-wrap" id="dash-streamtape-feed-${post.id}">
            <iframe
              id="dash-feed-iframe-${post.id}"
              src="${this.escapeHtml(stEmbedUrl)}"
              width="100%"
              height="360"
              allow="autoplay; encrypted-media; fullscreen"
              frameborder="0"
              scrolling="no"
              allowfullscreen
              loading="lazy"
              style="width: 100%; height: 100%; min-height: 360px; border: none; display: block;"
            ></iframe>
            ${this.renderFeedMirrorDropdown(post.id, stId, backupUrl, posterUrl, stEmbedUrl, 'mirror1')}
          </div>
        `;
      } else {
        const directSrc = backupUrl || mediaUrl;
        mediaInnerHtml = `
          <video
            src="${this.escapeHtml(directSrc)}"
            ${posterUrl ? `poster="${this.escapeHtml(posterUrl)}"` : ''}
            preload="none"
            controls
            playsinline
            controlsList="nodownload nofullscreen noremoteplayback"
            disablePictureInPicture
            oncontextmenu="return false;"
            draggable="false"
            style="width: 100%; max-height: 600px; object-fit: contain; display: block;"
          ></video>
        `;
      }
    } else {
      mediaInnerHtml = `<img src="${this.escapeHtml(mediaUrl)}" alt="${this.escapeHtml(post.caption || post.subject_name)}" loading="lazy" decoding="async" draggable="false" oncontextmenu="return false;" onerror="this.onerror=null;this.src='/uploads/avatars/default.svg'">`;
    }

    return `
      <article class="feed-post-card" data-media-id="${post.id}">
        <!-- Post Header -->
        <div class="post-header">
          <a href="/s/${post.subject_slug}" class="post-author">
            <span class="post-author-avatar-wrap avatar-loading-box">
              ${window.Auth?.avatarShimmerMarkup?.({ tight: true, small: true }) || ''}
              <img src="${avatar}" alt="${this.escapeHtml(post.subject_name)}" class="post-author-avatar avatar-img-reveal" loading="lazy" onerror="this.onerror=null;this.src=Auth.getInitialsAvatar('${this.escapeHtml(post.subject_name).replace(/'/g, "\\'")}')">
            </span>
            <div>
              <h4 class="post-author-name">${this.escapeHtml(post.subject_name)}</h4>
              <p class="post-meta-sub">@${this.escapeHtml(post.subject_slug)} &bull; ${this.formatTimeAgo(post.created_at)}</p>
            </div>
          </a>
          <a href="/s/${post.subject_slug}" class="btn-view-profile" style="padding: 4px 10px; font-size: 0.78rem;">
            View Profile
          </a>
        </div>

        <!-- Post Media with Lazy Loading & Watermark -->
        <div class="post-media-box protected-media ${isVideo ? 'is-video' : ''}">
          <div class="post-media-player-slot">
            ${mediaInnerHtml}
          </div>
          ${window.MediaWatermark ? MediaWatermark.renderHtml(isVideo ? 'media-watermark--video' : '') : ''}
        </div>

        <!-- Post Actions & Caption -->
        <div class="post-body">
          <div class="post-actions-row">
            <button type="button" class="btn-post-action btn-like-media ${isLiked ? 'liked' : ''}" data-id="${post.id}" title="Like">
              <i class="fas fa-heart"></i>
            </button>
            <button type="button" class="btn-post-action btn-comment-focus" title="Comment">
              <i class="fas fa-comment"></i>
              <span class="action-count comment-count-inline">${commentCount}</span>
            </button>
            <button type="button" class="btn-post-action btn-share-media" data-media-id="${post.id}" data-subject-name="${this.escapeHtml(post.subject_name || 'this profile')}" data-url="/s/${post.subject_slug}?media=${post.id}" title="Share">
              <i class="fas fa-paper-plane"></i>
              <span class="action-count share-count-inline">${post.share_count || 0}</span>
            </button>
          </div>

          <div class="post-likes-count">
            <span class="like-number">${post.like_count || 0}</span> likes
          </div>

          ${post.caption ? `
            <div class="post-caption">
              <strong>${this.escapeHtml(post.subject_name)}</strong>
              ${this.escapeHtml(post.caption)}
            </div>
          ` : ''}

          <!-- Comments Preview & Instant Updates -->
          <div class="post-comments-section">
            <button type="button" class="post-comments-toggle ${commentCount > 3 ? '' : 'hidden'}" data-id="${post.id}" data-total="${commentCount}">
              View all ${commentCount} comments
            </button>
            <div class="post-comments-list" id="dash-comments-list-${post.id}">
              ${recentComments.map(c => this.renderFeedCommentRow(c)).join('')}
            </div>
          </div>

          <!-- Add comment input -->
          <div class="post-add-comment">
            <input type="text" placeholder="Add a comment..." class="comment-input" maxlength="500">
            <button type="button" class="btn-submit-comment" data-id="${post.id}">Post</button>
          </div>
        </div>
      </article>
    `;
  },

  bindVideoMirrorSelect(card) {
    if (!card) return;
    const selectEl = card.querySelector('.video-source-select');
    if (!selectEl || selectEl.dataset.bound) return;
    selectEl.dataset.bound = 'true';

    selectEl.addEventListener('change', () => {
      const val = selectEl.value;
      const mediaId = selectEl.dataset.mediaId || card.dataset.mediaId;
      const stId = selectEl.dataset.stId || '';
      const backupUrl = selectEl.dataset.backupUrl || '';
      const posterUrl = selectEl.dataset.posterUrl || '';
      const streamtapeUrl = selectEl.dataset.streamtapeUrl || '';
      const slot = card.querySelector('.post-media-player-slot');
      if (!slot) return;

      if (val === 'backup' && backupUrl) {
        const existingIframe = slot.querySelector('iframe');
        if (existingIframe) existingIframe.src = 'about:blank';

        slot.innerHTML = `
          <div class="dash-video-wrap" style="position: relative; width: 100%; max-height: 600px; display: flex; align-items: center; justify-content: center; background: #000; overflow: hidden;">
            <video
              src="${this.escapeHtml(backupUrl)}"
              ${posterUrl ? `poster="${this.escapeHtml(posterUrl)}"` : ''}
              controls
              autoplay
              playsinline
              controlsList="nodownload nofullscreen noremoteplayback"
              disablePictureInPicture
              oncontextmenu="return false;"
              draggable="false"
              style="width: 100%; max-height: 600px; object-fit: contain; display: block;"
            ></video>
            ${this.renderFeedMirrorDropdown(mediaId, stId, backupUrl, posterUrl, streamtapeUrl, 'backup')}
          </div>
        `;
        this.bindVideoMirrorSelect(card);
      } else {
        const targetDomain = val === 'mirror2' ? 'strcloud.link' : 'streamta.pe';
        const cleanEmbed = stId ? `https://${targetDomain}/e/${stId}` : streamtapeUrl;
        const existingIframe = slot.querySelector(`iframe#dash-feed-iframe-${mediaId}`);
        if (existingIframe) {
          existingIframe.src = cleanEmbed;
        } else {
          const existingVid = slot.querySelector('video');
          if (existingVid && !existingVid.paused) existingVid.pause();
          slot.innerHTML = `
            <div class="streamtape-feed-wrap dash-video-wrap" id="dash-streamtape-feed-${this.escapeHtml(mediaId)}">
              <iframe
                id="dash-feed-iframe-${this.escapeHtml(mediaId)}"
                src="${this.escapeHtml(cleanEmbed)}"
                width="100%"
                height="360"
                allow="autoplay; encrypted-media; fullscreen"
                frameborder="0"
                scrolling="no"
                allowfullscreen
                style="width: 100%; height: 100%; min-height: 360px; border: none; display: block;"
              ></iframe>
              ${this.renderFeedMirrorDropdown(mediaId, stId, backupUrl, posterUrl, cleanEmbed, val === 'mirror2' ? 'mirror2' : 'mirror1')}
            </div>
          `;
          this.bindVideoMirrorSelect(card);
        }
      }
    });
  },

  bindSinglePostEvents(card) {
    if (!card) return;

    this.bindVideoMirrorSelect(card);

    // Like button
    const likeBtn = card.querySelector('.btn-like-media');
    if (likeBtn) {
      likeBtn.addEventListener('click', async () => {
        const mediaId = likeBtn.dataset.id;
        const numElem = card.querySelector('.like-number');
        const isLiked = likeBtn.classList.contains('liked');

        try {
          const method = isLiked ? 'DELETE' : 'POST';
          const res = await fetch(`/api/public/media/${mediaId}/like`, {
            method,
            credentials: 'include'
          });

          if (res.ok) {
            const data = await res.json();
            likeBtn.classList.toggle('liked', !isLiked);
            if (numElem) {
              numElem.textContent = data.like_count !== undefined ? data.like_count : (parseInt(numElem.textContent) + (isLiked ? -1 : 1));
            }
          }
        } catch (err) {
          console.error('Error toggling like:', err);
        }
      });
    }

    // Comment focus button
    const commentFocusBtn = card.querySelector('.btn-comment-focus');
    const commentInput = card.querySelector('.comment-input');
    if (commentFocusBtn && commentInput) {
      commentFocusBtn.addEventListener('click', () => {
        commentInput.focus();
      });
    }

    // View all comments toggle
    const viewCommentsBtn = card.querySelector('.post-comments-toggle');
    const commentsListEl = card.querySelector('.post-comments-list');
    if (viewCommentsBtn && commentsListEl) {
      viewCommentsBtn.addEventListener('click', async () => {
        const mediaId = viewCommentsBtn.dataset.id || card.dataset.mediaId;
        if (!mediaId) return;
        viewCommentsBtn.disabled = true;
        try {
          const res = await fetch(`/api/user/media/${mediaId}/comments`, { credentials: 'include' });
          if (res.ok) {
            const data = await res.json();
            const allComments = data.comments || [];
            commentsListEl.innerHTML = allComments.map(c => this.renderFeedCommentRow(c)).join('');
            viewCommentsBtn.dataset.expanded = 'true';
            viewCommentsBtn.classList.add('hidden');
          }
        } catch (err) {
          console.error('Failed to load all comments:', err);
        } finally {
          viewCommentsBtn.disabled = false;
        }
      });
    }

    // Share button
    const shareBtn = card.querySelector('.btn-share-media');
    if (shareBtn) {
      shareBtn.addEventListener('click', () => {
        const mediaId = shareBtn.dataset.mediaId || card.dataset.mediaId;
        const subjectName = shareBtn.dataset.subjectName || 'this profile';
        const fullUrl = window.location.origin + shareBtn.dataset.url;
        if (mediaId) {
          fetch(`/api/public/media/${mediaId}/share`, {
            method: 'POST',
            credentials: 'include'
          })
            .then(r => (r.ok ? r.json() : null))
            .then(data => {
              const countEl = shareBtn.querySelector('.share-count-inline');
              if (countEl) {
                countEl.textContent = data?.share_count !== undefined
                  ? data.share_count
                  : (parseInt(countEl.textContent, 10) || 0) + 1;
              }
            })
            .catch(() => {});
        }
        this.openShareModal(fullUrl, `Check out ${subjectName} on MediaShare!`);
      });
    }

    // Comment submit (shows comment immediately without page reload)
    const submitBtn = card.querySelector('.btn-submit-comment');
    if (submitBtn && commentInput) {
      const postComment = async () => {
        const mediaId = submitBtn.dataset.id || card.dataset.mediaId;
        const text = commentInput.value.trim();
        if (!text) return;
        if (text.length > 1000) {
          if (typeof Toast !== 'undefined') Toast.show('Comment cannot exceed 1000 characters', { type: 'error' });
          return;
        }

        submitBtn.disabled = true;
        try {
          const res = await fetch(`/api/user/media/${mediaId}/comments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ content: text })
          });

          if (res.ok) {
            const data = await res.json();
            commentInput.value = '';

            const created = data.comment || {
              username: this.currentUser?.username || 'You',
              avatar_url: this.currentUser?.avatar_url || '/uploads/avatars/default.svg',
              text,
              content: text,
              created_at: new Date().toISOString()
            };

            const listEl = card.querySelector('.post-comments-list');
            if (listEl) {
              const temp = document.createElement('div');
              temp.innerHTML = this.renderFeedCommentRow(created, true).trim();
              if (temp.firstElementChild) {
                listEl.prepend(temp.firstElementChild);
              }
            }

            const countInline = card.querySelector('.comment-count-inline');
            const nextCount = data.comment_count !== undefined
              ? Number(data.comment_count)
              : ((parseInt(countInline?.textContent || '0', 10) || 0) + 1);
            if (countInline) countInline.textContent = nextCount;

            if (viewCommentsBtn) {
              viewCommentsBtn.dataset.total = String(nextCount);
              viewCommentsBtn.textContent = `View all ${nextCount} comments`;
              if (nextCount > 3 && viewCommentsBtn.dataset.expanded !== 'true') {
                viewCommentsBtn.classList.remove('hidden');
              }
            }

            if (typeof Toast !== 'undefined') Toast.show('Comment posted!', { type: 'success' });
          } else {
            const err = await res.json();
            throw new Error(err.error || 'Failed to post comment');
          }
        } catch (err) {
          if (typeof Toast !== 'undefined') Toast.show(err.message, { type: 'error' });
        } finally {
          submitBtn.disabled = false;
        }
      };

      submitBtn.addEventListener('click', postComment);
      commentInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') postComment();
      });
    }
  },

  bindFeedPostEvents(container = document) {
    window.Auth?.hydrateAvatarShimmers?.(container);
    const cards = container.querySelectorAll('.feed-post-card');
    cards.forEach(card => this.bindSinglePostEvents(card));
  },

  openShareModal(shareUrl, shareTitle = 'Check out this post on MediaShare!') {
    const modal = document.getElementById('share-modal-overlay');
    if (!modal) {
      navigator.clipboard.writeText(shareUrl).then(() => {
        if (typeof Toast !== 'undefined') Toast.show('Link copied to clipboard!', { type: 'success' });
      });
      return;
    }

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

    const copyBtn = document.getElementById('share-copy-btn');
    if (copyBtn && !copyBtn.dataset.bound) {
      copyBtn.dataset.bound = 'true';
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(urlInput ? urlInput.value : shareUrl).then(() => {
          if (typeof Toast !== 'undefined') Toast.show('Link copied to clipboard!', { type: 'success' });
        });
      });
    }

    const closeBtn = document.getElementById('share-close-btn');
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = 'true';
      closeBtn.addEventListener('click', () => modal.classList.add('hidden'));
    }

    if (!modal.dataset.bound) {
      modal.dataset.bound = 'true';
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
    }

    modal.classList.remove('hidden');
  },

  // -------------------------------------------------------------
  // RIGHT PANEL: RECOMMENDATIONS (FOLLOW SUGGESTIONS)
  // -------------------------------------------------------------
  bindRecommendationsEvents() {
    const refreshBtn = document.getElementById('refreshRecsBtn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        this.loadRecommendations();
      });
    }
  },

  async loadRecommendations() {
    const list = document.getElementById('recommendationsList');
    if (!list) return;

    try {
      const res = await fetch('/api/user/recommendations?limit=5', { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to load recommendations');
      const data = await res.json();
      const recs = data.recommendations || [];

      if (recs.length === 0) {
        list.innerHTML = `
          <div style="text-align: center; padding: 18px 10px; color: var(--dash-text-faint); font-size: 0.85rem;">
            <i class="fas fa-check-circle" style="color: #10b981; margin-bottom: 6px; font-size: 1.2rem; display:block;"></i>
            You are all caught up! Following all active profiles.
          </div>
        `;
        return;
      }

      list.innerHTML = recs.map(rec => {
        const hasCustom = rec.avatar_url && !rec.avatar_url.includes('default.svg') && !rec.avatar_url.includes('placeholder-avatar');
        const avatar = hasCustom ? rec.avatar_url : Auth.getInitialsAvatar(rec.name);
        return `
          <div class="rec-item" data-id="${rec.id}">
            <div class="rec-item-left">
              <img src="${avatar}" alt="${this.escapeHtml(rec.name)}" class="rec-item-avatar" onerror="this.onerror=null;this.src=Auth.getInitialsAvatar('${this.escapeHtml(rec.name).replace(/'/g, "\\'")}')">
              <div class="rec-item-info">
                <h4 class="rec-item-name"><a href="/s/${rec.slug}">${this.escapeHtml(rec.name)}</a></h4>
                <p class="rec-item-sub">${rec.follower_count || 0} followers &bull; ${rec.media_count || 0} media</p>
              </div>
            </div>
            <button type="button" class="btn-rec-follow" data-id="${rec.id}">Follow</button>
          </div>
        `;
      }).join('');

      // Bind follow actions on suggestions
      list.querySelectorAll('.btn-rec-follow').forEach(btn => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.id;
          btn.disabled = true;
          try {
            const res = await fetch(`/api/user/subjects/${id}/follow`, {
              method: 'POST',
              credentials: 'include'
            });
            if (res.ok) {
              btn.classList.add('following');
              btn.textContent = 'Following';
              if (typeof Toast !== 'undefined') Toast.show('Now following! Feed updated.', { type: 'success' });
              // Reload feed & user stats
              this.loadHomeFeed();
              this.loadUserStats();
              // After a short delay, refresh recommendations list
              setTimeout(() => this.loadRecommendations(), 1200);
            }
          } catch (err) {
            console.error('Follow suggestion error:', err);
          } finally {
            btn.disabled = false;
          }
        });
      });

    } catch (err) {
      console.error('Recommendations error:', err);
      list.innerHTML = `
        <div style="text-align: center; padding: 14px; color: var(--dash-text-faint); font-size: 0.82rem;">
          Could not load suggestions.
        </div>
      `;
    }
  },

  // -------------------------------------------------------------
  // TAB 3: USER PAGE SETTINGS & PROFILE MANAGEMENT
  // -------------------------------------------------------------
  bindUserSettingsEvents() {
    // Avatar upload trigger
    const triggerAvatarBtn = document.getElementById('triggerAvatarUploadBtn');
    const avatarFileInput = document.getElementById('avatarFileInput');

    if (triggerAvatarBtn && avatarFileInput) {
      triggerAvatarBtn.addEventListener('click', () => avatarFileInput.click());
      avatarFileInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        await this.uploadUserAvatar(file);
      });
    }

    // Remove avatar
    const removeAvatarBtn = document.getElementById('removeAvatarBtn');
    if (removeAvatarBtn) {
      removeAvatarBtn.addEventListener('click', async () => {
        try {
          const res = await fetch('/api/user/avatar', {
            method: 'DELETE',
            credentials: 'include'
          });
          if (res.ok) {
            if (this.currentUser) this.currentUser.avatar_url = '';
            this.populateUserHeader();
            if (typeof Toast !== 'undefined') Toast.show('Avatar removed, reverted to initials.', { type: 'info' });
          }
        } catch (err) {
          console.error('Remove avatar error:', err);
        }
      });
    }

    // Save profile settings
    const settingsForm = document.getElementById('userSettingsForm');
    const settingsBio = document.getElementById('settingsBio');
    const bioCharCount = document.getElementById('bioCharCount');

    if (settingsBio && bioCharCount) {
      settingsBio.addEventListener('input', () => {
        bioCharCount.textContent = settingsBio.value.length;
      });
    }

    if (settingsForm) {
      settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const displayName = document.getElementById('settingsDisplayName').value.trim();
        const bio = document.getElementById('settingsBio').value.trim();
        const submitBtn = document.getElementById('saveUserSettingsBtn');

        if (displayName.length > 100) {
          if (typeof Toast !== 'undefined') Toast.show('Display name must not exceed 100 characters', { type: 'error' });
          return;
        }
        if (bio.length > 500) {
          if (typeof Toast !== 'undefined') Toast.show('Bio must not exceed 500 characters', { type: 'error' });
          return;
        }

        submitBtn.disabled = true;
        try {
          const res = await fetch('/api/user/me', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ display_name: displayName, bio })
          });

          if (!res.ok) {
            const err = await res.json();
            throw new Error(err.error || 'Failed to update profile');
          }

          const data = await res.json();
          this.currentUser = { ...this.currentUser, ...data.user };
          this.populateUserHeader();

          if (typeof Toast !== 'undefined') {
            Toast.show('Profile settings saved successfully!', { type: 'success' });
          }
        } catch (err) {
          if (typeof Toast !== 'undefined') Toast.show(err.message, { type: 'error' });
        } finally {
          submitBtn.disabled = false;
        }
      });
    }
  },

  async uploadUserAvatar(file) {
    const formData = new FormData();
    formData.append('file', file);

    const triggerBtn = document.getElementById('triggerAvatarUploadBtn');
    if (triggerBtn) triggerBtn.disabled = true;

    try {
      const res = await fetch('/api/user/avatar', {
        method: 'POST',
        credentials: 'include',
        body: formData
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to upload avatar');
      }

      const data = await res.json();
      if (this.currentUser) {
        this.currentUser.avatar_url = data.avatar_url;
      }
      this.populateUserHeader();

      if (typeof Toast !== 'undefined') {
        Toast.show('User picture updated successfully!', { type: 'success' });
      }

    } catch (err) {
      console.error('Avatar upload error:', err);
      if (typeof Toast !== 'undefined') {
        Toast.show(err.message || 'Avatar upload failed', { type: 'error' });
      }
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
    }
  },

  // -------------------------------------------------------------
  // CREATE & MANAGE USER PROFILES (SUBJECTS) FOR MEDIA SHARING
  // -------------------------------------------------------------
  bindProfileManagementEvents() {
    // Open create profile modal
    const openCreateBtn = document.getElementById('openCreateProfileModalBtn');
    const createModal = document.getElementById('modalCreateProfile');
    const closeCreateBtn = document.getElementById('closeCreateProfileModal');
    const cancelCreateBtn = document.getElementById('cancelCreateProfileBtn');
    const createForm = document.getElementById('createProfileForm');

    if (openCreateBtn && createModal) {
      openCreateBtn.addEventListener('click', () => {
        createModal.classList.add('active');
      });
    }

    [closeCreateBtn, cancelCreateBtn].forEach(btn => {
      if (btn && createModal) {
        btn.addEventListener('click', () => createModal.classList.remove('active'));
      }
    });

    if (createForm) {
      createForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('newProfileName').value.trim();
        const bio = document.getElementById('newProfileBio').value.trim();
        const country = document.getElementById('newProfileCountry').value.trim();
        const ageVal = document.getElementById('newProfileAge').value;
        const age = ageVal ? parseInt(ageVal) : null;
        const avatarFile = document.getElementById('newProfileAvatarFile').files[0];
        const submitBtn = document.getElementById('submitCreateProfileBtn');

        if (!name || name.length > 100) {
          if (typeof Toast !== 'undefined') Toast.show('Profile name must be between 1 and 100 characters', { type: 'error' });
          return;
        }
        if (country && !/^[a-zA-Z\s,.'-]{1,100}$/.test(country)) {
          if (typeof Toast !== 'undefined') Toast.show('Country name contains invalid characters', { type: 'error' });
          return;
        }
        if (age !== null && (isNaN(age) || age < 1 || age > 120)) {
          if (typeof Toast !== 'undefined') Toast.show('Age must be between 1 and 120', { type: 'error' });
          return;
        }
        if (bio && bio.length > 500) {
          if (typeof Toast !== 'undefined') Toast.show('Bio must not exceed 500 characters', { type: 'error' });
          return;
        }

        submitBtn.disabled = true;
        try {
          // 1. Create subject
          const res = await fetch('/api/user/subjects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ name, bio, country, age })
          });

          if (!res.ok) {
            const err = await res.json();
            throw new Error(err.error || 'Failed to create profile');
          }

          const data = await res.json();
          const subject = data.subject;

          // 2. Upload avatar if selected
          if (avatarFile && subject && subject.id) {
            const avData = new FormData();
            avData.append('file', avatarFile);
            await fetch(`/api/user/my-subjects/${subject.id}/avatar`, {
              method: 'POST',
              credentials: 'include',
              body: avData
            });
          }

          createModal.classList.remove('active');
          createForm.reset();

          if (typeof Toast !== 'undefined') {
            Toast.show(`Profile "${subject.name}" published to Universal Dashboard!`, { type: 'success' });
          }

          // Refresh profiles list and user stats
          this.loadMyProfiles();
          this.loadUserStats();

        } catch (err) {
          console.error('Create profile error:', err);
          if (typeof Toast !== 'undefined') Toast.show(err.message, { type: 'error' });
        } finally {
          submitBtn.disabled = false;
        }
      });
    }

    // Edit Profile Modal
    const editModal = document.getElementById('modalEditProfile');
    const closeEditBtn = document.getElementById('closeEditProfileModal');
    const cancelEditBtn = document.getElementById('cancelEditProfileBtn');
    const editForm = document.getElementById('editProfileForm');

    [closeEditBtn, cancelEditBtn].forEach(btn => {
      if (btn && editModal) {
        btn.addEventListener('click', () => editModal.classList.remove('active'));
      }
    });

    if (editForm) {
      editForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = document.getElementById('editProfileId').value;
        const name = document.getElementById('editProfileName').value.trim();
        const bio = document.getElementById('editProfileBio').value.trim();
        const country = document.getElementById('editProfileCountry').value.trim();
        const ageVal = document.getElementById('editProfileAge').value;
        const age = ageVal ? parseInt(ageVal) : null;
        const avatarFile = document.getElementById('editProfileAvatarFile').files[0];
        const submitBtn = document.getElementById('submitEditProfileBtn');

        if (!name || name.length > 100) {
          if (typeof Toast !== 'undefined') Toast.show('Profile name must be between 1 and 100 characters', { type: 'error' });
          return;
        }
        if (country && !/^[a-zA-Z\s,.'-]{1,100}$/.test(country)) {
          if (typeof Toast !== 'undefined') Toast.show('Country name contains invalid characters', { type: 'error' });
          return;
        }
        if (age !== null && (isNaN(age) || age < 1 || age > 120)) {
          if (typeof Toast !== 'undefined') Toast.show('Age must be between 1 and 120', { type: 'error' });
          return;
        }
        if (bio && bio.length > 500) {
          if (typeof Toast !== 'undefined') Toast.show('Bio must not exceed 500 characters', { type: 'error' });
          return;
        }

        submitBtn.disabled = true;
        try {
          const res = await fetch(`/api/user/my-subjects/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ name, bio, country, age })
          });

          if (!res.ok) {
            const err = await res.json();
            throw new Error(err.error || 'Failed to update profile');
          }

          if (avatarFile) {
            const avData = new FormData();
            avData.append('file', avatarFile);
            await fetch(`/api/user/my-subjects/${id}/avatar`, {
              method: 'POST',
              credentials: 'include',
              body: avData
            });
          }

          editModal.classList.remove('active');
          if (typeof Toast !== 'undefined') Toast.show('Profile updated successfully!', { type: 'success' });
          this.loadMyProfiles();

        } catch (err) {
          if (typeof Toast !== 'undefined') Toast.show(err.message, { type: 'error' });
        } finally {
          submitBtn.disabled = false;
        }
      });
    }

    // Media Studio Modal
    const studioModal = document.getElementById('modalMediaStudio');
    const closeStudioBtn = document.getElementById('closeMediaStudioModal');
    const mediaDropzone = document.getElementById('mediaDropzone');
    const mediaFileInput = document.getElementById('mediaFileInput');

    if (closeStudioBtn && studioModal) {
      closeStudioBtn.addEventListener('click', () => studioModal.classList.remove('active'));
    }

    if (mediaDropzone && mediaFileInput) {
      mediaDropzone.addEventListener('click', () => mediaFileInput.click());
      mediaDropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        mediaDropzone.classList.add('dragover');
      });
      mediaDropzone.addEventListener('dragleave', () => {
        mediaDropzone.classList.remove('dragover');
      });
      mediaDropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        mediaDropzone.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) {
          this.uploadStudioMedia(e.dataTransfer.files);
        }
      });

      mediaFileInput.addEventListener('change', () => {
        if (mediaFileInput.files.length > 0) {
          this.uploadStudioMedia(mediaFileInput.files);
        }
      });
    }
  },

  async loadMyProfiles() {
    const list = document.getElementById('myProfilesList');
    if (!list) return;

    list.innerHTML = `
      <div style="text-align: center; padding: 30px; color: var(--dash-text-faint);">
        <i class="fas fa-spinner fa-spin"></i> Loading your profiles...
      </div>
    `;

    try {
      const res = await fetch('/api/user/my-subjects', { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to load profiles');
      const data = await res.json();
      const subjects = data.subjects || [];

      if (subjects.length === 0) {
        list.innerHTML = `
          <div style="text-align: center; padding: 40px 20px; background: rgba(0,0,0,0.2); border-radius: var(--dash-radius-lg); border: 1px dashed var(--dash-border);">
            <i class="fas fa-folder-open" style="font-size: 2.2rem; color: var(--dash-text-faint); margin-bottom: 12px; display: block;"></i>
            <h4 style="margin: 0 0 6px;">You haven't created any profiles yet</h4>
            <p style="color: var(--dash-text-muted); font-size: 0.88rem; margin: 0 0 16px;">
              Create your first profile to upload photos and videos that will be listed on the Universal Dashboard!
            </p>
            <button class="btn-create-profile" onclick="document.getElementById('openCreateProfileModalBtn').click()">
              <i class="fas fa-plus-circle"></i> Create First Profile
            </button>
          </div>
        `;
        return;
      }

      list.innerHTML = subjects.map(s => this.renderMyProfileItem(s)).join('');
      window.Auth?.hydrateAvatarShimmers?.(list);
      this.bindMyProfileActions();

    } catch (err) {
      console.error('My profiles error:', err);
      list.innerHTML = `
        <div style="text-align: center; padding: 20px; color: var(--dash-danger);">
          Could not load your profiles.
        </div>
      `;
    }
  },

  renderMyProfileItem(subject) {
    const hasCustom = subject.avatar_url && !subject.avatar_url.includes('default.svg') && !subject.avatar_url.includes('placeholder-avatar');
    const avatar = hasCustom ? subject.avatar_url : Auth.getInitialsAvatar(subject.name);
    const previews = subject.recent_media || [];

    const previewsHtml = previews.length > 0
      ? previews.map(m => `
          <div class="my-profile-thumb-wrap protected-media">
            <img src="${m.thumb_url || m.original_url}" alt="" class="my-profile-thumb">
            ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--xs') : ''}
          </div>
        `).join('')
      : `<span style="font-size: 0.8rem; color: var(--dash-text-faint); margin-top: 6px;">No media uploaded yet. Click "Manage Media" to add photos/videos!</span>`;

    return `
      <div class="my-profile-item" data-id="${subject.id}">
        <div class="my-profile-header">
          <div class="my-profile-left">
            <span class="my-profile-avatar-wrap avatar-loading-box">
              ${window.Auth?.avatarShimmerMarkup?.({ tight: true, small: true }) || ''}
              <img src="${avatar}" alt="${this.escapeHtml(subject.name)}" class="my-profile-avatar avatar-img-reveal" onerror="this.onerror=null;this.src=Auth.getInitialsAvatar('${this.escapeHtml(subject.name).replace(/'/g, "\\'")}')">
            </span>
            <div>
              <h4 class="my-profile-title">
                ${this.escapeHtml(subject.name)}
                <span class="badge-live-universal"><i class="fas fa-globe"></i> Live on Universal Dashboard</span>
              </h4>
              <p class="my-profile-slug">@${this.escapeHtml(subject.slug)} ${subject.country ? `&bull; ${this.escapeHtml(subject.country)}` : ''}</p>
            </div>
          </div>

          <div class="my-profile-stats">
            <span><strong>${subject.media_count || 0}</strong> Media</span>
            <span><strong>${subject.follower_count || 0}</strong> Followers</span>
            <span><strong>${subject.total_likes || 0}</strong> Likes</span>
          </div>

          <div class="my-profile-actions">
            <button type="button" class="btn-manage-media" data-id="${subject.id}" data-name="${this.escapeHtml(subject.name)}">
              <i class="fas fa-photo-video"></i> Manage Media
            </button>
            <button type="button" class="btn-edit-profile" data-id="${subject.id}" data-name="${this.escapeHtml(subject.name)}" data-bio="${this.escapeHtml(subject.bio || '')}" data-country="${this.escapeHtml(subject.country || '')}" data-age="${subject.age || ''}">
              <i class="fas fa-edit"></i> Edit
            </button>
            <a href="/s/${subject.slug}" target="_blank" class="btn-view-profile" title="View Public Page">
              <i class="fas fa-external-link-alt"></i>
            </a>
            <button type="button" class="btn-del-profile" data-id="${subject.id}" data-name="${this.escapeHtml(subject.name)}" title="Delete Profile">
              <i class="fas fa-trash"></i>
            </button>
          </div>
        </div>

        <div class="my-profile-previews">
          ${previewsHtml}
        </div>
      </div>
    `;
  },

  bindMyProfileActions() {
    // Manage Media Button
    document.querySelectorAll('.my-profile-item .btn-manage-media').forEach(btn => {
      btn.addEventListener('click', () => {
        this.openMediaStudio(btn.dataset.id, btn.dataset.name);
      });
    });

    // Edit Profile Button
    document.querySelectorAll('.my-profile-item .btn-edit-profile').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('editProfileId').value = btn.dataset.id;
        document.getElementById('editProfileName').value = btn.dataset.name;
        document.getElementById('editProfileBio').value = btn.dataset.bio;
        document.getElementById('editProfileCountry').value = btn.dataset.country;
        document.getElementById('editProfileAge').value = btn.dataset.age;
        document.getElementById('modalEditProfile').classList.add('active');
      });
    });

    // Delete Profile Button
    document.querySelectorAll('.my-profile-item .btn-del-profile').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const name = btn.dataset.name;
        if (!confirm(`Are you sure you want to delete profile "${name}" and all its shared media? This action cannot be undone.`)) {
          return;
        }

        try {
          const res = await fetch(`/api/user/my-subjects/${id}`, {
            method: 'DELETE',
            credentials: 'include'
          });
          if (res.ok) {
            if (typeof Toast !== 'undefined') Toast.show(`Profile "${name}" deleted.`, { type: 'info' });
            this.loadMyProfiles();
            this.loadUserStats();
          } else {
            const err = await res.json();
            throw new Error(err.error || 'Failed to delete');
          }
        } catch (err) {
          if (typeof Toast !== 'undefined') Toast.show(err.message, { type: 'error' });
        }
      });
    });
  },

  // -------------------------------------------------------------
  // MEDIA STUDIO (UPLOAD & MANAGE MEDIA FOR A SPECIFIC PROFILE)
  // -------------------------------------------------------------
  async openMediaStudio(subjectId, subjectName) {
    this.activeStudioSubjectId = subjectId;
    const modal = document.getElementById('modalMediaStudio');
    const title = document.getElementById('studioModalTitle');
    const subjectIdInput = document.getElementById('studioSubjectId');

    title.innerHTML = `<i class="fas fa-photo-video" style="color: #ec4899;"></i> Media Studio &mdash; ${this.escapeHtml(subjectName)}`;
    subjectIdInput.value = subjectId;
    modal.classList.add('active');

    await this.loadStudioMediaList(subjectId);
  },

  async loadStudioMediaList(subjectId) {
    const grid = document.getElementById('studioMediaGrid');
    const count = document.getElementById('studioMediaCount');
    if (!grid) return;

    grid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 20px;"><i class="fas fa-spinner fa-spin"></i> Loading media...</div>`;

    try {
      const res = await fetch(`/api/user/my-subjects/${subjectId}/media`, { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to load media');
      const data = await res.json();
      const mediaList = data.media || [];

      if (count) count.textContent = mediaList.length;

      if (mediaList.length === 0) {
        grid.innerHTML = `
          <div style="grid-column: 1 / -1; text-align: center; padding: 24px; color: var(--dash-text-faint); font-size: 0.88rem;">
            No media uploaded to this profile yet. Use the dropzone above to add photos or videos!
          </div>
        `;
        return;
      }

      grid.innerHTML = mediaList.map(m => `
        <div class="studio-media-card" data-id="${m.id}">
          <div class="studio-media-thumb-wrap protected-media">
            <img src="${m.thumb_url || m.original_url}" alt="" class="studio-media-thumb">
            ${window.MediaWatermark ? MediaWatermark.renderHtml('media-watermark--sm') : ''}
          </div>
          <div class="studio-media-caption" title="${this.escapeHtml(m.caption || '')}">
            ${this.escapeHtml(m.caption || '(No caption)')}
          </div>
          <div class="studio-media-actions">
            <span style="font-size: 0.72rem; color: var(--dash-text-faint);">
              <i class="fas fa-heart"></i> ${m.like_count || 0}
            </span>
            <button type="button" class="studio-media-delete" data-id="${m.id}" title="Delete media">
              <i class="fas fa-trash"></i>
            </button>
          </div>
        </div>
      `).join('');

      // Bind delete media buttons
      grid.querySelectorAll('.studio-media-delete').forEach(btn => {
        btn.addEventListener('click', async () => {
          const mediaId = btn.dataset.id;
          if (!confirm('Are you sure you want to delete this media item?')) return;

          try {
            const delRes = await fetch(`/api/user/my-subjects/${subjectId}/media/${mediaId}`, {
              method: 'DELETE',
              credentials: 'include'
            });
            if (delRes.ok) {
              if (typeof Toast !== 'undefined') Toast.show('Media deleted.', { type: 'info' });
              this.loadStudioMediaList(subjectId);
              this.loadMyProfiles();
              this.loadUserStats();
            }
          } catch (err) {
            console.error('Delete media error:', err);
          }
        });
      });

    } catch (err) {
      console.error('Error in media studio:', err);
      grid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; color: var(--dash-danger);">Failed to load media.</div>`;
    }
  },

  async uploadStudioMedia(files) {
    if (!this.activeStudioSubjectId || files.length === 0) return;

    const progressBox = document.getElementById('uploadProgressContainer');
    const captionInput = document.getElementById('studioMediaCaption');
    const caption = captionInput ? captionInput.value.trim() : '';

    const formData = new FormData();
    for (let i = 0; i < files.length; i++) {
      formData.append('file', files[i]);
    }
    if (caption) {
      formData.append('caption', caption);
    }

    if (progressBox) progressBox.style.display = 'block';

    try {
      const res = await fetch(`/api/user/my-subjects/${this.activeStudioSubjectId}/media`, {
        method: 'POST',
        credentials: 'include',
        body: formData
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Upload failed');
      }

      const data = await res.json();
      if (captionInput) captionInput.value = '';

      const uploadedCount = data.uploaded ? data.uploaded.length : (data.files?.filter(f => f.success).length || 0);
      const errList = data.errors || [];
      const warnList = data.warnings || [];

      if (typeof Toast !== 'undefined') {
        if (errList.length > 0 && uploadedCount === 0) {
          Toast.show(errList[0].error || 'Media upload failed', { type: 'error' });
        } else if (errList.length > 0) {
          Toast.show(`${uploadedCount} uploaded, ${errList.length} failed: ${errList[0].error || 'Upload error'}`, { type: 'warning' });
        } else if (warnList.length > 0) {
          Toast.show(warnList[0], { type: 'warning' });
        } else {
          Toast.show(`${uploadedCount || 1} media file(s) uploaded and published!`, { type: 'success' });
        }
      }

      await this.loadStudioMediaList(this.activeStudioSubjectId);
      this.loadMyProfiles();
      this.loadUserStats();

    } catch (err) {
      console.error('Media upload error:', err);
      if (typeof Toast !== 'undefined') Toast.show(err.message, { type: 'error' });
    } finally {
      if (progressBox) progressBox.style.display = 'none';
      const fileInput = document.getElementById('mediaFileInput');
      if (fileInput) fileInput.value = '';
    }
  },

  // -------------------------------------------------------------
  // ADMIN NOTIFICATIONS (ONE-WAY MESSAGING)
  // -------------------------------------------------------------
  notificationsPollInterval: null,
  cachedNotifications: [],

  initNotifications() {
    const btn = document.getElementById('dashNotificationBtn');
    const dropdown = document.getElementById('dashNotificationDropdown');
    const markAllBtn = document.getElementById('dashNotifMarkAllBtn');

    if (!btn || !dropdown) return;

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = dropdown.style.display === 'none' || dropdown.classList.contains('hidden');
      dropdown.style.display = isHidden ? 'block' : 'none';
      dropdown.classList.toggle('hidden', !isHidden);
      if (isHidden) {
        this.fetchNotifications();
      }
    });

    document.addEventListener('click', (e) => {
      if (!dropdown.contains(e.target) && !btn.contains(e.target)) {
        dropdown.style.display = 'none';
        dropdown.classList.add('hidden');
      }
    });

    if (markAllBtn) {
      markAllBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await this.markAllNotificationsRead();
      });
    }

    const clearReadBtn = document.getElementById('dashNotifClearReadBtn');
    if (clearReadBtn) {
      clearReadBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await this.clearAllReadNotifications(e);
      });
    }

    // Initial fetch
    this.fetchNotifications();

    // Periodic check every 25 seconds
    if (this.notificationsPollInterval) clearInterval(this.notificationsPollInterval);
    this.notificationsPollInterval = setInterval(() => {
      this.fetchNotifications(true);
    }, 25000);
  },

  async fetchNotifications(silent = false) {
    const badge = document.getElementById('dashNotificationBadge');
    const list = document.getElementById('dashNotificationList');

    try {
      const res = await fetch('/api/user/notifications', { credentials: 'include' });
      if (!res.ok) return;

      const data = await res.json();
      const unreadCount = data.unread_count || 0;
      this.cachedNotifications = data.notifications || [];

      // Update badge
      if (badge) {
        if (unreadCount > 0) {
          badge.textContent = unreadCount > 99 ? '99+' : unreadCount;
          badge.style.display = 'inline-block';
        } else {
          badge.style.display = 'none';
        }
      }

      // If dropdown is open or not silent, render list
      const dropdown = document.getElementById('dashNotificationDropdown');
      if (list && (dropdown.style.display !== 'none' || !silent)) {
        this.renderNotificationsList();
      }
    } catch (err) {
      if (!silent) console.error('Failed to fetch notifications:', err);
    }
  },

  renderNotificationsList() {
    const list = document.getElementById('dashNotificationList');
    if (!list) return;

    if (!this.cachedNotifications || this.cachedNotifications.length === 0) {
      list.innerHTML = `
        <div class="dash-notif-empty">
          <i class="fas fa-bell-slash"></i>
          <p>No notifications yet</p>
        </div>
      `;
      return;
    }

    list.innerHTML = this.cachedNotifications.map(n => `
      <div class="dash-notif-item ${n.is_read ? 'is-read' : 'unread'}" data-id="${n.id}" onclick="Dashboard.markNotificationRead(${n.id})">
        <div class="dash-notif-item-top">
          <div class="dash-notif-item-title">
            ${n.is_read ? '' : '<span class="dash-notif-dot"></span>'}
            <span>${this.escapeHtml(n.title || 'Admin Message')}</span>
          </div>
          <div class="dash-notif-item-actions">
            <span class="dash-notif-item-time">${this.formatDateShort(n.created_at)}</span>
            <button type="button" class="dash-notif-delete-btn" data-id="${n.id}" onclick="Dashboard.deleteNotification(event, ${n.id})" title="Delete notification" aria-label="Delete notification">&times;</button>
          </div>
        </div>
        <div class="dash-notif-item-msg">${this.escapeHtml(n.message)}</div>
      </div>
    `).join('');
  },

  async deleteNotification(e, id) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    try {
      const res = await fetch(`/api/user/notifications/${id}`, {
        method: 'DELETE',
        credentials: 'include'
      });
      if (res.ok) {
        const data = await res.json();
        this.cachedNotifications = this.cachedNotifications.filter(n => n.id !== id);
        const badge = document.getElementById('dashNotificationBadge');
        if (badge) {
          if (data.unread_count > 0) {
            badge.textContent = data.unread_count > 99 ? '99+' : data.unread_count;
            badge.style.display = 'inline-block';
          } else {
            badge.style.display = 'none';
          }
        }
        this.renderNotificationsList();
      }
    } catch (err) {
      console.error('Failed to delete notification:', err);
    }
  },

  async clearAllReadNotifications(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    try {
      const res = await fetch('/api/user/notifications/clear-read', {
        method: 'DELETE',
        credentials: 'include'
      });
      if (res.ok) {
        this.cachedNotifications = this.cachedNotifications.filter(n => !n.is_read);
        this.renderNotificationsList();
        if (typeof Toast !== 'undefined') {
          Toast.show('Read notifications cleared', { type: 'info' });
        }
      }
    } catch (err) {
      console.error('Failed to clear read notifications:', err);
    }
  },

  async markNotificationRead(id) {
    try {
      const res = await fetch(`/api/user/notifications/${id}/read`, {
        method: 'PATCH',
        credentials: 'include'
      });
      if (res.ok) {
        const item = this.cachedNotifications.find(n => n.id === id);
        if (item) item.is_read = 1;
        const data = await res.json();
        const badge = document.getElementById('dashNotificationBadge');
        if (badge) {
          if (data.unread_count > 0) {
            badge.textContent = data.unread_count;
            badge.style.display = 'inline-block';
          } else {
            badge.style.display = 'none';
          }
        }
        this.renderNotificationsList();
      }
    } catch (err) {
      console.error('Failed to mark read:', err);
    }
  },

  async markAllNotificationsRead() {
    try {
      const res = await fetch('/api/user/notifications/read-all', {
        method: 'POST',
        credentials: 'include'
      });
      if (res.ok) {
        this.cachedNotifications.forEach(n => n.is_read = 1);
        const badge = document.getElementById('dashNotificationBadge');
        if (badge) badge.style.display = 'none';
        this.renderNotificationsList();
        if (typeof Toast !== 'undefined') Toast.show('All notifications marked as read', { type: 'success' });
      }
    } catch (err) {
      console.error('Failed to mark all read:', err);
    }
  },

  formatDateShort(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now - d;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  },

  // -------------------------------------------------------------
  // UTILITIES
  // -------------------------------------------------------------
  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  formatCount(num) {
    const val = Number(num) || 0;
    if (val >= 1000000) {
      return (val / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    }
    if (val >= 1000) {
      return (val / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    }
    return val.toString();
  },

  formatTimeAgo(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    const now = new Date();
    const seconds = Math.floor((now - date) / 1000);

    if (seconds < 60) return 'Just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    return date.toLocaleDateString();
  }
};

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  Dashboard.init();
});

window.Dashboard = Dashboard;
