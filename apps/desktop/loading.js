/* Local presentation only. Busy feedback never grants authority or replaces backend readback. */
'use strict';
(() => {
  const pending = new Map();
  const globalStatus = document.getElementById('action-loading');
  function makeStatus() {
    const row = globalStatus.cloneNode(true);
    row.removeAttribute('id');
    row.dataset.loadingContext = 'dialog';
    return row;
  }
  let detailText = null;
  function paint(row, entries) {
    row.hidden = entries.length === 0;
    // The backend can name a long sub-step (updating Fabric Loader): it replaces the generic label while it runs.
    const label = (row === globalStatus && detailText) || entries.at(-1)?.label || '';
    const text = entries.length > 1 ? `${label} (${entries.length} tasks in progress)` : label;
    const caption = row.querySelector('.loading-label');
    if (caption.textContent !== text) caption.textContent = text;
  }
  function render() {
    const entries = [...pending.values()];
    paint(globalStatus, entries);
    for (const dialog of document.querySelectorAll('dialog')) {
      let row = dialog.querySelector('[data-loading-context="dialog"]');
      const relevant = dialog.open ? entries.filter(entry => entry.dialog === dialog) : [];
      if (relevant.length && !row) {
        row = makeStatus();
        // Keep the setup rail/content grid intact; account dialogs use their ordinary flow.
        (dialog.querySelector('.setup-main') || dialog).prepend(row);
      }
      if (row) paint(row, relevant);
    }
  }
  function begin(label) {
    const token = Symbol('loading');
    const dialog = document.activeElement?.closest('dialog[open]') || [...document.querySelectorAll('dialog[open]')].at(-1) || null;
    pending.set(token, {label: String(label || 'Working…'), dialog});
    render();
    return () => { if (pending.delete(token)) render(); };
  }
  // A native modal makes background status inert; its own progress stays inside the top layer.
  const observer = new MutationObserver(render);
  for (const dialog of document.querySelectorAll('dialog')) observer.observe(dialog, {attributes:true, attributeFilter:['open']});
  async function run(label, work) {
    const finish = begin(label);
    try { return await work(); } finally { finish(); }
  }
  function detail(text) {
    const next = typeof text === 'string' && text ? text : null;
    if (next === detailText) return;
    detailText = next;
    render();
  }
  window.seedLoading = Object.freeze({begin, run, detail});

  function showToast(message, kind = 'info', durationMs = 3000, sound) {
    const text = typeof message === 'string' ? message.trim() : '';
    const stack = document.getElementById('toast-stack');
    if (!text || !stack) return;
    // A shown result is also heard, through the central table in sounds.js: success and error toasts by default;
    // a caller may name another action or pass null when it already played the cue for the same event.
    const cueAction = sound === undefined ? (kind === 'error' ? 'errorShown' : kind === 'success' ? 'successShown' : null) : sound;
    if (cueAction) window.seedSounds?.action(cueAction);
    const toast = document.createElement('div');
    toast.className = `toast toast-${kind}`;
    toast.textContent = text;
    stack.append(toast);
    while (stack.children.length > 4) stack.firstElementChild?.remove();
    const reduced = document.documentElement.dataset.motion === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => {
      toast.classList.add('is-leaving');
      setTimeout(() => toast.remove(), reduced ? 0 : 200);
    }, Math.max(1200, durationMs));
  }
  window.seedToast = showToast;
})();
