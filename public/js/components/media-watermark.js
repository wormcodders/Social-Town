/**
 * Site-Name Media Watermark Utility
 * Renders a bottom-left watermark displaying the site name (app_name)
 * configured in Admin UI Settings across all media frames.
 */
(function (window) {
  function readCachedAppName() {
    try {
      const raw = localStorage.getItem('ui_settings');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.app_name === 'string' && parsed.app_name.trim()) {
          return parsed.app_name.trim();
        }
      }
    } catch (_) {}
    return 'MediaShare';
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeVariant(variant) {
    if (!variant || typeof variant !== 'string') return '';
    return variant
      .split(/\s+/)
      .filter(cls => /^[a-z0-9_-]{2,40}$/i.test(cls))
      .join(' ');
  }

  const MediaWatermark = {
    _siteName: readCachedAppName(),
    _fetchPromise: null,
    _fetchedFromServer: false,

    getSiteName() {
      const name = String(this._siteName || '').trim();
      return name || 'MediaShare';
    },

    setSiteName(name) {
      const clean = typeof name === 'string' && name.trim() ? name.trim() : 'MediaShare';
      this._siteName = clean;
      this.refreshAll();
    },

    refreshAll() {
      if (typeof document === 'undefined') return;
      const label = this.getSiteName();
      document.querySelectorAll('.media-watermark').forEach(el => {
        if (el.textContent !== label) {
          el.textContent = label;
        }
      });
    },

    renderHtml(variant = '') {
      const extraClass = sanitizeVariant(variant);
      const cls = extraClass ? `media-watermark ${extraClass}` : 'media-watermark';
      return `<div class="${cls}" aria-hidden="true">${escapeHtml(this.getSiteName())}</div>`;
    },

    ensure(container, variant = '') {
      if (!container || typeof document === 'undefined') return null;
      let existing = container.querySelector(':scope > .media-watermark') || container.querySelector('.media-watermark');
      if (!existing) {
        existing = document.createElement('div');
        existing.setAttribute('aria-hidden', 'true');
        container.appendChild(existing);
      }
      const extraClass = sanitizeVariant(variant);
      existing.className = extraClass ? `media-watermark ${extraClass}` : 'media-watermark';
      existing.textContent = this.getSiteName();
      return existing;
    },

    async loadFromServer(force = false) {
      if (this._fetchedFromServer && !force) {
        return this.getSiteName();
      }
      if (this._fetchPromise && !force) {
        return this._fetchPromise;
      }

      this._fetchPromise = (async () => {
        try {
          const res = await fetch('/api/public/ui-settings', { credentials: 'include' });
          if (res.ok) {
            const data = await res.json();
            if (data && data.settings) {
              this._fetchedFromServer = true;
              if (data.settings.app_name) {
                this.setSiteName(data.settings.app_name);
              }
              try {
                localStorage.setItem('ui_settings', JSON.stringify(data.settings));
              } catch (_) {}
            }
          }
        } catch (_) {
          // Keep cached/default name silently on network failure
        } finally {
          this._fetchPromise = null;
        }
        return this.getSiteName();
      })();

      return this._fetchPromise;
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e) => {
      if (e.key === 'ui_settings' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed && parsed.app_name) {
            MediaWatermark.setSiteName(parsed.app_name);
          }
        } catch (_) {}
      }
    });

    if (typeof document !== 'undefined') {
      const scheduleAutoFetch = () => {
        setTimeout(() => {
          if (!MediaWatermark._fetchedFromServer && !MediaWatermark._fetchPromise) {
            MediaWatermark.loadFromServer();
          }
        }, 120);
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', scheduleAutoFetch);
      } else {
        scheduleAutoFetch();
      }
    }
  }

  window.MediaWatermark = MediaWatermark;
})(window);
