(function () {
  'use strict';
  var KEY = 'vigorai_theme';
  var root = document.documentElement;
  function getInitial() {
    try {
      var s = localStorage.getItem(KEY);
      if (s === 'dark' || s === 'light') return s;
    } catch (_) {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function apply(mode, save) {
    var m = mode === 'dark' ? 'dark' : 'light';
    root.dataset.theme = m;
    if (save) { try { localStorage.setItem(KEY, m); } catch (_) {} }
    var btn = document.getElementById('theme-toggle');
    if (btn) {
      btn.textContent = m === 'dark' ? '浅色' : '深色';
      btn.setAttribute('aria-pressed', String(m === 'dark'));
    }
  }
  root.dataset.theme = getInitial();
  function bind() {
    var btn = document.getElementById('theme-toggle');
    if (!btn) return;
    apply(root.dataset.theme, false);
    btn.addEventListener('click', function () {
      apply(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();
  window.addEventListener('storage', function (e) { if (e.key === KEY && (e.newValue === 'dark' || e.newValue === 'light')) apply(e.newValue); });
})();
