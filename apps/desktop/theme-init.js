/* Synchronous first-paint appearance bootstrap: applies saved theme/accent/density/depth/motion
   before stylesheets paint so light or custom themes never flash dark on startup. */
'use strict';
(() => {
  try {
    const raw = localStorage.getItem('seedhost.appearance');
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return;
    const root = document.documentElement;
    if (saved.theme === 'dark' || saved.theme === 'light') root.dataset.theme = saved.theme;
    else if (saved.theme === 'system') root.dataset.theme = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    if (['sprout', 'teal', 'ocean', 'violet', 'amber', 'rose'].includes(saved.accent)) root.dataset.accent = saved.accent;
    if (['soft', 'tactile'].includes(saved.depth)) root.dataset.depth = saved.depth;
    if (['comfortable', 'compact'].includes(saved.density)) root.dataset.density = saved.density;
    if (['full', 'reduced'].includes(saved.motion)) root.dataset.motion = saved.motion;
    if (['moss', 'slate', 'ink', 'sand'].includes(saved.background)) root.dataset.background = saved.background;
  } catch { /* Keep default attributes when storage is unavailable. */ }
})();
