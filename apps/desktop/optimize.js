// "Optimize server": hardware-aware one-button optimization with preview, optional Vanilla -> Fabric switch,
// live step progress, measured before/after summary, and inline Undo. Pure DOM module; all mutations go through
// the preload bridge via hooks.runAction.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const setText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  const STEP_LABELS = {
    'optimizeServer: checking this PC': 'Checking this PC and the server…',
    'optimizeServer: backing up the world': 'Backing up the world…',
    'optimizeServer: measuring before': 'Measuring performance before optimizing…',
    'optimizeServer: switching to Fabric': 'Switching to Fabric…',
    'optimizeServer: adding performance mods': 'Adding performance mods…',
    'optimizeServer: tuning settings': 'Tuning settings and Java flags…',
    'optimizeServer: test-starting the server': 'Test-starting the server…',
    'optimizeServer: measuring after': 'Measuring performance after optimizing…',
  };
  const fmtMem = mib => mib >= 1024 ? `${(mib / 1024).toFixed(1)} GB` : `${Math.round(mib)} MB`;
  const cleanErr = err => String(err?.message ?? err).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');

  let hooks = null;
  let lastState = null;
  let lastBlocked = true;
  let serverId = null;
  let plan = null;
  let switchToFabric = false;
  let lastResult = null; // { kind: 'optimized' | 'undone', ... }
  let phase = 'idle'; // idle | loading | preview | applying | undoing
  let undoConfirmOpen = false;
  let errorText = '';
  let previewToken = 0;

  let card = null;
  let overviewBtn = null;
  let overviewBadge = null;

  function canEdit() {
    const server = lastState?.server;
    if (!server || !hooks) return false;
    if (!hooks.isStopped()) return false;
    if (hooks.groupEditBlocker?.()) return false;
    const own = server.ownership;
    if (server.group) return own?.owner === lastState.deviceId || own?.state === 'transferred';
    return !own || own.owner === lastState.deviceId;
  }

  function editBlocker() {
    const server = lastState?.server;
    if (!server) return 'Open a server first.';
    if (!hooks?.isStopped()) return 'Stop the server to optimize.';
    const groupBlock = hooks?.groupEditBlocker?.();
    if (groupBlock) return groupBlock;
    if (!server.profile?.executable) return 'Choose Java in Settings first.';
    return null;
  }

  function buildCard() {
    const section = el('section', 'card dashboard-card optimize-card');
    section.id = 'optimize-card';
    section.setAttribute('aria-labelledby', 'optimize-title');
    section.innerHTML = [
      '<div class="compact-heading optimize-head">',
      '  <div><h2 id="optimize-title" data-hint="Detects this PC’s CPU, memory and disk, previews every change, backs up first, test-starts, and can be undone.">Optimize server</h2>',
      '  <p id="optimize-summary" class="field-help" role="status">Tune this world for your PC.</p></div>',
      '  <div class="optimize-head-actions">',
      '    <span id="optimize-done-badge" class="badge is-running optimize-done-badge" hidden>Optimized</span>',
      '    <button id="optimize-undo-btn" type="button" class="button button-small button-quiet" hidden>Undo optimization</button>',
      '    <button id="optimize-preview-btn" type="button" class="button button-small button-primary">Optimize server</button>',
      '  </div>',
      '</div>',
      '<div id="optimize-undo-confirm" class="inline-confirm optimize-undo-confirm" role="group" aria-label="Confirm undo optimization" hidden>',
      '  <span class="optimize-undo-question">Undo optimization and restore previous files and flags?</span>',
      '  <div class="optimize-undo-actions">',
      '    <button id="optimize-undo-yes" type="button" class="button button-small button-danger">Undo</button>',
      '    <button id="optimize-undo-no" type="button" class="button button-small button-quiet">Keep</button>',
      '  </div>',
      '</div>',
      '<div id="optimize-progress" class="optimize-progress" role="status" aria-live="polite" hidden>',
      '  <span class="loading-spinner" aria-hidden="true"></span>',
      '  <span id="optimize-progress-text">Optimizing server…</span>',
      '</div>',
      '<div id="optimize-preview" class="optimize-preview" hidden>',
      '  <p id="optimize-hardware" class="optimize-hardware"></p>',
      '  <div id="optimize-fabric-offer" class="optimize-fabric-offer" hidden>',
      '    <label class="inline-check" data-hint="Keeps your world; players still join with normal Minecraft. Unlocks server-side performance mods.">',
      '      <input id="optimize-switch-fabric" type="checkbox">',
      '      <span>Switch to Fabric for performance mods</span>',
      '    </label>',
      '    <p id="optimize-fabric-mods" class="field-help"></p>',
      '  </div>',
      '  <p id="optimize-empty" class="field-help optimize-empty" hidden>Already optimized for this PC.</p>',
      '  <ul id="optimize-changes-list" class="optimize-changes-list" aria-label="Planned optimizations"></ul>',
      '  <p id="optimize-present" class="field-help optimize-present" hidden></p>',
      '  <details id="optimize-skipped" class="optimize-skipped" hidden>',
      '    <summary><svg class="icon summary-chevron" aria-hidden="true"><use href="#i-chevron"/></svg><span id="optimize-skipped-title" class="summary-title">Left out</span></summary>',
      '    <ul id="optimize-skipped-list" class="optimize-skipped-list"></ul>',
      '  </details>',
      '  <p class="field-help optimize-backup-note" data-hint="Creates a pinned backup, measures before and after, test-starts, and rolls back automatically if anything fails.">Saves a pinned backup before changing.</p>',
      '  <div class="page-actions optimize-preview-actions">',
      '    <button id="optimize-apply-btn" type="button" class="button button-primary">Back up &amp; optimize</button>',
      '    <button id="optimize-cancel-btn" type="button" class="button button-quiet">Cancel</button>',
      '  </div>',
      '</div>',
      '<div id="optimize-result" class="optimize-result" role="status" aria-live="polite" hidden>',
      '  <div class="optimize-result-head"><strong id="optimize-result-title"></strong><button id="optimize-result-close" type="button" class="text-button">Dismiss</button></div>',
      '  <p id="optimize-result-gain" class="optimize-result-gain" hidden></p>',
      '  <div id="optimize-result-metrics" class="optimize-result-metrics" hidden></div>',
      '  <p id="optimize-result-note" class="field-help" hidden></p>',
      '</div>',
      '<p id="optimize-error" class="field-help optimize-error" role="alert" hidden></p>',
    ].join('\n');
    return section;
  }

  function metricChip(label, beforeText, afterText) {
    const chip = el('span', 'optimize-metric');
    chip.append(el('span', 'optimize-metric-label', label), el('strong', 'optimize-metric-val', `${beforeText} → ${afterText}`));
    return chip;
  }

  function renderPreviewContents() {
    if (!plan) return;
    setText($('optimize-hardware'), `Tuned for this PC: ${plan.hardware?.summary || 'Hardware detected'}`);
    const offerBox = $('optimize-fabric-offer');
    const offerCheckbox = $('optimize-switch-fabric');
    const showOffer = Boolean(plan.fabricOffer || (switchToFabric && plan.loader === 'vanilla'));
    offerBox.hidden = !showOffer;
    if (showOffer) {
      offerCheckbox.checked = switchToFabric;
      const mods = plan.fabricOffer?.mods ?? plan.changes.filter(c => c.group === 'mods').map(c => c.title.replace(/^Add /, ''));
      setText($('optimize-fabric-mods'), mods.length ? `Adds ${mods.join(', ')} (players join normally).` : 'Keeps your world; players join normally.');
    }
    const changes = Array.isArray(plan.changes) ? plan.changes : [];
    const isGroup = Boolean(lastState?.server?.group);
    const list = $('optimize-changes-list');
    list.hidden = changes.length === 0;
    $('optimize-empty').hidden = changes.length > 0;
    list.replaceChildren(...changes.map(change => {
      const li = el('li', 'optimize-change');
      const top = el('div', 'optimize-change-top');
      const title = el('strong', 'optimize-change-title', change.title);
      if (change.hint) title.dataset.hint = change.hint;
      top.append(title);
      if (isGroup && change.scope) {
        const badge = el('span', 'optimize-scope', change.scope === 'pc' ? 'This PC' : 'Group world');
        badge.dataset.hint = change.scope === 'pc' ? 'Only applies on this PC; friends keep their own memory settings.' : 'Travels with the group world.';
        top.append(badge);
      }
      li.append(top);
      if (change.notice) li.append(el('span', 'optimize-change-notice', change.notice));
      if (change.caution) li.append(el('span', 'optimize-change-caution', change.caution));
      return li;
    }));
    const present = Array.isArray(plan.present) ? plan.present : [];
    $('optimize-present').hidden = present.length === 0;
    if (present.length) setText($('optimize-present'), `Already installed: ${present.join(', ')}`);
    const skipped = Array.isArray(plan.skipped) ? plan.skipped : [];
    const skippedBox = $('optimize-skipped');
    skippedBox.hidden = skipped.length === 0;
    if (skipped.length) {
      setText($('optimize-skipped-title'), `Left out (${skipped.length})`);
      $('optimize-skipped-list').replaceChildren(...skipped.map(entry => {
        const li = el('li', 'optimize-skipped-row');
        li.append(el('strong', '', entry.title), el('span', 'field-help', ` — ${entry.reason}`));
        return li;
      }));
    }
  }

  function renderResultBox() {
    const box = $('optimize-result');
    if (!box) return;
    if (!lastResult) { box.hidden = true; return; }
    box.hidden = false;
    box.dataset.kind = lastResult.kind;
    setText($('optimize-result-title'), lastResult.kind === 'undone' ? 'Optimization undone' : 'Optimized for this PC');
    const gainEl = $('optimize-result-gain');
    const gainText = lastResult.kind === 'optimized' ? (lastResult.summary || '') : '';
    gainEl.hidden = !gainText;
    if (gainText) setText(gainEl, gainText);
    const metricsEl = $('optimize-result-metrics');
    const chips = [];
    if (lastResult.kind === 'optimized' && lastResult.before && lastResult.after) {
      const b = lastResult.before, a = lastResult.after;
      if (Number.isFinite(b.mspt) && Number.isFinite(a.mspt)) chips.push(metricChip('Tick time', `${b.mspt.toFixed(1)} ms`, `${a.mspt.toFixed(1)} ms`));
      if (Number.isFinite(b.memoryMiB) && Number.isFinite(a.memoryMiB)) chips.push(metricChip('Memory', fmtMem(b.memoryMiB), fmtMem(a.memoryMiB)));
      if (Number.isFinite(b.startSeconds) && Number.isFinite(a.startSeconds)) chips.push(metricChip('Start', `${b.startSeconds.toFixed(1)} s`, `${a.startSeconds.toFixed(1)} s`));
    }
    metricsEl.hidden = chips.length === 0;
    if (chips.length) metricsEl.replaceChildren(...chips);
    const noteEl = $('optimize-result-note');
    const noteText = lastResult.kind === 'undone'
      ? `Restored previous settings and files. Backup “${lastResult.backupName || 'Before undoing Optimize'}” saved.`
      : `Backup “${lastResult.backupName || 'Before optimizing'}” pinned in Backups.`;
    noteEl.hidden = !noteText;
    setText(noteEl, noteText);
  }

  function optimizedState() {
    const serverOpt = lastState?.server?.optimized;
    if (serverOpt && typeof serverOpt === 'object') return serverOpt;
    if (serverOpt === null && lastResult?.kind !== 'optimized' && !plan?.optimized) return null;
    if (plan?.optimized) return { active: !plan.optimized.versionChanged, ...plan.optimized };
    if (lastResult?.kind === 'optimized') return { active: true, canUndo: true, versionChanged: false, summary: lastResult.summary ?? null };
    return null;
  }

  function renderControls() {
    if (!card) return;
    const server = lastState?.server;
    const busy = lastBlocked || hooks?.isBusy?.() || phase === 'loading' || phase === 'applying' || phase === 'undoing';
    const blocker = editBlocker();
    const editable = !busy && !blocker && canEdit();
    const opt = optimizedState();
    const isOptimized = Boolean(opt && opt.active !== false);
    const canUndo = Boolean(opt?.canUndo || (lastResult?.kind === 'optimized'));
    const optHint = opt?.summary ? `Optimized: ${opt.summary}` : 'Optimized for this PC.';

    if (overviewBtn) {
      overviewBtn.hidden = !server || isOptimized;
      overviewBtn.disabled = !server || Boolean(busy) || Boolean(blocker);
      overviewBtn.dataset.hint = blocker || (opt?.versionChanged ? 'Minecraft version or loader changed — re-optimize for updated mods.' : 'Tune memory, Java, settings and performance mods for this PC.');
    }
    if (overviewBadge) {
      overviewBadge.hidden = !server || !isOptimized;
      overviewBadge.dataset.hint = `${optHint} Undo in Settings → Server.`;
    }

    card.dataset.optimized = String(isOptimized);
    const summaryText = phase === 'loading' ? 'Checking this PC and the server…'
      : phase === 'applying' ? 'Optimizing server…'
      : phase === 'undoing' ? 'Undoing optimization…'
      : isOptimized ? (opt?.summary ? `Optimized · ${opt.summary}` : 'Optimized for this PC.')
      : blocker ? blocker
      : opt?.versionChanged ? 'Version or loader changed — re-optimize for this setup.'
      : 'Tune this world for your PC.';
    setText($('optimize-summary'), summaryText);
    const doneBadge = $('optimize-done-badge');
    if (doneBadge) {
      doneBadge.hidden = !isOptimized;
      doneBadge.dataset.hint = optHint;
    }

    const previewBtn = $('optimize-preview-btn');
    previewBtn.hidden = isOptimized && phase !== 'preview';
    previewBtn.disabled = !editable;
    setText(previewBtn, phase === 'preview' ? 'Refresh preview' : 'Optimize server');

    const undoBtn = $('optimize-undo-btn');
    undoBtn.hidden = !canUndo;
    undoBtn.disabled = !editable || !canUndo;

    const undoConfirm = $('optimize-undo-confirm');
    undoConfirm.hidden = !undoConfirmOpen || !canUndo || phase === 'undoing';
    $('optimize-undo-yes').disabled = !editable;
    $('optimize-undo-no').disabled = phase === 'undoing';

    const progress = $('optimize-progress');
    const inProgress = phase === 'applying' || phase === 'undoing' || phase === 'loading';
    progress.hidden = !inProgress;
    if (inProgress) {
      const liveBusy = String(lastState?.busy ?? '');
      const text = phase === 'undoing' ? 'Undoing optimization…'
        : phase === 'loading' ? 'Checking this PC and the server…'
        : STEP_LABELS[liveBusy] || 'Optimizing: backup, measure, tune, test start…';
      setText($('optimize-progress-text'), text);
    }

    const previewBox = $('optimize-preview');
    previewBox.hidden = phase !== 'preview' || !plan;
    if (!previewBox.hidden) {
      const hasChanges = Array.isArray(plan?.changes) && plan.changes.length > 0;
      $('optimize-switch-fabric').disabled = !editable;
      $('optimize-apply-btn').hidden = !hasChanges;
      $('optimize-apply-btn').disabled = !editable || !hasChanges;
      $('optimize-cancel-btn').disabled = phase === 'applying';
    }

    const errEl = $('optimize-error');
    errEl.hidden = !errorText;
    if (errorText) setText(errEl, errorText);
  }

  async function loadPreview({ fabric = switchToFabric, quiet = false } = {}) {
    const id = lastState?.server?.id;
    if (!id || !window.seedhost) return;
    const token = ++previewToken;
    switchToFabric = Boolean(fabric);
    errorText = '';
    undoConfirmOpen = false;
    if (!quiet) { phase = 'loading'; renderControls(); }
    try {
      const payload = switchToFabric ? { id, switchToFabric: true } : { id };
      const next = await window.seedhost.call('previewOptimize', payload);
      if (token !== previewToken || lastState?.server?.id !== id) return;
      if (!next || typeof next !== 'object') throw new Error('Could not build optimization plan.');
      plan = next;
      if (!quiet) {
        phase = 'preview';
        renderPreviewContents();
      }
      renderControls();
    } catch (err) {
      if (token !== previewToken || lastState?.server?.id !== id) return;
      if (!quiet) {
        phase = plan ? 'preview' : 'idle';
        errorText = cleanErr(err);
      }
      renderControls();
    }
  }

  async function applyOptimize() {
    const id = lastState?.server?.id;
    if (!id || !plan || !hooks || phase !== 'preview') return;
    errorText = '';
    lastResult = null;
    renderResultBox();
    phase = 'applying';
    renderControls();
    let answer = null;
    const payload = { id, switchToFabric: Boolean(switchToFabric), signature: plan.signature };
    const ok = await hooks.runAction('optimizeServer', payload, value => { answer = value; }, reason => { errorText = reason; });
    if (lastState?.server?.id !== id) return;
    if (ok && answer) {
      lastResult = { kind: 'optimized', ...answer };
      phase = 'idle';
      switchToFabric = false;
      renderResultBox();
      await loadPreview({ fabric: false, quiet: true });
      window.seedToast?.(answer.summary ? `Optimized: ${answer.summary}` : 'Server optimized for this PC', 'success', 4500);
      hooks.onApplied?.();
    } else {
      phase = plan ? 'preview' : 'idle';
      renderControls();
    }
  }

  async function runUndo() {
    const id = lastState?.server?.id;
    if (!id || !hooks) return;
    errorText = '';
    undoConfirmOpen = false;
    phase = 'undoing';
    renderControls();
    let answer = null;
    const ok = await hooks.runAction('undoOptimize', { id }, value => { answer = value; }, reason => { errorText = reason; });
    if (lastState?.server?.id !== id) return;
    if (ok && answer) {
      lastResult = { kind: 'undone', ...answer };
      plan = null;
      phase = 'idle';
      renderResultBox();
      window.seedToast?.('Optimization undone', 'success', 3500);
      hooks.onApplied?.();
    } else {
      phase = 'idle';
    }
    renderControls();
  }

  function resetForServer(nextId) {
    serverId = nextId;
    plan = null;
    switchToFabric = false;
    lastResult = null;
    phase = 'idle';
    undoConfirmOpen = false;
    errorText = '';
    previewToken++;
    renderResultBox();
    renderControls();
  }

  function bind(callbacks) {
    hooks = callbacks;
    const settingsInner = document.querySelector('#server-settings-panel .page-inner');
    if (settingsInner && !$('optimize-card')) {
      card = buildCard();
      const firstCard = settingsInner.querySelector('.properties-card') || settingsInner.querySelector('.card');
      if (firstCard) firstCard.before(card); else settingsInner.append(card);
    } else {
      card = $('optimize-card');
    }
    const perfHeading = document.querySelector('#performance-card .performance-head');
    if (perfHeading && !$('overview-optimize')) {
      overviewBtn = el('button', 'button button-small button-primary optimize-overview-btn');
      overviewBtn.type = 'button';
      overviewBtn.id = 'overview-optimize';
      overviewBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-sparkle"/></svg><span>Optimize server</span>';
      overviewBtn.dataset.hint = 'Tune memory, Java, settings and performance mods for this PC.';
      overviewBadge = el('span', 'badge is-running optimize-overview-badge', 'Optimized');
      overviewBadge.id = 'overview-optimized-badge';
      overviewBadge.hidden = true;
      overviewBadge.tabIndex = 0;
      overviewBadge.dataset.hint = 'Optimized for this PC. Undo in Settings → Server.';
      perfHeading.append(overviewBtn, overviewBadge);
      overviewBtn.addEventListener('click', () => {
        if (overviewBtn.disabled) return;
        window.seedDashboard?.selectPage('server-settings');
        card?.scrollIntoView?.({ block: 'start' });
        void loadPreview({ fabric: false });
      });
    }
    if (!card) return;
    $('optimize-preview-btn').addEventListener('click', () => {
      if ($('optimize-preview-btn').disabled) return;
      void loadPreview({ fabric: switchToFabric });
    });
    $('optimize-switch-fabric').addEventListener('change', () => {
      if ($('optimize-switch-fabric').disabled) return;
      void loadPreview({ fabric: $('optimize-switch-fabric').checked });
    });
    $('optimize-apply-btn').addEventListener('click', () => {
      if ($('optimize-apply-btn').disabled) return;
      void applyOptimize();
    });
    $('optimize-cancel-btn').addEventListener('click', () => {
      if (phase === 'applying') return;
      phase = 'idle'; errorText = ''; renderControls();
      $('optimize-preview-btn')?.focus();
    });
    $('optimize-undo-btn').addEventListener('click', () => {
      if ($('optimize-undo-btn').disabled) return;
      undoConfirmOpen = true;
      renderControls();
      $('optimize-undo-yes')?.focus();
    });
    $('optimize-undo-no').addEventListener('click', () => {
      undoConfirmOpen = false;
      renderControls();
      $('optimize-undo-btn')?.focus();
    });
    $('optimize-undo-confirm').addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); undoConfirmOpen = false; renderControls(); $('optimize-undo-btn')?.focus(); }
    });
    $('optimize-undo-yes').addEventListener('click', () => {
      if ($('optimize-undo-yes').disabled) return;
      void runUndo();
    });
    $('optimize-result-close').addEventListener('click', () => {
      lastResult = null;
      renderResultBox();
    });
  }

  function render(state, blocked) {
    lastState = state;
    lastBlocked = Boolean(blocked);
    const nextId = state?.server?.id ?? null;
    if (nextId !== serverId) resetForServer(nextId);
    renderControls();
  }

  window.seedOptimize = Object.freeze({
    bind,
    render,
    stepLabel: busy => STEP_LABELS[busy] ?? null,
  });
})();
