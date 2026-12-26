/**
 * Shared Face & Image Search Controller
 * Used on both Global Home (/) and User Dashboard (/dashboard)
 * Supports file browse, drag & drop, Ctrl+V paste, Deep Search fallback highlight,
 * and match percentage badges rendered above each profile tile.
 */
(function (window) {
  function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    const div = document.createElement('div');
    div.textContent = String(text);
    return div.innerHTML;
  }

  function extractImageFromDataTransfer(dataTransfer) {
    if (!dataTransfer) return null;
    if (dataTransfer.files && dataTransfer.files.length > 0) {
      for (const file of dataTransfer.files) {
        if (file && (!file.type || file.type.startsWith('image/'))) {
          return file;
        }
      }
    }
    if (dataTransfer.items) {
      for (const item of dataTransfer.items) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) return f;
        }
      }
    }
    return null;
  }

  class FaceSearchController {
    constructor(options = {}) {
      this.endpoint = options.endpoint || '/api/public/subjects/face-search';
      this.statusContainerId = options.statusContainerId || 'faceSearchStatusBar';
      this.triggerSelectors = Array.isArray(options.triggerSelectors) ? options.triggerSelectors : [];
      this.pasteInputSelectors = Array.isArray(options.pasteInputSelectors) ? options.pasteInputSelectors : [];
      this.getFilters = typeof options.getFilters === 'function' ? options.getFilters : () => ({});
      this.onLoading = typeof options.onLoading === 'function' ? options.onLoading : () => {};
      this.onResults = typeof options.onResults === 'function' ? options.onResults : () => {};
      this.onError = typeof options.onError === 'function' ? options.onError : () => {};
      this.onClear = typeof options.onClear === 'function' ? options.onClear : () => {};

      this.isActive = false;
      this.isLoading = false;
      this.searchId = null;
      this.deepSearch = false;
      this.suggestDeepSearch = false;
      this.hasStrongMatch = false;
      this.faceCount = 1;
      this.lastTotal = 0;
      this.currentFile = null;
      this.previewUrl = null;
      this.modalEl = null;
      this.modalOpen = false;
      this.abortController = null;

      this._boundModalPaste = this._handleModalPaste.bind(this);
      this._boundEscape = this._handleEscape.bind(this);
      this._init();
    }

    _init() {
      this._ensureModal();
      this._bindTriggers();
      this._bindDirectPasteInputs();
    }

    _ensureModal() {
      const existing = document.getElementById('faceSearchModalOverlay');
      if (existing) {
        this.modalEl = existing;
        return;
      }

      const overlay = document.createElement('div');
      overlay.id = 'faceSearchModalOverlay';
      overlay.className = 'face-search-modal-overlay hidden';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'faceSearchModalTitle');
      overlay.innerHTML = `
        <div class="face-search-modal">
          <div class="face-search-modal-header">
            <div class="face-search-modal-title-wrap">
              <span class="face-search-modal-icon"><i class="fas fa-camera"></i></span>
              <div>
                <h3 id="faceSearchModalTitle">Search by Face or Image</h3>
                <p class="face-search-modal-sub">Find matching profiles using saved face embeddings</p>
              </div>
            </div>
            <button type="button" class="face-search-modal-close" id="faceSearchModalCloseBtn" aria-label="Close face search">
              <i class="fas fa-times"></i>
            </button>
          </div>

          <div class="face-search-dropzone" id="faceSearchDropzone" tabindex="0" role="button" aria-label="Upload, drop, or paste a face image">
            <input type="file" id="faceSearchFileInput" accept="image/*" hidden>
            <div class="face-search-dropzone-empty" id="faceSearchDropEmpty">
              <div class="face-search-drop-icon"><i class="fas fa-cloud-upload-alt"></i></div>
              <p class="face-search-drop-title">Drop an image here, click to browse, or press <kbd>Ctrl</kbd>+<kbd>V</kbd></p>
              <span class="face-search-drop-hint">Supports JPG, PNG, WebP, GIF, HEIC up to 10 MB</span>
            </div>
            <div class="face-search-dropzone-preview hidden" id="faceSearchDropPreview">
              <img id="faceSearchModalPreviewImg" src="" alt="Selected query face">
              <div class="face-search-dropzone-preview-meta">
                <span id="faceSearchModalFileName">query.jpg</span>
                <button type="button" class="face-search-change-btn" id="faceSearchChangeBtn">Choose another photo</button>
              </div>
            </div>
          </div>

          <div class="face-search-modal-error hidden" id="faceSearchModalError" role="alert"></div>

          <div class="face-search-modal-footer">
            <button type="button" class="face-search-btn-secondary" id="faceSearchCancelBtn">Cancel</button>
            <button type="button" class="face-search-btn-primary" id="faceSearchSubmitBtn" disabled>
              <i class="fas fa-search"></i>
              <span>Search Matching Profiles</span>
            </button>
          </div>
        </div>
      `;

      document.body.appendChild(overlay);
      this.modalEl = overlay;

      const fileInput = overlay.querySelector('#faceSearchFileInput');
      const dropzone = overlay.querySelector('#faceSearchDropzone');
      const closeBtn = overlay.querySelector('#faceSearchModalCloseBtn');
      const cancelBtn = overlay.querySelector('#faceSearchCancelBtn');
      const changeBtn = overlay.querySelector('#faceSearchChangeBtn');
      const submitBtn = overlay.querySelector('#faceSearchSubmitBtn');

      closeBtn?.addEventListener('click', () => this.closeModal());
      cancelBtn?.addEventListener('click', () => this.closeModal());
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay && !this.isLoading) {
          this.closeModal();
        }
      });

      dropzone?.addEventListener('click', (e) => {
        if (e.target.closest('#faceSearchChangeBtn')) return;
        fileInput?.click();
      });

      dropzone?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput?.click();
        }
      });

      changeBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput?.click();
      });

      fileInput?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) {
          this._stageFileInModal(file);
        }
        e.target.value = '';
      });

      ['dragenter', 'dragover'].forEach((evt) => {
        dropzone?.addEventListener(evt, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.add('drag-over');
        });
      });

      ['dragleave', 'drop'].forEach((evt) => {
        dropzone?.addEventListener(evt, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.remove('drag-over');
        });
      });

      dropzone?.addEventListener('drop', (e) => {
        const file = extractImageFromDataTransfer(e.dataTransfer);
        if (file) {
          this._stageFileInModal(file);
        } else {
          this._showModalError('Please drop a valid image file (JPG, PNG, WebP, GIF).');
        }
      });

      submitBtn?.addEventListener('click', () => {
        if (!this._stagedFile || this.isLoading) return;
        this.runWithFile(this._stagedFile, { deepSearch: false, fromModal: true });
      });
    }

    _bindTriggers() {
      this.triggerSelectors.forEach((sel) => {
        document.querySelectorAll(sel).forEach((btn) => {
          if (btn.dataset.faceBound) return;
          btn.dataset.faceBound = 'true';
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.openModal();
          });
        });
      });
    }

    _bindDirectPasteInputs() {
      this.pasteInputSelectors.forEach((sel) => {
        document.querySelectorAll(sel).forEach((input) => {
          if (input.dataset.facePasteBound) return;
          input.dataset.facePasteBound = 'true';
          input.addEventListener('paste', (e) => {
            const file = extractImageFromDataTransfer(e.clipboardData);
            if (file) {
              e.preventDefault();
              this.runWithFile(file, { deepSearch: false, fromModal: false });
            }
          });
        });
      });
    }

    openModal() {
      if (!this.modalEl) return;
      this.modalOpen = true;
      this._hideModalError();
      this.modalEl.classList.remove('hidden');
      document.addEventListener('paste', this._boundModalPaste);
      document.addEventListener('keydown', this._boundEscape);
    }

    closeModal() {
      if (!this.modalEl) return;
      this.modalOpen = false;
      this.modalEl.classList.add('hidden');
      document.removeEventListener('paste', this._boundModalPaste);
      document.removeEventListener('keydown', this._boundEscape);
    }

    _handleEscape(e) {
      if (e.key === 'Escape' && this.modalOpen && !this.isLoading) {
        this.closeModal();
      }
    }

    _handleModalPaste(e) {
      if (!this.modalOpen || this.isLoading) return;
      const file = extractImageFromDataTransfer(e.clipboardData);
      if (file) {
        e.preventDefault();
        this._stageFileInModal(file);
      }
    }

    _stageFileInModal(file) {
      this._hideModalError();
      this._stagedFile = file;
      const emptyEl = this.modalEl.querySelector('#faceSearchDropEmpty');
      const prevEl = this.modalEl.querySelector('#faceSearchDropPreview');
      const imgEl = this.modalEl.querySelector('#faceSearchModalPreviewImg');
      const nameEl = this.modalEl.querySelector('#faceSearchModalFileName');
      const submitBtn = this.modalEl.querySelector('#faceSearchSubmitBtn');

      if (this._stagedPreviewUrl) {
        URL.revokeObjectURL(this._stagedPreviewUrl);
      }
      this._stagedPreviewUrl = URL.createObjectURL(file);

      if (imgEl) imgEl.src = this._stagedPreviewUrl;
      if (nameEl) nameEl.textContent = file.name || 'Pasted image';
      emptyEl?.classList.add('hidden');
      prevEl?.classList.remove('hidden');
      if (submitBtn) submitBtn.disabled = false;
    }

    _showModalError(msg) {
      const errEl = this.modalEl?.querySelector('#faceSearchModalError');
      if (!errEl) return;
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }

    _hideModalError() {
      const errEl = this.modalEl?.querySelector('#faceSearchModalError');
      if (!errEl) return;
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }

    _setModalSubmitting(submitting) {
      const submitBtn = this.modalEl?.querySelector('#faceSearchSubmitBtn');
      const cancelBtn = this.modalEl?.querySelector('#faceSearchCancelBtn');
      if (submitBtn) {
        submitBtn.disabled = submitting || !this._stagedFile;
        submitBtn.innerHTML = submitting
          ? '<i class="fas fa-spinner fa-spin"></i><span>Analyzing Face...</span>'
          : '<i class="fas fa-search"></i><span>Search Matching Profiles</span>';
      }
      if (cancelBtn) cancelBtn.disabled = submitting;
    }

    _setPreviewUrlFromFile(file) {
      if (this.previewUrl && this.previewUrl !== this._stagedPreviewUrl) {
        URL.revokeObjectURL(this.previewUrl);
      }
      this.previewUrl = URL.createObjectURL(file);
    }

    async runWithFile(file, { deepSearch = false, fromModal = false } = {}) {
      if (!file) return;
      this.currentFile = file;
      this.searchId = null;
      this.deepSearch = Boolean(deepSearch);
      this._setPreviewUrlFromFile(file);

      const filters = this.getFilters() || {};
      const formData = new FormData();
      formData.append('image', file, file.name || 'query.jpg');
      formData.append('deepSearch', String(this.deepSearch));
      if (filters.country) formData.append('country', filters.country);
      if (filters.ageGroup) formData.append('ageGroup', filters.ageGroup);

      await this._executeFetch({
        isUpload: true,
        fromModal,
        fetchOptions: {
          method: 'POST',
          credentials: 'include',
          body: formData,
        },
      });
    }

    async rerunWithCurrentState({ deepSearch = this.deepSearch } = {}) {
      if (!this.isActive) return;
      this.deepSearch = Boolean(deepSearch);
      const filters = this.getFilters() || {};

      if (this.searchId) {
        const ok = await this._executeFetch({
          isUpload: false,
          fromModal: false,
          fetchOptions: {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              searchId: this.searchId,
              deepSearch: this.deepSearch,
              country: filters.country || '',
              ageGroup: filters.ageGroup || '',
            }),
          },
          allowExpiredFallback: Boolean(this.currentFile),
        });
        if (ok === 'SESSION_EXPIRED' && this.currentFile) {
          await this.runWithFile(this.currentFile, { deepSearch: this.deepSearch, fromModal: false });
        }
      } else if (this.currentFile) {
        await this.runWithFile(this.currentFile, { deepSearch: this.deepSearch, fromModal: false });
      }
    }

    async _executeFetch({ isUpload, fromModal, fetchOptions, allowExpiredFallback = false }) {
      if (this.abortController) {
        this.abortController.abort();
      }
      this.abortController = new AbortController();
      this.isLoading = true;
      if (fromModal) {
        this._hideModalError();
        this._setModalSubmitting(true);
      }
      this.onLoading(true, { deepSearch: this.deepSearch });

      try {
        const res = await fetch(this.endpoint, {
          ...fetchOptions,
          signal: this.abortController.signal,
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          if (allowExpiredFallback && data.code === 'SEARCH_SESSION_EXPIRED') {
            return 'SESSION_EXPIRED';
          }
          const errMsg = data.error || `Face search failed (HTTP ${res.status})`;
          if (fromModal) {
            this._showModalError(errMsg);
          } else if (window.Toast) {
            Toast.show(errMsg, { type: 'error' });
          }
          this.onError(errMsg, data);
          return false;
        }

        this.isActive = true;
        this.searchId = data.searchId || this.searchId;
        this.deepSearch = Boolean(data.deepSearch);
        this.hasStrongMatch = Boolean(data.hasStrongMatch);
        this.suggestDeepSearch = Boolean(data.suggestDeepSearch);
        this.faceCount = Number(data.faceCount || 1);
        this.lastTotal = Number(data.total ?? (data.subjects?.length || 0));

        if (fromModal) {
          this.closeModal();
        }

        this.renderStatusBar();
        this._syncTriggerActiveState(true);
        this.onResults(data);
        return true;
      } catch (err) {
        if (err.name === 'AbortError') return false;
        const msg = err.message || 'Network error during face search.';
        if (fromModal) {
          this._showModalError(msg);
        } else if (window.Toast) {
          Toast.show(msg, { type: 'error' });
        }
        this.onError(msg, {});
        return false;
      } finally {
        this.isLoading = false;
        if (fromModal) {
          this._setModalSubmitting(false);
        }
        this.onLoading(false, { deepSearch: this.deepSearch });
      }
    }

    renderStatusBar() {
      const bar = document.getElementById(this.statusContainerId);
      if (!bar) return;

      if (!this.isActive) {
        bar.innerHTML = '';
        bar.classList.add('hidden');
        return;
      }

      const summaryText = this.lastTotal > 0
        ? `Found <strong>${this.lastTotal}</strong> matching profile${this.lastTotal === 1 ? '' : 's'} (highest match first)`
        : 'No matching profiles found above 45% similarity';

      const multiFaceNote = this.faceCount > 1
        ? `<span class="face-search-note"><i class="fas fa-users"></i> ${this.faceCount} faces detected — matching primary face</span>`
        : '';

      const showDeepToggle = this.suggestDeepSearch || this.deepSearch;
      const highlightCls = this.suggestDeepSearch ? 'deep-search-highlight' : '';
      const deepPromptText = this.suggestDeepSearch
        ? '<span class="deep-search-badge-hint">No 60%+ avatar match — Enable Deep Search to scan all gallery photos</span>'
        : '<span class="deep-search-sub-hint">Scanning avatars &amp; all gallery photos</span>';

      const deepToggleHtml = showDeepToggle
        ? `
            <label class="deep-search-toggle ${highlightCls}" for="faceSearchDeepToggle">
              <input type="checkbox" id="faceSearchDeepToggle" ${this.deepSearch ? 'checked' : ''}>
              <span class="deep-search-toggle-text">
                <strong><i class="fas fa-layer-group"></i> Deep Search</strong>
                ${deepPromptText}
              </span>
            </label>
          `
        : '';

      bar.classList.remove('hidden');
      bar.innerHTML = `
        <div class="face-search-status-inner">
          <div class="face-search-query-chip">
            ${this.previewUrl ? `<img src="${this.previewUrl}" alt="Query face" class="face-search-chip-thumb">` : ''}
            <div class="face-search-chip-meta">
              <div class="face-search-chip-title">
                <i class="fas fa-camera"></i>
                <span>${summaryText}</span>
              </div>
              <div class="face-search-chip-sub">
                <span class="face-search-mode-tag">${this.deepSearch ? 'Deep Search (Avatars + Gallery)' : 'Avatar Search'}</span>
                ${multiFaceNote}
              </div>
            </div>
          </div>

          <div class="face-search-status-actions">
            ${deepToggleHtml}

            <button type="button" class="face-search-reupload-btn" id="faceSearchReuploadBtn" title="Search another photo">
              <i class="fas fa-camera"></i> New Photo
            </button>

            <button type="button" class="face-search-clear-btn" id="faceSearchClearBtn" title="Clear face search">
              <i class="fas fa-times"></i> Clear
            </button>
          </div>
        </div>
      `;

      bar.querySelector('#faceSearchDeepToggle')?.addEventListener('change', (e) => {
        this.rerunWithCurrentState({ deepSearch: Boolean(e.target.checked) });
      });

      bar.querySelector('#faceSearchReuploadBtn')?.addEventListener('click', () => {
        this.openModal();
      });

      bar.querySelector('#faceSearchClearBtn')?.addEventListener('click', () => {
        this.clear({ triggerCallback: true });
      });
    }

    _syncTriggerActiveState(active) {
      this.triggerSelectors.forEach((sel) => {
        document.querySelectorAll(sel).forEach((btn) => {
          btn.classList.toggle('active', Boolean(active));
        });
      });
    }

    clear({ triggerCallback = false } = {}) {
      const wasActive = this.isActive;
      if (this.abortController) {
        this.abortController.abort();
        this.abortController = null;
      }
      this.isActive = false;
      this.isLoading = false;
      this.searchId = null;
      this.deepSearch = false;
      this.suggestDeepSearch = false;
      this.hasStrongMatch = false;
      this.faceCount = 1;
      this.lastTotal = 0;
      this.currentFile = null;
      if (this.previewUrl && this.previewUrl !== this._stagedPreviewUrl) {
        URL.revokeObjectURL(this.previewUrl);
      }
      this.previewUrl = null;
      this.renderStatusBar();
      this._syncTriggerActiveState(false);

      if (triggerCallback && wasActive) {
        this.onClear();
      }
    }

    static wrapTileWithMatchHeader(cardHtml, subject) {
      const pct = Number(subject?.face_match_percent);
      if (!Number.isFinite(pct)) return cardHtml;
      const formattedPct = pct.toFixed(1).replace(/\.0$/, '');
      const tierCls = pct >= 75
        ? 'match-tier-high'
        : pct >= 60
          ? 'match-tier-good'
          : 'match-tier-possible';
      const sourceBadge = subject?.face_match_source === 'media'
        ? '<span class="face-match-source-pill" title="Best match found in profile gallery"><i class="fas fa-images"></i> Gallery</span>'
        : '';

      return `
        <div class="face-match-tile-wrap">
          <div class="face-match-header-bar ${tierCls}">
            <span class="face-match-pct">
              <i class="fas fa-check-circle"></i> ${escapeHtml(formattedPct)}% Match
            </span>
            ${sourceBadge}
          </div>
          ${cardHtml}
        </div>
      `;
    }
  }

  window.FaceSearchController = FaceSearchController;
})(window);
