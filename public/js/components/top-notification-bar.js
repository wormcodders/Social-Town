/**
 * Top Notification Bar (Dashboard Only)
 * Displays an admin-configured slim banner at the very top of dashboard pages
 * with a cross button to dismiss until the message changes.
 */
(function (window) {
  const DISMISS_STORAGE_KEY = 'dismissed_top_notification_sig';

  function getSignature(message) {
    return 'v1:' + String(message || '').trim();
  }

  function updateOffsetVar(barEl) {
    const visible = barEl && barEl.style.display !== 'none';
    const height = visible ? (barEl.offsetHeight || 34) : 0;
    document.documentElement.style.setProperty('--top-notif-height', `${height}px`);
    document.body?.classList.toggle('has-top-notification-bar', visible);
  }

  const TopNotificationBar = {
    _currentSig: '',
    _resizeBound: false,

    apply(settings) {
      const barEl = document.getElementById('topNotificationBar');
      if (!barEl) {
        document.documentElement.style.setProperty('--top-notif-height', '0px');
        return;
      }

      const enabled = !settings || settings.show_top_notification_bar !== 0;
      const message = typeof settings?.top_notification_message === 'string'
        ? settings.top_notification_message.trim()
        : '';

      if (!enabled || !message) {
        this._currentSig = '';
        barEl.style.display = 'none';
        updateOffsetVar(barEl);
        return;
      }

      const sig = getSignature(message);
      let dismissedSig = '';
      try {
        dismissedSig = localStorage.getItem(DISMISS_STORAGE_KEY) || '';
      } catch (_) {}

      if (dismissedSig === sig) {
        this._currentSig = sig;
        barEl.style.display = 'none';
        updateOffsetVar(barEl);
        return;
      }

      this._currentSig = sig;
      const msgEl = document.getElementById('topNotificationMessage');
      if (msgEl) {
        msgEl.textContent = message;
      }

      const closeBtn = document.getElementById('topNotificationCloseBtn');
      if (closeBtn && !closeBtn.dataset.bound) {
        closeBtn.dataset.bound = 'true';
        closeBtn.addEventListener('click', () => this.dismiss());
      }

      if (!this._resizeBound) {
        this._resizeBound = true;
        window.addEventListener('resize', () => {
          const el = document.getElementById('topNotificationBar');
          if (el && el.style.display !== 'none') {
            updateOffsetVar(el);
          }
        });
      }

      barEl.style.display = 'flex';
      updateOffsetVar(barEl);
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => updateOffsetVar(barEl));
      }
    },

    dismiss() {
      const barEl = document.getElementById('topNotificationBar');
      if (this._currentSig) {
        try {
          localStorage.setItem(DISMISS_STORAGE_KEY, this._currentSig);
        } catch (_) {}
      }
      if (barEl) {
        barEl.style.display = 'none';
      }
      updateOffsetVar(barEl);
    }
  };

  window.TopNotificationBar = TopNotificationBar;
})(window);
