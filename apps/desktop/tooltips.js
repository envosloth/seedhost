/* Shared accessible hover & focus tooltip component.
   Reads `data-hint` (and upgrades native `title` explanations) into one themed viewport-clamped tooltip
   linked via `aria-describedby`, with a ~400 ms hover delay, immediate keyboard focus display, and Esc dismiss. */
'use strict';
(() => {
  const HOVER_DELAY_MS = 400;
  const EDGE_PAD = 8;
  const GAP = 8;
  const TOOLTIP_ID = 'seed-tooltip';

  const tip = document.createElement('div');
  tip.id = TOOLTIP_ID;
  tip.className = 'seed-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);

  let activeTarget = null;
  let activeMode = null; // 'hover' | 'focus'
  let pendingTarget = null;
  let hoverTimer = null;
  let prevDescribedBy = null;

  function hintText(el) {
    if (!(el instanceof Element)) return '';
    // Upgrade legacy `title` attributes cleanly so the browser never paints a second native OS tooltip.
    if (el.hasAttribute('title')) {
      const native = (el.getAttribute('title') || '').trim();
      if (native && !el.dataset.hint && !el.dataset.tooltip) el.dataset.hint = native;
      el.removeAttribute('title');
    }
    return (el.dataset.hint || el.dataset.tooltip || '').trim();
  }

  function findHintTarget(node) {
    let cur = node instanceof Element ? node : node?.parentElement || null;
    while (cur && cur !== document.documentElement) {
      if (cur.hasAttribute('data-hint') || cur.hasAttribute('data-tooltip') || cur.hasAttribute('title')) {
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
    if (!target || !target.isConnected) { hide(); return; }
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
    position(target);
    tip.classList.add('is-visible');
  }

  // Strip competing native `title` attributes on elements that already carry `data-hint`.
  function stripDuplicateTitles(root = document) {
    for (const el of root.querySelectorAll('[data-hint][title]')) el.removeAttribute('title');
  }
  stripDuplicateTitles();

  function scheduleHover(target) {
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
    if (event.pointerType === 'touch') return;
    const target = findHintTarget(event.target);
    if (!target) {
      if (activeMode === 'hover') hide();
      else clearHoverTimer();
      return;
    }
    scheduleHover(target);
  }, true);

  document.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || activeTarget || pendingTarget) return;
    const target = findHintTarget(event.target);
    if (target) scheduleHover(target);
  }, true);

  document.addEventListener('pointerout', event => {
    if (!activeTarget && !pendingTarget) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (pendingTarget && (!related || !pendingTarget.contains(related))) clearHoverTimer();
    if (activeTarget && activeMode === 'hover' && (!related || !activeTarget.contains(related))) hide();
  }, true);

  document.addEventListener('focusin', event => {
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
    if (event.key === 'Escape' && (!tip.hidden || hoverTimer !== null)) hide();
  }, true);

  document.addEventListener('pointerdown', () => { if (!tip.hidden || hoverTimer !== null) hide(); }, true);
  window.addEventListener('scroll', () => { if (!tip.hidden || hoverTimer !== null) hide(); }, true);
  window.addEventListener('resize', () => { if (!tip.hidden && activeTarget) position(activeTarget); });
  window.addEventListener('blur', hide);
  window.addEventListener('seedhost-page-changed', hide);

  window.seedTooltip = Object.freeze({ hide, refresh: () => { if (!tip.hidden && activeTarget) position(activeTarget); } });
})();
