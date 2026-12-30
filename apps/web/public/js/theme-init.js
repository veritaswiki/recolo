/**
 * Synchronous zero-flash theme, language, motion, and pane-width hydration.
 * Loaded externally from 'self' before stylesheets so strict `script-src 'self'` CSP holds.
 */
(() => {
  try {
    const raw = localStorage.getItem('recolo.web.prefs.v1');
    const prefs = raw ? JSON.parse(raw) : null;
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = prefs && (prefs.theme === 'dark' || prefs.theme === 'light')
      ? prefs.theme
      : (prefersDark ? 'dark' : 'light');
    const lang = prefs && prefs.lang === 'en' ? 'en' : 'zh';
    const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const reduced = prefs && typeof prefs.reducedMotion === 'boolean' ? prefs.reducedMotion : prefersReduced;
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.lang = lang === 'en' ? 'en' : 'zh-Hans';
    root.dataset.motion = reduced ? 'reduced' : 'normal';
    if (prefs && Number.isFinite(prefs.sidebarWidth)) {
      root.style.setProperty('--sidebar-w', Math.max(196, Math.min(340, prefs.sidebarWidth)) + 'px');
    }
    if (prefs && Number.isFinite(prefs.inspectorWidth)) {
      root.style.setProperty('--inspector-w', Math.max(280, Math.min(480, prefs.inspectorWidth)) + 'px');
    }
  } catch (_err) {
    /* ignore storage errors in restricted contexts */
  }
})();
