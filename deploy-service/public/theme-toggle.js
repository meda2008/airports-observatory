(function () {
  'use strict';
  var STORAGE_KEY = 'airports_theme';
  var docEl = document.documentElement;
  if (!docEl) return;

  function readSavedTheme() {
    try {
      var v = window.localStorage.getItem(STORAGE_KEY);
      if (v === 'dark' || v === 'light') return v;
    } catch (_) {}
    var prefersDark = Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    return prefersDark ? 'dark' : 'light';
  }

  function syncButton(btn, mode) {
    if (!btn) return;
    btn.textContent = mode === 'dark' ? '浅色' : '深色';
    btn.setAttribute('aria-pressed', String(mode === 'dark'));
    btn.setAttribute('title', mode === 'dark' ? '切换为浅色主题' : '切换为深色主题');
  }

  function applyTheme(mode, persist) {
    var safeMode = mode === 'dark' ? 'dark' : 'light';
    docEl.dataset.theme = safeMode;
    if (persist) {
      try { window.localStorage.setItem(STORAGE_KEY, safeMode); } catch (_) {}
    }
    syncButton(document.getElementById('theme-toggle'), safeMode);
  }

  // Apply immediately before first paint to prevent theme flash across pages
  var initialMode = readSavedTheme();
  docEl.dataset.theme = initialMode;

  function mountToggle() {
    var btn = document.getElementById('theme-toggle');
    if (!btn) {
      var container =
        document.querySelector('.header .main-nav') ||
        document.querySelector('.header .header-actions') ||
        document.querySelector('.header .header-inner') ||
        document.querySelector('.header');
      if (!container) return;
      btn = document.createElement('button');
      btn.id = 'theme-toggle';
      btn.className = 'theme-toggle';
      btn.type = 'button';
      btn.setAttribute('aria-label', '切换明暗主题');
      container.appendChild(btn);
    }
    syncButton(btn, docEl.dataset.theme || initialMode);
    if (btn.dataset.themeBound === '1') return;
    btn.dataset.themeBound = '1';
    btn.addEventListener('click', function () {
      var next = docEl.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next, true);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountToggle, { once: true });
  } else {
    mountToggle();
  }

  window.addEventListener('storage', function (event) {
    if (event.key === STORAGE_KEY && (event.newValue === 'dark' || event.newValue === 'light')) {
      applyTheme(event.newValue, false);
    }
  });
})();
