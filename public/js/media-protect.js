/**
 * Media Protection Utility
 * Prevents unauthorized downloading and casual devtools inspection of media assets.
 */
(function() {
  // Disable right-click context menu globally or on media elements
  document.addEventListener('contextmenu', function(e) {
    const target = e.target;
    if (
      target.tagName === 'IMG' ||
      target.tagName === 'VIDEO' ||
      target.tagName === 'CANVAS' ||
      target.closest('.media-shield') ||
      target.closest('.ig-media-tile') ||
      target.closest('.post-thumb') ||
      target.closest('.preview-thumb') ||
      target.closest('.lightbox-media-wrap') ||
      target.closest('#lightbox') ||
      target.closest('.protected-media')
    ) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
  }, { capture: true });

  // Disable dragging on all images and media
  document.addEventListener('dragstart', function(e) {
    if (
      e.target.tagName === 'IMG' ||
      e.target.tagName === 'VIDEO' ||
      e.target.tagName === 'CANVAS' ||
      e.target.closest('.media-shield')
    ) {
      e.preventDefault();
      return false;
    }
  }, { capture: true });

  // Disable inspect / save keyboard shortcuts
  document.addEventListener('keydown', function(e) {
    // F12
    if (e.key === 'F12' || e.keyCode === 123) {
      e.preventDefault();
      return false;
    }
    // Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+Shift+C (DevTools)
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'I' || e.key === 'i' || e.key === 'J' || e.key === 'j' || e.key === 'C' || e.key === 'c')) {
      e.preventDefault();
      return false;
    }
    // Ctrl+U (View source)
    if ((e.ctrlKey || e.metaKey) && (e.key === 'u' || e.key === 'U')) {
      e.preventDefault();
      return false;
    }
    // Ctrl+S (Save page)
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      return false;
    }
  });

  // Long tap prevention on mobile touch devices
  let touchTimer = null;
  document.addEventListener('touchstart', function(e) {
    const target = e.target;
    if (target.tagName === 'IMG' || target.tagName === 'VIDEO' || target.closest('.media-shield') || target.closest('.protected-media')) {
      touchTimer = setTimeout(function() {
        // Prevent default callout
      }, 500);
    }
  }, { passive: true });

  document.addEventListener('touchend', function() {
    if (touchTimer) clearTimeout(touchTimer);
  }, { passive: true });
})();
