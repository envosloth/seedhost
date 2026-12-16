/* App shell navigation (redesign 2/7): command palette (Ctrl+K), keyboard shortcuts, back/forward history,
   sidebar collapse and the sliding tab indicator. Purely presentational: every command clicks the SAME control a
   person would click, so busy labels, confirmations, sounds and IPC validation stay exactly as they are. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const nav = () => window.seedNav;
  let state = null;
  window.addEventListener('seedhost-state-read', event => { state = event.detail || null; });

  // ---------------------------------------------------------------- helpers
  const visible = node => Boolean(node && !node.hidden && node.getClientRects().length);
  const usable = node => Boolean(node && !node.disabled && !node.hidden);
  const press = node => { if (usable(node)) { node.click(); return true; } return false; };
  const TYPING = new Set(['text', 'search', 'password', 'number', 'email', 'url', 'tel', 'date', 'time']);
  function isTyping(target) {
    if (!(target instanceof Element)) return false;
    if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
    return target.tagName === 'INPUT' && TYPING.has((target.getAttribute('type') || 'text').toLowerCase());
  }
  const openModal = () => [...document.querySelectorAll('dialog[open]')].find(d => d.id !== 'command-palette');
  const toast = (text, kind = 'info') => window.seedToast?.(text, kind, 2600);
  // Worlds come from the rail the dashboard already renders (so the palette never needs its own state read).
  function worlds() {
    if (Array.isArray(state?.servers)) return state.servers.map(s => ({ id: s.id, name: s.name, active: Boolean(s.active) }));
    const current = document.querySelector('#server-list .server-row.is-current')?.dataset.serverId;
    return [...document.querySelectorAll('#rail-servers .rail-server')].map(n => ({ id: n.dataset.serverId, name: n.querySelector('.rail-server-name')?.textContent || '', active: n.dataset.serverId === current || n.getAttribute('aria-current') === 'page' }));
  }
  const activeServer = () => worlds().find(s => s.active) || null;
  function goPage(name) {
    if (['home', 'friends', 'settings'].includes(name)) return press($(name + '-tab'));
    const tab = $(name + '-tab'); if (!tab || tab.hidden) return false;
    nav()?.select(name); return true;
  }
  function openWorld(id) {
    const rail = document.querySelector(`#rail-servers .rail-server[data-server-id="${CSS.escape(id)}"]`);
    if (!rail) return false;
    if (rail.disabled) { toast(rail.title || 'Stop the running world before switching.'); return false; }
    rail.click(); return true;
  }

  // ---------------------------------------------------------------- history (Alt+← / Alt+→, mouse back/forward)
  const history = []; let cursor = -1, replaying = false;
  function record() {
    const page = nav()?.current(); if (!page) return;
    const entry = { page, server: activeServer()?.id ?? null };
    const last = history[cursor];
    if (replaying || (last && last.page === entry.page && last.server === entry.server)) return;
    history.splice(cursor + 1); history.push(entry); if (history.length > 50) history.shift(); cursor = history.length - 1;
  }
  window.addEventListener('seedhost-page-changed', record);
  function travel(step) {
    const target = history[cursor + step]; if (!target) return false;
    replaying = true;
    try {
      const sameWorld = !target.server || target.server === activeServer()?.id;
      if (!sameWorld && !['home', 'friends', 'settings'].includes(target.page)) { if (!openWorld(target.server)) return false; }
      else if (!goPage(target.page)) return false;
      cursor += step; return true;
    } finally { replaying = false; }
  }
  window.addEventListener('mouseup', event => { if (event.button === 3 || event.button === 4) { event.preventDefault(); travel(event.button === 3 ? -1 : 1); } });

  // ---------------------------------------------------------------- sidebar collapse (Ctrl+\), remembered
  const SIDEBAR_KEY = 'seedhost.sidebar';
  function setCollapsed(on, remember = true) {
    document.body.classList.toggle('sidebar-collapsed', on);
    const toggle = $('sidebar-collapse');
    if (toggle) { toggle.setAttribute('aria-pressed', String(on)); toggle.setAttribute('aria-label', on ? 'Expand sidebar' : 'Collapse sidebar'); toggle.title = (on ? 'Expand sidebar' : 'Collapse sidebar') + ' (Ctrl+\\)'; }
    if (remember) { try { localStorage.setItem(SIDEBAR_KEY, on ? 'collapsed' : 'expanded'); } catch {} }
    requestAnimationFrame(placeIndicator);
  }
  // High zoom can leave less room than the native window minimum. Use the existing rail
  // without overwriting the user's desktop preference on a resize.
  const narrow = window.matchMedia('(max-width: 700px)');
  function fitSidebar() {
    let collapsed = false;
    try { collapsed = localStorage.getItem(SIDEBAR_KEY) === 'collapsed'; } catch {}
    setCollapsed(narrow.matches || collapsed, false);
  }
  fitSidebar();
  narrow.addEventListener('change', fitSidebar);
  $('sidebar-collapse')?.addEventListener('click', () => setCollapsed(!document.body.classList.contains('sidebar-collapsed')));

  // ---------------------------------------------------------------- tab indicator (slides under the active world tab)
  const tabs = $('server-tabs');
  const indicator = document.createElement('span'); indicator.className = 'tab-indicator'; indicator.setAttribute('aria-hidden', 'true');
  tabs?.append(indicator);
  function placeIndicator() {
    if (!tabs) return;
    const active = tabs.querySelector(':scope > [role="tab"][aria-selected="true"]');
    if (!visible(active)) { indicator.style.opacity = '0'; return; }
    const base = tabs.getBoundingClientRect(), box = active.getBoundingClientRect();
    indicator.style.width = box.width + 'px';
    indicator.style.top = (box.bottom - base.top - 2) + 'px';
    indicator.style.bottom = 'auto';
    indicator.style.transform = `translateX(${box.left - base.left + tabs.scrollLeft}px)`;
    indicator.style.opacity = '1';
  }
  window.addEventListener('seedhost-page-changed', () => requestAnimationFrame(placeIndicator));
  window.addEventListener('resize', () => requestAnimationFrame(placeIndicator));
  if (typeof ResizeObserver === 'function' && tabs) new ResizeObserver(() => placeIndicator()).observe(tabs);

  // ---------------------------------------------------------------- command palette
  const palette = $('command-palette'), input = $('command-input'), list = $('command-list'), empty = $('command-empty');
  let returnFocus = null, results = [], selected = 0;
  const TAB_LABELS = { operate: 'Overview', console: 'Console', players: 'Players', mods: 'Mods', backups: 'Backups', peers: 'Group', tunnels: 'Addresses', 'server-settings': 'Server settings', scheduler: 'Automation', 'server-files': 'Storage' };
  const TAB_HINTS = { peers: 'Sharing', tunnels: 'Sharing · how friends join', 'server-settings': 'Settings · properties, memory, Bedrock', scheduler: 'Settings · schedules', 'server-files': 'Settings · files and location' };
  function commands() {
    const out = [];
    const add = (group, label, run, extra = {}) => out.push({ group, label, run, keywords: extra.keywords || '', shortcut: extra.shortcut || '', hint: extra.hint || '' });
    add('Go to', 'Home', () => goPage('home'), { keywords: 'library worlds servers dashboard', shortcut: 'Ctrl 1' });
    add('Go to', 'Friends', () => goPage('friends'), { keywords: 'people requests invitations groups', shortcut: 'Ctrl 2' });
    add('Go to', 'App settings', () => goPage('settings'), { keywords: 'preferences options', shortcut: 'Ctrl ,' });
    for (const [cat, label, words] of [['appearance', 'Appearance', 'theme accent colour dark light density motion sound'], ['app', 'App and updates', 'window startup tray updates version'], ['advanced', 'Advanced', 'direct transfers pc to pc fingerprint trusted'], ['storage', 'Storage', 'free up space disk clean delete backups cache'], ['help', 'Help & feedback', 'report issue bug problem broken feedback support github']]) {
      add('App settings', label, () => { goPage('settings'); press($('settings-cat-' + cat)); }, { keywords: 'settings ' + words });
    }
    for (const world of worlds()) add('Worlds', world.name || 'Untitled server', () => openWorld(world.id), { keywords: 'world server open switch', hint: world.active ? 'Open now' : '' });
    if (nav()?.worldOpen()) {
      const name = activeServer()?.name || 'this world';
      Object.entries(TAB_LABELS).forEach(([page, label]) => { const tab = $(page + '-tab'); if (tab && !tab.disabled) add(name, label, () => goPage(page), { keywords: 'tab ' + (TAB_HINTS[page] || ''), hint: TAB_HINTS[page] || '' }); });
    }
    const start = $('start-server'), stop = $('stop-server');
    if (nav()?.worldOpen() && visible(start) && !start.disabled) add('Actions', 'Start world', () => press(start), { keywords: 'run play launch server', shortcut: 'Ctrl Enter' });
    if (nav()?.worldOpen() && visible(stop) && !stop.disabled) add('Actions', 'Stop world', () => press(stop), { keywords: 'shut down server' });
    if (nav()?.worldOpen()) add('Actions', 'Copy join address', copyAddress, { keywords: 'playit address clipboard share', shortcut: 'Ctrl Shift C' });
    if (!$('add-server')?.disabled) add('Actions', 'New server', () => press($('add-server')), { keywords: 'create world', shortcut: 'Ctrl N' });
    if (!$('import-server')?.disabled) add('Actions', 'Import a server', () => press($('import-server')), { keywords: 'existing world folder zip archive', shortcut: 'Ctrl Shift O' });
    add('Actions', 'Open the setup guide', () => press($('nav-setup')), { keywords: 'help onboarding guide' });
    add('Actions', 'Report an issue', () => { goPage('settings'); press($('settings-cat-help')); press($('open-issue-report')); }, { keywords: 'bug problem broken crash feedback support github help' });
    add('Actions', 'Check for updates', () => { goPage('settings'); press($('settings-cat-app')); press($('update-check')); }, { keywords: 'update version download' });
    add('Actions', 'Switch to ' + (document.documentElement.dataset.theme === 'light' ? 'dark' : 'light') + ' theme', toggleTheme, { keywords: 'theme dark light appearance' });
    add('Actions', 'Notifications', () => press($('notifications-open')), { keywords: 'bell history' });
    add('Actions', 'Profile and account', () => press($('profile-open')), { keywords: 'avatar sign in out password username' });
    add('Actions', 'Keyboard shortcuts', openShortcuts, { keywords: 'keys help', shortcut: '?' });
    add('Actions', document.body.classList.contains('sidebar-collapsed') ? 'Expand the sidebar' : 'Collapse the sidebar', () => setCollapsed(!document.body.classList.contains('sidebar-collapsed')), { keywords: 'sidebar navigation', shortcut: 'Ctrl \\' });
    add('Actions', 'Quit safely', () => press($('quit-app')), { keywords: 'exit close' });
    // With a world open, its sections and actions are what people usually want: list them first.
    if (nav()?.worldOpen()) { const first = g => g !== 'Go to' && g !== 'Worlds' && g !== 'App settings'; return [...out.filter(i => first(i.group)), ...out.filter(i => !first(i.group))]; }
    return out;
  }
  function score(item, words) {
    const label = item.label.toLowerCase(), hay = (label + ' ' + item.group + ' ' + item.keywords + ' ' + item.hint).toLowerCase();
    let total = 0;
    for (const word of words) {
      if (!hay.includes(word)) return -1;
      total += label.startsWith(word) ? 4 : label.split(/\s+/).some(part => part.startsWith(word)) ? 3 : label.includes(word) ? 2 : 1;
    }
    return total;
  }
  function render() {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const all = commands();
    results = words.length ? all.map((item, index) => ({ item, index, s: score(item, words) })).filter(r => r.s >= 0).sort((a, b) => b.s - a.s || a.index - b.index).map(r => r.item) : all;
    selected = Math.min(selected, Math.max(0, results.length - 1));
    const nodes = []; let lastGroup = null;
    results.forEach((item, index) => {
      if (!words.length && item.group !== lastGroup) { const head = document.createElement('div'); head.className = 'palette-group'; head.setAttribute('role', 'presentation'); head.textContent = item.group; nodes.push(head); lastGroup = item.group; }
      const option = document.createElement('div'); option.className = 'palette-item'; option.id = 'command-option-' + index; option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(index === selected));
      const label = document.createElement('span'); label.className = 'palette-label'; label.textContent = item.label;
      option.append(label);
      if (item.hint || (words.length && item.group)) { const hint = document.createElement('span'); hint.className = 'palette-hint'; hint.textContent = item.hint || item.group; option.append(hint); }
      if (item.shortcut) { const kbd = document.createElement('kbd'); kbd.textContent = item.shortcut; option.append(kbd); }
      option.addEventListener('mousemove', () => { if (selected !== index) { selected = index; mark(); } });
      option.addEventListener('click', () => runSelected(index));
      nodes.push(option);
    });
    list.replaceChildren(...nodes);
    empty.hidden = results.length > 0;
    empty.textContent = results.length ? '' : 'No matches. Try a world name, a page, or an action such as “start”.';
    mark();
  }
  function mark() {
    for (const option of list.querySelectorAll('[role="option"]')) option.setAttribute('aria-selected', String(option.id === 'command-option-' + selected));
    const current = $('command-option-' + selected);
    if (current) { input.setAttribute('aria-activedescendant', current.id); current.scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  }
  function openPalette() {
    if (!palette || palette.open) return;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.value = ''; selected = 0; render();
    palette.showModal(); input.focus();
  }
  function closePalette() { if (palette?.open) palette.close(); }
  function runSelected(index = selected) {
    const item = results[index]; if (!item) return;
    returnFocus = null; closePalette();
    try { item.run(); } catch (error) { toast(String(error?.message || error), 'error'); }
  }
  palette?.addEventListener('close', () => { const target = returnFocus; returnFocus = null; if (target?.isConnected) target.focus(); });
  palette?.addEventListener('click', event => { if (event.target === palette) closePalette(); });
  input?.addEventListener('input', () => { selected = 0; render(); });
  input?.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (results.length) { selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length; mark(); } }
    else if (event.key === 'Home' && event.ctrlKey) { event.preventDefault(); selected = 0; mark(); }
    else if (event.key === 'End' && event.ctrlKey) { event.preventDefault(); selected = Math.max(0, results.length - 1); mark(); }
    else if (event.key === 'Enter') { event.preventDefault(); runSelected(); }
  });
  $('command-open')?.addEventListener('click', openPalette);

  // ---------------------------------------------------------------- shortcuts sheet
  const shortcuts = $('shortcuts-dialog');
  function openShortcuts() { if (shortcuts && !shortcuts.open) shortcuts.showModal(); }
  $('shortcuts-close')?.addEventListener('click', () => shortcuts.close());
  shortcuts?.addEventListener('click', event => { if (event.target === shortcuts) shortcuts.close(); });

  // ---------------------------------------------------------------- actions used by shortcuts and the palette
  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    const radio = document.querySelector(`#appearance-theme input[value="${next}"]`);
    if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
  }
  function copyAddress() {
    const id = activeServer()?.id;
    const copy = id ? document.querySelector(`#server-list button[data-copy-address="${CSS.escape(id)}"]`) : null;
    if (copy && !copy.disabled) { copy.click(); return true; }
    const live = $('public-copy'); if (visible(live)) return press(live);
    const bubble = $('header-address-bubble');
    if (bubble && visible(bubble) && bubble.dataset.address) { bubble.click(); return true; }
    toast('This world has no join address yet. Get one in Sharing → Addresses.');
    return false;
  }
  function stepWorld(step) {
    const rail = [...document.querySelectorAll('#rail-servers .rail-server')];
    if (!rail.length) return;
    const current = rail.findIndex(node => node.dataset.serverId === activeServer()?.id);
    for (let i = 1; i <= rail.length; i++) {
      const next = rail[(current + step * i + rail.length * i) % rail.length];
      if (!next.disabled) { next.click(); next.focus(); return; }
    }
    toast('Stop the running world before switching.');
  }
  function focusFilter() {
    const page = nav()?.current();
    const target = { console: 'console-filter', mods: 'installed-mod-query', friends: 'friend-add-username' }[page];
    const node = target && $(target);
    if (visible(node)) { node.focus(); node.select?.(); return true; }
    return false;
  }

  // ---------------------------------------------------------------- the one keyboard handler
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    const key = event.key, ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && !event.altKey && !event.shiftKey && key.toLowerCase() === 'k') {
      event.preventDefault();
      if (palette?.open) closePalette(); else if (!openModal()) openPalette();
      return;
    }
    if (palette?.open || openModal() || isTyping(event.target)) return;
    const world = nav()?.worldOpen();
    let handled = true;
    if (ctrl && !event.altKey && !event.shiftKey && key === '1') goPage('home');
    else if (ctrl && !event.altKey && !event.shiftKey && key === '2') goPage('friends');
    else if (ctrl && !event.altKey && key === ',') goPage('settings');
    else if (ctrl && !event.altKey && !event.shiftKey && key.toLowerCase() === 'n') press($('add-server')) || toast('Creating a server is not available right now.');
    else if (ctrl && event.shiftKey && !event.altKey && key.toLowerCase() === 'o') press($('import-server')) || toast('Importing is not available right now.');
    else if (ctrl && event.shiftKey && !event.altKey && key.toLowerCase() === 'c' && world) copyAddress();
    else if (ctrl && !event.altKey && !event.shiftKey && key === 'Enter' && world) { const start = $('start-server'); if (!(visible(start) && press(start))) toast('This world can’t start right now.'); }
    else if (ctrl && !event.altKey && !event.shiftKey && key.toLowerCase() === 'f') { if (!focusFilter()) handled = false; }
    else if (ctrl && !event.altKey && (key === '\\' || event.code === 'Backslash')) setCollapsed(!document.body.classList.contains('sidebar-collapsed'));
    else if (event.altKey && !ctrl && (key === 'ArrowLeft' || key === 'ArrowRight')) travel(key === 'ArrowLeft' ? -1 : 1);
    else if (event.altKey && !ctrl && (key === 'ArrowUp' || key === 'ArrowDown')) stepWorld(key === 'ArrowUp' ? -1 : 1);
    else if (event.altKey && !ctrl && !event.shiftKey && /^Digit[1-7]$/.test(event.code) && world) { const tab = nav().worldTabs()[Number(event.code.slice(5)) - 1]; nav().select(tab); $(tab + '-tab')?.focus(); }
    else if (!ctrl && !event.altKey && key === '?') openShortcuts();
    else if (!ctrl && !event.altKey && !event.shiftKey && key === '/' && nav()?.current() === 'mods' && visible($('mod-query'))) $('mod-query').focus();
    else handled = false;
    if (handled) event.preventDefault();
  });
  // Record the page the app opens on, once the dashboard has bound its navigation.
  queueMicrotask(record);
})();
