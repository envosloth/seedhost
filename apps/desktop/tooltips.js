/* Shared accessible hover & focus tooltip component.
   Reads `data-hint` (and upgrades native `title` explanations) into one themed viewport-clamped tooltip
   linked via `aria-describedby`, with a ~400 ms hover delay, immediate keyboard focus display, and Esc dismiss. */
'use strict';
(() => {
  const HOVER_DELAY_MS = 400;
  const EDGE_PAD = 8;
  const GAP = 8;
  const TOOLTIP_ID = 'seed-tooltip';
  const KEY = 'seedhost.uiHints';
  const hints = document.getElementById('ui-hints');
  const setupHints = document.getElementById('setup-ui-hints');
  try { hints.checked = localStorage.getItem(KEY) !== 'off'; } catch { /* Keep default. */ }
  function applyHints() {
    document.documentElement.toggleAttribute('data-hints-off', !hints.checked);
    if (setupHints) setupHints.checked = hints.checked;
    hide();
  }
  function saveHints() {
    applyHints();
    try { localStorage.setItem(KEY, hints.checked ? 'on' : 'off'); } catch { /* Session only. */ }
  }
  hints.addEventListener('change', saveHints);
  setupHints?.addEventListener('change', () => { hints.checked = setupHints.checked; saveHints(); });
  document.getElementById('reset-appearance').addEventListener('click', () => {
    hints.checked = true;
    saveHints();
  });

  const tip = document.createElement('div');
  tip.id = TOOLTIP_ID;
  tip.className = 'seed-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.popover = 'manual'; // Top layer, without light-dismiss or taking focus from the dialog.
  tip.hidden = true;
  document.body.append(tip);

  let activeTarget = null;
  let activeMode = null; // 'hover' | 'focus'
  let pendingTarget = null;
  let hoverTimer = null;
  let prevDescribedBy = null;
  let pointerFocus = false;
  let suppressFocusUntil = 0;
  let hoverNeedsMove = false;
  applyHints();

  function hintText(el) {
    if (!(el instanceof Element)) return '';
    // Upgrade legacy `title` attributes cleanly so the browser never paints a second native OS tooltip.
    if (el.hasAttribute('title')) {
      const native = (el.getAttribute('title') || '').trim();
      if (native) el.dataset.nativeHint = native;
      else delete el.dataset.nativeHint;
      // Preserve the name of icon controls whose only accessible text was a title.
      if (native && el.matches('button, a, [role="button"]') && !el.textContent.trim() && !el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby')) {
        el.setAttribute('aria-label', native);
      }
      el.removeAttribute('title');
    }
    return (el.dataset.hint || el.dataset.tooltip || el.dataset.nativeHint || '').trim();
  }

  function findHintTarget(node) {
    let cur = node instanceof Element ? node : node?.parentElement || null;
    while (cur && cur !== document.documentElement) {
      if (cur.matches('[data-hint], [data-tooltip], [data-native-hint], [title]')) {
        if (hintText(cur)) return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function mountHostFor(target) {
    const dialog = target?.closest?.('dialog[open]');
    const host = dialog || document.body;
    if (tip.parentElement !== host) host.append(tip);
  }

  function restoreDescribedBy(el) {
    if (!el || !el.isConnected) return;
    if (prevDescribedBy === null) el.removeAttribute('aria-describedby');
    else el.setAttribute('aria-describedby', prevDescribedBy);
  }

  function clearHoverTimer() {
    if (hoverTimer !== null) { clearTimeout(hoverTimer); hoverTimer = null; }
    pendingTarget = null;
  }

  function hide() {
    clearHoverTimer();
    if (activeTarget) {
      restoreDescribedBy(activeTarget);
      activeTarget = null;
    }
    activeMode = null;
    tip.classList.remove('is-visible');
    if (tip.matches(':popover-open')) tip.hidePopover();
    tip.hidden = true;
  }

  function position(target) {
    const rect = target.getBoundingClientRect();
    if (rect.width < 1 && rect.height < 1) { hide(); return; }
    const tipRect = tip.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    let top = rect.top - tipRect.height - GAP;
    let placement = 'top';
    if (top < EDGE_PAD) {
      top = rect.bottom + GAP;
      placement = 'bottom';
    }
    top = Math.max(EDGE_PAD, Math.min(vh - tipRect.height - EDGE_PAD, top));
    let left = rect.width > 240
      ? rect.left
      : rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(EDGE_PAD, Math.min(vw - tipRect.width - EDGE_PAD, left));
    tip.dataset.placement = placement;
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }

  function show(target, mode) {
    if (!hints.checked || !target?.isConnected) { hide(); return; }
    const text = hintText(target);
    if (!text) { hide(); return; }
    if (activeTarget && activeTarget !== target) restoreDescribedBy(activeTarget);
    if (activeTarget !== target) {
      prevDescribedBy = target.getAttribute('aria-describedby');
      const tokens = prevDescribedBy ? prevDescribedBy.split(/\s+/).filter(Boolean) : [];
      if (!tokens.includes(TOOLTIP_ID)) tokens.push(TOOLTIP_ID);
      target.setAttribute('aria-describedby', tokens.join(' '));
    }
    activeTarget = target;
    activeMode = mode;
    mountHostFor(target);
    if (tip.textContent !== text) tip.textContent = text;
    tip.hidden = false;
    if (!tip.matches(':popover-open')) tip.showPopover();
    position(target);
    tip.classList.add('is-visible');
  }

  // A rerender may set a title under a stationary pointer, even with hints disabled.
  function upgradeTitles(root) {
    if (root.hasAttribute('title')) hintText(root);
    for (const el of root.querySelectorAll('[title]')) hintText(el);
  }
  upgradeTitles(document.body);
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') hintText(record.target);
      else for (const node of record.addedNodes) if (node instanceof Element) upgradeTitles(node);
    }
    if (activeTarget && !activeTarget.isConnected) hide();
  }).observe(document.body, { subtree: true, childList: true, attributeFilter: ['title'] });

  function scheduleHover(target) {
    if (!hints.checked) return;
    if (target === activeTarget && activeMode === 'hover') return;
    if (target === pendingTarget) return;
    clearHoverTimer();
    pendingTarget = target;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      const t = pendingTarget;
      pendingTarget = null;
      if (t && t.isConnected && t.matches(':hover')) show(t, 'hover');
    }, HOVER_DELAY_MS);
  }

  document.addEventListener('pointerover', event => {
    if (!hints.checked || event.pointerType === 'touch' || hoverNeedsMove) return;
    const target = findHintTarget(event.target);
    if (!target) {
      if (activeMode === 'hover') hide();
      else clearHoverTimer();
      return;
    }
    scheduleHover(target);
  }, true);


  document.addEventListener('pointerout', event => {
    if (!activeTarget && !pendingTarget) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (pendingTarget && (!related || !pendingTarget.contains(related))) clearHoverTimer();
    if (activeTarget && activeMode === 'hover' && (!related || !activeTarget.contains(related))) hide();
  }, true);

  document.addEventListener('focusin', event => {
    if (!hints.checked || pointerFocus || performance.now() < suppressFocusUntil) return;
    const target = findHintTarget(event.target);
    clearHoverTimer();
    if (!target) { hide(); return; }
    show(target, 'focus');
  }, true);

  document.addEventListener('focusout', event => {
    if (!activeTarget) return;
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (!next || !activeTarget.contains(next)) hide();
  }, true);

  document.addEventListener('keydown', event => {
    pointerFocus = false;
    if (event.key === 'Escape' && (!tip.hidden || hoverTimer !== null)) {
      if (!tip.hidden) { event.preventDefault(); event.stopPropagation(); }
      hide();
    }
  }, true);

  // Ignore focus caused by a press, including automatic focus as its click opens a dialog.
  document.addEventListener('pointerdown', () => { pointerFocus = true; hide(); }, true);
  document.addEventListener('pointerup', () => { setTimeout(() => { pointerFocus = false; }, 0); }, true);
  document.addEventListener('pointercancel', () => { pointerFocus = false; }, true);
  document.addEventListener('pointermove', () => { hoverNeedsMove = false; }, true);
  // A closed dialog must never leave its hint floating over the page or let the element that
  // appears under a resting pointer pop a fresh hint until the pointer actually moves.
  document.addEventListener('close', event => {
    if (event.target instanceof HTMLDialogElement || event.target.contains(tip)) { hoverNeedsMove = true; suppressFocusUntil = performance.now() + 300; hide(); }
  }, true);
  document.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('dialog[open] button[type="button"], button[aria-haspopup="dialog"]')) hide();
  }, true);
  window.addEventListener('scroll', () => { if (!tip.hidden || hoverTimer !== null) hide(); }, true);
  window.addEventListener('resize', () => { if (!tip.hidden && activeTarget) position(activeTarget); });
  window.addEventListener('blur', hide);
  window.addEventListener('seedhost-page-changed', hide);

  window.seedTooltip = Object.freeze({ hide, refresh: () => { if (!tip.hidden && activeTarget) position(activeTarget); } });
})();
