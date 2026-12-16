/* Per-server workspace. Existing controls are relocated, never cloned; the preload remains the only privilege boundary. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const setText = (node, next) => { if (node && node.textContent !== next) node.textContent = next; };
  // Keyed list reconciliation: reuses unchanged DOM nodes in place (preserving focus, images, menus, and animations).
  function reconcileKeyed(list, entries, emptyText, emptyClass = 'field-help') {
    if (!list) return;
    if (!entries.length) {
      if (list.childElementCount !== 1 || list.firstElementChild.dataset.rowKey || list.firstElementChild.textContent !== emptyText) {
        list.replaceChildren(el('li', emptyClass, emptyText));
      }
      return;
    }
    const existing = new Map();
    for (const node of list.children) if (node.dataset.rowKey) existing.set(node.dataset.rowKey, node);
    const keep = new Set();
    const nodes = entries.map(entry => {
      const prev = existing.get(entry.key);
      if (prev && prev.dataset.rowSig === entry.sig) { keep.add(prev); return prev; }
      const fresh = entry.build(prev);
      fresh.dataset.rowKey = entry.key;
      fresh.dataset.rowSig = entry.sig;
      keep.add(fresh);
      return fresh;
    });
    for (const node of [...list.children]) if (!keep.has(node)) node.remove();
    nodes.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null); });
  }
  const processLabels = { offline: 'Stopped', failed: 'Failed', running: 'Running', starting: 'Starting', stopping: 'Stopping' };
  const pages = ['home', 'operate', 'console', 'peers', 'settings'];
  let state = null, blocked = true, currentPage = 'home', hooks = null, selectionGeneration = 0;
  const button = (text, cls = 'button button-small') => { const n = el('button', cls, text); n.type = 'button'; return n; };
  const homeTab = button('Home', 'nav-tab'); homeTab.id = 'home-tab'; homeTab.setAttribute('role', 'tab'); homeTab.setAttribute('aria-controls', 'home-panel');
  const navIcon = el('span', 'nav-icon'); navIcon.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-server"/></svg>';
  const navCopy = el('span', 'nav-copy'); navCopy.append(el('span', 'nav-text', 'Home'), el('span', 'nav-sub', 'Your server library')); homeTab.replaceChildren(navIcon, navCopy);
  document.querySelector('.nav-tabs').prepend(homeTab);
  const home = el('section', 'page'); home.id = 'home-panel'; home.setAttribute('role', 'tabpanel'); home.setAttribute('aria-labelledby', 'home-tab');
  const inner = el('div', 'page-inner'); home.append(inner); $('operate-panel').before(home);
  const homeHeader = el('header', 'page-header');
  const homeTitle = el('h1', '', 'Home'); homeTitle.id = 'home-title'; homeTitle.dataset.hint = 'Your worlds, on your PCs. Choose a server to manage it.';
  homeHeader.append(homeTitle, el('p', 'page-lead', 'Your worlds on this PC.'));
  inner.append(homeHeader);
  const library = $('server-library'); inner.append(library); library.classList.add('card', 'home-library');
  $('add-server').classList.add('button-primary');
  const actions = el('div', 'home-actions'); actions.append(...[$('add-server'), $('import-server')].filter(Boolean)); homeHeader.append(actions);
  const limit = library.querySelector('.field-help'); limit.id = 'home-concurrency'; limit.textContent = 'One server can run at a time.'; limit.dataset.hint = 'Stop the running server before switching; each world keeps its own settings and backups.';
  library.append($('server-empty'));
  // The one running world is the most important thing on Home: a strip above the library, not a stray button below it.
  const running = el('section', 'home-running'); running.id = 'home-running'; running.hidden = true; running.setAttribute('aria-labelledby', 'home-running-title');
  const runningLed = el('span', 'led is-on'); runningLed.setAttribute('aria-hidden', 'true');
  const runningCopy = el('div', 'home-running-copy'); const runningTitle = el('strong', '', ''); runningTitle.id = 'home-running-title';
  const selectionHint = el('p', 'field-help'); selectionHint.id = 'home-selection-hint'; selectionHint.setAttribute('role', 'status');
  runningCopy.append(runningTitle, selectionHint);
  const openRunning = button('Open', 'button button-small'); openRunning.id = 'home-open-running';
  const stopFirst = button('Stop server', 'button button-stop button-small'); stopFirst.id = 'home-stop-first'; stopFirst.hidden = true;
  const runningActions = el('div', 'home-running-actions'); runningActions.append(openRunning, stopFirst);
  running.append(runningLed, runningCopy, runningActions); homeHeader.after(running);
  openRunning.addEventListener('click', () => { if (!openRunning.disabled && state?.server) selectPage('operate'); });
  stopFirst.addEventListener('click', () => {
    if (stopFirst.disabled || !hooks || !['running', 'starting'].includes(state?.server?.state)) return;
    void hooks.runAction('stopServer');
  });

  function addPage(name, title, subtitle, icon) {
    const tab = button('', 'nav-tab'); tab.id = name + '-tab'; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', name + '-panel');
    const art = el('span', 'nav-icon'); art.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#${icon}"/></svg>`;
    const copy = el('span', 'nav-copy'); copy.append(el('span', 'nav-text', title), el('span', 'nav-sub', subtitle)); tab.append(art, copy); $('peers-tab').before(tab);
    const panel = el('section', 'page'); panel.id = name + '-panel'; panel.hidden = true; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', tab.id);
    const body = el('div', 'page-inner'); const heading = el('header', 'page-header'); heading.append(el('h1', '', title)); body.append(heading); panel.append(body); $('settings-panel').before(panel); pages.splice(pages.length - 1, 0, name); return body;
  }
  let pendingOperator = null; // in-app OP confirmation state (see requestOperatorConfirm)
  let pendingPlayerConfirm = null; // in-app Kick/Ban confirmation state
  const DEFAULT_HEAD_SVG = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges">'
    + '<rect width="8" height="8" fill="#5e6b66"/>'
    + '<rect width="8" height="2" fill="#3b4541"/>'
    + '<rect x="0" y="2" width="1" height="1" fill="#3b4541"/><rect x="7" y="2" width="1" height="1" fill="#3b4541"/>'
    + '<rect x="1" y="4" width="2" height="1" fill="#e8efec"/><rect x="2" y="4" width="1" height="1" fill="#23302b"/>'
    + '<rect x="5" y="4" width="2" height="1" fill="#e8efec"/><rect x="5" y="4" width="1" height="1" fill="#23302b"/>'
    + '<rect x="3" y="5" width="2" height="1" fill="#495651"/>'
    + '<rect x="2" y="6" width="4" height="1" fill="#36403c"/>'
    + '</svg>'
  );
  const headCache = new Map();
  const headPending = new Set();
  function requestPlayerHead(serverId, name, uuid, img) {
    if (!serverId || !name || !img) return;
    const key = `${serverId}:${(uuid || name).toLowerCase()}`;
    if (headCache.has(key)) {
      const cached = headCache.get(key);
      if (cached && img.getAttribute('src') !== cached) img.src = cached;
      return;
    }
    if (headPending.has(key) || typeof window.seedhost?.call !== 'function') return;
    headPending.add(key);
    void window.seedhost.call('getPlayerHead', uuid ? { id: serverId, name, uuid } : { id: serverId, name })
      .then(res => {
        const url = typeof res?.dataUrl === 'string' && res.dataUrl.startsWith('data:image/png;base64,') ? res.dataUrl : null;
        headCache.set(key, url);
        if (!url) return;
        for (const elImg of document.querySelectorAll(`img.player-head[data-head-key="${CSS?.escape ? CSS.escape(key) : key}"]`)) {
          if (elImg.getAttribute('src') !== url) elImg.src = url;
        }
      })
      .catch(() => { headCache.set(key, null); })
      .finally(() => { headPending.delete(key); });
  }
  const playersBody = addPage('players', 'Players', 'Online, whitelist & moderation', 'i-friends');
  playersBody.innerHTML += '<section id="players-online-card" class="card dashboard-card"><div class="compact-heading"><div class="players-heading-copy"><h2 id="players-count" data-hint="Players currently on this server. OP, Kick, and Ban update live.">Server offline</h2><span id="whitelist-state" class="whitelist-state" data-state="unknown" role="status"></span></div><div class="page-actions"><button id="whitelist-toggle" type="button" class="button button-small" data-hint="When on, only whitelisted players can join." disabled>Turn whitelist on</button></div></div><p id="players-help" class="field-help" hidden></p><div id="player-confirm" class="inline-confirm" role="alertdialog" aria-labelledby="player-confirm-title" aria-describedby="player-confirm-text" hidden><strong id="player-confirm-title" class="inline-confirm-title"></strong><p id="player-confirm-text" class="field-help"></p><div id="player-confirm-reason-row" class="inline-confirm-reason" hidden><label for="player-confirm-reason" class="sr-only">Reason (optional)</label><input id="player-confirm-reason" type="text" maxlength="120" autocomplete="off" placeholder="Optional reason…"></div><div class="inline-confirm-actions"><button id="player-confirm-yes" type="button" class="button button-danger"></button><button id="player-confirm-cancel" type="button" class="button button-small">Cancel</button></div></div><div id="operator-confirm" class="inline-confirm" role="alertdialog" aria-labelledby="operator-confirm-title" aria-describedby="operator-confirm-text" hidden><strong id="operator-confirm-title" class="inline-confirm-title"></strong><p id="operator-confirm-text" class="field-help"></p><div class="inline-confirm-actions"><button id="operator-confirm-yes" type="button" class="button button-danger"></button><button id="operator-confirm-cancel" type="button" class="button button-small">Cancel</button></div></div><ul id="players-list" class="player-rows" aria-label="Online players"></ul><p id="player-feedback" class="field-help" role="status"></p><p id="operator-feedback" class="field-help" role="status"></p></section><section id="players-previous-card" class="card dashboard-card"><div class="compact-heading"><h2 data-hint="Everyone who joined before or is on a server list. OP, Ban, and Whitelist work while stopped too.">Played before <span id="players-previous-count" class="mods-count">0</span></h2></div><ul id="players-previous-list" class="player-rows" aria-label="Players who played before"></ul><form id="player-form" class="player-add-bar" aria-label="Add player by username"><label for="player-name" class="sr-only">Minecraft username</label><input type="text" id="player-name" maxlength="16" autocomplete="off" spellcheck="false" required pattern="[A-Za-z0-9_]{1,16}" placeholder="Add player by username…" data-hint="Type a Minecraft username (1–16 letters, numbers, or underscores)."><div class="player-add-actions"><button id="player-submit" type="submit" class="button button-small" data-hint="Add this username to the whitelist">Whitelist</button><button id="player-add-op" type="button" class="button button-small" data-hint="Grant operator (OP) powers">OP</button><button id="player-add-ban" type="button" class="button button-small button-danger" data-hint="Ban this username from the server">Ban</button></div></form></section>';
  const locallyOwned = () => state?.server?.ownership?.owner === state?.deviceId && ['owned', 'hosting'].includes(state?.server?.ownership?.state);
  const canManagePlayers = () => !blocked && locallyOwned() && state?.server?.state === 'running';
  const canManageOfflineLists = () => !blocked && ((locallyOwned() && state?.server?.state === 'running') || stoppedShared());
  function buildPlayerRow(player, { online, isOp, isWhitelisted, bannedEntry, canOnline, canOffline, serverId }) {
    const item = el('li', 'player-row');
    const left = el('div', 'player-row-identity');
    const headKey = `${serverId || ''}:${(player.uuid || player.name).toLowerCase()}`;
    const img = el('img', 'player-head');
    img.width = 32; img.height = 32; img.alt = '';
    img.dataset.headKey = headKey;
    img.src = headCache.get(headKey) || DEFAULT_HEAD_SVG;
    const copy = el('div', 'player-row-copy');
    const nameRow = el('div', 'player-name-line');
    nameRow.append(el('strong', 'player-name', player.name));
    if (isOp) { const b = el('span', 'badge player-badge-op', 'OP'); b.dataset.hint = 'Can run admin commands in-game.'; nameRow.append(b); }
    if (bannedEntry) { const b = el('span', 'badge is-failed player-badge-banned', 'Banned'); if (bannedEntry.reason) b.dataset.hint = `Reason: ${bannedEntry.reason}`; nameRow.append(b); }
    if (isWhitelisted && (whitelistOn() || !online)) { const b = el('span', 'badge player-badge-wl', 'Whitelisted'); nameRow.append(b); }
    copy.append(nameRow);
    if (bannedEntry?.reason && !online) copy.append(el('span', 'field-help player-ban-reason', bannedEntry.reason));
    left.append(img, copy);
    const acts = el('div', 'player-row-actions');
    const opBtn = button(isOp ? 'De-op' : 'OP', 'button button-small');
    opBtn.dataset.opAction = isOp ? 'deop' : 'op';
    opBtn.dataset.listName = player.name;
    opBtn.dataset.hint = isOp ? `Remove OP powers from ${player.name}` : `Give ${player.name} OP powers`;
    opBtn.disabled = online ? !canOnline : !canOffline;
    acts.append(opBtn);
    if (online) {
      const kick = button('Kick', 'button button-small');
      kick.dataset.player = player.name;
      kick.dataset.hint = `Disconnect ${player.name} from the server`;
      kick.disabled = !canOnline;
      acts.append(kick);
    }
    if (bannedEntry) {
      const unban = button('Unban', 'button button-small');
      unban.dataset.listAction = 'pardon';
      unban.dataset.listName = player.name;
      unban.dataset.hint = `Allow ${player.name} to join again`;
      unban.disabled = !canOffline;
      acts.append(unban);
    } else {
      const ban = button('Ban', 'button button-small button-danger');
      ban.dataset.banPlayer = player.name;
      ban.dataset.hint = `Ban ${player.name} from this server`;
      ban.disabled = online ? !canOnline : !canOffline;
      acts.append(ban);
    }
    if (!online && (whitelistOn() || isWhitelisted)) {
      const wlBtn = button(isWhitelisted ? 'Remove' : 'Whitelist', 'text-button');
      wlBtn.dataset.listAction = isWhitelisted ? 'whitelist-remove' : 'whitelist-add';
      wlBtn.dataset.listName = player.name;
      wlBtn.dataset.hint = isWhitelisted ? `Remove ${player.name} from whitelist` : `Add ${player.name} to whitelist`;
      wlBtn.disabled = !canOffline;
      acts.append(wlBtn);
    }
    item.append(left, acts);
    requestPlayerHead(serverId, player.name, player.uuid || null, img);
    return item;
  }
  function renderPlayers() {
    const p = dashboard?.players;
    const serverId = selectedId();
    const phase = state?.server?.state;
    $('players-count').textContent = phase === 'running' ? (sampled(p?.online) ? `${p.online}${sampled(p?.max) ? ' / ' + p.max : ''} online` : 'Online now')
      : phase === 'starting' ? 'Server starting…' : phase === 'stopping' ? 'Server stopping…' : (() => {
        let elsewhere = null;
        try { elsewhere = state?.server?.group ? window.seedHosting?.hostedElsewhere?.(state.server.id) ?? null : null; } catch { elsewhere = null; }
        return elsewhere ? `Hosted by ${elsewhere}` : 'Server offline';
      })();
    const helpEl = $('players-help');
    if (helpEl) {
      const showErr = phase === 'running' && Boolean(p?.error);
      helpEl.hidden = !showErr;
      helpEl.textContent = showErr ? p.error : '';
    }
    const canOnline = canManagePlayers();
    const canOffline = canManageOfflineLists();
    const lists = dashboard?.playerLists;
    const wl = Array.isArray(lists?.whitelist) ? lists.whitelist : [];
    const ops = Array.isArray(lists?.ops) ? lists.ops : [];
    const banned = Array.isArray(lists?.banned) ? lists.banned : [];
    const known = Array.isArray(lists?.known) ? lists.known : [];
    const wlSet = new Set(wl.map(e => e.name.toLowerCase()));
    const opSet = new Set(ops.map(e => e.name.toLowerCase()));
    const bannedMap = new Map(banned.map(e => [e.name.toLowerCase(), e]));
    const uuidMap = new Map();
    for (const src of [known, ops, banned, wl]) for (const e of src) if (e?.name && e?.uuid && !uuidMap.has(e.name.toLowerCase())) uuidMap.set(e.name.toLowerCase(), e.uuid);

    const onlineList = Array.isArray(p?.sample) ? p.sample : [];
    const onlineKeys = new Set(onlineList.map(pl => pl.name.toLowerCase()));
    const emptyPlayers = phase !== 'running' ? 'Start the server to see who’s online.' : p?.online === 0 ? 'No players online.' : 'No players online right now.';
    reconcileKeyed($('players-list'), onlineList.map(player => {
      const lower = player.name.toLowerCase();
      const uuid = player.id || uuidMap.get(lower) || '';
      const isOp = opSet.has(lower);
      const isWhitelisted = wlSet.has(lower);
      const bannedEntry = bannedMap.get(lower) || null;
      return {
        key: lower,
        sig: `${player.name}\0${uuid}\0${isOp}\0${isWhitelisted}\0${bannedEntry?.reason ?? ''}\0${canOnline}`,
        build: () => buildPlayerRow({ name: player.name, uuid }, { online: true, isOp, isWhitelisted, bannedEntry, canOnline, canOffline, serverId }),
      };
    }), emptyPlayers);

    // Played before: merge usercache + ops + banned + whitelist, excluding currently online players.
    const prevMap = new Map();
    const addPrev = (name, uuid) => {
      if (!name) return;
      const lower = name.toLowerCase();
      if (onlineKeys.has(lower)) return;
      const existing = prevMap.get(lower);
      if (!existing) prevMap.set(lower, { name, uuid: uuid || uuidMap.get(lower) || '' });
      else if (!existing.uuid && uuid) existing.uuid = uuid;
    };
    for (const e of known) addPrev(e.name, e.uuid);
    for (const e of ops) addPrev(e.name, e.uuid);
    for (const e of wl) addPrev(e.name, e.uuid);
    for (const e of banned) addPrev(e.name, e.uuid);
    const prevList = [...prevMap.values()].sort((a, b) => {
      const aBan = bannedMap.has(a.name.toLowerCase()) ? 1 : 0;
      const bBan = bannedMap.has(b.name.toLowerCase()) ? 1 : 0;
      if (aBan !== bBan) return aBan - bBan;
      const aOp = opSet.has(a.name.toLowerCase()) ? 0 : 1;
      const bOp = opSet.has(b.name.toLowerCase()) ? 0 : 1;
      if (aOp !== bOp) return aOp - bOp;
      return a.name.localeCompare(b.name);
    });
    setText($('players-previous-count'), String(prevList.length));
    const wlIsOn = whitelistOn();
    reconcileKeyed($('players-previous-list'), prevList.map(player => {
      const lower = player.name.toLowerCase();
      const isOp = opSet.has(lower);
      const isWhitelisted = wlSet.has(lower);
      const bannedEntry = bannedMap.get(lower) || null;
      return {
        key: lower,
        sig: `${player.name}\0${player.uuid}\0${isOp}\0${isWhitelisted}\0${wlIsOn}\0${bannedEntry ? 'B:' + (bannedEntry.reason ?? '') : ''}\0${canOffline}`,
        build: () => buildPlayerRow(player, { online: false, isOp, isWhitelisted, bannedEntry, canOnline, canOffline, serverId }),
      };
    }), 'No previous players yet.');

    const addDisabled = !canOffline;
    for (const id of ['player-name', 'player-submit', 'player-add-op', 'player-add-ban']) if ($(id)) $(id).disabled = addDisabled;
    if ($('player-submit')) {
      $('player-submit').textContent = wlIsOn ? 'Add to whitelist' : 'Whitelist';
      $('player-submit').classList.toggle('button-primary', wlIsOn);
    }
    renderWhitelistState(canOnline);
    if (!canOffline && pendingOperator) clearOperatorConfirm();
    if (!canOffline && pendingPlayerConfirm) clearPlayerConfirm();
  }
  function updateLivePlayers(serverId, online) {
    if (!dashboard || dashboard.serverId !== serverId || !Array.isArray(online)) return;
    dashboard.players = {
      ...(dashboard.players || { max: null, error: null }),
      online: online.length,
      sample: online.map(p => (p.id ? { name: p.name, id: p.id } : { name: p.name })),
      error: null,
    };
    renderPlayers();
    renderFacts();
  }
  // The whitelist state comes from server.properties (new worlds start with it off). One button turns it on or off:
  // through the running server's own command, or saved into the stopped server's settings.
  let whitelistBusy = false;
  const whitelistOn = () => propertyValue('white-list', dashboard?.settings) === true;
  const whitelistKnown = () => Boolean(dashboard) && !dashboard.settingsError;
  function renderWhitelistState(canManage = canManagePlayers()) {
    const known = whitelistKnown(), on = whitelistOn();
    $('whitelist-state').dataset.state = !known ? 'unknown' : on ? 'on' : 'off';
    $('whitelist-state').textContent = !known ? 'Whitelist status unavailable.' : on ? 'Whitelist is on — only whitelisted players can join.' : 'Whitelist is off — anyone with your address can join.';
    $('whitelist-state').dataset.hint = !known ? 'Whitelist status unavailable.' : on ? 'Only whitelisted players can join.' : 'Anyone with your address can join.';
    $('whitelist-toggle').textContent = on ? 'Turn whitelist off' : 'Turn whitelist on';
    $('whitelist-toggle').disabled = !known || whitelistBusy || !(canManage || (!blocked && stoppedShared()));
  }
  async function toggleWhitelist() {
    if (!whitelistKnown() || whitelistBusy) return;
    const turnOn = !whitelistOn();
    if (canManagePlayers()) { whitelistBusy = true; renderWhitelistState(); try { await playerAction(turnOn ? 'whitelist-on' : 'whitelist-off', ''); } finally { whitelistBusy = false; renderWhitelistState(); } return; }
    if (blocked || !stoppedShared()) return;
    whitelistBusy = true; renderWhitelistState();
    try {
      const ok = await panelAction('saveServerSettings', { settings: { 'white-list': turnOn } }, 'player-feedback', d => !d.settingsError && propertyValue('white-list', d.settings) === turnOn,
        turnOn ? 'Whitelist turned on.' : 'Whitelist turned off.');
      if (ok) window.seedToast?.(turnOn ? 'Whitelist turned on' : 'Whitelist turned off', 'success');
    } finally { whitelistBusy = false; renderWhitelistState(); }
  }
  async function playerAction(action, name, reasonText = '') {
    const nameless = action === 'whitelist-on' || action === 'whitelist-off';
    const offlineOk = ['ban', 'pardon', 'whitelist-add', 'whitelist-remove'].includes(action);
    const allowed = offlineOk ? canManageOfflineLists() : canManagePlayers();
    if (!allowed || (!nameless && !/^[A-Za-z0-9_]{1,16}$/.test(name))) return;
    const id = selectedId(), generation = selectionGeneration; $('player-feedback').textContent = 'Updating player…';
    const current = () => selectedId() === id && generation === selectionGeneration;
    const payload = { id, action, name: nameless ? '' : name };
    const cleanReason = typeof reasonText === 'string' ? reasonText.trim() : '';
    if (cleanReason && (action === 'kick' || action === 'ban')) payload.reason = cleanReason;
    const ok = await hooks.runAction('managePlayer', payload);
    if (!current()) return;
    if (ok) {
      const refreshed = await refreshDashboard(true);
      if (!current()) return;
      $('player-feedback').textContent = refreshed ? (canManagePlayers() ? 'Updated on the running server.' : 'Saved to server player lists.') : 'Action sent, but server data could not be refreshed.';
    } else $('player-feedback').textContent = 'Action was not confirmed. Check the error above and try again.';
  }
  function clearPlayerConfirm() {
    if (pendingPlayerConfirm?.timer) clearTimeout(pendingPlayerConfirm.timer);
    pendingPlayerConfirm = null;
    if ($('player-confirm')) $('player-confirm').hidden = true;
    if ($('player-confirm-reason')) $('player-confirm-reason').value = '';
  }
  function requestPlayerConfirm(action, name) {
    const allowed = action === 'ban' ? canManageOfflineLists() : canManagePlayers();
    if (!allowed || !/^[A-Za-z0-9_]{1,16}$/.test(name) || (action !== 'kick' && action !== 'ban')) return;
    clearOperatorConfirm();
    clearPlayerConfirm();
    const isBan = action === 'ban';
    pendingPlayerConfirm = { action, name, id: selectedId(), generation: selectionGeneration, timer: setTimeout(() => { clearPlayerConfirm(); $('player-feedback').textContent = 'Action cancelled.'; }, 30000) };
    $('player-confirm-title').textContent = isBan ? `Ban ${name} from this server?` : `Kick ${name} from the server?`;
    $('player-confirm-text').textContent = isBan ? `${name} won’t be able to rejoin until you unban them.` : `${name} will be disconnected right away and can rejoin later.`;
    $('player-confirm-reason-row').hidden = !isBan;
    $('player-confirm-reason').value = '';
    $('player-confirm-yes').textContent = isBan ? `Ban ${name}` : `Kick ${name}`;
    $('player-confirm').hidden = false;
    $('player-feedback').textContent = '';
    if (isBan) $('player-confirm-reason').focus();
    else $('player-confirm-yes').focus();
  }
  $('player-confirm-yes').addEventListener('click', () => {
    const pending = pendingPlayerConfirm;
    const reasonText = $('player-confirm-reason')?.value || '';
    clearPlayerConfirm();
    if (!pending || pending.id !== selectedId() || pending.generation !== selectionGeneration) return;
    void playerAction(pending.action, pending.name, reasonText);
  });
  $('player-confirm-cancel').addEventListener('click', () => { clearPlayerConfirm(); $('player-feedback').textContent = 'Cancelled.'; });
  $('player-confirm').addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); $('player-confirm-cancel').click(); }
    else if (event.key === 'Enter' && event.target === $('player-confirm-reason')) { event.preventDefault(); $('player-confirm-yes').click(); }
  });
  // OP gives full command access, so it takes a deliberate second click in the app (no native popup).
  function clearOperatorConfirm() {
    if (pendingOperator?.timer) clearTimeout(pendingOperator.timer);
    pendingOperator = null;
    if ($('operator-confirm')) $('operator-confirm').hidden = true;
  }
  function requestOperatorConfirm(action, name) {
    if (!canManageOfflineLists() || !/^[A-Za-z0-9_]{1,16}$/.test(name) || (action !== 'op' && action !== 'deop')) return;
    clearPlayerConfirm();
    clearOperatorConfirm();
    const granting = action === 'op';
    pendingOperator = { action, name, id: selectedId(), generation: selectionGeneration, timer: setTimeout(() => { clearOperatorConfirm(); $('operator-feedback').textContent = 'Operator change cancelled (no confirmation).'; }, 20000) };
    $('operator-confirm-title').textContent = granting ? `Give ${name} operator (OP) powers?` : `Remove operator (OP) powers from ${name}?`;
    $('operator-confirm-text').textContent = granting
      ? 'Operators can run any server command and edit the world.'
      : `${name} loses operator command access.`;
    $('operator-confirm-yes').textContent = granting ? `Grant OP to ${name}` : `Remove OP from ${name}`;
    $('operator-confirm').hidden = false;
    $('operator-feedback').textContent = '';
    $('operator-confirm-yes').focus();
  }
  $('operator-confirm-yes').addEventListener('click', () => {
    const pending = pendingOperator; clearOperatorConfirm();
    if (!pending || pending.id !== selectedId() || pending.generation !== selectionGeneration) return;
    void operatorAction(pending.action, pending.name);
  });
  $('operator-confirm-cancel').addEventListener('click', () => { clearOperatorConfirm(); $('operator-feedback').textContent = 'Operator change cancelled.'; $('player-name')?.focus(); });
  $('operator-confirm').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); $('operator-confirm-cancel').click(); } });
  async function operatorAction(action, name) {
    if (!canManageOfflineLists() || !/^[A-Za-z0-9_]{1,16}$/.test(name)) return;
    const id = selectedId(), generation = selectionGeneration; $('operator-feedback').textContent = 'Updating operator…';
    const current = () => selectedId() === id && generation === selectionGeneration;
    const ok = await hooks.runAction('manageOperator', { id, action, name });
    if (!current()) return;
    if (ok) {
      const refreshed = await refreshDashboard(true);
      if (!current()) return;
      $('operator-feedback').textContent = refreshed ? (canManagePlayers() ? `Sent ${action} ${name}.` : `Saved ${action} ${name} to ops.json.`) : 'Operator command sent, but server data could not be refreshed.';
    } else $('operator-feedback').textContent = 'Operator change failed. Check the error above and try again.';
  }
  const readAddUsername = () => {
    const raw = ($('player-name')?.value || '').trim();
    if (!/^[A-Za-z0-9_]{1,16}$/.test(raw)) { $('player-feedback').textContent = 'Enter a valid Minecraft username (1–16 letters, numbers, or underscores).'; $('player-name')?.focus(); return null; }
    return raw;
  };
  $('player-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = readAddUsername(); if (!name) return;
    $('player-name').value = '';
    void playerAction('whitelist-add', name);
  });
  $('player-add-op')?.addEventListener('click', () => {
    const name = readAddUsername(); if (!name) return;
    $('player-name').value = '';
    requestOperatorConfirm('op', name);
  });
  $('player-add-ban')?.addEventListener('click', () => {
    const name = readAddUsername(); if (!name) return;
    $('player-name').value = '';
    requestPlayerConfirm('ban', name);
  });
  $('whitelist-toggle').addEventListener('click', () => void toggleWhitelist());
  function handlePlayerRowClick(event) {
    const kick = event.target.closest('button[data-player]');
    if (kick && !kick.disabled) { requestPlayerConfirm('kick', kick.dataset.player); return; }
    const ban = event.target.closest('button[data-ban-player]');
    if (ban && !ban.disabled) { requestPlayerConfirm('ban', ban.dataset.banPlayer); return; }
    const listBtn = event.target.closest('button[data-list-action]');
    if (listBtn && !listBtn.disabled) { void playerAction(listBtn.dataset.listAction, listBtn.dataset.listName); return; }
    const opBtn = event.target.closest('button[data-op-action]');
    if (opBtn && !opBtn.disabled) requestOperatorConfirm(opBtn.dataset.opAction, opBtn.dataset.listName);
  }
  $('players-list').addEventListener('click', handlePlayerRowClick);
  $('players-previous-list').addEventListener('click', handlePlayerRowClick);

  const tunnelsBody = addPage('tunnels', 'Tunnels', 'How friends join', 'i-globe');
  const SOLO_TUNNELS_SCOPE = 'Each world gets its own free address from playit.gg.';
  const GROUP_TUNNELS_SCOPE = 'Group worlds share one address once set up.';
  const tunnelsScope = el('p', 'field-help', SOLO_TUNNELS_SCOPE); tunnelsScope.id = 'tunnels-scope';
  // The intro must not contradict the Group address section a group world shows below it.
  const renderTunnelsScope = () => {
    const isGroup = Boolean(state?.server?.group);
    tunnelsScope.textContent = isGroup ? GROUP_TUNNELS_SCOPE : SOLO_TUNNELS_SCOPE;
    tunnelsScope.dataset.hint = isGroup
      ? 'Once the group has its own address below, friends use it whoever hosts; until then they use the current host’s address.'
      : 'Friends enter this address in Minecraft → Multiplayer → Add Server to join from anywhere.';
  };
  // Bedrock players (phones, consoles, Windows Bedrock Edition) need an address AND a port. The switch itself stays in
  // Settings → Server; this row shows what to share, or where to turn it on.
  const addressesBedrock = el('section', 'card dashboard-card addresses-bedrock'); addressesBedrock.id = 'addresses-bedrock';
  addressesBedrock.innerHTML = '<div class="addresses-bedrock-head"><h2>Bedrock players</h2><button id="addresses-bedrock-open" type="button" class="button button-small">Bedrock setting</button></div>'
    + '<p id="addresses-bedrock-status" class="field-help"></p><div id="addresses-bedrock-slot" class="addresses-bedrock-slot"></div>';
  tunnelsBody.append(tunnelsScope, $('old-address'), $('public-card'), addressesBedrock, ...[$('group-address'), $('group-address-kept')].filter(Boolean), $('playit-panel'));
  function renderAddressesBedrock() {
    const server = state?.server ?? null, bedrock = server?.bedrock;
    addressesBedrock.hidden = !server || !bedrock || (!bedrock.supported && !bedrock.enabled);
    if (addressesBedrock.hidden) return;
    const row = seedBedrock?.addressRow(server) ?? null;
    // The Home card's row is the one tests and scripts find by data-bedrock-for; this copy is the Addresses page's own.
    if (row) { row.classList.remove('server-card-bedrock'); delete row.dataset.bedrockFor; }
    const shown = row ? `${row.querySelector('.bedrock-address').textContent}:${row.querySelector('.bedrock-port').textContent}` : '';
    if (addressesBedrock.dataset.shown !== shown) {
      addressesBedrock.dataset.shown = shown;
      if (row) {
        const copy = el('button', 'button button-small', 'Copy address'); copy.type = 'button'; copy.id = 'addresses-bedrock-copy';
        copy.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(row.querySelector('.bedrock-address').textContent); window.seedToast?.('Bedrock address copied', 'success'); }
          catch { window.seedToast?.('Couldn’t copy the address. Select it and copy it by hand.', 'error'); }
        });
        row.append(copy);
      }
      $('addresses-bedrock-slot').replaceChildren(...(row ? [row] : []));
    }
    $('addresses-bedrock-status').textContent = row ? 'Add this address and port in Bedrock.'
      : bedrock.enabled ? 'On. Shows once this world has a public address.'
      : 'Off. Enable Bedrock in Settings → Server.';
    $('addresses-bedrock-status').dataset.hint = 'Friends on phones, consoles, and Windows Bedrock Edition join using this address and port.';
    $('addresses-bedrock-open').hidden = Boolean(row);
  }
  $('addresses-bedrock-open').addEventListener('click', () => { selectPage('server-settings'); $('server-bedrock-card')?.scrollIntoView({ block: 'start' }); $('settings-bedrock-switch')?.focus({ preventScroll: true }); });

  const settingsBody = addPage('server-settings', 'Settings', 'Properties & launch', 'i-settings');
  // Each server.properties key keeps its field id (property-<key>, also the guard-tested hook) and is shown in a
  // plain-language group with one line of help; the key itself stays visible, small, for people who know the file.
  const PROPERTY_GROUPS = [
    ['World', [['motd', 'Message of the day', 'text', 200, 'Shown under the world’s name in the multiplayer list.'], ['difficulty', 'Difficulty', 'select', ['peaceful', 'easy', 'normal', 'hard'], ''], ['gamemode', 'Game mode', 'select', ['survival', 'creative', 'adventure', 'spectator'], 'For players joining for the first time.'], ['hardcore', 'Hardcore', 'boolean', null, 'Permanent death. Takes effect on the next start.'], ['pvp', 'Player versus player', 'boolean', null, 'Players can hurt each other.']]],
    ['Players', [['max-players', 'Max players', 'number', null, ''], ['white-list', 'Whitelist', 'boolean', null, 'Only players on the list can join. Manage it on the Players tab.'], ['allow-flight', 'Allow flight', 'boolean', null, 'Stops the server kicking players who fly with mods.'], ['spawn-protection', 'Spawn protection', 'number', null, 'Blocks around spawn that only operators can change. 0 turns it off.']]],
    ['Performance', [['view-distance', 'View distance', 'number', null, 'Chunks each player can see. Lower is lighter on this PC.'], ['simulation-distance', 'Simulation distance', 'number', null, 'Chunks where mobs, crops and farms keep running.']]],
    ['Connection', [['server-port', 'Server port', 'number', null, 'Players on your network join on this port. Each world needs its own.']]],
  ];
  const PROPERTY_FIELDS = PROPERTY_GROUPS.flatMap(([, fields]) => fields);
  settingsBody.insertAdjacentHTML('beforeend', '<section class="card dashboard-card properties-card"><h2>Server properties</h2><p id="properties-help" class="field-help"></p><form id="properties-form" class="properties-form"></form><p id="properties-feedback" class="field-help" role="status"></p></section>');
  const propertyInput = field => $('property-' + field);
  const propertiesDirty = new Set();
  const propertyRevisions = new Map();
  function propertyValue(field, values) {
    const value = values?.[field], kind = PROPERTY_FIELDS.find(([key]) => key === field)?.[2];
    if (kind === 'boolean') return value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined;
    if (kind === 'number') return value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined;
    return value;
  }
  for (const [title, fields] of PROPERTY_GROUPS) {
    const groupBox = el('div', 'settings-group'); const groupTitle = el('h3', 'settings-group-title', title);
    groupTitle.id = 'properties-group-' + title.toLowerCase(); groupBox.setAttribute('role', 'group'); groupBox.setAttribute('aria-labelledby', groupTitle.id);
    groupBox.append(groupTitle); $('properties-form').append(groupBox);
    for (const [field, label, kind, extra, help] of fields) {
      const group = el('div', 'property-row' + (kind === 'boolean' ? ' switch-row' : kind === 'text' ? ' is-wide' : '')); const input = el(kind === 'select' ? 'select' : 'input');
      input.id = 'property-' + field; input.name = field; input.dataset.field = field;
      if (kind === 'select') input.append(...extra.map(v => { const o = el('option', '', v.charAt(0).toUpperCase() + v.slice(1)); o.value = v; return o; }));
      else { input.type = kind === 'boolean' ? 'checkbox' : kind; if (kind === 'boolean') input.className = 'switch'; if (extra != null) input.maxLength = extra; if (kind === 'number') input.min = field === 'server-port' ? 1 : 0; if (field === 'server-port') input.max = 65535; }
      const text = el('label', 'setting-label'); text.htmlFor = input.id; text.append(el('span', 'setting-name', label), el('small', 'setting-key', field));
      if (help) { text.dataset.hint = help; input.dataset.hint = help; }
      const copy = el('div', 'property-copy'); copy.append(text);
      if (field === 'difficulty') {
        const lock = el('p', 'field-help setting-lock', 'Hardcore worlds always use Hard difficulty'); lock.id = 'property-difficulty-lock'; lock.hidden = true;
        input.setAttribute('aria-describedby', lock.id); copy.append(lock);
      }
      const fieldErr = el('p', 'field-help property-error'); fieldErr.id = 'property-error-' + field; fieldErr.setAttribute('role', 'alert'); fieldErr.hidden = true;
      copy.append(fieldErr);
      group.append(copy, input); groupBox.append(group);
    }
  }
  const propertiesStatus = el('span', 'properties-status'); propertiesStatus.id = 'properties-status'; propertiesStatus.setAttribute('role', 'status'); propertiesStatus.setAttribute('aria-live', 'polite');
  const propertiesDirtyNote = el('span', 'field-help properties-dirty'); propertiesDirtyNote.id = 'properties-dirty'; propertiesDirtyNote.setAttribute('role', 'status');
  const propertiesActions = el('div', 'page-actions properties-actions'); propertiesActions.append(propertiesDirtyNote, propertiesStatus); $('properties-form').append(propertiesActions);
  let propertiesSaveTimer = null, propertiesSaving = false, propertiesSaveQueued = false, propertiesStatusText = '', propertiesStatusTone = '';
  const PROPERTY_BOUNDS = {
    'spawn-protection': [0, 1000],
    'view-distance': [2, 32],
    'simulation-distance': [2, 32],
    'max-players': [1, 500],
    'server-port': [1, 65535],
  };
  function validatePropertyField(field) {
    const entry = PROPERTY_FIELDS.find(([key]) => key === field);
    if (!entry) return null;
    const [, , kind] = entry;
    const input = propertyInput(field);
    if (kind === 'boolean' || kind === 'select') return null;
    const raw = input.value;
    if (kind === 'text') {
      if (raw.length > 200) return 'Keep this under 200 characters.';
      if (/[\x00-\x1f\x7f]/.test(raw)) return 'Remove control characters.';
      return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) return 'Enter a whole number (empty is not zero).';
    const [min, max] = PROPERTY_BOUNDS[field] || [0, 65535];
    if (!/^\d{1,5}$/.test(trimmed) || Number(trimmed) < min || Number(trimmed) > max) {
      return `Enter a whole number from ${min} to ${max}.`;
    }
    return null;
  }
  function setPropertiesStatus(text, tone = '') {
    propertiesStatusText = text;
    propertiesStatusTone = tone;
    const node = $('properties-status');
    if (node) { node.textContent = text; node.dataset.tone = tone; node.hidden = !text; }
  }
  const clearT = t => { if (t != null && typeof clearTimeout === 'function') clearTimeout(t); };
  const setT = (fn, ms) => (typeof setTimeout === 'function' ? setTimeout(fn, ms) : null);
  function resetPropertiesAutosave() {
    clearT(propertiesSaveTimer); propertiesSaveTimer = null;
    propertiesSaving = false; propertiesSaveQueued = false;
    propertiesDirty.clear();
    setPropertiesStatus('', '');
    for (const [field] of PROPERTY_FIELDS) {
      const errNode = $('property-error-' + field);
      if (errNode) { errNode.textContent = ''; errNode.hidden = true; }
      propertyInput(field)?.removeAttribute('aria-invalid');
    }
  }
  function readProperties() {
    const values = {}; for (const [field, , kind] of PROPERTY_FIELDS) { const input = propertyInput(field); if (!propertiesDirty.has(field)) continue; if (kind === 'boolean') values[field] = input.checked; else values[field] = kind === 'number' ? Number(input.value) : input.value; }
    return values;
  }
  function renderProperties() {
    const current = dashboard?.settings;
    const stopped = stoppedShared();
    const isRunning = Boolean(state?.server && ['running', 'starting'].includes(state.server.state));
    let invalidCount = 0;
    for (const [field, , kind] of PROPERTY_FIELDS) {
      const input = propertyInput(field); input.disabled = blocked || !stopped || !dashboard || Boolean(dashboard.settingsError);
      const value = propertyValue(field, current);
      if (!propertiesDirty.has(field)) {
        if (kind === 'boolean') { input.checked = value === true; input.indeterminate = value === undefined; }
        else input.value = value == null ? '' : String(value);
      }
      const errMsg = propertiesDirty.has(field) ? validatePropertyField(field) : null;
      if (errMsg) invalidCount++;
      const errNode = $('property-error-' + field);
      if (errNode) { errNode.textContent = errMsg || ''; errNode.hidden = !errMsg; }
      if (errMsg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
    // Hardcore worlds always use Hard difficulty: while Hardcore is on, difficulty shows Hard and is locked.
    const hardcore = propertyInput('hardcore').checked;
    if (hardcore && propertyInput('difficulty').value !== 'hard') { propertyInput('difficulty').value = 'hard'; propertiesDirty.add('difficulty'); }
    if (hardcore) propertyInput('difficulty').disabled = true;
    $('property-difficulty-lock').hidden = !hardcore;
    const unknown = Array.isArray(dashboard?.settings?.unknownKeys) ? ` (${dashboard.settings.unknownKeys.length} extra kept)` : '';
    const propHelp = $('properties-help');
    propHelp.textContent = !dashboard ? 'Refresh data to read properties.'
      : dashboard.settingsError ? `Properties unavailable: ${dashboard.settingsError}.`
      : isRunning ? `Server is running — stop to edit properties. Applies next start.${unknown}`
      : stopped ? `Saves automatically. Applies next start.${unknown}`
      : `Stop the server to change settings.${unknown}`;
    propHelp.dataset.hint = 'Each setting saves automatically to server.properties and takes effect on the next start.';
    if (groupEditBlocker()) propHelp.textContent = groupEditBlocker();
    else if (stopped && stoppedGroupCopy() && dashboard && !dashboard.settingsError) {
      propHelp.textContent += ' Shared with your group.';
      propHelp.dataset.hint += ' Changes are shared with everyone in your hosting group.';
    }
    const unsaved = invalidCount ? 0 : Object.entries(readProperties()).filter(([field, value]) => value !== propertyValue(field, current)).length;
    $('properties-dirty').textContent = invalidCount ? 'Fix highlighted value to save' : propertiesSaving ? 'Saving…' : unsaved ? 'Unsaved changes…' : '';
    setPropertiesStatus(propertiesStatusText, propertiesStatusTone);
  }
  async function savePropertiesNow() {
    clearT(propertiesSaveTimer); propertiesSaveTimer = null;
    if (propertiesSaving) { propertiesSaveQueued = true; return; }
    if (blocked || !stoppedShared() || !dashboard || dashboard.settingsError) return;
    for (const field of propertiesDirty) {
      const err = validatePropertyField(field);
      if (err) {
        $('properties-feedback').textContent = err;
        setPropertiesStatus('', '');
        renderProperties();
        return;
      }
    }
    const changed = {};
    for (const [field, value] of Object.entries(readProperties())) {
      const before = propertyValue(field, dashboard?.settings);
      if (value !== undefined && value !== before) changed[field] = value;
    }
    if (!Object.keys(changed).length) {
      propertiesDirty.clear();
      renderProperties();
      return;
    }
    const revisions = new Map(propertyRevisions);
    const generation = selectionGeneration;
    propertiesSaving = true;
    setPropertiesStatus('Saving…', 'busy');
    renderProperties();
    try {
      const ok = await panelAction('saveServerSettings', { settings: changed }, 'properties-feedback', d => !d.settingsError && Object.entries(changed).every(([k, v]) => propertyValue(k, d.settings) === v), 'Verified saved properties against the server read-back.');
      if (generation !== selectionGeneration) return;
      if (ok) {
        for (const field of Object.keys(changed)) if (propertyRevisions.get(field) === revisions.get(field)) propertiesDirty.delete(field);
        setPropertiesStatus('Saved', 'ok');
      } else {
        setPropertiesStatus('Not saved', 'error');
      }
    } finally {
      propertiesSaving = false;
      if (generation === selectionGeneration) renderProperties();
      if (generation === selectionGeneration && (propertiesSaveQueued || propertiesDirty.size > 0)) {
        propertiesSaveQueued = false;
        const stillValid = [...propertiesDirty].every(f => !validatePropertyField(f));
        if (stillValid && propertiesDirty.size > 0) schedulePropertiesAutosave(true);
      }
    }
  }
  function schedulePropertiesAutosave(immediate = false) {
    clearT(propertiesSaveTimer); propertiesSaveTimer = null;
    if (propertiesSaving) { propertiesSaveQueued = true; return; }
    if (blocked || !stoppedShared() || !dashboard || dashboard.settingsError) return;
    for (const field of propertiesDirty) {
      if (validatePropertyField(field)) { setPropertiesStatus('', ''); return; }
    }
    const delayMs = immediate ? 120 : 400;
    propertiesSaveTimer = setT(() => { propertiesSaveTimer = null; void savePropertiesNow(); }, delayMs);
  }
  $('properties-form').addEventListener('input', event => {
    const field = event.target?.dataset?.field;
    if (!field) return;
    propertiesDirty.add(field);
    propertyRevisions.set(field, (propertyRevisions.get(field) || 0) + 1);
    if (field === 'hardcore' && event.target.checked) {
      propertyInput('difficulty').value = 'hard';
      propertiesDirty.add('difficulty');
      propertyRevisions.set('difficulty', (propertyRevisions.get('difficulty') || 0) + 1);
    }
    setPropertiesStatus('', '');
    renderProperties();
    const kind = PROPERTY_FIELDS.find(([k]) => k === field)?.[2];
    schedulePropertiesAutosave(kind === 'boolean' || kind === 'select');
  });
  $('properties-form').addEventListener('focusout', event => {
    if (event.relatedTarget && $('properties-form').contains(event.relatedTarget)) return;
    const field = event.target?.dataset?.field;
    if (field && propertiesDirty.has(field)) void savePropertiesNow();
  });
  $('properties-form').addEventListener('submit', event => { event.preventDefault(); void savePropertiesNow(); });
  // One memory guide for the setup guide and Settings. A slider ends at this PC's memory, and its track shows too
  // little (under 2 GB), recommended (up to about half of this PC, leaving the rest for the PC and your own game) and
  // too much. Without a reading from this PC the sliders keep their previous 512 MiB–64 GB range and plain track.
  const RAM_MIN = 512, RAM_STEP = 512, RAM_FALLBACK_MAX = 65536, RAM_ENOUGH = 2048;
  const ramGB = mib => mib % 1024 === 0 ? String(mib / 1024) : (mib / 1024).toFixed(1);
  const RAM_ZONE_NAMES = { low: 'Too little', good: 'Recommended', high: 'Too much' };
  // `advice` (a world's dashboard.memoryAdvice) narrows the recommended zone to what this world needs on this PC.
  function memoryGuide(system, fallbackMax = RAM_FALLBACK_MAX, advice = null) {
    const total = system?.totalMemoryMiB;
    if (!Number.isSafeInteger(total) || total < RAM_MIN + RAM_STEP) return { total: null, max: fallbackMax, low: RAM_ENOUGH, high: null, advice: null };
    const max = Math.floor(total / RAM_STEP) * RAM_STEP;
    if (advice && Number.isSafeInteger(advice.low) && Number.isSafeInteger(advice.high) && advice.low >= RAM_MIN && advice.low <= advice.high && typeof advice.reason === 'string') {
      const high = Math.min(max, advice.high);
      return { total, max, low: Math.min(advice.low, high), high, advice };
    }
    const high = Math.min(max, Math.max(RAM_MIN, Math.round(total / 2 / RAM_STEP) * RAM_STEP));
    return { total, max, low: Math.min(RAM_ENOUGH, high), high, advice: null };
  }
  const memoryZone = (guide, mib) => guide.high === null ? null : mib < guide.low ? 'low' : mib > guide.high ? 'high' : 'good';
  const memoryRange = guide => guide.low === guide.high ? `${ramGB(guide.low)} GB` : `${ramGB(guide.low)}–${ramGB(guide.high)} GB`;
  function memoryHelp(guide) {
    if (guide.advice) return `Recommended: ${memoryRange(guide)} for ${guide.advice.reason}.${guide.advice.note ? ' ' + guide.advice.note : ''}`;
    return guide.total === null ? null : `This PC has ${ramGB(guide.total)} GB. Recommended: ${memoryRange(guide)}, which leaves the rest for this PC and your own game.`;
  }
  function memoryZoneText(guide, zone) {
    if (guide.advice) {
      if (zone === 'low') return `Too little · this world can lag under ${ramGB(guide.low)} GB`;
      if (zone === 'high') return `More than this world needs · ${memoryRange(guide)} is enough`;
      return `Recommended · ${memoryRange(guide)}`;
    }
    if (zone === 'low') return `Too little · under ${ramGB(guide.low)} GB a server can lag or run out of memory`;
    if (zone === 'high') return `Too much · leaves too little memory for this PC (${ramGB(guide.total)} GB in total)`;
    return `Recommended · ${memoryRange(guide)} on this PC`;
  }
  // Paints a slider track's zones and its zone label; returns the zone for the chosen amount (null without a reading).
  function paintMemoryGuide(slider, label, guide, mib) {
    const zone = memoryZone(guide, mib);
    const min = Number(slider.min) || RAM_MIN, at = value => Math.max(0, Math.min(100, ((value - min) / (guide.max - min)) * 100)).toFixed(1) + '%';
    slider.classList.toggle('has-zones', zone !== null); slider.dataset.zone = zone ?? '';
    // Zone edges sit halfway between slider steps, so a recommended range of one step (2 GB on a 4 GB PC) still
    // shows as a green band instead of a zero-width line.
    if (zone) { slider.style?.setProperty?.('--ram-low-end', at(guide.low - RAM_STEP / 2)); slider.style?.setProperty?.('--ram-high-start', at(guide.high + RAM_STEP / 2)); }
    else { slider.style?.removeProperty?.('--ram-low-end'); slider.style?.removeProperty?.('--ram-high-start'); }
    if (label) { label.hidden = zone === null; label.dataset.zone = zone ?? ''; label.textContent = zone ? memoryZoneText(guide, zone) : ''; }
    return zone;
  }
  // Presets beyond this PC's memory stay visible but cannot be chosen; each preset carries its zone colour.
  function guideMemoryPresets(container, guide, locked) {
    for (const btn of container?.querySelectorAll('button[data-ram]') ?? []) {
      const mib = Number(btn.dataset.ram), tooBig = mib > guide.max;
      btn.disabled = locked || tooBig;
      btn.title = tooBig ? `More than this PC has (${ramGB(guide.total)} GB)` : '';
      btn.dataset.zone = memoryZone(guide, mib) ?? '';
    }
  }
  const memory = Object.freeze({ guide: memoryGuide, zone: memoryZone, zoneName: zone => RAM_ZONE_NAMES[zone] ?? '', help: memoryHelp, paint: paintMemoryGuide, presets: guideMemoryPresets });
  // Bedrock players: the one switch (shared with the Setup guide through bedrock.js, loaded before this file).
  const seedBedrock = window.seedBedrock ?? null;
  const bedrockSwitch = seedBedrock ? seedBedrock.createSwitch('settings') : null;
  if (bedrockSwitch) {
    const bedrockCard = el('section', 'card dashboard-card'); bedrockCard.id = 'server-bedrock-card';
    bedrockCard.append(el('h2', '', 'Bedrock players'), bedrockSwitch);
    settingsBody.append(bedrockCard);
    seedBedrock.bind(bedrockSwitch, { server: () => state?.server ?? null, run: (method, payload) => hooks ? hooks.runAction(method, payload) : Promise.resolve(false), after: () => renderBedrock() });
  }
  function renderBedrock() {
    renderAddressesBedrock();
    if (bedrockSwitch) seedBedrock.render(bedrockSwitch, state?.server ?? null, { editable: stoppedShared(), blocker: groupEditBlocker(), busy: blocked, group: Boolean(state?.server?.group) });
  }
  const memoryCard = el('section', 'card dashboard-card'); memoryCard.id = 'server-memory-card';
  memoryCard.innerHTML = '<div class="memory-card-head"><h2 data-hint="Java heap (-Xmx). The range fits this world and this PC.">Memory allocation</h2><output id="settings-memory-value" class="ram-value-readout" for="settings-memory-slider">2 GB (2,048 MiB)</output></div><p id="settings-memory-help" class="field-help">Adjust Java heap (-Xmx). 4 GB suits vanilla and light mods; 6–8 GB suits larger modpacks.</p><label class="sr-only" for="settings-memory-slider">Server memory allocation</label><input id="settings-memory-slider" class="ram-slider" type="range" min="512" max="32768" step="512" value="2048" aria-describedby="settings-memory-help settings-memory-zone"><p id="settings-memory-zone" class="ram-zone" hidden></p><div id="settings-memory-presets" class="ram-presets" role="group" aria-label="Memory presets"><button type="button" class="button button-small ram-preset" data-ram="2048">2 GB</button><button type="button" class="button button-small ram-preset" data-ram="4096">4 GB</button><button type="button" class="button button-small ram-preset" data-ram="6144">6 GB</button><button type="button" class="button button-small ram-preset" data-ram="8192">8 GB</button><button type="button" class="button button-small ram-preset" data-ram="12288">12 GB</button></div><div class="memory-card-actions"><span id="settings-memory-feedback" class="field-help" role="status"></span><button id="settings-memory-save" type="button" class="button button-small button-primary" disabled>Save memory</button></div>';
  settingsBody.append(memoryCard);
  let memoryDirty = false;
  const formatRam = mib => mib % 1024 === 0 ? `${mib / 1024} GB` : `${(mib / 1024).toFixed(1)} GB`;
  function currentServerMemoryMiB() {
    const flag = state?.server?.profile?.args?.find(arg => /^-Xmx\d+[mMgG]$/.test(arg));
    const m = flag && /^-Xmx(\d+)([mMgG])$/.exec(flag);
    return m ? Number(m[1]) * (m[2].toLowerCase() === 'g' ? 1024 : 1) : null;
  }
  const SETTINGS_RAM_FALLBACK_MAX = 32768, settingsMemoryHelp = 'Adjust Java heap (-Xmx). ';
  const settingsGuide = () => memoryGuide(state?.system, SETTINGS_RAM_FALLBACK_MAX, dashboard?.serverId === state?.server?.id ? dashboard?.memoryAdvice ?? null : null);
  function paintMemorySlider(mib) {
    const slider = $('settings-memory-slider'), guide = settingsGuide();
    if (slider.max !== String(guide.max)) slider.max = String(guide.max);
    const min = Number(slider.min) || RAM_MIN, max = guide.max;
    const clamped = Math.min(max, Math.max(min, Number.isFinite(mib) ? mib : 2048));
    slider.step = clamped % 512 !== 0 ? '1' : '512';
    slider.value = String(clamped);
    const pct = Math.max(0, Math.min(100, ((clamped - min) / (max - min)) * 100));
    slider.style?.setProperty?.('--range-pct', pct.toFixed(1) + '%');
    const zone = paintMemoryGuide(slider, $('settings-memory-zone'), guide, clamped);
    // A server saved above this PC's memory shows what is really configured until another amount is chosen.
    const over = Number.isFinite(mib) && guide.total !== null && mib > guide.max, shown = over ? mib : clamped;
    if (over) $('settings-memory-zone').textContent = `More than this PC has · ${ramGB(guide.total)} GB in total. Choose less and save.`;
    const label = `${formatRam(shown)} (${shown.toLocaleString()} MiB)`;
    $('settings-memory-value').textContent = label; $('settings-memory-value').classList.toggle('is-over', over);
    $('settings-memory-value').dataset.zone = over || !zone ? '' : zone; // the amount takes its zone's colour, never green next to a warning
    slider.setAttribute('aria-valuetext', over ? `${label}, more than this PC has` : zone ? `${label}, ${RAM_ZONE_NAMES[zone].toLowerCase()}` : label);
    $('settings-memory-help').textContent = guide.advice ? memoryHelp(guide) : settingsMemoryHelp + (memoryHelp(guide) ?? '4 GB suits vanilla and light mods; 6–8 GB suits larger modpacks.');
    for (const btn of $('settings-memory-presets').querySelectorAll('[data-ram]')) btn.classList.toggle('is-selected', !over && Number(btn.dataset.ram) === clamped);
  }
  function renderMemoryCard() {
    const server = state?.server;
    const editable = stoppedLocal() && Boolean(server?.profile?.executable);
    const current = currentServerMemoryMiB();
    if (!memoryDirty) paintMemorySlider(current ?? 2048);
    $('settings-memory-slider').disabled = !editable;
    guideMemoryPresets($('settings-memory-presets'), settingsGuide(), !editable);
    const chosen = Number($('settings-memory-slider').value);
    $('settings-memory-save').disabled = !editable || (!memoryDirty && chosen === current);
    if (!server?.profile?.executable) $('settings-memory-feedback').textContent = 'Set a Java executable in Advanced launch settings or Setup guide first.';
    else if (blocked) $('settings-memory-feedback').textContent = 'Another action is running; memory can be changed when it finishes.';
    else if (!stoppedLocal()) $('settings-memory-feedback').textContent = 'Stop this owned server to change memory.';
    else if (!memoryDirty) $('settings-memory-feedback').textContent = current ? `Configured: ${formatRam(current)}${current > settingsGuide().max ? ', more than this PC has. Choose less and save.' : ''}` : 'No -Xmx flag detected; saving applies the selected heap.';
  }
  $('settings-memory-slider').addEventListener('input', () => { memoryDirty = true; paintMemorySlider(Number($('settings-memory-slider').value)); renderMemoryCard(); $('settings-memory-feedback').textContent = 'Unsaved memory change.'; });
  $('settings-memory-presets').addEventListener('click', event => {
    const btn = event.target.closest('button[data-ram]'); if (!btn || btn.disabled) return;
    memoryDirty = true; paintMemorySlider(Number(btn.dataset.ram)); renderMemoryCard(); $('settings-memory-feedback').textContent = 'Unsaved memory change.';
  });
  $('settings-memory-save').addEventListener('click', async () => {
    if ($('settings-memory-save').disabled || !hooks) return;
    const javaExecutable = state?.server?.profile?.executable; const memoryMiB = Number($('settings-memory-slider').value);
    if (!javaExecutable || !Number.isSafeInteger(memoryMiB) || memoryMiB < 512 || memoryMiB > settingsGuide().max) return;
    $('settings-memory-feedback').textContent = 'Saving memory…';
    const ok = await hooks.runAction('configureSimpleProfile', { javaExecutable, memoryMiB });
    if (ok) { memoryDirty = false; renderMemoryCard(); $('settings-memory-feedback').textContent = `Saved · ${formatRam(memoryMiB)} allocated.`; window.seedToast?.(`Memory set to ${formatRam(memoryMiB)}`, 'success'); }
    else $('settings-memory-feedback').textContent = 'Could not save memory. Check the error above.';
  });
  settingsBody.insertAdjacentHTML('beforeend', '<section id="hosting-prefs-card" class="card dashboard-card"><h2 data-hint="Control unattended startup and automatic crash recovery for this world.">Automation &amp; crash recovery</h2><div class="prefs-stack"><label class="inline-check" data-hint="Solo worlds only; one server can run at a time."><input id="pref-autostart" type="checkbox" disabled> <span>Auto-start when Seed Hosting opens</span></label><label class="inline-check" data-hint="On by default; up to 3 retries in 10 minutes with backoff."><input id="pref-autorestart" type="checkbox" disabled> <span>Auto-restart if Minecraft crashes</span></label></div><p id="pref-crash-status" class="field-help" hidden></p><p id="hosting-prefs-feedback" class="field-help" role="status"></p></section><section id="server-upgrade-card" class="card dashboard-card"><h2 data-hint="Backs up first, updates mods, then checks the server starts.">Minecraft version</h2><p id="upgrade-current" class="field-help">Stop the server to switch versions.</p><form id="upgrade-form" class="dashboard-inline-form upgrade-form"><div><label for="upgrade-version">Version</label><select id="upgrade-version" required></select></div><div><label for="upgrade-loader">Server type</label><select id="upgrade-loader"><option value="">Keep current</option><option value="vanilla">Vanilla</option><option value="fabric">Fabric</option><option value="paper">Paper (plugins)</option><option value="purpur">Purpur (plugins)</option><option value="neoforge">NeoForge</option><option value="forge">Forge</option></select></div><button id="upgrade-check" type="submit" class="button">Review switch</button></form><div class="upgrade-list-tools"><label id="upgrade-test-versions-label" class="inline-check" data-hint="Snapshots and pre-releases. They can break worlds."><input id="upgrade-show-test" type="checkbox"> Show test versions</label><span id="upgrade-versions-status" class="field-help" role="status" hidden></span><button id="upgrade-versions-retry" type="button" class="button button-small" hidden>Try again</button></div><div id="upgrade-preview" class="upgrade-preview" hidden><p id="upgrade-preview-summary" class="field-help"></p><ul id="upgrade-plan" class="upgrade-plan" aria-label="What the switch does"></ul><div id="upgrade-downgrade" class="upgrade-warning" role="alert" hidden><p id="upgrade-downgrade-text"></p><label class="inline-check"><input id="upgrade-downgrade-ok" type="checkbox"> I understand</label></div><details id="upgrade-details" class="upgrade-details"><summary><svg class="icon summary-chevron" aria-hidden="true"><use href="#i-chevron"/></svg><span class="summary-title">Details</span></summary><ul id="upgrade-mod-list" class="dashboard-list compact-list" aria-label="Mod check"></ul></details><label class="inline-check" data-hint="Each mod gets its build for the new version; mods without one are turned off."><input id="upgrade-update-mods" type="checkbox" checked> Update mods</label><div class="page-actions"><button id="upgrade-apply" type="button" class="button button-primary">Back up &amp; switch</button><button id="upgrade-clear" type="button" class="button">Cancel</button></div></div><div id="upgrade-result" class="upgrade-result" role="status" hidden><h3 id="upgrade-result-title"></h3><ul id="upgrade-result-list"></ul></div><p id="upgrade-feedback" class="field-help" role="status"></p></section>');
  let upgradePreview = null, upgradeBusy = false;
  // Version lists, per world and server type, for this session: { versions, at } or { error, at }.
  const upgradeVersionCache = new Map(); let upgradeVersionsLoading = null;
  const LOADER_TITLES = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt', paper: 'Paper', purpur: 'Purpur', neoforge: 'NeoForge', forge: 'Forge' };
  const loaderTitle = loader => LOADER_TITLES[loader] ?? (loader ? loader.charAt(0).toUpperCase() + loader.slice(1) : 'Unknown type');
  function resetUpgrade() { upgradePreview = null; upgradeBusy = false; $('upgrade-loader').value = ''; $('upgrade-preview').hidden = true; $('upgrade-result').hidden = true; $('upgrade-downgrade-ok').checked = false; $('upgrade-feedback').textContent = ''; $('upgrade-feedback').classList.remove('is-error'); }
  function renderHostingPrefs() {
    const server = state?.server;
    const prefs = dashboard?.hostingPrefs || server?.hostingPrefs;
    const isGroup = Boolean(server?.group);
    const canEdit = !blocked && Boolean(server?.id);
    $('pref-autostart').checked = Boolean(prefs?.autoStart);
    $('pref-autostart').disabled = !canEdit || isGroup;
    $('pref-autostart').title = isGroup ? 'Starting with the app is off for group worlds, so the app never takes the world from a friend who is about to host.' : '';
    $('pref-autorestart').checked = Boolean(prefs?.autoRestartOnCrash) && !isGroup;
    $('pref-autorestart').disabled = !canEdit || isGroup;
    $('pref-autorestart').title = isGroup ? 'Restarting after a crash is off for group worlds: someone restarts it on purpose, so the world never starts by itself while a friend may host it.' : '';
    const crashState = dashboard?.crashAutoRestart || server?.crashAutoRestart;
    const statusEl = $('pref-crash-status');
    if (isGroup) {
      // A shared world is never restarted unattended, so no countdown applies to it.
      statusEl.hidden = true;
      statusEl.textContent = '';
    } else if (crashState?.paused) {
      statusEl.hidden = false;
      statusEl.textContent = `Auto-restart paused after ${crashState.recentAttempts}/${crashState.maxAttempts} recent crashes. Review Crash reports on Console before starting again.`;
    } else if (crashState?.pendingAt && crashState.pendingAt > Date.now()) {
      statusEl.hidden = false;
      // recentAttempts counts restarts already made; the pending one is the next attempt.
      statusEl.textContent = `Crash auto-restart scheduled for ${new Date(crashState.pendingAt).toLocaleTimeString()} (attempt ${Math.min(crashState.recentAttempts + 1, crashState.maxAttempts)}/${crashState.maxAttempts}).`;
    } else {
      statusEl.hidden = true;
      statusEl.textContent = '';
    }
  }
  async function saveHostingToggle(patch, label) {
    const id = selectedId(), generation = selectionGeneration; if (!id || blocked) return;
    $('hosting-prefs-feedback').textContent = 'Saving preference…';
    const current = () => selectedId() === id && generation === selectionGeneration;
    const ok = await hooks.runAction('saveServerHostingPrefs', { id, ...patch });
    if (!current()) return;
    if (ok) { await refreshDashboard(true); if (current()) $('hosting-prefs-feedback').textContent = label; }
    else { renderHostingPrefs(); $('hosting-prefs-feedback').textContent = 'Could not save preference. Check the error above.'; }
  }
  $('pref-autostart').addEventListener('change', () => void saveHostingToggle({ autoStart: $('pref-autostart').checked }, $('pref-autostart').checked ? 'Enabled auto-start on launch (cleared on other servers).' : 'Disabled auto-start on launch.'));
  $('pref-autorestart').addEventListener('change', () => void saveHostingToggle({ autoRestartOnCrash: $('pref-autorestart').checked }, $('pref-autorestart').checked ? 'Enabled automatic crash restart.' : 'Disabled automatic crash restart.'));
  // Versions are fetched once Settings → Server is open, so opening the app never waits on version servers.
  window.addEventListener('seedhost-page-changed', () => { if (currentPage === 'server-settings') renderUpgradeCard(); });
  const upgradeKey = () => `${selectedId() ?? ''}|${$('upgrade-loader').value}`;
  // The list for this world's server type (or the type picked in Server type), newest first, from the main process.
  async function loadUpgradeVersions(force = false) {
    const id = selectedId(); if (!id || !window.seedhost) return;
    const key = upgradeKey(), cached = upgradeVersionCache.get(key);
    if (!force && (upgradeVersionsLoading === key || (cached && Date.now() - cached.at < 10 * 60 * 1000))) return;
    upgradeVersionsLoading = key; renderUpgradeCard();
    const loader = $('upgrade-loader').value;
    let entry;
    try {
      const list = await window.seedhost.call('listUpgradeVersions', { id, ...(loader ? { loader } : {}) });
      entry = Array.isArray(list?.versions) ? { list, at: Date.now() } : { error: 'No versions came back', at: Date.now() };
    } catch (error) { entry = { error: reason(error), at: Date.now() }; }
    upgradeVersionCache.set(key, entry);
    if (upgradeVersionsLoading === key) upgradeVersionsLoading = null;
    if (upgradeKey() === key) { fillUpgradeVersions(); renderUpgradeCard(); }
  }
  // Newer, current and older versions in their own groups; test versions only when asked for.
  function fillUpgradeVersions() {
    const select = $('upgrade-version'), entry = upgradeVersionCache.get(upgradeKey()), list = entry?.list;
    const previous = select.value, showTest = $('upgrade-show-test').checked;
    const versions = (list?.versions ?? []).filter(v => typeof v?.id === 'string' && (showTest || !v.test || v.relation === 'current'));
    const groups = [['newer', 'Newer versions'], ['current', 'Current version'], ['older', 'Older versions (may damage your world)']];
    select.replaceChildren(...groups.map(([relation, label]) => {
      const rows = versions.filter(v => v.relation === relation); if (!rows.length) return null;
      const group = document.createElement('optgroup'); group.label = label;
      group.append(...rows.map(v => { const option = document.createElement('option'); option.value = v.id; option.textContent = v.id + (relation === 'current' ? ' (current)' : v.test ? ' (test)' : ''); return option; }));
      return group;
    }).filter(Boolean));
    const ids = versions.map(v => v.id);
    select.value = ids.includes(previous) ? previous : (versions.find(v => v.relation === 'newer' && !v.test) ?? versions.find(v => v.relation === 'current') ?? versions[0])?.id ?? '';
  }
  const UPGRADE_STEPS = { 'backing up the world': 'Backing up the world…', 'updating mods': 'Updating mods…', 'test-starting the server': 'Test-starting the server…' };
  function renderUpgradeCard() {
    const server = state?.server, entry = upgradeVersionCache.get(upgradeKey()), list = entry?.list ?? null;
    const loader = server?.mods?.loader || list?.loader || null, mc = server?.mods?.gameVersion || list?.current || null;
    const stoppedHere = stoppedShared() && Boolean(server?.profile?.executable);
    $('upgrade-current').textContent = `${loader || mc ? `${loaderTitle(loader)}${mc ? ` · Minecraft ${mc}` : ''}` : 'Version unknown'}${stoppedHere ? '' : ' · Stop the server to switch'}`;
    const loading = upgradeVersionsLoading === upgradeKey();
    const status = loading && !list ? 'Loading versions…' : entry?.error ? 'Couldn’t load versions. Check your internet.' : '';
    $('upgrade-versions-status').textContent = status; $('upgrade-versions-status').hidden = !status;
    $('upgrade-versions-status').title = entry?.error ?? ''; // the technical reason, on hover
    $('upgrade-versions-retry').hidden = !entry?.error || loading;
    const editable = stoppedHere && !upgradeBusy;
    const chosen = $('upgrade-version').value, sameAsNow = chosen && chosen === mc && !$('upgrade-loader').value;
    $('upgrade-loader').disabled = !editable; $('upgrade-show-test').disabled = !list;
    $('upgrade-version').disabled = !editable || !list;
    $('upgrade-check').disabled = !editable || !list || !chosen || sameAsNow;
    $('upgrade-check').title = sameAsNow ? 'This world already runs this version.' : '';
    const older = Boolean(upgradePreview?.downgrade);
    $('upgrade-apply').disabled = !editable || !upgradePreview || (older && !$('upgrade-downgrade-ok').checked);
    $('upgrade-update-mods').disabled = !editable; $('upgrade-downgrade-ok').disabled = !editable;
    $('upgrade-clear').disabled = upgradeBusy;
    const step = upgradeBusy && /^upgradeServer: (.+)$/.exec(String(state?.busy ?? ''))?.[1];
    if (step) $('upgrade-feedback').textContent = UPGRADE_STEPS[step] ?? (/^downloading /.test(step) ? step.charAt(0).toUpperCase() + step.slice(1) + '…' : 'Switching…');
    if (server?.id && !entry && !loading && currentPage === 'server-settings') void loadUpgradeVersions();
  }
  $('upgrade-loader').addEventListener('change', () => { upgradePreview = null; $('upgrade-preview').hidden = true; fillUpgradeVersions(); renderUpgradeCard(); void loadUpgradeVersions(); });
  $('upgrade-show-test').addEventListener('change', () => { fillUpgradeVersions(); renderUpgradeCard(); });
  $('upgrade-version').addEventListener('change', () => { if (upgradePreview) { upgradePreview = null; $('upgrade-preview').hidden = true; } renderUpgradeCard(); });
  $('upgrade-versions-retry').addEventListener('click', () => { upgradeVersionCache.delete(upgradeKey()); void loadUpgradeVersions(true); });
  $('upgrade-downgrade-ok').addEventListener('change', () => renderUpgradeCard());
  const listLine = (label, names, hint) => { const li = el('li', '', `${label}: ${names.join(', ')}`); if (hint) li.dataset.hint = hint; return li; };
  $('upgrade-form').addEventListener('submit', async event => {
    event.preventDefault(); if ($('upgrade-check').disabled) return;
    const id = selectedId(), generation = selectionGeneration;
    const targetGameVersion = $('upgrade-version').value;
    const targetLoader = $('upgrade-loader').value || undefined;
    if (!targetGameVersion) return;
    upgradeBusy = true; $('upgrade-result').hidden = true; $('upgrade-feedback').classList.remove('is-error'); renderUpgradeCard(); $('upgrade-feedback').textContent = 'Checking your mods…';
    try {
      const preview = await window.seedhost.call('previewServerUpgrade', { id, targetGameVersion, ...(targetLoader ? { targetLoader } : {}) });
      if (selectedId() !== id || generation !== selectionGeneration) return;
      upgradePreview = preview;
      const mods = Array.isArray(preview?.mods) ? preview.mods : [];
      const titles = status => mods.filter(m => m.status === status).map(m => m.title || m.name);
      const update = Array.isArray(preview.update) ? preview.update : titles('upgradable');
      const turnOff = Array.isArray(preview.turnOff) ? preview.turnOff : titles('incompatible');
      const unchecked = Array.isArray(preview.unchecked) ? preview.unchecked : titles('manual');
      $('upgrade-preview-summary').textContent = `${loaderTitle(preview.currentLoader)} ${preview.currentGameVersion ?? '?'} → ${loaderTitle(preview.targetLoader)} ${preview.targetGameVersion}`;
      const plan = [];
      if (preview.backupName) plan.push(el('li', '', `Backup: ${preview.backupName}`));
      if (update.length) plan.push(listLine('Updates', update));
      if (turnOff.length) plan.push(listLine('Turned off', turnOff, `No build for ${preview.targetGameVersion}. Kept in the mods-turned-off folder.`));
      if (unchecked.length) plan.push(listLine('Not checked', unchecked, 'Not from Modrinth, so the test start shows whether they load.'));
      plan.push(el('li', '', 'Then a test start checks it works.'));
      $('upgrade-plan').replaceChildren(...plan);
      $('upgrade-downgrade').hidden = !preview.downgrade; $('upgrade-downgrade-ok').checked = false;
      $('upgrade-downgrade-text').textContent = preview.downgrade ? `Going back can damage your world. Backup: ${preview.backupName || 'taken first'}` : '';
      const badge = m => m.status === 'upgradable' && m.targetVersion ? `Update → ${m.targetVersion}` : m.status === 'compatible' ? 'Ready' : m.status === 'incompatible' ? 'Turned off' : 'Not checked';
      $('upgrade-mod-list').replaceChildren(...(mods.length ? mods.map(m => {
        const li = el('li', 'dashboard-list-row');
        const copy = el('div', 'dashboard-row-copy'); copy.append(el('strong', '', m.title || m.name));
        if (m.reason) copy.append(el('span', 'field-help', m.reason));
        li.append(copy, el('span', 'badge' + (m.status === 'compatible' || m.status === 'upgradable' ? ' is-running' : m.status === 'incompatible' ? ' is-failed' : ''), badge(m))); return li;
      }) : [el('li', 'field-help', 'No mods or plugins.')]));
      $('upgrade-details').hidden = !mods.length; $('upgrade-details').open = false;
      $('upgrade-preview').hidden = false;
      $('upgrade-feedback').textContent = '';
    } catch (error) {
      if (selectedId() === id && generation === selectionGeneration) $('upgrade-feedback').textContent = `Couldn’t check the mods: ${reason(error)}`;
    } finally { upgradeBusy = false; renderUpgradeCard(); }
  });
  $('upgrade-clear').addEventListener('click', () => { resetUpgrade(); renderUpgradeCard(); });
  function showUpgradeResult(result, preview) {
    const version = result?.targetGameVersion ?? preview.targetGameVersion, type = loaderTitle(result?.targetLoader ?? preview.targetLoader);
    $('upgrade-result-title').textContent = `Switched to ${type} ${version}`;
    const lines = [], test = result?.testStart;
    lines.push(el('li', test?.ok ? 'is-ok' : 'is-warn', test?.ok ? `Test start: started and stopped normally${test.seconds ? ` (${test.seconds} s)` : ''}` : `Test start skipped: ${test?.skipped || 'not tried'}`));
    if (result?.modsUpdated?.length) lines.push(listLine('Updated', result.modsUpdated));
    if (result?.modsTurnedOff?.length) lines.push(listLine('Turned off', result.modsTurnedOff, 'No build for this version. Kept in the mods-turned-off folder.'));
    lines.push(el('li', '', `Backup: ${result?.backupName ?? preview.backupName ?? 'saved in Backups'}`));
    $('upgrade-result-list').replaceChildren(...lines);
    $('upgrade-result').hidden = false;
  }
  $('upgrade-apply').addEventListener('click', async () => {
    if (!upgradePreview || $('upgrade-apply').disabled) return;
    const id = selectedId(), generation = selectionGeneration, preview = upgradePreview;
    const payload = { id, targetGameVersion: preview.targetGameVersion, updateMods: $('upgrade-update-mods').checked, ...(preview.targetLoader ? { targetLoader: preview.targetLoader } : {}), ...(preview.downgrade ? { allowOlder: true } : {}) };
    upgradeBusy = true; $('upgrade-feedback').classList.remove('is-error'); renderUpgradeCard(); $('upgrade-feedback').textContent = 'Backing up the world…';
    let result = null, failure = null;
    const ok = await hooks.runAction('upgradeServer', payload, value => { result = value; }, why => { failure = why; });
    upgradeBusy = false;
    if (selectedId() !== id || generation !== selectionGeneration) return;
    for (const key of [...upgradeVersionCache.keys()]) if (key.startsWith(id + '|')) upgradeVersionCache.delete(key);
    if (ok) {
      resetUpgrade(); showUpgradeResult(result, preview); renderUpgradeCard();
      window.seedToast?.(`Switched to Minecraft ${payload.targetGameVersion}`, 'success');
    } else {
      // The switch was undone (or never started): the plan no longer applies; the reason stays in view.
      upgradePreview = null; $('upgrade-preview').hidden = true; renderUpgradeCard();
      $('upgrade-feedback').textContent = failure || 'The switch didn’t finish. Your backup is in Backups.'; $('upgrade-feedback').classList.add('is-error');
    }
  });
  settingsBody.append($('profile-details'));
  // Danger area: Reset world (removes world folders only, backs up first, respects owner/group permission).
  settingsBody.insertAdjacentHTML('beforeend',
    '<section id="reset-world-card" class="card dashboard-card group-danger reset-world-card">' +
      '<h2 data-hint="Saves a backup first, then replaces only the world map folders. Server properties, mods, ops, bans and whitelist stay intact.">Reset world</h2>' +
      '<p class="field-help">Start fresh with a new map. Keeps settings and mods.</p>' +
      '<div class="page-actions"><button id="reset-world-btn" type="button" class="button button-danger">Reset world…</button></div>' +
      '<p id="reset-world-feedback" class="field-help" role="status" aria-live="polite"></p>' +
    '</section>');
  let resetWorldBusy = false;
  function renderResetWorld() {
    const btn = $('reset-world-btn');
    if (!btn) return;
    const server = state?.server;
    const inGroup = Boolean(server?.group);
    const matched = groupMembership?.id === selectedId() && groupMembership?.fingerprint === state?.relay?.fingerprint;
    const isOwner = matched && groupMembership.owner === true;
    const membersAllowed = matched && groupMembership.membersCanResetWorld === true;
    const stopped = stoppedShared();
    let disableReason = '';
    if (!server) disableReason = 'Open a world first.';
    else if (inGroup && (!matched || (!isOwner && !membersAllowed))) {
      disableReason = !matched ? 'Checking group permissions…' : 'Only the group owner can reset the world. They can allow members in Group settings.';
    } else if (groupEditBlocker()) disableReason = groupEditBlocker();
    else if (!stopped) disableReason = 'Stop the server before resetting the world.';
    const disabled = Boolean(blocked || resetWorldBusy || disableReason);
    btn.disabled = disabled;
    const hint = disableReason || 'Always saves a backup first, then generates a fresh map.';
    btn.dataset.hint = hint;
    btn.title = hint;
  }
  function selectedResetSeedMode() {
    const checked = document.querySelector?.('#reset-world-dialog input[name="reset-world-seed-mode"]:checked');
    return checked ? checked.value : 'random';
  }
  function syncResetDialogUi() {
    const mode = selectedResetSeedMode();
    const wrap = $('reset-world-custom-wrap');
    if (wrap) wrap.hidden = mode !== 'custom';
    const confirmBtn = $('reset-world-confirm'), cancelBtn = $('reset-world-cancel'), closeBtn = $('reset-world-close');
    if (confirmBtn) { confirmBtn.disabled = resetWorldBusy; confirmBtn.textContent = resetWorldBusy ? 'Resetting…' : 'Back up and reset'; }
    if (cancelBtn) cancelBtn.disabled = resetWorldBusy;
    if (closeBtn) closeBtn.disabled = resetWorldBusy;
  }
  function setResetDialogError(msg) {
    const err = $('reset-world-dialog-error');
    if (!err) return;
    err.textContent = msg || '';
    err.hidden = !msg;
  }
  $('reset-world-btn')?.addEventListener('click', () => {
    if ($('reset-world-btn').disabled || !selectedId()) return;
    $('reset-world-seed-random').checked = true;
    $('reset-world-custom-seed').value = '';
    setResetDialogError('');
    syncResetDialogUi();
    $('reset-world-dialog')?.showModal();
    $('reset-world-seed-random')?.focus();
  });
  for (const radio of document.querySelectorAll?.('#reset-world-dialog input[name="reset-world-seed-mode"]') ?? []) {
    radio.addEventListener('change', () => {
      setResetDialogError('');
      syncResetDialogUi();
      if (radio.value === 'custom' && radio.checked) $('reset-world-custom-seed')?.focus();
    });
  }
  for (const id of ['reset-world-cancel', 'reset-world-close']) {
    $(id)?.addEventListener('click', () => { if (!resetWorldBusy) $('reset-world-dialog')?.close(); });
  }
  $('reset-world-dialog')?.addEventListener('cancel', event => { if (resetWorldBusy) event.preventDefault(); });
  $('reset-world-confirm')?.addEventListener('click', async () => {
    if (resetWorldBusy || !hooks) return;
    const id = selectedId(), generation = selectionGeneration;
    if (!id) return;
    const seedMode = selectedResetSeedMode();
    const customSeed = $('reset-world-custom-seed').value.trim();
    if (seedMode === 'custom' && !customSeed) {
      setResetDialogError('Enter a seed before resetting.');
      $('reset-world-custom-seed').focus();
      return;
    }
    resetWorldBusy = true;
    setResetDialogError('');
    syncResetDialogUi();
    renderResetWorld();
    let result = null, failure = null;
    const payload = seedMode === 'custom' ? { id, seedMode, customSeed } : { id, seedMode };
    const ok = await hooks.runAction('resetWorld', payload, value => { result = value; }, why => { failure = why; });
    resetWorldBusy = false;
    syncResetDialogUi();
    if (generation !== selectionGeneration || selectedId() !== id) { $('reset-world-dialog')?.close(); return; }
    renderResetWorld();
    if (ok) {
      $('reset-world-dialog')?.close();
      $('reset-world-feedback').textContent = `World reset. Backup “${result?.backupName || 'Before resetting world'}” saved in Backups.`;
      $('reset-world-feedback').classList.remove('is-error');
      window.seedToast?.('World reset — backup saved in Backups', 'success');
    } else {
      setResetDialogError(failure || 'Could not reset the world. Nothing was lost.');
    }
  });
  settingsBody.append(el('p', 'warning-copy', 'The launch profile (Java path and arguments) is unchanged and remains the only way to change how the server starts. Memory and Java are also reachable from the setup guide.'));

  const filesBody = addPage('server-files', 'Files', 'Folder & storage location', 'i-folder');
  filesBody.insertAdjacentHTML('beforeend',
    '<section class="card dashboard-card files-storage-card">' +
      '<div class="compact-heading">' +
        '<div><h2 data-hint="Where this world’s files and backups live on this PC. Shared Java runtimes stay in Seed Hosting’s folder.">Server files &amp; storage</h2>' +
        '<p class="field-help">Stop the server before moving files.</p></div>' +
        '<span id="file-location-badge" class="badge">Default folder</span>' +
      '</div>' +
      '<dl class="location-summary">' +
        '<div class="location-summary-row"><dt>Server files</dt><dd class="copy-field"><code id="file-current-path" class="mono location-path">—</code>' + '<button id="file-copy-current" type="button" class="icon-button icon-button-small copy-button" aria-label="Copy the server files folder" data-hint="Copy folder path"><svg class="icon" aria-hidden="true"><use href="#i-copy"/></svg><svg class="icon copy-check" aria-hidden="true"><use href="#i-check"/></svg></button>' + '</dd></div>' +
        '<div class="location-summary-row"><dt>Backups</dt><dd class="copy-field"><code id="file-store-path" class="mono location-path">—</code>' + '<button id="file-copy-store" type="button" class="icon-button icon-button-small copy-button" aria-label="Copy the backups folder" data-hint="Copy backups path"><svg class="icon" aria-hidden="true"><use href="#i-copy"/></svg><svg class="icon copy-check" aria-hidden="true"><use href="#i-check"/></svg></button>' + '</dd></div>' +
      '</dl>' +
      '<div class="page-actions location-card-actions">' +
        '<button id="file-open-folder" type="button" class="button">Open folder</button>' +
        '<button id="file-change-location" type="button" class="button button-primary">Change location…</button>' +
        '<button id="file-move-default" type="button" class="text-button" hidden>Move back to default</button>' +
      '</div>' +
      '<p id="file-move-hint" class="field-help" hidden></p>' +
      '<div id="file-move-progress" class="move-progress well" hidden aria-live="polite">' +
        '<div class="move-progress-head"><strong id="file-move-phase">Moving server files…</strong><span id="file-move-percent" class="mono">0%</span></div>' +
        '<progress id="file-move-bar" class="move-progress-bar" max="100" value="0"></progress>' +
        '<p id="file-move-detail" class="field-help"></p>' +
      '</div>' +
      '<p id="file-feedback" class="field-help" role="status" aria-live="polite"></p>' +
      '<p id="file-move-feedback" class="field-help" role="status" aria-live="polite"></p>' +
    '</section>');
  let filesToken = 0, filesBusy = false, moveWorking = false, moveStatusText = '', moveStatusTone = '';
  const fmtMoveBytes = bytes => window.seedLocationDialog ? window.seedLocationDialog.formatBytes(bytes) : `${Math.max(1, Math.ceil((bytes || 0) / 1024))} KB`;
  function setMoveFeedback(text, tone = '') {
    moveStatusText = text;
    moveStatusTone = tone;
    const node = $('file-move-feedback');
    node.textContent = text;
    node.classList.toggle('is-error', tone === 'error');
    node.classList.toggle('is-success', tone === 'success');
  }
  function resetFiles() {
    filesToken++; filesBusy = false; moveWorking = false;
    $('file-feedback').textContent = '';
    setMoveFeedback('', '');
  }
  function moveEligibility(server) {
    if (!server) return { allowed: false, hint: '' };
    if (server.installPending) return { allowed: false, hint: 'This server is still being set up on this PC. Wait for it to finish before moving its files.' };
    if (!['offline', 'failed'].includes(server.state) || server.processAlive) return { allowed: false, hint: 'Stop the server before moving its files.' };
    const ownership = server.ownership;
    if (!ownership || ownership.state === 'unknown') return { allowed: false, hint: 'This server’s ownership record can’t be read right now, so its files can’t be moved safely.' };
    if (ownership.state === 'hosting') return { allowed: false, hint: 'Stop the server before moving its files.' };
    if (ownership.state === 'uncertain') return { allowed: false, hint: 'Press Confirm stopped & recover at the top of this world’s page before moving its files.' };
    if (ownership.state === 'offered' || ownership.offer) return { allowed: false, hint: 'Wait for the pending hand-off to finish before moving its files.' };
    if (ownership.state === 'transferred') {
      if (server.group && ownership.owner === server.group.fingerprint) {
        return { allowed: true, hint: 'Moving a group world only changes where this PC’s copy lives.' };
      }
      return { allowed: false, hint: 'This world isn’t held by this PC right now. Take it back before moving its files.' };
    }
    return { allowed: true, hint: '' };
  }
  function renderFiles() {
    const server = state?.server ?? null;
    const id = selectedId();
    const loc = server?.location ?? null;
    const isDefault = loc ? loc.isDefault === true : true;
    $('file-current-path').textContent = loc?.folder || server?.serverDir || '—';
    $('file-store-path').textContent = loc?.storeFolder || server?.storeDir || '—';
    for (const [pathId, buttonId] of [['file-current-path', 'file-copy-current'], ['file-store-path', 'file-copy-store']]) { const missing = $(pathId).textContent === '—'; $(pathId).classList.toggle('is-missing', missing); $(buttonId).disabled = missing; }
    $('file-location-badge').textContent = !server ? '—' : isDefault ? 'Default folder' : 'Custom folder';

    const progress = state?.serverMove && state.serverMove.serverId === id ? state.serverMove : null;
    const movingNow = moveWorking || Boolean(progress);
    // An older line ("Opened this server’s folder…") would read as if it were about the move.
    if (movingNow) $('file-feedback').textContent = '';
    const { allowed, hint } = moveEligibility(server);
    const canMove = Boolean(id && allowed && !blocked && !filesBusy && !movingNow);

    $('file-open-folder').disabled = blocked || filesBusy || movingNow || !id;
    $('file-change-location').disabled = !canMove;
    $('file-change-location').textContent = movingNow ? 'Moving…' : 'Change location…';
    $('file-move-default').hidden = !server || isDefault;
    $('file-move-default').disabled = !canMove;

    const hintNode = $('file-move-hint');
    hintNode.textContent = movingNow ? '' : hint;
    hintNode.hidden = !hintNode.textContent;

    const box = $('file-move-progress');
    if (progress || moveWorking) {
      box.hidden = false;
      const phase = progress?.phase || 'checking';
      let pct = 0, headline = 'Checking server files, backups and drive space…', detail = 'Checking the new folder and its free space before copying anything.';
      if (phase === 'copying') {
        const total = progress.totalBytes > 0 ? progress.totalBytes : Math.max(1, progress.totalFiles);
        const done = progress.totalBytes > 0 ? progress.doneBytes : progress.doneFiles;
        pct = Math.max(0, Math.min(95, Math.round((done / total) * 100)));
        headline = 'Copying and verifying files and backups…';
        detail = `${progress.doneFiles} of ${progress.totalFiles} files · ${fmtMoveBytes(progress.doneBytes)} of ${fmtMoveBytes(progress.totalBytes)}`;
      } else if (phase === 'switching') {
        pct = 96;
        headline = 'Switching to the new folder…';
        detail = 'Every file was copied and checked. The old copy stays until the switch is done.';
      } else if (phase === 'cleaning') {
        pct = 99;
        headline = 'Cleaning up the old copy…';
        detail = 'The server now uses the new folder; removing the old copy.';
      }
      $('file-move-phase').textContent = headline;
      $('file-move-percent').textContent = `${pct}%`;
      $('file-move-bar').value = pct;
      $('file-move-detail').textContent = detail;
    } else {
      box.hidden = true;
    }
    // Preserve move result text across state polls for this server.
    if ($('file-move-feedback').textContent !== moveStatusText) setMoveFeedback(moveStatusText, moveStatusTone);
  }
  async function openServerFolder() {
    const id = selectedId(), generation = selectionGeneration;
    if (!id || blocked || filesBusy || moveWorking) return;
    const token = ++filesToken, current = () => token === filesToken && generation === selectionGeneration && selectedId() === id;
    filesBusy = true; renderFiles(); $('file-feedback').textContent = 'Opening this server’s folder…';
    try {
      await window.seedhost.call('openServerFolder', { id });
      if (current()) $('file-feedback').textContent = 'Opened this server’s folder in File Explorer.';
    } catch (error) {
      if (current()) $('file-feedback').textContent = `Couldn’t open this server’s folder: ${reason(error)}. Try again.`;
    } finally { if (current()) { filesBusy = false; renderFiles(); } }
  }
  async function runServerMove(id, generation, locationToken) {
    const current = () => generation === selectionGeneration && selectedId() === id;
    moveWorking = true;
    $('file-feedback').textContent = '';
    setMoveFeedback('', '');
    renderFiles();
    let result = null, failure = '';
    const ok = await hooks.runAction('moveServerFiles', { id, locationToken }, value => { result = value; }, err => { failure = err; });
    if (!current()) return;
    moveWorking = false;
    renderFiles();
    if (ok && result) {
      const snaps = typeof result.snapshots === 'number' ? ` and ${result.snapshots} backup${result.snapshots === 1 ? '' : 's'}` : '';
      const files = typeof result.files === 'number' ? `${result.files} file${result.files === 1 ? '' : 's'}` : 'files';
      const leftover = result.leftover ? ` ${result.leftover}` : '';
      setMoveFeedback(`Moved ${files}${snaps} to ${result.serverDir}.${leftover}`, 'success');
      window.seedToast?.('Server files and backups moved', 'success');
    } else {
      const msg = reason(failure) || 'The move did not complete. Your files were not changed.';
      setMoveFeedback(msg, 'error');
      window.seedToast?.(msg, 'error');
    }
  }
  async function openChangeLocationDialog(options = {}) {
    const id = selectedId(), generation = selectionGeneration;
    if (!id || blocked || filesBusy || moveWorking || !hooks || !window.seedLocationDialog) return;
    const current = () => generation === selectionGeneration && selectedId() === id;
    filesBusy = true; renderFiles();
    let info = null;
    try { info = await window.seedhost.call('serverMoveInfo', { id }); }
    catch (error) {
      if (current()) {
        const msg = reason(error) || 'Could not check this server’s storage location.';
        setMoveFeedback(msg, 'error');
      }
      return;
    } finally {
      if (current()) { filesBusy = false; renderFiles(); }
    }
    if (!current() || !info) return;
    const picked = await window.seedLocationDialog.chooseForMove(info, id, options);
    if (!current() || !picked?.confirmed) return;
    await runServerMove(id, generation, picked.locationToken);
  }
  $('file-open-folder').addEventListener('click', () => void openServerFolder());
  // Each folder is a copy field: the check replaces the copy icon for a moment and a toast confirms it.
  for (const [buttonId, pathId] of [['file-copy-current', 'file-current-path'], ['file-copy-store', 'file-store-path']]) {
    $(buttonId).addEventListener('click', async () => {
      const value = $(pathId).textContent || '';
      if (!value || value === '—') return;
      try {
        await navigator.clipboard.writeText(value);
        $(buttonId).classList.add('is-copied'); setTimeout(() => $(buttonId).classList.remove('is-copied'), 1200);
        window.seedToast?.('Folder path copied', 'success');
      } catch { window.seedToast?.('Couldn’t copy the folder path. Select it and copy it by hand.', 'error'); }
    });
  }
  $('file-change-location').addEventListener('click', () => void openChangeLocationDialog());
  // Moving back is as big as any move: it asks first in the same dialog, with Seed Hosting's folder already chosen.
  $('file-move-default').addEventListener('click', () => {
    if ($('file-move-default').disabled) return;
    void openChangeLocationDialog({ preferDefault: true });
  });

  const modsBody = addPage('mods', 'Mods', 'Modrinth & client pack', 'i-puzzle'); modsBody.append($('mods-details'));

  // Friends is a static global page: its account card never moves between ordinary and hosting contexts.
  pages.splice(pages.length - 1, 0, 'friends');
  // Direct device trust is an advanced app setting, not friend enrollment.
  $('settings-advanced').append($('advanced-peers'));

  const multiBody = $('peers-panel').querySelector('.page-inner');
  $('peers-tab').querySelector('.nav-text').textContent = 'Group'; $('peers-tab').querySelector('.nav-sub').textContent = 'Hosting group & world hand-off';
  multiBody.querySelector('h1').textContent = 'Group';
  const multiScope = el('p', 'field-help multi-host-scope', 'This is this world’s group. Invite via Friends page.'); multiScope.id = 'multi-host-scope'; multiScope.dataset.hint = 'Add friends on the Friends page, then invite them to host this world here.';
  multiBody.querySelector('.page-header').after(multiScope, $('relay-card'));
  const groupDanger = el('section', 'card dashboard-card group-danger'); groupDanger.id = 'group-danger'; groupDanger.innerHTML = '<h2 data-hint="Owner only, with the world stopped. If the group is keeping the world, it comes back to this PC first. Older versions of Seed Hosting can’t confirm disbanding. Worlds, backups, and friendships stay; disbanding can’t be undone.">Disband hosting group</h2><p class="field-help">Ends this group for everyone. Worlds stay safe.</p><button id="disband-group" type="button" class="button button-danger">Disband group…</button><p id="disband-feedback" class="field-help" role="status"></p>'; multiBody.append(groupDanger);
  let groupMembership = null;
  function updateGroupMembership(value) {
    if (groupMembership && value &&
        groupMembership.id === value.id &&
        groupMembership.fingerprint === value.fingerprint &&
        groupMembership.owner === value.owner &&
        groupMembership.member === value.member &&
        groupMembership.membersCanResetWorld === value.membersCanResetWorld &&
        groupMembership.closed === value.closed) return;
    groupMembership = value;
    renderGroupActions();
    renderResetWorld();
  }
  const leave = button('Leave group…', 'button'); leave.id = 'leave-group'; leave.hidden = true; $('disband-group').before(leave);
  // Leaving deletes this PC's copy of the world, so it takes a deliberate second click in the app (no native popup).
  const leaveConfirm = el('div', 'inline-confirm'); leaveConfirm.id = 'leave-confirm'; leaveConfirm.hidden = true;
  leaveConfirm.setAttribute('role', 'alertdialog'); leaveConfirm.setAttribute('aria-labelledby', 'leave-confirm-title'); leaveConfirm.setAttribute('aria-describedby', 'leave-confirm-text');
  leaveConfirm.innerHTML = '<strong id="leave-confirm-title" class="inline-confirm-title"></strong><p id="leave-confirm-text" class="field-help"></p><div class="inline-confirm-actions"><button id="leave-confirm-yes" type="button" class="button button-danger">Leave and delete from this PC</button><button id="leave-confirm-no" type="button" class="button button-small">Cancel</button></div>';
  $('disband-feedback').before(leaveConfirm);
  // Disband ends the group for everyone, so it takes a deliberate second click in the app too (Cancel first).
  const disbandConfirm = el('div', 'inline-confirm'); disbandConfirm.id = 'disband-confirm'; disbandConfirm.hidden = true;
  disbandConfirm.setAttribute('role', 'alertdialog'); disbandConfirm.setAttribute('aria-labelledby', 'disband-confirm-title'); disbandConfirm.setAttribute('aria-describedby', 'disband-confirm-text');
  disbandConfirm.innerHTML = '<strong id="disband-confirm-title" class="inline-confirm-title"></strong><p id="disband-confirm-text" class="field-help">Every member and every open invitation loses access to the group. Members’ copies and backups are deleted after your PC gets the latest world. Your world, its backups and your friendships stay. This can’t be undone.</p><div class="inline-confirm-actions"><button id="disband-confirm-no" type="button" class="button button-small">Cancel</button><button id="disband-confirm-yes" type="button" class="button button-danger">Disband group</button></div>';
  $('disband-feedback').before(disbandConfirm);
  let pendingDisband = null;
  function clearDisbandConfirm() { pendingDisband = null; disbandConfirm.hidden = true; }
  let pendingLeave = null;
  function clearLeaveConfirm() { pendingLeave = null; leaveConfirm.hidden = true; }
  const ownerGroupHelp = groupDanger.querySelector('.field-help').textContent;
  const setHiddenIfChanged = (node, hidden) => { if (node && node.hidden !== hidden) node.hidden = hidden; };
  const setDisabledIfChanged = (node, disabled) => { if (node && node.disabled !== disabled) node.disabled = disabled; };
  const setTextIfChanged = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  function renderGroupActions() {
    const matched = groupMembership?.id === selectedId() && groupMembership?.fingerprint === state?.relay?.fingerprint;
    const owner = matched && groupMembership.owner === true;
    // A closed group (its always-on PC refuses this PC) can't confirm membership, but Leave still removes the outdated copy.
    const closed = matched && groupMembership.closed === true && !owner;
    const member = matched && (groupMembership.member === true || closed);
    setTextIfChanged(groupDanger.querySelector('h2'), owner ? 'Disband hosting group' : member ? 'Leave hosting group' : 'Hosting group membership');
    setTextIfChanged(groupDanger.querySelector('.field-help'), owner ? ownerGroupHelp : closed ? 'This group was closed by its owner, or you were removed from it, so this PC can no longer host it. Leave to remove your outdated copy of this world from this PC.' : member ? 'Leaving removes your copy of this world from this PC. The group keeps the world with every change you handed back, and other members and your account friendships stay. Stop the world first so it is handed back to the group. The group must be reachable to confirm you left.' : 'Refresh group members to verify which actions are available to you.');
    // No group on this world: nothing to leave or disband, so the danger zone is not shown at all.
    setHiddenIfChanged(groupDanger, !state?.relay?.fingerprint && !$('disband-feedback').textContent);
    const disbandBtn = $('disband-group');
    setHiddenIfChanged(disbandBtn, !owner);
    $('disband-group').disabled = !owner || !(stoppedOwned() || stoppedParkedInGroup()) || !state?.relay?.fingerprint;
    const disbandTitle = !owner || !disbandBtn.disabled ? '' : 'Stop the server first. If someone else is hosting, they need to stop.';
    if (disbandBtn.title !== disbandTitle) disbandBtn.title = disbandTitle;
    if (pendingDisband && (disbandBtn.hidden || disbandBtn.disabled || pendingDisband.id !== selectedId() || pendingDisband.fingerprint !== state?.relay?.fingerprint)) clearDisbandConfirm();
    // The group's owner reaches Group settings from the world's page too (the same sheet as Friends → group menu).
    setHiddenIfChanged($('group-settings-open'), !owner);
    setHiddenIfChanged(leave, !member);
    setDisabledIfChanged(leave, !member || blocked || !['offline','failed'].includes(state?.server?.state) || state?.server?.ownership?.state !== 'transferred');
    const leaveTitle = leave.disabled ? 'Stop and publish or hand off the world before leaving.' : 'Leave this group and remove your copy of this world from this PC.';
    if (leave.title !== leaveTitle) leave.title = leaveTitle;
    if (pendingLeave && (leave.hidden || pendingLeave.id !== selectedId() || pendingLeave.fingerprint !== state?.relay?.fingerprint)) clearLeaveConfirm();
  }
  leave.addEventListener('click', () => {
    if (leave.disabled || !state?.relay?.fingerprint) return;
    clearDisbandConfirm();
    pendingLeave = { id: selectedId(), fingerprint: state.relay.fingerprint, name: state.server?.name || 'This world', generation: selectionGeneration };
    $('leave-confirm-title').textContent = `Leave “${state.relay.name || 'this hosting group'}” and delete this world from this PC?`;
    $('leave-confirm-text').textContent = `“${pendingLeave.name}” and its backups will be deleted from this PC. The group keeps the world with every change you handed back, so other members can keep playing and you can be invited again later.`;
    leaveConfirm.hidden = false;
    $('disband-feedback').textContent = '';
    $('leave-confirm-no').focus();
  });
  $('leave-confirm-no').addEventListener('click', () => { clearLeaveConfirm(); $('disband-feedback').textContent = 'Leave cancelled. Nothing changed.'; leave.focus(); });
  leaveConfirm.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); $('leave-confirm-no').click(); } });
  $('leave-confirm-yes').addEventListener('click', async () => {
    const pending = pendingLeave; clearLeaveConfirm();
    if (!pending || leave.disabled || pending.id !== selectedId() || pending.generation !== selectionGeneration || pending.fingerprint !== state?.relay?.fingerprint) return;
    const {id, fingerprint, name, generation} = pending;
    const current = () => selectedId() === id && generation === selectionGeneration;
    $('disband-feedback').textContent = 'Leaving this group and verifying membership removal…';
    let result;
    const ok = await hooks.runAction('leaveGroup', {id,fingerprint}, value => {result=value;});
    const answered = ok && result?.left === true && result.serverId === id && result.fingerprint === fingerprint;
    if (answered && result.deleted === true) {
      // This PC's copy is gone, so no workspace is left to show: confirm from a fresh read, then return to the library.
      const saved = await window.seedhost.call('getState').catch(()=>null);
      const gone = Array.isArray(saved?.servers) && !saved.servers.some(entry=>entry.id===id) && saved.server?.id !== id && saved.relay?.fingerprint !== fingerprint && Array.isArray(saved.pendingGroups) && !saved.pendingGroups.some(group=>group.fingerprint===fingerprint);
      if (gone) { selectPage('home'); window.seedToast?.(`Left the group. “${name}” was removed from this PC.`, 'success'); return; }
      if (current()) $('disband-feedback').textContent = 'Group removal could not be confirmed. Refresh before retrying.';
      else hooks.showError?.('Leaving the group could not be confirmed. Refresh before retrying.');
      return;
    }
    if (!current()) return;
    if (!ok) { $('disband-feedback').textContent = 'Couldn’t confirm that you left. The group may be offline, so nothing was removed. Stop the world if it is running here, then try again later.'; return; }
    const saved = await window.seedhost.call('getState').catch(()=>null);
    if (!current()) return;
    const removed = saved?.server?.id === id && saved.server.group === null && saved.relay === null && Array.isArray(saved.pendingGroups) && !saved.pendingGroups.some(group=>group.fingerprint===fingerprint);
    $('disband-feedback').textContent = answered && removed ? 'Verified leave. Your local world is kept because this PC still records it as its own, and so are your account friendships.' : 'Group removal could not be confirmed. Refresh before retrying.';
  });
  $('group-settings-open').addEventListener('click', () => { if (!$('group-settings-open').hidden && state?.relay?.fingerprint) window.seedAccounts?.openGroupSettings(state.relay.fingerprint); });
  $('disband-group').addEventListener('click', () => {
    if ($('disband-group').disabled || !state?.relay?.fingerprint) return;
    clearLeaveConfirm();
    pendingDisband = { id: selectedId(), fingerprint: state.relay.fingerprint, generation: selectionGeneration };
    $('disband-confirm-title').textContent = `Disband “${state.relay.name || 'this hosting group'}”?`;
    disbandConfirm.hidden = false; $('disband-feedback').textContent = '';
    $('disband-confirm-no').focus();
  });
  $('disband-confirm-no').addEventListener('click', () => { clearDisbandConfirm(); $('disband-feedback').textContent = 'Disband cancelled. Nothing changed.'; $('disband-group').focus(); });
  disbandConfirm.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); $('disband-confirm-no').click(); } });
  $('disband-confirm-yes').addEventListener('click', async () => {
    const pending = pendingDisband; clearDisbandConfirm();
    if (!pending || $('disband-group').disabled || pending.id !== selectedId() || pending.generation !== selectionGeneration || pending.fingerprint !== state?.relay?.fingerprint) return;
    const { id, fingerprint, generation } = pending;
    const current = () => selectedId() === id && generation === selectionGeneration;
    $('disband-feedback').textContent = 'Checking group-wide revocation…';
    let result;
    const ok = await hooks.runAction('disbandGroup', { id, fingerprint }, value => { result = value; });
    if (!current()) return;
    if (!ok) { $('disband-feedback').textContent = 'Disband not confirmed or cancelled. No local disconnect is claimed; check the error above before retrying.'; return; }
    const saved = await window.seedhost.call('getState').catch(() => null);
    if (!current()) return;
    if (result?.waitingFor) { $('disband-feedback').textContent = `Waiting for ${result.waitingFor} to return the world.`; return; }
    $('disband-feedback').textContent = result?.disbanded === true && result.serverId === id && result.fingerprint === fingerprint && saved?.server?.id === id && saved.relay === null ? 'Verified disband and local group removal. Worlds, backups and account friendships are kept.' : 'Group removal could not be confirmed. Refresh and check the group is online before retrying.';
  });

  const schedulerBody = addPage('scheduler', 'Scheduler', 'Jobs while app is open', 'i-settings');
  schedulerBody.innerHTML += '<section class="card dashboard-card"><p id="scheduler-help" class="field-help">Schedules run only while this app is open on this PC. Backups need the world stopped here; restart, stop and command schedules need it running here.</p><ul id="schedule-list" class="dashboard-list" aria-label="Server schedules"></ul><h2 id="schedule-form-title">New schedule</h2><form id="schedule-form" class="dashboard-form"><div><label for="schedule-name">Name</label><input type="text" id="schedule-name" maxlength="80" required autocomplete="off"></div><div><label for="schedule-action">Action</label><select id="schedule-action"><option value="backup">Save backup</option><option value="restart">Restart server (with countdown)</option><option value="stop">Stop server</option><option value="command">Console command</option><option value="announce">Announcement</option><option value="welcome">Welcome players</option><option value="idle">Stop when empty</option></select></div><div id="schedule-warn-field" hidden><label for="schedule-warn">In-game warning before restart</label><select id="schedule-warn"><option value="600">10 minutes before</option><option value="300">5 minutes before</option><option value="60" selected>1 minute before</option><option value="30">30 seconds before</option><option value="0">No countdown</option></select></div><div id="schedule-command-field" hidden><label id="schedule-label" for="schedule-command">One console command</label><input type="text" id="schedule-command" maxlength="4096" autocomplete="off" spellcheck="false"></div><div><label for="schedule-cadence">Timing</label><select id="schedule-cadence"><option value="interval">Every N minutes</option><option value="daily">Daily at clock time</option></select></div><div id="schedule-interval-field"><label id="schedule-mins" for="schedule-interval">Interval (minutes)</label><input id="schedule-interval" type="number" min="1" step="1" value="60" required></div><div id="schedule-daily-field" hidden><label for="schedule-daily-time">Daily time (24h local)</label><input id="schedule-daily-time" type="time" value="04:00"></div><label id="restart-copy" hidden>Countdown message<input id="warn-copy" type="text" maxlength="160" placeholder="Restarting in {time}"></label><label id="restart-skip" class="inline-check" hidden><input id="schedule-skip" type="checkbox"> Skip if empty</label><label id="first-join" class="inline-check" hidden><input id="schedule-first" type="checkbox"> First welcome only on this PC</label><label class="inline-check"><input id="schedule-enabled" type="checkbox" checked> Enabled</label><div class="page-actions"><button id="schedule-save" type="submit" class="button button-primary">Save schedule</button><button id="schedule-cancel" type="button" class="button" hidden>Cancel edit</button></div></form><p id="schedule-feedback" class="field-help" role="status"></p></section>';
  schedulerBody.insertAdjacentHTML('afterbegin', `<section class="card dashboard-card" id="auto-presets">
    <div class="compact-heading"><h2>Quick setup</h2><span class="field-help">Edit before saving</span></div>
    <div class="auto-presets">
      <button class="button" type="button" data-preset="restart"><strong>Nightly restart</strong><small>04:00 · 5 min warning</small></button>
      <button class="button" type="button" data-preset="idle"><strong>Stop when empty</strong><small>After 15 minutes</small></button>
      <button class="button" type="button" data-preset="welcome"><strong>Welcome players</strong><small>On join · private</small></button>
      <button class="button" type="button" data-preset="announce"><strong>Announcements</strong><small>Rotate tips every 30 min</small></button>
    </div>
    <label class="inline-check" id="login-world-row" data-hint="Opens Seed Hosting in the tray at Windows sign-in and starts this world. Only one world can start automatically."><input type="checkbox" id="login-world">Start this world at Windows sign-in</label>
    <p class="field-help" id="login-world-status" role="status"></p></section>`);
  $('login-world').addEventListener('change', async () => {
    const id=selectedId(),enabled=$('login-world').checked,settings=state?.settings;
    if (!id || blocked || state?.server?.group || !settings) return;
    const done=$('login-world-status');
    const saved=await hooks.runAction('saveServerHostingPrefs',{id,autoStart:enabled});
    if (!saved || selectedId()!==id) { done.textContent='Could not change startup.';return; }
    if (enabled) {
      const ok=await hooks.runAction('saveAppHostingPrefs',{startMinimizedToTray:true}) && await hooks.runAction('saveSettings',{startAtLogin:true,persistentAddress:!!settings.persistentAddress,gatewayAddress:settings.gatewayAddress||''});
      if (!ok) {done.textContent='Check startup in App settings.';return;}
    }
    await refreshDashboard(true);
    done.textContent=enabled?'Starts in the tray at sign-in.':'This world will not start automatically.';
  });
  $('auto-presets').addEventListener('click',event=>{
    const b=event.target.closest('[data-preset]'); if(!b||b.disabled)return;
    resetSchedule();const action=b.dataset.preset;
    $('schedule-action').value=action;$('schedule-name').value=b.querySelector('strong').textContent;
    $('schedule-cadence').value=action==='restart'?'daily':'interval';
    $('schedule-interval').value=action==='idle'?'15':'30';$('schedule-warn').value='300';
    $('schedule-command').value=action==='welcome'?'Welcome, {player}!':action==='announce'?'Welcome to the server! | Remember to set your spawn.':'';
    syncScheduleFormFields(); $('schedule-name').focus();$('schedule-form-title').scrollIntoView({block:'nearest'});
  });
  let editingSchedule = null;
  const stoppedOwned = () => !blocked && locallyOwned() && state?.server?.ownership?.state === 'owned' && ['offline', 'failed'].includes(state?.server?.state) && !state?.server?.modInstallError;
  // Stopped and resting on its own group's always-on PC: Disband takes it back to this PC first.
  const stoppedParkedInGroup = () => !blocked && Boolean(state?.relay?.fingerprint) && state?.server?.ownership?.state === 'transferred' && state.server.ownership.owner === state?.relay?.fingerprint && ['offline', 'failed'].includes(state?.server?.state) && !state?.server?.processAlive;
  // A stopped copy of a group world this PC doesn't hold: every member edits it like the owner (the backend checks the
  // world out, applies the change and shares it), and this PC's own launch settings (RAM, Java) are always its own.
  const stoppedGroupCopy = () => !blocked && Boolean(state?.server?.group) && state?.server?.ownership?.state === 'transferred' && state.server.ownership.owner !== state?.deviceId
    && ['offline', 'failed'].includes(state?.server?.state) && !state?.server?.processAlive && !state?.server?.modInstallError;
  const groupEditBlocker = () => (stoppedGroupCopy() ? hooks?.groupEditBlocker?.() ?? null : null);
  const stoppedShared = () => stoppedOwned() || (stoppedGroupCopy() && !groupEditBlocker());
  const stoppedLocal = () => stoppedOwned() || stoppedGroupCopy();
  const dateLabel = value => value ? new Date(value).toLocaleString() : 'Not scheduled';
  const SCHEDULE_ACTIONS = { announce: 'Announcement', idle: 'Stop when empty', welcome: 'Welcome', backup: 'Save backup', restart: 'Restart', stop: 'Stop server', command: 'Console command' };
  function syncScheduleFormFields() {
    const action = $('schedule-action').value;
    const daily = $('schedule-cadence').value === 'daily';
    const eventBased=action==='idle'||action==='welcome';
    $('schedule-command-field').hidden = !['command','welcome','announce'].includes(action);
    $('schedule-command').required=!$('schedule-command-field').hidden;
    $('schedule-label').textContent=action==='welcome'?'Welcome message · {player} inserts their name':action==='announce'?'Messages · separate with |':'One console command';
    $('schedule-mins').textContent=action==='idle'?'Empty for (minutes)':'Interval (minutes)';
    $('schedule-cadence').parentElement.hidden=eventBased;
    $('first-join').hidden=action!=='welcome';
    $('restart-skip').hidden=$('restart-copy').hidden=action!=='restart';
    $('schedule-warn-field').hidden = action !== 'restart';
    $('schedule-interval-field').hidden = action==='welcome'||(!eventBased&&daily);
    $('schedule-daily-field').hidden = eventBased||!daily;
    $('schedule-interval').required = !$('schedule-interval-field').hidden;
  }
  function resetSchedule() { editingSchedule = null; $('schedule-form').reset(); $('schedule-cadence').value = 'interval'; $('schedule-warn').value = '60'; $('schedule-daily-time').value = '04:00'; $('schedule-form-title').textContent = 'New schedule'; $('schedule-cancel').hidden = true; syncScheduleFormFields(); }
  function renderSchedules() {
    const jobs = Array.isArray(dashboard?.schedules) ? dashboard.schedules : [];
    const unavailable = !dashboard || Boolean(dashboard.scheduleError);
    setText($('scheduler-help'), dashboard?.scheduleError ? `Scheduling unavailable: ${dashboard.scheduleError}.` : 'Runs only while this app is open.');
    $('scheduler-help').dataset.hint = 'Backups need the world stopped here; restart, stop, and command schedules need it running here.';
    const jobById = new Map(jobs.map(job => [job.id, job]));
    reconcileKeyed($('schedule-list'), jobs.map(job => ({
      key: job.id,
      sig: JSON.stringify(job),
      build: () => {
        const item = el('li', 'dashboard-list-row'); const copy = el('div', 'dashboard-row-copy'); copy.append(el('strong', '', job.name));
        const cadenceText = job.action==='welcome'?(job.firstOnly?'first join':'every join'):job.action==='idle'?`${job.intervalMinutes} minutes empty`:job.dailyTime ? `daily at ${job.dailyTime}` : `every ${job.intervalMinutes} minutes`;
        const warnText = job.action === 'restart' && typeof job.warnSeconds === 'number' ? (job.warnSeconds > 0 ? ` · ${job.warnSeconds}s warning` : ' · immediate') : '';
        copy.append(el('p', 'field-help', `${SCHEDULE_ACTIONS[job.action] || job.action}${warnText} · ${cadenceText} · ${job.enabled ? 'On' : 'Paused'}`));
        copy.append(el('p', 'field-help', `${['idle','welcome'].includes(job.action)?'On event':`Next: ${dateLabel(job.nextRunAt)}`} · Last: ${job.lastRunAt ? dateLabel(job.lastRunAt) : 'Never'} · ${job.lastOutcome == null ? 'No outcome yet' : typeof job.lastOutcome === 'string' ? job.lastOutcome : JSON.stringify(job.lastOutcome)}`));
        const actions = el('div', 'page-actions');
        for (const [action, text] of [['edit', 'Edit'], ['run', 'Run now'], ['delete', 'Delete']]) { const b = button(text); b.dataset.jobAction = action; b.dataset.jobId = job.id; actions.append(b); }
        item.append(copy, actions); return item;
      },
    })), dashboard ? 'No schedules yet. Add one below.' : 'Refresh data to load schedules.', 'field-help empty-line');
    const owned = locallyOwned() || stoppedShared(), stopped = stoppedOwned(), canManage = canManagePlayers();
    $('login-world-row').hidden=!!state?.server?.group || !/Win/i.test(globalThis.navigator?.platform ?? '');
    $('login-world').checked=!!(state?.settings?.startAtLogin && dashboard?.hostingPrefs?.autoStart);
    $('login-world').disabled=blocked||unavailable;
    for (const b of $('auto-presets').querySelectorAll('button'))b.disabled=blocked||!owned||unavailable;
    for (const b of $('schedule-list').querySelectorAll('button[data-job-action]')) {
      const job = jobById.get(b.dataset.jobId), action = b.dataset.jobAction;
      b.hidden=action==='run'&&['idle','welcome'].includes(job?.action);
      b.disabled = blocked || unavailable || !owned || (action === 'run' && !(job?.action === 'backup' ? stopped : canManage));
      b.title = action === 'run' && b.disabled ? (job?.action === 'backup' ? 'Stop this owned server before saving a backup' : 'Start this owned server before running this job') : '';
    }
    for (const n of $('schedule-form').querySelectorAll('input,select,button')) n.disabled = blocked || !owned || unavailable;
  }
  async function panelAction(method, payload, feedback, verify, success) {
    const id = selectedId(), generation = selectionGeneration; $(feedback).textContent = 'Saving / checking server data…';
    const current = () => selectedId() === id && generation === selectionGeneration;
    const ok = await hooks.runAction(method, { id, ...payload });
    if (!current()) return false;
    if (!ok) { $(feedback).textContent = 'Not confirmed. Check the error above; your entries are kept.'; return false; }
    const refreshed = await refreshDashboard(true);
    if (!current()) return false;
    if (!refreshed || !dashboard || !verify(dashboard)) { $(feedback).textContent = 'The server read-back did not confirm this change. Refresh and check before retrying.'; return false; }
    $(feedback).textContent = success; return true;
  }
  $('schedule-action').addEventListener('change', syncScheduleFormFields);
  $('schedule-cadence').addEventListener('change', syncScheduleFormFields);
  $('schedule-cancel').addEventListener('click', resetSchedule);
  $('schedule-form').addEventListener('submit', async event => {
    event.preventDefault(); if ($('schedule-save').disabled) return;
    const action = $('schedule-action').value, daily = !['welcome','idle'].includes(action) && $('schedule-cadence').value === 'daily';
    const interval = daily ? 1440 : Number($('schedule-interval').value), command = $('schedule-command').value;
    const dailyTime = $('schedule-daily-time').value;
    const warnSeconds = Number($('schedule-warn').value);
    if (!daily && (!Number.isSafeInteger(interval) || interval < 1 || !/^[0-9]+$/.test($('schedule-interval').value))) { $('schedule-feedback').textContent = 'Use a positive whole number of minutes.'; return; }
    if (daily && !/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) { $('schedule-feedback').textContent = 'Choose a valid 24-hour daily time (HH:MM).'; return; }
    if (action === 'command' && (!command.trim() || /[\x00\x0d\x0a]/.test(command))) { $('schedule-feedback').textContent = 'Enter exactly one console command.'; return; }
    const schedule = { ...(editingSchedule ? { id: editingSchedule } : {}), name: $('schedule-name').value.trim(), action, ...(['announce','welcome','command'].includes(action) ? { command } : {}), ...(action==='welcome'?{firstOnly:$('schedule-first').checked}:{}), ...(action === 'restart' ? { warnSeconds,skipEmpty:$('schedule-skip').checked,...($('warn-copy').value.trim()?{warning:$('warn-copy').value.trim()}:{}) } : {}), ...(daily ? { dailyTime } : {}), intervalMinutes: interval, enabled: $('schedule-enabled').checked };
    if (await panelAction('saveServerSchedule', { schedule }, 'schedule-feedback', d => d.schedules?.some(j => Object.entries(schedule).every(([k, v]) => j[k] === v)), 'Verified saved schedule.')) resetSchedule();
  });
  $('schedule-list').addEventListener('click', async event => {
    const b = event.target.closest('button[data-job-action]'); if (!b || b.disabled) return;
    const job = dashboard.schedules.find(j => j.id === b.dataset.jobId); if (!job) return;
    if (b.dataset.jobAction === 'edit') {
      editingSchedule = job.id; $('schedule-name').value = job.name; $('schedule-action').value = job.action;
      $('schedule-cadence').value = job.dailyTime ? 'daily' : 'interval';
      $('schedule-interval').value = job.intervalMinutes;
      $('schedule-daily-time').value = job.dailyTime || '04:00';
      $('schedule-warn').value = typeof job.warnSeconds === 'number' ? String(job.warnSeconds) : '60';
      $('schedule-skip').checked=!!job.skipEmpty;$('warn-copy').value=job.warning||'';$('schedule-first').checked=!!job.firstOnly;
      $('schedule-enabled').checked = job.enabled; $('schedule-command').value = job.command || '';
      syncScheduleFormFields(); $('schedule-form-title').textContent = 'Edit schedule'; $('schedule-cancel').hidden = false; $('schedule-name').focus(); return;
    }
    if (b.dataset.jobAction === 'delete') {
      if (!await panelAction('deleteServerSchedule', { scheduleId: job.id }, 'schedule-feedback', d => !d.schedules?.some(j => j.id === job.id), 'Verified removal.')) return;
      resetSchedule();
      // Undo saves the same schedule again (as a new one: its run history is not restored).
      const id = selectedId(), generation = selectionGeneration;
      const copy = { name: job.name, action: job.action, ...(job.command ? {command:job.command} : {}), ...(job.warning?{warning:job.warning}:{}), ...(job.skipEmpty?{skipEmpty:true}:{}), ...(job.firstOnly?{firstOnly:true}:{}), ...(job.action === 'restart' && typeof job.warnSeconds === 'number' ? { warnSeconds: job.warnSeconds } : {}), ...(job.dailyTime ? { dailyTime: job.dailyTime } : {}), intervalMinutes: job.intervalMinutes, enabled: job.enabled };
      window.seedToast?.(`Deleted “${job.name}”`, 'success', 6000, null, { label: 'Undo', title: 'Add this schedule back', run: () => {
        if (selectedId() !== id || generation !== selectionGeneration) return;
        void panelAction('saveServerSchedule', { schedule: copy }, 'schedule-feedback', d => d.schedules?.some(j => j.name === copy.name && j.action === copy.action), `Added “${job.name}” back.`);
      } });
    }
    else await panelAction('runServerSchedule', { scheduleId: job.id }, 'schedule-feedback', d => d.schedules?.some(j => j.id === job.id && j.lastOutcome != null), 'Runner outcome loaded below; check whether it succeeded.');
  });

  // One header is shared by every server section; Home and App settings are renderer-only destinations.
  const serverHeader = el('section', 'server-workspace-header'); serverHeader.id = 'server-workspace-header';
  const lifecycleStepper = el('div', 'lifecycle-stepper'); lifecycleStepper.id = 'lifecycle-stepper'; lifecycleStepper.hidden = true; lifecycleStepper.setAttribute('role', 'status'); lifecycleStepper.setAttribute('aria-live', 'polite');
  // The Start trust notice lives with the Java launch settings it is about (Settings → Server), not under every header.
  home.before(serverHeader);
  const nameRow = document.querySelector('.server-identity .server-name-row');
  if (nameRow) nameRow.append($('server-toolbar'));
  serverHeader.append(document.querySelector('.server-identity'), $('header-address-bubble'), lifecycleStepper, $('server-recovery-reminder'), $('group-recovery-status'), $('group-recovery-actions'), $('server-action-hint'));
  const dashboardBar = el('div', 'dashboard-bar');
  const dashboardStatus = el('p', 'field-help'); dashboardStatus.id = 'dashboard-status'; dashboardStatus.setAttribute('role', 'status');
  const dashboardRefresh = button('Refresh data'); dashboardRefresh.id = 'dashboard-refresh'; dashboardBar.append(dashboardStatus, dashboardRefresh); serverHeader.append(dashboardBar);
 const backupsBody = addPage('backups', 'Backups', 'Local world revisions', 'i-backup');
 const backupActions = el('div', 'page-actions'); backupActions.append($('create-snapshot'), $('clean-up')); backupsBody.append(backupActions, $('snapshot-history'));
 $('operate-tab').querySelector('.nav-text').textContent = 'Overview'; $('operate-tab').querySelector('.nav-sub').textContent = 'Status & performance';
  const performance = el('section', 'card performance-card'); performance.id = 'performance-card'; performance.dataset.state = 'offline'; performance.setAttribute('aria-labelledby', 'performance-title');
  const perfHead = el('div', 'performance-head');
  const perfHeadMain = el('div', 'performance-head-main');
  const performanceTitle = el('h2', '', 'Performance'); performanceTitle.id = 'performance-title';
  const performanceHost = el('span', 'badge performance-host-pill', 'On this PC'); performanceHost.id = 'performance-host';
  perfHeadMain.append(performanceTitle, performanceHost);
  const performanceUpdated = el('span', 'performance-updated', 'Not running'); performanceUpdated.id = 'performance-updated'; performanceUpdated.setAttribute('role', 'status');
  perfHead.append(perfHeadMain, performanceUpdated);
  const performanceHelp = el('p', 'field-help performance-help', 'Live process samples from this PC. Unavailable means no measurement, not zero usage.'); performanceHelp.id = 'performance-help';
  const textNode = s => typeof document.createTextNode === 'function' ? document.createTextNode(s) : el('span', '', s);
  const metrics = el('dl', 'performance-grid');
  for (const [id, label, hasSpark, hasDetail] of [['cpu', 'Server CPU', true, true], ['memory', 'Server memory', true, true], ['pc', 'Host PC memory', false, false], ['uptime', 'Uptime', false, false]]) {
    const group = el('div', 'metric well'); const value = el('dd', 'is-missing', 'Unavailable'); value.id = 'performance-' + id; group.append(el('dt', '', label), value);
    if (hasDetail) {
      const detail = el('span', 'metric-detail', ''); detail.id = 'performance-' + id + '-detail';
      group.append(detail);
    }
    if (hasSpark) {
      const svg = typeof document.createElementNS === 'function' ? document.createElementNS('http://www.w3.org/2000/svg', 'svg') : el('svg');
      svg.setAttribute('class', 'metric-spark'); svg.setAttribute('viewBox', '0 0 120 28'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true'); svg.id = 'performance-' + id + '-spark';
      svg.innerHTML = '<line class="metric-spark-baseline" x1="0" y1="24" x2="120" y2="24"></line><path class="metric-spark-area" d=""></path><polyline class="metric-spark-line" points=""></polyline>';
      group.append(svg);
    }
    metrics.append(group);
  }
  const performanceFooter = el('div', 'performance-footer');
  const performanceNotice = el('p', 'field-help'); performanceNotice.id = 'performance-notice';
  const performancePidWrap = el('span', 'performance-pid-meta'); performancePidWrap.id = 'performance-pid-wrap'; performancePidWrap.hidden = true;
  const performancePid = el('code', '', 'Unavailable'); performancePid.id = 'performance-pid';
  performancePidWrap.append(textNode('Process ID '), performancePid);
  performanceFooter.append(performanceNotice, performancePidWrap);
  const tickRow = el('div', 'tick-health-bar'); tickRow.id = 'tick-health-bar';
  tickRow.innerHTML = '<div class="tick-health-copy"><span class="subtle-label">Tick health</span><div class="tick-health-values"><span id="tick-health-badge" class="badge">Offline</span><span id="tick-health-detail" class="field-help">Start the server to measure TPS and tick time.</span></div></div><button id="probe-tps" type="button" class="button button-small" disabled>Check TPS</button>';
  performance.append(perfHead, performanceHelp, metrics, tickRow, performanceFooter);
  $('operate-panel').querySelector('.page-inner').prepend(performance);
  // At a glance: the five facts people actually look for (address now lives in the top-right header bubble).
  const facts = el('dl', 'overview-facts'); facts.id = 'overview-facts';
  for (const [id, label] of [['players', 'Players online'], ['version', 'Version'], ['backup', 'Last backup'], ['port', 'Port'], ['mods', 'Server mods']]) {
    const item = el('div', 'overview-fact'); const dt = el('dt', '', label); dt.id = 'overview-' + id + '-label'; const value = el('dd', '', '—'); value.id = 'overview-' + id; item.append(dt, value); facts.append(item);
  }
  performance.before(facts);
  const crashCard = el('section', 'card dashboard-card crash-diagnosis-card'); crashCard.id = 'crash-diagnosis-card'; crashCard.hidden = true; crashCard.setAttribute('role', 'alert');
  crashCard.innerHTML = '<div class="compact-heading"><div><span id="crash-category-badge" class="badge is-failed">Crash</span><h2 id="crash-headline">Server crashed unexpectedly</h2></div><div class="page-actions"><button id="crash-start-again" type="button" class="button button-small" hidden>Start again</button><button id="crash-open-reports" type="button" class="button button-small">Inspect crash reports</button><button id="crash-dismiss" type="button" class="text-button">Dismiss</button></div></div><p id="crash-suggestion" class="crash-suggestion"></p><p id="crash-meta" class="field-help"></p>';
  facts.before(crashCard);
  let dismissedCrashAt = null, liveCrashOverride = null, tickProbeBusy = false;
  function currentCrash() {
    const id = selectedId();
    if (liveCrashOverride && liveCrashOverride.serverId === id) return liveCrashOverride.crash;
    return dashboard?.lastCrash || state?.server?.lastCrash || null;
  }
  function renderCrashCard() {
    const crash = currentCrash();
    if (!crash || (dismissedCrashAt && crash.at === dismissedCrashAt)) { crashCard.hidden = true; return; }
    crashCard.hidden = false;
    const CRASH_LABELS = { oom: 'Out of memory', 'java-version': 'Wrong Java version', 'mod-conflict': 'Mod problem', 'port-conflict': 'Port in use', 'world-corrupt': 'World damage', watchdog: 'Server froze', unknown: 'Crash' };
    $('crash-category-badge').textContent = CRASH_LABELS[crash.category] || (crash.category || 'crash').replace(/-/g, ' ');
    $('crash-headline').textContent = crash.headline || 'Server exited unexpectedly';
    $('crash-suggestion').textContent = crash.suggestion || 'Inspect Console or Crash reports for details.';
    const bits = [];
    if (crash.at) bits.push(new Date(crash.at).toLocaleString());
    if (Array.isArray(crash.suspectedMods) && crash.suspectedMods.length) bits.push('Suspected: ' + crash.suspectedMods.join(', '));
    if (crash.filename) bits.push(crash.filename);
    const restart = dashboard?.crashAutoRestart || state?.server?.crashAutoRestart;
    if (restart?.paused) bits.push(`Auto-restart paused after ${restart.recentAttempts} crashes in 10 minutes`);
    else if (restart?.pendingAt && restart.pendingAt > Date.now()) bits.push(`Restarting automatically at ${new Date(restart.pendingAt).toLocaleTimeString()}`);
    else if (restart?.enabled && restart.recentAttempts > 0 && state?.server?.state === 'running') bits.push('Restarted automatically');
    $('crash-meta').textContent = bits.join(' · ');
    renderCrashStart();
  }
  // The next step after a crash is to start again (after fixing the cause), offered where the explanation is.
  function renderCrashStart() {
    const server = state?.server, start = $('start-server');
    $('crash-start-again').hidden = !server || !['failed', 'offline'].includes(server.state) || Boolean(server.processAlive) || !start || start.disabled;
  }
  $('crash-start-again').addEventListener('click', () => { const start = $('start-server'); if (!$('crash-start-again').hidden && start && !start.disabled) start.click(); });
  $('crash-dismiss').addEventListener('click', () => { const c = currentCrash(); if (c?.at) dismissedCrashAt = c.at; liveCrashOverride = null; renderCrashCard(); });
  $('crash-open-reports').addEventListener('click', () => {
    selectPage('console');
    const det = $('crash-reports-details');
    if (det) { det.open = true; void loadCrashReports(); det.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }); }
  });
  function renderTickHealth() {
    if (window.seedPerformance?.renderTickHealth?.(dashboard?.tickHealth, { canProbe: !tickProbeBusy && canManagePlayers() })) return;
    const t = dashboard?.tickHealth;
    const status = t?.status || (state?.server?.state === 'running' ? 'healthy' : 'offline');
    const badge = $('tick-health-badge');
    badge.textContent = status === 'healthy' ? 'Healthy' : status === 'lagging' ? 'Lagging' : status === 'overloaded' ? 'Overloaded' : 'Offline';
    badge.className = 'badge' + (status === 'healthy' ? ' is-running' : status === 'lagging' ? ' is-working' : status === 'overloaded' ? ' is-failed' : '');
    const detail = $('tick-health-detail');
    let elsewhere = null;
    try { elsewhere = status === 'offline' && state?.server?.group && state.server.state === 'offline' ? window.seedHosting?.hostedElsewhere?.(state.server.id) ?? null : null; } catch { elsewhere = null; }
    if (elsewhere) { badge.textContent = 'Not on this PC'; detail.textContent = `${elsewhere} is hosting: their PC’s live stats are in the banner above.`; }
    else if (status === 'offline' && ['starting', 'stopping'].includes(state?.server?.state)) {
      const starting = state.server.state === 'starting';
      badge.textContent = starting ? 'Starting' : 'Stopping'; badge.className = 'badge is-working';
      detail.textContent = starting ? 'Measured once the server has finished starting.' : 'The server is stopping.';
    }
    else if (status === 'offline') detail.textContent = 'Start the server to measure TPS and tick time.';
    else {
      const parts = [];
      if (sampled(t?.tps1m)) parts.push(`${t.tps1m.toFixed(1)} TPS` + (sampled(t?.tps5m) ? ` (${t.tps5m.toFixed(1)} 5m)` : ''));
      if (sampled(t?.mspt)) parts.push(`${t.mspt.toFixed(1)} ms/tick`);
      if (t?.overloadCount5m > 0) parts.push(`${t.overloadCount5m} overload warning${t.overloadCount5m === 1 ? '' : 's'} (5m)`);
      detail.textContent = parts.length ? parts.join(' · ') : 'Running smoothly. Click Check TPS to query the server directly.';
    }
    $('probe-tps').disabled = tickProbeBusy || !canManagePlayers();
  }
  $('probe-tps').addEventListener('click', async () => {
    const id = selectedId(), generation = selectionGeneration; if (!id || $('probe-tps').disabled) return;
    tickProbeBusy = true; renderTickHealth();
    try {
      const sample = await window.seedhost.call('probeTickHealth', { id });
      if (selectedId() !== id || generation !== selectionGeneration) return;
      if (dashboard && dashboard.serverId === id) dashboard.tickHealth = sample;
      else dashboard = { ...(dashboard || { serverId: id }), tickHealth: sample };
      window.seedPerformance?.setTickHealth?.(id, sample);
      renderTickHealth();
    } catch (error) {
      window.seedToast?.(`Tick check failed: ${reason(error)}`, 'error');
    } finally { tickProbeBusy = false; renderTickHealth(); }
  });
  const consoleInner = $('console-panel')?.querySelector('.page-inner');
  if (consoleInner) {
    const crashDetails = el('details', 'card dashboard-card crash-reports-card'); crashDetails.id = 'crash-reports-details';
    crashDetails.innerHTML = '<summary class="crash-reports-summary"><strong>Crash reports &amp; plain-English diagnostics</strong><span class="field-help">Reads crash-reports/*.txt from this server folder</span></summary><div class="crash-reports-body"><div class="page-actions"><button id="crash-reports-refresh" type="button" class="button button-small">Refresh reports</button><span id="crash-reports-status" class="field-help" role="status"></span></div><ul id="crash-reports-list" class="dashboard-list compact-list" aria-label="Crash reports"></ul><div id="crash-report-detail" class="crash-report-detail" hidden><div class="compact-heading"><div><h3 id="crash-report-title"></h3><p id="crash-report-diagnosis" class="field-help"></p></div><button id="crash-report-copy" type="button" class="button button-small">Copy report</button></div><pre id="crash-report-text" class="crash-report-text"></pre></div></div>';
    consoleInner.append(crashDetails);
  }
  let crashReportsLoadedFor = null;
  function resetCrashReports() {
    crashReportsLoadedFor = null;
    if ($('crash-reports-list')) $('crash-reports-list').replaceChildren();
    if ($('crash-reports-status')) $('crash-reports-status').textContent = '';
    if ($('crash-report-detail')) $('crash-report-detail').hidden = true;
    if ($('crash-report-text')) $('crash-report-text').textContent = '';
  }
  async function loadCrashReports() {
    const id = selectedId(), generation = selectionGeneration; if (!id || !$('crash-reports-list')) return;
    $('crash-reports-status').textContent = 'Scanning crash-reports/…';
    try {
      const reports = await window.seedhost.call('listCrashReports', { id });
      if (selectedId() !== id || generation !== selectionGeneration) return;
      crashReportsLoadedFor = id;
      const list = Array.isArray(reports) ? reports : [];
      $('crash-reports-status').textContent = list.length ? `${list.length} report${list.length === 1 ? '' : 's'} found` : 'No crash reports found for this server.';
      $('crash-reports-list').replaceChildren(...(list.length ? list.map(rep => {
        const li = el('li', 'dashboard-list-row');
        const copy = el('div', 'dashboard-row-copy');
        copy.append(el('strong', '', rep.headline || rep.filename));
        copy.append(el('span', 'field-help', `${rep.filename} · ${new Date(rep.timestampMs).toLocaleString()} · ${rep.suggestion}`));
        const open = button('Inspect'); open.dataset.crashFile = rep.filename;
        li.append(copy, open); return li;
      }) : [el('li', 'field-help', 'Good news — no crash-reports/*.txt files exist for this server.')]));
    } catch (error) {
      if (selectedId() === id && generation === selectionGeneration) $('crash-reports-status').textContent = `Couldn’t read crash reports: ${reason(error)}`;
    }
  }
  $('crash-reports-details')?.addEventListener('toggle', () => { if ($('crash-reports-details').open && crashReportsLoadedFor !== selectedId()) void loadCrashReports(); });
  $('crash-reports-refresh')?.addEventListener('click', () => void loadCrashReports());
  $('crash-reports-list')?.addEventListener('click', async event => {
    const btn = event.target.closest('button[data-crash-file]'); if (!btn) return;
    const id = selectedId(), generation = selectionGeneration, filename = btn.dataset.crashFile;
    $('crash-reports-status').textContent = `Loading ${filename}…`;
    try {
      const detail = await window.seedhost.call('readCrashReport', { id, filename });
      if (selectedId() !== id || generation !== selectionGeneration) return;
      $('crash-report-title').textContent = detail.filename;
      $('crash-report-diagnosis').textContent = `${detail.summary?.headline || ''} — ${detail.summary?.suggestion || ''}`;
      $('crash-report-text').textContent = detail.text || '';
      $('crash-report-detail').hidden = false;
      $('crash-reports-status').textContent = `Loaded ${detail.filename}`;
    } catch (error) {
      if (selectedId() === id && generation === selectionGeneration) $('crash-reports-status').textContent = `Couldn’t open ${filename}: ${reason(error)}`;
    }
  });
  $('crash-report-copy')?.addEventListener('click', async () => {
    const text = $('crash-report-text')?.textContent || '';
    if (!text) return;
    try { await navigator.clipboard.writeText(text); window.seedToast?.('Crash report copied', 'success'); }
    catch { window.seedToast?.('Could not copy crash report', 'error'); }
  });
  const LOADER_NAMES = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt', paper: 'Paper', purpur: 'Purpur', forge: 'Forge', neoforge: 'NeoForge' };
  function formatRelativeAgo(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null;
    const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 60) return 'Just now';
    const min = Math.round(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const days = Math.round(hr / 24);
    if (days === 1) return 'Yesterday';
    if (days < 30) return `${days}d ago`;
    return new Date(ts).toLocaleDateString();
  }
  function formatCompactBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  function renderFacts() {
    const server = state?.server;
    const players = dashboard?.players;
    // While another member hosts this group world, its players are on their PC (the banner above shows them live):
    // this PC's "Offline" would contradict it.
    let elsewhere = null;
    try { elsewhere = server?.group && server.state === 'offline' ? window.seedHosting?.hostedElsewhere?.(server.id) ?? null : null; } catch { elsewhere = null; }
    const livePlayers = window.seedPerformance?.playersFor?.(server?.id) ?? null;
    $('overview-players').textContent = livePlayers !== null ? livePlayers : sampled(players?.online) ? `${players.online}${sampled(players?.max) ? ' / ' + players.max : ''}` : server?.state === 'running' || elsewhere ? '—' : 'Offline';
    // A world that is starting or stopping says so (muted) rather than "Offline" next to the Starting… button.
    const playersPhase = livePlayers === null && !sampled(players?.online) ? (server?.state === 'starting' ? 'Starting…' : server?.state === 'stopping' ? 'Stopping…' : null) : null;
    if (playersPhase) $('overview-players').textContent = playersPhase;
    $('overview-players').classList.toggle('is-missing', Boolean(playersPhase));
    $('overview-players').title = elsewhere ? `${elsewhere} is hosting: their live player count is in the banner above.` : '';

    // Version & loader tile
    const ov = dashboard?.overview;
    const loader = ov?.loader || server?.modTarget?.loader || null;
    const loaderVer = ov?.loaderVersion || server?.modTarget?.loaderVersion || null;
    const gameVer = ov?.gameVersion || server?.modTarget?.gameVersion || null;
    const loaderLabel = loader ? (LOADER_NAMES[loader] || loader) + (loaderVer ? ` ${loaderVer}` : '') : null;
    const versionParts = [loaderLabel, gameVer ? (loaderLabel ? `Minecraft ${gameVer}` : gameVer) : null].filter(Boolean);
    const versionEl = $('overview-version');
    if (versionEl) {
      const compactVersion = [loaderLabel, gameVer].filter(Boolean).join(' · ');
      setText(versionEl, compactVersion || 'Unknown');
      versionEl.classList.toggle('is-missing', !compactVersion);
      versionEl.dataset.hint = versionParts.length ? versionParts.join(' · ') : 'Server version not detected yet.';
    }

    // Last backup + world size tile
    const backupEl = $('overview-backup');
    if (backupEl) {
      const ago = formatRelativeAgo(ov?.lastBackupAt);
      const sizeStr = formatCompactBytes(ov?.worldBytes);
      const text = ago && sizeStr ? `${ago} · ${sizeStr}` : ago || (sizeStr ? `No backups · ${sizeStr}` : 'No backups yet');
      const missing = !ago && !sizeStr;
      setText(backupEl, text);
      backupEl.classList.toggle('is-missing', missing);
      const hintBits = [];
      if (typeof ov?.lastBackupAt === 'number' && ov.lastBackupAt > 0) hintBits.push(`Last backup: ${new Date(ov.lastBackupAt).toLocaleString()}`);
      else hintBits.push('No backup saved yet.');
      if (sizeStr) hintBits.push(`World size: ${sizeStr}`);
      backupEl.dataset.hint = hintBits.join(' · ');
    }

    // The port players connect to: the core reads it from server.properties; the dashboard read is the fallback.
    const port = Number.isInteger(server?.playerPort) ? server.playerPort : Number.isInteger(dashboard?.settings?.['server-port']) ? dashboard.settings['server-port'] : null;
    $('overview-port').textContent = port === null ? '—' : String(port);
    $('overview-port').classList.toggle('is-missing', port === null);
    const isPlugins = server?.mods?.loader === 'paper' || server?.mods?.loader === 'purpur';
    if ($('overview-mods-label')) $('overview-mods-label').textContent = isPlugins ? 'Server plugins' : 'Server mods';
    const mods = server?.mods?.server; $('overview-mods').textContent = Array.isArray(mods) ? String(mods.length) : '—';
  }

  // A host's published address arrives with its live stats: refresh facts (live players) as soon as it does.
  window.addEventListener('seedhost-host-stats', () => { if (state?.server) renderFacts(); });

  const perfHistory = new Map();
  function paintSparkline(svgId, values) {
    const svg = $(svgId); if (!svg) return;
    const line = svg.querySelector('.metric-spark-line'), area = svg.querySelector('.metric-spark-area');
    if (!values || values.length < 2) { line.setAttribute('points', ''); area.setAttribute('d', ''); return; }
    const max = Math.max(...values, 1), min = Math.min(...values, 0), span = Math.max(max - min, 0.01);
    const pts = values.map((v, i) => {
      const x = ((i / (values.length - 1)) * 120).toFixed(1);
      const y = (24 - ((v - min) / span) * 20).toFixed(1);
      return `${x},${y}`;
    });
    line.setAttribute('points', pts.join(' '));
    area.setAttribute('d', `M0,26 L${pts.join(' L')} L120,26 Z`);
  }
  function renderLifecycleStepper() {
    const server = state?.server; const busy = typeof state?.busy === 'string' ? state.busy : '';
    const serverState = server?.state || 'offline';
    const isStarting = serverState === 'starting' || busy.startsWith('startServer') || busy.startsWith('startGroup');
    const isStopping = serverState === 'stopping' || busy.startsWith('stopServer');
    if (!server || (!isStarting && !isStopping)) { lifecycleStepper.hidden = true; return; }
    const logs = logsFor(state);
    const tail = logs.slice(-25).join('\n');
    let steps, activeIdx;
    if (isStarting) {
      steps = ['Preflight', 'Launch JVM', 'Loading world', 'Ready'];
      if (serverState === 'running') activeIdx = 4;
      else if (/Preparing spawn area|Loading|Preparing level|For help/i.test(tail)) activeIdx = 2;
      else if (serverState === 'starting') activeIdx = 1;
      else activeIdx = 0;
    } else {
      // The backend names the step Stop is on; a group world's Stop also sends the world to the group.
      steps = server.group ? ['Saving the world', 'Safety copy', 'Sending to the group', 'Stopped'] : ['Saving the world', 'Safety copy', 'Stopped'];
      if (busy === 'stopServer: saving') activeIdx = 1;
      else if (server.group && (busy === 'stopServer: publishing' || busy === 'stopServer: retrying publication')) activeIdx = 2;
      else activeIdx = 0;
    }
    const sig = JSON.stringify([isStarting ? 's' : 'x', steps.length, activeIdx]);
    if (lifecycleStepper.dataset.signature !== sig) {
      lifecycleStepper.dataset.signature = sig;
      const nodes = [];
      steps.forEach((label, idx) => {
        if (idx > 0) nodes.push(el('span', 'lifecycle-sep', '→'));
        const cls = idx < activeIdx ? 'lifecycle-step is-done' : idx === activeIdx ? 'lifecycle-step is-active' : 'lifecycle-step';
        const pill = el('span', cls); pill.append(el('span', 'lifecycle-step-dot'), textNode(label));
        nodes.push(pill);
      });
      lifecycleStepper.replaceChildren(...nodes);
    }
    lifecycleStepper.hidden = false;
  }

  let dashboard = null, dashboardId = null, dashboardRequest = 0, dashboardInFlight = false, requestedAt = 0, dashboardStateLogs = null;
  let renderedConsoleKey = null;
  const REMOTE_CONSOLE_POLL_MS = 500;
  let remoteConsole = null, remoteConsoleTimer = null, remoteConsoleInFlight = false, remoteConsoleGen = 0;
  const selectedId = () => state?.servers?.find(s => s.active)?.id ?? state?.server?.id ?? null;
  const reason = error => (error?.message || String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
  const sampled = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  function remoteConsoleState(id = selectedId()) {
    return remoteConsole && id && remoteConsole.serverId === id ? remoteConsole : null;
  }
  function isViewingRemoteConsole(next = state) {
    const id = next?.servers?.find(s => s.active)?.id ?? next?.server?.id ?? null;
    if (!id || !next?.server?.group || ['running', 'starting'].includes(next.server.state)) return false;
    const rc = remoteConsoleState(id);
    return Boolean(rc && rc.hosting && !rc.holderIsThisPc);
  }
  function resetRemoteConsole() {
    clearT(remoteConsoleTimer); remoteConsoleTimer = null;
    remoteConsoleInFlight = false; remoteConsoleGen++;
    remoteConsole = null;
  }
  function remoteConsoleWanted() {
    return currentPage === 'console' && document.visibilityState !== 'hidden' &&
      Boolean(state?.server?.group) && !['running', 'starting'].includes(state?.server?.state);
  }
  function syncRemoteConsole(immediate = false) {
    const id = selectedId();
    if (!remoteConsoleWanted() || !id) {
      clearT(remoteConsoleTimer); remoteConsoleTimer = null;
      return;
    }
    if (remoteConsole && remoteConsole.serverId !== id) resetRemoteConsole();
    if (immediate) { clearT(remoteConsoleTimer); remoteConsoleTimer = null; }
    if (!remoteConsoleInFlight && !remoteConsoleTimer) void pollRemoteConsole();
  }
  async function pollRemoteConsole() {
    if (!remoteConsoleWanted() || remoteConsoleInFlight || typeof window.seedhost?.call !== 'function') return;
    const id = selectedId(), gen = remoteConsoleGen;
    if (!id) return;
    remoteConsoleInFlight = true;
    const after = remoteConsole && remoteConsole.serverId === id && remoteConsole.hosting ? remoteConsole.cursor : 0;
    let nextDelay = REMOTE_CONSOLE_POLL_MS;
    try {
      const res = await window.seedhost.call('groupHostConsole', { id, after });
      if (gen !== remoteConsoleGen || selectedId() !== id) return;
      if (!res || typeof res !== 'object' || res.serverId !== id) return;
      const prev = remoteConsole && remoteConsole.serverId === id ? remoteConsole : null;
      const sessionChanged = !prev || prev.sessionId !== (res.sessionId ?? null) || !prev.hosting;
      const clearedBeforeSeq = sessionChanged ? 0 : (prev.clearedBeforeSeq || 0);
      const base = (sessionChanged || res.reset) ? [] : prev.lines.slice();
      const seen = new Set(base.map(l => l.seq));
      const incoming = Array.isArray(res.lines) ? res.lines : [];
      for (const entry of incoming) {
        if (!entry || typeof entry.seq !== 'number' || typeof entry.text !== 'string') continue;
        if (entry.seq <= clearedBeforeSeq || seen.has(entry.seq)) continue;
        seen.add(entry.seq);
        base.push({ seq: entry.seq, text: entry.text });
      }
      if (base.length > 400) base.splice(0, base.length - 400);
      remoteConsole = {
        serverId: id,
        supported: res.supported !== false,
        hosting: res.hosting === true,
        holder: res.holder ?? null,
        holderName: res.holderName ?? null,
        holderIsThisPc: res.holderIsThisPc === true,
        sessionId: res.sessionId ?? null,
        cursor: Number.isSafeInteger(res.cursor) && res.cursor >= 0 ? res.cursor : 0,
        lines: res.hosting === true ? base : [],
        clearedBeforeSeq: res.hosting === true ? clearedBeforeSeq : 0,
        errorCount: 0,
      };
      renderConsole();
      window.dispatchEvent?.(new CustomEvent('seedhost-remote-console-changed', { detail: remoteConsole }));
    } catch {
      // Quiet reconnect on transient network drops: keep displayed lines and back off gently.
      if (gen !== remoteConsoleGen || selectedId() !== id) return;
      const errors = (remoteConsole?.serverId === id ? (remoteConsole.errorCount || 0) : 0) + 1;
      if (remoteConsole && remoteConsole.serverId === id) remoteConsole.errorCount = errors;
      nextDelay = Math.min(3000, REMOTE_CONSOLE_POLL_MS * Math.min(6, errors + 1));
    } finally {
      remoteConsoleInFlight = false;
      if (gen === remoteConsoleGen && remoteConsoleWanted()) {
        clearT(remoteConsoleTimer);
        remoteConsoleTimer = setT(() => { remoteConsoleTimer = null; void pollRemoteConsole(); }, nextDelay);
      }
    }
  }
  function pollRemoteConsoleNow() {
    if (!remoteConsoleWanted()) return;
    clearT(remoteConsoleTimer);
    remoteConsoleTimer = setT(() => { remoteConsoleTimer = null; void pollRemoteConsole(); }, 80);
  }
  function logsFor(next) {
    const id = next?.servers?.find(s => s.active)?.id ?? next?.server?.id ?? null;
    if (isViewingRemoteConsole(next)) return remoteConsoleState(id)?.lines.map(l => l.text) || [];
    return dashboard && dashboard.serverId === id && Array.isArray(dashboard.logs) && JSON.stringify(next?.logs || []) === dashboardStateLogs ? dashboard.logs : next?.logs || [];
  }
  function classifyLog(line) {
    if (/^@[^\s:]{1,40}:\s/.test(line)) return 'command';
    if (/\/(ERROR|FATAL)\]|Exception|Error:|Caused by:|\tat\s/.test(line)) return 'error';
    if (/\/WARN\]|\[WARN\]|Warning/i.test(line)) return 'warn';
    if (/Done \(|joined the game|SeedHost:/.test(line)) return 'success';
    return 'info';
  }
  function buildLogLineNode(line) {
    const kind = classifyLog(line);
    const span = el('span', 'log-line log-' + kind);
    const cmd = /^(@[^\s:]{1,40}:)(\s.*)$/.exec(line);
    if (cmd) {
      span.append(el('span', 'log-cmd-user', cmd[1]), textNode(cmd[2]));
      return span;
    }
    const m = /^(\[\d{2}:\d{2}:\d{2}\])(\s+\[[^\]]+\]:)?(.*)$/.exec(line);
    if (m) {
      span.append(el('span', 'log-ts', m[1]));
      if (m[2]) {
        const lvlCls = kind === 'error' ? 'log-lvl-err' : kind === 'warn' ? 'log-lvl-warn' : 'log-lvl-info';
        span.append(el('span', lvlCls, m[2]));
      }
      if (m[3]) span.append(textNode(m[3]));
    } else {
      span.textContent = line;
    }
    return span;
  }
  // The log is appended to, not rebuilt: at a 1 s refresh only new lines are added and lines that fell off the
  // 1000-line cap are removed, so a long console never re-lays out every line (and keeps any text selection).
  let renderedLines = [], renderedFilter = '', consoleWarns = 0, consoleErrs = 0, consoleCountsPainted = false;
  function consoleAtBottom() { const out = $('console-output'); return !out || out.scrollTop + out.clientHeight >= out.scrollHeight - 8; }
  function paintConsoleCounts() {
    const counts = $('console-counts'); if (!counts) return;
    let errPill = counts.querySelector('.console-pill-error');
    if (consoleErrs > 0) {
      const text = `${consoleErrs} error${consoleErrs === 1 ? '' : 's'}`;
      if (!errPill) { errPill = el('span', 'console-pill console-pill-error', text); counts.prepend(errPill); }
      else setText(errPill, text);
    } else if (errPill) errPill.remove();
    let warnPill = counts.querySelector('.console-pill-warn');
    if (consoleWarns > 0) {
      const text = `${consoleWarns} warn${consoleWarns === 1 ? '' : 's'}`;
      if (!warnPill) { warnPill = el('span', 'console-pill console-pill-warn', text); counts.append(warnPill); }
      else setText(warnPill, text);
    } else if (warnPill) warnPill.remove();
    counts.hidden = consoleErrs === 0 && consoleWarns === 0;
  }
  function renderConsole() {
    const logs = logsFor(state);
    const filter = ($('console-filter')?.value || '').trim().toLocaleLowerCase();
    const visible = filter ? logs.filter(l => l.toLocaleLowerCase().includes(filter)) : logs;
    const key = filter + '\0' + logs.length + '\0' + visible.length + '\0' + (visible[0] || '') + '\0' + (visible.at(-1) || '');
    if (key !== renderedConsoleKey) {
      renderedConsoleKey = key;
      const lines = $('console-lines'), n = renderedLines.length;
      // How many old lines dropped off the front (0 when nothing did); -1 when the new list is not a continuation.
      let dropped = -1;
      if (filter === renderedFilter && n && visible.length && lines.firstChild !== undefined && typeof document.createDocumentFragment === 'function') {
        for (let k = 0; k < n && k <= 1000; k++) {
          if (renderedLines[k] !== visible[0]) continue;
          const overlap = n - k;
          if (overlap <= visible.length && renderedLines[n - 1] === visible[overlap - 1] && (overlap < 2 || renderedLines[k + 1] === visible[1])) { dropped = k; break; }
        }
      }
      if (dropped >= 0) {
        for (let i = 0; i < dropped; i++) { const first = lines.firstChild; if (first) first.remove(); const sep = lines.firstChild; if (sep && sep.nodeType === 3) sep.remove(); }
        const added = visible.slice(n - dropped), frag = document.createDocumentFragment();
        for (const line of added) { if (frag.childNodes.length || lines.childNodes.length) frag.append(textNode('\n')); frag.append(buildLogLineNode(line)); }
        lines.append(frag);
      } else {
        const nodes = [];
        for (let i = 0; i < visible.length; i++) { if (i > 0) nodes.push(textNode('\n')); nodes.push(buildLogLineNode(visible[i])); }
        lines.replaceChildren(...nodes);
      }
      renderedLines = visible.slice(); renderedFilter = filter;
      let warns = 0, errs = 0;
      for (let i = 0; i < logs.length; i++) { const c = classifyLog(logs[i]); if (c === 'warn') warns++; else if (c === 'error') errs++; }
      if (warns !== consoleWarns || errs !== consoleErrs || !consoleCountsPainted) { consoleWarns = warns; consoleErrs = errs; consoleCountsPainted = true; paintConsoleCounts(); }
      if ($('follow-logs').checked) $('console-output').scrollTop = $('console-output').scrollHeight;
    }
    const rc = remoteConsoleState(selectedId());
    const remoteHosting = Boolean(state?.server?.group && !['running', 'starting'].includes(state?.server?.state) && rc && rc.hosting && !rc.holderIsThisPc);
    const emptyEl = $('console-empty');
    if (emptyEl) {
      emptyEl.hidden = logs.length > 0;
      const p = emptyEl.querySelector('p');
      if (p) {
        let title = 'No process output yet.', sub = 'Start your server to see live output here.';
        if (remoteHosting) {
          const who = rc.holderName || 'another PC';
          if (rc.supported === false) { title = `${who}’s PC doesn’t share its console yet.`; sub = 'Ask them to update Seed Hosting.'; }
          else { title = `Waiting for console output from ${who}…`; sub = 'Live output and commands appear here.'; }
        } else if (state?.server?.group && !['running', 'starting'].includes(state?.server?.state)) {
          title = 'Nobody is hosting right now.';
          sub = 'Start the server or wait for a friend to host.';
        }
        const sig = title + '\0' + sub;
        if (p.dataset.emptySig !== sig) {
          p.dataset.emptySig = sig;
          p.replaceChildren(textNode(title), el('span', '', sub));
        }
      }
    }
    const helpEl = $('console-help');
    if (helpEl) {
      if (remoteHosting && rc.supported !== false) {
        const who = rc.holderName || 'the host';
        setText(helpEl, `Commands run on ${who}’s PC.`);
        helpEl.dataset.hint = 'Everyone in the group sees who sent each command.';
      } else {
        setText(helpEl, 'Commands work while running.');
        helpEl.dataset.hint = 'Stop the server before saving a backup.';
      }
    }
    $('console-peek-line').textContent = logs.at(-1) || 'No process output yet.';
    if ($('console-jump')) $('console-jump').hidden = $('follow-logs').checked || logs.length === 0;
  }
  // Following pauses by itself when someone scrolls up to read, and resumes from Jump to latest or at the bottom.
  $('console-output')?.addEventListener('scroll', () => {
    const follow = $('follow-logs'), atBottom = consoleAtBottom();
    if (follow.checked === atBottom) return;
    follow.checked = atBottom;
    $('console-jump').hidden = atBottom;
  }, { passive: true });
  function jumpToLatest() {
    $('follow-logs').checked = true; $('console-jump').hidden = true;
    $('console-output').scrollTop = $('console-output').scrollHeight;
  }
  $('console-jump')?.addEventListener('click', () => { jumpToLatest(); $('server-command')?.disabled ? $('console-output').focus() : $('server-command').focus(); });
  $('follow-logs')?.addEventListener('change', () => { if ($('follow-logs').checked) jumpToLatest(); else $('console-jump').hidden = false; });
  function appendLogLine(serverId, line) {
    if (!state || selectedId() !== serverId) return;
    if (Array.isArray(state.logs)) {
      state.logs.push(line);
      if (state.logs.length > 1000) state.logs.shift();
    }
    if (dashboard && dashboard.serverId === serverId && Array.isArray(dashboard.logs)) {
      dashboard.logs.push(line);
      if (dashboard.logs.length > 1000) dashboard.logs.shift();
    }
    renderConsole();
    renderLifecycleStepper();
  }
  /** Empty one world's console view (Clear, every Start, or the app saying it cleared). Log files are kept. */
  function clearLogs(serverId) {
    if (!state || selectedId() !== serverId) return;
    if (Array.isArray(state.logs)) state.logs.length = 0;
    if (dashboard && dashboard.serverId === serverId && Array.isArray(dashboard.logs)) dashboard.logs = [];
    renderedConsoleKey = null;
    renderConsole();
  }
  $('console-clear')?.addEventListener('click', () => {
    const id = selectedId();
    if (!id) return;
    if (isViewingRemoteConsole(state)) {
      const rc = remoteConsoleState(id);
      if (rc) { rc.clearedBeforeSeq = rc.cursor; rc.lines = []; }
      renderedConsoleKey = null;
      renderConsole();
      $('console-output').focus();
      return;
    }
    clearLogs(id);
    // The app clears its copy too, so the next refresh doesn't bring the old lines back.
    window.seedhost?.call('clearConsole', { id }).catch(() => window.seedToast?.('Couldn’t clear the console', 'error'));
    $('console-output').focus();
  });
  $('console-filter')?.addEventListener('input', () => { renderedConsoleKey = null; renderConsole(); });
  $('console-copy')?.addEventListener('click', async () => {
    const text = $('console-lines').textContent || '';
    if (!text) return;
    const copy = $('console-copy');
    try {
      await navigator.clipboard.writeText(text);
      copy.classList.add('is-copied'); copy.querySelector('.console-copy-label').textContent = 'Copied';
      clearTimeout(copy.copiedTimer); copy.copiedTimer = setTimeout(() => { copy.classList.remove('is-copied'); copy.querySelector('.console-copy-label').textContent = 'Copy'; }, 1200);
      window.seedToast?.('Console copied to clipboard', 'success');
    }
    catch { window.seedToast?.('Could not copy console', 'error'); }
  });
  function formatUptime(seconds) {
    const total = Math.max(0, Math.floor(seconds)), d = Math.floor(total / 86400), h = Math.floor(total % 86400 / 3600), m = Math.floor(total % 3600 / 60), sec = total % 60;
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${sec}s` : `${sec}s`;
  }
  function renderDashboard() {
    renderFacts(); renderConsole(); renderPlayers(); renderSchedules(); renderProperties(); renderBedrock(); renderMemoryCard(); renderHostingPrefs(); renderUpgradeCard(); renderResetWorld(); renderTickHealth(); renderCrashCard(); renderLifecycleStepper();
    renderTunnelsScope();
    if (window.seedPerformance?.setDashboard) { window.seedPerformance.setDashboard(dashboard); return; }
    const p = dashboard?.performance;
    const id = selectedId();
    $('performance-cpu').textContent = sampled(p?.cpuPercent) ? `${Number(p.cpuPercent.toFixed(2))}%` : 'Unavailable';
    // These samples are MiB, so retain honest binary units when scaling to GiB.
    $('performance-memory').textContent = !sampled(p?.memoryMiB) ? 'Unavailable' : p.memoryMiB >= 1024 ? `${Number((p.memoryMiB / 1024).toFixed(1))} GiB` : `${Number(p.memoryMiB.toFixed(2))} MiB`;
    $('performance-uptime').textContent = sampled(p?.uptimeSeconds) ? formatUptime(p.uptimeSeconds) : 'Unavailable';
    $('performance-pid').textContent = sampled(p?.pid) ? String(p.pid) : 'Unavailable';
    if ($('performance-pid-wrap')) $('performance-pid-wrap').hidden = !sampled(p?.pid);
    // No measurement is not a good value: shown muted and small, never in the big success-green numbers.
    for (const key of ['cpu', 'memory', 'pc', 'uptime']) if ($('performance-' + key)) $('performance-' + key).classList.toggle('is-missing', $('performance-' + key).textContent === 'Unavailable');
    performanceNotice.textContent = p?.error || (p?.sampledAt ? `Sampled ${new Date(p.sampledAt).toLocaleString()}` : 'No process sample is available.');
    if (id) {
      let hist = perfHistory.get(id);
      if (!hist) { hist = { cpu: [], mem: [], lastSampledAt: null }; perfHistory.set(id, hist); }
      if (p?.sampledAt && p.sampledAt !== hist.lastSampledAt) {
        hist.lastSampledAt = p.sampledAt;
        if (sampled(p.cpuPercent)) { hist.cpu.push(p.cpuPercent); if (hist.cpu.length > 30) hist.cpu.shift(); }
        if (sampled(p.memoryMiB)) { hist.mem.push(p.memoryMiB); if (hist.mem.length > 30) hist.mem.shift(); }
      }
      paintSparkline('performance-cpu-spark', hist.cpu);
      paintSparkline('performance-memory-spark', hist.mem);
    }
  }
  async function refreshDashboard(force = false) {
    const id = selectedId(); if (!id || !hooks || blocked || (dashboardInFlight && !force)) return false;
    const finishLoading = force ? window.seedLoading?.begin('Refreshing performance and server details…') : null;
    const token = ++dashboardRequest; dashboardInFlight = true; requestedAt = Date.now(); dashboardStatus.textContent = 'Loading server data…';
    const stateLogs = JSON.stringify(state?.logs || []);
    try {
      const next = await window.seedhost.call('getServerDashboard', { id });
      if (token !== dashboardRequest || selectedId() !== id) return false;
      if (!next || next.serverId !== id) throw new Error('The response belongs to a different server. Refresh to try again.');
      dashboard = next; dashboardId = id; dashboardStateLogs = stateLogs; renderDashboard(); dashboardStatus.textContent = 'Updated from this server'; return true;
    } catch (error) {
      if (token === dashboardRequest && selectedId() === id) { dashboard = null; renderDashboard(); dashboardStatus.textContent = `Couldn’t load server data: ${reason(error)}. Use Refresh data to retry.`; }
      return false;
    } finally { finishLoading?.(); if (token === dashboardRequest) dashboardInFlight = false; }
  }
  dashboardRefresh.addEventListener('click', () => void refreshDashboard(true));
  const dashboardPages = new Set(['operate', 'players', 'scheduler', 'server-settings']);
  const DASHBOARD_SAMPLE_INTERVAL = 5000;
  const railList = $('rail-servers');
  let railSignature = null;
  let keepOnlineAlertServers = new Set();
  // Worlds with an important notification nobody has seen yet (notifications.js): the same red dot.
  let notifyAlertServers = new Set();
  function setNotifyAlerts(serverIds) {
    const next = new Set(Array.isArray(serverIds) ? serverIds.filter(id => typeof id === 'string' && id) : []);
    if (next.size === notifyAlertServers.size && [...next].every(id => notifyAlertServers.has(id))) return;
    notifyAlertServers = next;
    renderRail();
  }
  function setKeepOnlineAlerts(serverIds) {
    const next = new Set(Array.isArray(serverIds) ? serverIds.filter(id => typeof id === 'string' && id) : []);
    if (next.size === keepOnlineAlertServers.size && [...next].every(id => keepOnlineAlertServers.has(id))) return;
    keepOnlineAlertServers = next;
    renderRail();
  }
  function renderRail() {
    if (!railList) return;
    const servers = Array.isArray(state?.servers) ? state.servers : [];
    const runningServer = Boolean(state?.server && (!['offline', 'failed'].includes(state.server.state) || state.server.ownership?.state === 'hosting'));
    const inWorkspace = !GLOBAL_PAGES.includes(currentPage) && Boolean(state?.server);
    const alertKey = [...new Set([...keepOnlineAlertServers, ...notifyAlertServers])].sort();
    const signature = JSON.stringify([servers.map(e => [e.id, e.name, e.state, e.active, e.icon ?? null]), blocked, runningServer, inWorkspace, alertKey]);
    if (signature === railSignature) return; railSignature = signature;
    $('rail-empty').hidden = servers.length > 0;
    // Keyed in-place updates: changing one world's state never recreates sibling rail items, icons or focus.
    const existing = new Map();
    for (const li of railList.children) if (li.dataset.railId) existing.set(li.dataset.railId, li);
    const keep = new Set();
    const items = servers.map(entry => {
      let item = existing.get(entry.id);
      let open, led, iconSlot, nameEl, stateEl;
      if (!item) {
        item = el('li'); item.dataset.railId = entry.id;
        open = button('', 'rail-server'); open.dataset.serverId = entry.id;
        led = el('span', 'led'); led.setAttribute('aria-hidden', 'true');
        iconSlot = el('span', 'rail-server-icon'); iconSlot.setAttribute('aria-hidden', 'true'); iconSlot.hidden = true;
        nameEl = el('span', 'rail-server-name');
        stateEl = el('span', 'rail-server-state'); stateEl.hidden = true;
        open.append(led, iconSlot, nameEl, stateEl);
        open.addEventListener('click', async () => {
          if (open.disabled || !hooks) return;
          if (!state.servers.some(s => s.id === entry.id && s.active)) { if (!await hooks.runAction('selectServer', { id: entry.id })) return; }
          selectPage('operate');
        });
        item.append(open);
      } else {
        open = item.querySelector('.rail-server');
        led = open.querySelector('.led');
        iconSlot = open.querySelector('.rail-server-icon');
        nameEl = open.querySelector('.rail-server-name');
        stateEl = open.querySelector('.rail-server-state');
      }
      const displayName = entry.name || 'Untitled server';
      const initial = Array.from(displayName.trim())[0]?.toUpperCase() || '?';
      if (open.dataset.initial !== initial) open.dataset.initial = initial;
      const ledClass = 'led' + (entry.state === 'running' ? ' is-on' : ['starting', 'stopping'].includes(entry.state) ? ' is-busy' : entry.state === 'failed' ? ' is-failed' : '');
      if (led.className !== ledClass) led.className = ledClass;
      if (entry.icon && typeof window.seedServerHeader?.paintIcon === 'function') {
        window.seedServerHeader.paintIcon(iconSlot, entry.icon, '');
        iconSlot.hidden = !Boolean(iconSlot.classList?.contains?.('has-photo'));
      } else {
        if (iconSlot.classList?.contains?.('has-photo')) { iconSlot.classList.remove('has-photo'); iconSlot.replaceChildren(); }
        iconSlot.hidden = true;
      }
      setText(nameEl, displayName);
      const stateText = entry.state && entry.state !== 'offline' ? (processLabels[entry.state] || '') : '';
      setText(stateEl, stateText);
      stateEl.hidden = !stateText;
      const hasAlert = keepOnlineAlertServers.has(entry.id) || notifyAlertServers.has(entry.id);
      let alertEl = open.querySelector('.rail-alert');
      if (hasAlert && !alertEl) {
        alertEl = el('span', 'rail-alert'); alertEl.setAttribute('aria-hidden', 'true');
        open.append(alertEl);
      } else if (!hasAlert && alertEl) {
        alertEl.remove();
      }
      const locked = blocked || (runningServer && !entry.active);
      open.disabled = locked;
      open.title = runningServer && !entry.active ? `Stop ${state.server.name} before switching` : `Open ${entry.name || 'server'}`;
      if (entry.active && inWorkspace) open.setAttribute('aria-current', 'page');
      else open.removeAttribute('aria-current');
      keep.add(item);
      return item;
    });
    for (const node of [...railList.children]) if (!keep.has(node)) node.remove();
    items.forEach((node, index) => { if (railList.children[index] !== node) railList.insertBefore(node, railList.children[index] ?? null); });
  }
  $('rail-add-server')?.addEventListener('click', () => { if (!$('add-server').disabled) $('add-server').click(); else selectPage('home'); });
  function syncRoute() {
    const serverPage = !['home', 'friends', 'settings'].includes(currentPage);
    // Remembered backend selection is not an opened workspace. Home stays a library;
    // its stop-first control remains available if a server is running.
    const workspaceOpen = serverPage && Boolean(state?.server);
    for (const name of ['operate', 'console', 'players', 'backups', 'scheduler', 'peers', 'mods', 'tunnels', 'server-settings', 'server-files']) $(name + '-tab').hidden = !workspaceOpen;
    for (const group of Object.keys(TAB_GROUPS)) { $(group + '-tab').hidden = !workspaceOpen; $(group + '-subtabs').hidden = !workspaceOpen || !TAB_GROUPS[group].includes(currentPage); }
    serverHeader.hidden = !workspaceOpen;
    document.body?.classList.toggle('in-workspace', workspaceOpen);
    renderRail();
    dashboardRefresh.disabled = blocked || !selectedId();
    renderPlayers(); renderSchedules(); renderProperties(); renderBedrock(); renderMemoryCard(); renderFiles(); renderResetWorld(); renderLifecycleStepper();

    if (dashboardPages.has(currentPage) && !dashboard && !dashboardInFlight) void refreshDashboard();
    syncRemoteConsole(currentPage === 'console');
  }

  function selectPage(name, focus = false) {
    if (TAB_GROUPS[name]) { const group = name; name = groupMemory[group] || TAB_GROUPS[group][0]; if (focus) { selectPage(name); $(group + '-tab').focus(); return; } }
    if (!pages.includes(name)) return;
    if (!['home', 'friends', 'settings'].includes(name) && !state?.server) return;
    const pageChanged = currentPage !== name;
    currentPage = name;
    for (const p of pages) {
      $(p + '-panel').hidden = p !== name;
      const tab = $(p + '-tab'); tab.setAttribute('aria-selected', String(p === name)); tab.tabIndex = p === name ? 0 : -1; tab.classList.toggle('is-active', p === name);
    }
    // Roving focus: inside a world no app place is selected, so Home stays the Tab stop for the sidebar row.
    if (!GLOBAL_PAGES.includes(name)) $('home-tab').tabIndex = 0;
    const activeGroup = groupOf(name); if (activeGroup) groupMemory[activeGroup] = name;
    for (const group of Object.keys(TAB_GROUPS)) {
      const tab = $(group + '-tab'), on = group === activeGroup;
      tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; tab.classList.toggle('is-active', on);
      if (on) tab.setAttribute('aria-controls', name + '-panel');
    }
    if (name === 'console' && $('follow-logs').checked) $('console-output').scrollTop = $('console-output').scrollHeight;
    syncRoute();
    if (focus) $(name + '-tab').focus();
    // Seeing the place a notification is about clears its badge.
    window.seedNotifications?.seen?.(['home', 'friends', 'settings'].includes(name) ? { page: name } : { serverId: state?.server?.id });
    // Ordinary page changes are observable so the guide closes instead of floating over another workspace.
    if (pageChanged) window.dispatchEvent(new Event('seedhost-page-changed'));
  }
  const groupOf = name => Object.keys(TAB_GROUPS).find(group => TAB_GROUPS[group].includes(name)) || null;
  // One fixed information architecture (redesign 2/7): app places in the sidebar (Home, Friends, App settings in the
  // footer), then the open world's seven tabs. Sharing and Settings group the tools that used to be separate tabs;
  // those keep their old tab ids as sub-tabs, so every existing click target and panel id is unchanged.
  const TAB_ORDER = ['home', 'friends', 'settings', 'operate', 'console', 'players', 'mods', 'backups', 'peers', 'tunnels', 'scheduler', 'server-settings', 'server-files'];
  const GLOBAL_PAGES = ['home', 'friends', 'settings'];
  const TAB_GROUPS = { sharing: ['peers', 'tunnels'], 'world-settings': ['server-settings', 'scheduler', 'server-files'] };
  const WORLD_TABS = ['operate', 'console', 'players', 'mods', 'backups', 'sharing', 'world-settings'];
  const groupMemory = {}, groupTabs = {};
  // Two navigation levels: where you are in the app (sidebar) and which part of THIS world (header tabs).
  const serverTabs = el('div', 'server-tabs'); serverTabs.id = 'server-tabs'; serverTabs.setAttribute('role', 'tablist'); serverTabs.setAttribute('aria-label', 'World sections');
  const tabsRow = el('div', 'server-tabs-row'); tabsRow.append(serverTabs, dashboardBar); serverHeader.append(tabsRow);
  document.querySelector('.nav-tabs').append(...GLOBAL_PAGES.filter(name => name !== 'settings').map(name => $(name + '-tab')));
  for (const [group, title, subtitle, icon] of [['sharing', 'Sharing', 'Group & how friends join', 'i-share'], ['world-settings', 'Settings', 'Server, automation & storage', 'i-sliders']]) {
    const tab = button('', 'nav-tab'); tab.id = group + '-tab'; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', 'false'); tab.tabIndex = -1; tab.title = subtitle;
    const art = el('span', 'nav-icon'); art.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#${icon}"/></svg>`;
    const copy = el('span', 'nav-copy'); copy.append(el('span', 'nav-text', title), el('span', 'nav-sub', subtitle)); tab.append(art, copy);
    const row = el('div', 'subtabs'); row.id = group + '-subtabs'; row.setAttribute('role', 'tablist'); row.setAttribute('aria-label', title + ' sections'); row.hidden = true;
    tabsRow.after(row); tab.setAttribute('aria-controls', TAB_GROUPS[group][0] + '-panel'); groupTabs[group] = tab;
    for (const [name, label] of { sharing: [['peers', 'Group'], ['tunnels', 'Addresses']], 'world-settings': [['server-settings', 'Server'], ['scheduler', 'Automation'], ['server-files', 'Storage']] }[group]) {
      const sub = $(name + '-tab'); const description = sub.querySelector('.nav-sub')?.textContent || sub.title;
      const counts = [...sub.querySelectorAll('.nav-count')];
      sub.className = 'subtab'; sub.replaceChildren(el('span', 'nav-text', label), ...counts); sub.title = description; row.append(sub);
    }
  }
  // Sub-pages say where you are: "Group", "Addresses", "Server settings"… (the world name is in the header).
  for (const [name, heading] of [['peers', 'Group'], ['tunnels', 'Addresses'], ['server-settings', 'Server settings'], ['scheduler', 'Automation'], ['server-files', 'Storage']]) { const h1 = $(name + '-panel').querySelector('.page-header h1'); if (h1) h1.textContent = heading; }
  serverTabs.append(...WORLD_TABS.map(name => groupTabs[name] || $(name + '-tab')));
  for (const name of TAB_ORDER) { const tab = $(name + '-tab'); const sub = tab.querySelector('.nav-sub'); if (sub && !tab.title) tab.title = sub.textContent; }
  document.querySelector('main').append(...TAB_ORDER.map(name => $(name + '-panel')));
  // Keyboard: arrows move within ONE row (app places, world tabs, or one group's sub-tabs).
  function tabRow(name) {
    if (GLOBAL_PAGES.includes(name)) return GLOBAL_PAGES;
    if (WORLD_TABS.includes(name)) return WORLD_TABS;
    return TAB_GROUPS[groupOf(name)] || [name];
  }
  function tabKeydown(name, event) {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step && !['Home', 'End'].includes(event.key)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault(); const names = tabRow(name).filter(n => !$(n + '-tab').hidden && !$(n + '-tab').disabled);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? names.length - 1 : (names.indexOf(name) + step + names.length) % names.length;
    selectPage(names[index], true);
  }
  window.seedNav = Object.freeze({
    select: name => selectPage(name),
    current: () => currentPage,
    group: name => groupOf(name),
    worldOpen: () => !GLOBAL_PAGES.includes(currentPage) && Boolean(state?.server),
    worldTabs: () => WORLD_TABS.slice(),
    groups: () => JSON.parse(JSON.stringify(TAB_GROUPS)),
  });

  function bind(callbacks) {
    hooks = callbacks;
    for (const p of pages) {
      $(p + '-tab').addEventListener('click', () => selectPage(p));
      $(p + '-tab').addEventListener('keydown', event => tabKeydown(p, event));
    }
    for (const group of Object.keys(TAB_GROUPS)) {
      $(group + '-tab').addEventListener('click', () => selectPage(group));
      $(group + '-tab').addEventListener('keydown', event => tabKeydown(group, event));
    }
    $('server-list').addEventListener('click', async event => {
      if (!(event.target instanceof Element) || event.target.closest('button:not(.server-row-name),a,input,select,textarea,.delete-confirm')) return;
      const b = event.target.closest('.server-row'); if (!b || b.getAttribute('aria-disabled') === 'true' || !hooks) return;
      if (!state.servers.some(s => s.id === b.dataset.serverId && s.active)) {
        if (!await hooks.runAction('selectServer', { id: b.dataset.serverId })) return;
      }
      selectPage('operate');
    });
    $('server-list').addEventListener('keydown', event => {
      if (event.target.matches('.server-row') && ['Enter', ' '].includes(event.key)) { event.preventDefault(); event.target.click(); }
    });
    // Copying an address is its own action: it must never select a server or disturb the current selection.
    $('server-list').addEventListener('click', event => {
      const copy = event.target instanceof Element ? event.target.closest('button[data-copy-address]') : null;
      if (!copy || copy.disabled) return;
      event.stopPropagation();
      void copyJoinAddress(copy);
    });
    selectPage('home'); return selectPage;
  }
  // A card only offers a public playit address that the core explicitly attributed to that exact server.
  // No localhost/LAN/global address is ever fabricated here; a missing or mismatched record stays "not set".
  const validJoinAddress = value => typeof value === 'string' && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(value);
  function joinAddressRecord(entry) {
    const record = entry?.publicJoinAddress;
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    if (record.source !== 'playit' || record.targetServerId !== entry.id) return null;
    if (!validJoinAddress(record.address)) return null;
    return { address: record.address.trim(), reachability: record.reachability === 'verified' ? 'verified' : 'unverified',
      numericAddress: validJoinAddress(record.numericAddress) ? record.numericAddress.trim() : null,
      nameReady: typeof record.nameReady === 'boolean' ? record.nameReady : null,
      // The hosting group's one address: the same on every member's PC, whichever PC hosts.
      shared: record.shared === true, hosting: record.hosting === true };
  }
  // Copying re-reads live state: the core must still attribute this exact address to this exact server. The
  // address is the server's own playit name, shown with an honest status whether or not it was verified yet.
  function joinAddressFor(entry) {
    return joinAddressRecord(entry);
  }
  function joinAddressRow(entry, hosting = null) {
    const row = el('div', 'server-card-address'); row.dataset.addressFor = entry.id;
    const remote = entry?.group && entry?.ownership && entry.ownership.owner && entry.ownership.owner !== state?.deviceId;
    // A group's shared address is the same on every PC, so a member sees it too; this PC's own address never is.
    const candidate = joinAddressRecord(entry);
    const record = remote && !candidate?.shared ? null : candidate;
    if (!record) {
      // The current host's endpoint is not available to this PC yet. Never relabel this PC's old reserved
      // address as a join address: local reserved data stays secondary and is never copyable here.
      if (hosting?.kind === 'elsewhere') {
        // The world page asks the host's PC for the address it is using right now (Overview shows it).
        row.append(el('span', 'field-help server-address-missing', `No public address yet on this PC — ${hosting.holderName || 'another member'} is hosting; open the world to see the address they’re using.`));
        return row;
      }
      if (remote) {
        row.append(el('span', 'field-help server-address-missing', 'No public address yet — this world is hosted on another PC, and its current address hasn’t reached this PC yet.'));
        if (validJoinAddress(entry.publicReservedAddress)) row.append(el('span', 'field-help', `Reserved local address (secondary, may not be current): ${entry.publicReservedAddress.trim()}`));
        return row;
      }
      row.append(el('span', 'field-help server-address-missing', 'No public address yet')); return row;
    }
    row.append(el('span', 'server-address-label', 'Join address'), el('code', 'mono server-address-value', record.address));
    // While a group member hosts, the shared address is theirs to run: never ask this PC to start the world.
    const host = hosting?.kind === 'elsewhere' ? hosting.holderName || 'Another member' : null;
    row.append(el('span', 'field-help server-address-readiness', host ? `${host} is hosting right now${record.reachability === 'verified' ? ' · friends can join now.' : '.'}`
      : record.reachability === 'verified' ? 'Friends can join now.'
      : entry.state === 'running' || record.shared && record.hosting ? 'Checking that friends can reach it…'
      : record.shared ? 'The group’s address: it works whenever someone in the group hosts.' : 'Start the server so friends can join.'));
    if (record.nameReady === false && record.numericAddress) row.append(el('span', 'field-help', `Brand-new address: if the name doesn’t connect yet, use ${record.numericAddress}`));
    const copy = button('Copy', 'text-button server-address-copy'); copy.dataset.copyAddress = entry.id;
    copy.setAttribute('aria-label', `Copy the join address for ${entry.name || 'this server'}`);
    const status = el('span', 'field-help server-address-status'); status.setAttribute('role', 'status');
    row.append(copy, status); return row;
  }
  let addressCopyToken = 0;
  async function copyJoinAddress(copy) {
    const id = copy.dataset.copyAddress;
    const status = copy.closest('.server-card-address')?.querySelector('.server-address-status') ?? null;
    const label = text => { if (status) status.textContent = text; };
    const token = ++addressCopyToken;
    copy.disabled = true;
    try {
      // Re-read live state: the polled card may be stale, and a copy is only allowed while the core still
      // reports this exact address as the verified join address of this exact server.
      const record = joinAddressFor((await window.seedhost.call('getState').catch(() => null))?.servers?.find(s => s.id === id));
      if (token !== addressCopyToken) return;
      if (!record) { label('This address is no longer available. Refresh data.'); return; }
      await navigator.clipboard.writeText(record.address);
      // The completion claim is based on this live verdict again: a reading that changed during the write never claims success.
      const current = joinAddressFor((await window.seedhost.call('getState').catch(() => null))?.servers?.find(s => s.id === id));
      if (token !== addressCopyToken || !current || current.address !== record.address) return;
      let verified = null;
      try { verified = (await navigator.clipboard.readText()) === record.address; } catch { verified = null; }
      if (token !== addressCopyToken) return;
      label(verified === true ? 'Copied and verified against the clipboard.' : verified === false ? 'Copied, but the clipboard could not be verified. Copy again.' : 'Copied to the clipboard.');
      if (verified !== false) window.seedToast?.('Join address copied', 'success');
    } catch {
      if (token === addressCopyToken) label('Copy failed. Select the address and copy it manually.');
    } finally {
      if (token === addressCopyToken) copy.disabled = false;
    }
  }
  // Who is hosting each card right now (this PC, a group member elsewhere, or nobody), from hosting.js.
  function hostingFor(entry) {
    const fallback = { kind: entry.active && ['running', 'starting', 'stopping'].includes(entry.state) ? 'here' : entry.state === 'failed' ? 'failed' : 'stopped', label: processLabels[entry.state] || 'Unknown', live: entry.state === 'running' };
    try { return window.seedHosting?.homeState(entry, window.seedHosting.remoteFor(entry.id), state?.deviceId) ?? fallback; } catch { return fallback; }
  }
  function hostingIndicator(hosting) {
    const node = el('span', 'hosting-indicator is-' + hosting.kind + (hosting.live ? ' is-live' : '')); node.dataset.hostingState = hosting.kind;
    // One status model everywhere: seed (stopped), sprout (starting/stopping), leaf (live here), info (a friend hosts), failed.
    const dotState = hosting.kind === 'elsewhere' ? 'info' : hosting.kind === 'failed' ? 'failed' : hosting.kind === 'here' ? (hosting.live ? 'leaf' : 'sprout') : 'seed';
    const dot = el('span', 'hosting-dot'); dot.setAttribute('aria-hidden', 'true'); dot.dataset.state = dotState;
    const label = el('span', 'hosting-label', hosting.label); label.title = hosting.label;
    node.append(dot);
    // Another member hosting: their photo or colour next to their name (CSS-drawn, so the label text is unchanged).
    if (hosting.kind === 'elsewhere' && hosting.holderName && typeof window.seedProfiles?.paint === 'function') {
      const face = el('span', 'profile-avatar profile-avatar-small'); face.setAttribute('aria-hidden', 'true');
      node.append(window.seedProfiles.paint(face, hosting.holderName));
    }
    node.append(label); return node;
  }
  const worldScenes = ['alpine', 'mesa', 'grove', 'lagoon', 'birch', 'canyon', 'coast', 'orchard', 'fjord', 'marsh', 'highlands', 'sunset'];
  let lastServersArgs = null;
  /** hosting.js calls this when the hosting overview changes, so cards update without waiting for the next state read. */
  function refreshServers() { if (lastServersArgs) renderServers(...lastServersArgs); }
  function renderServers(next, busy) {
    lastServersArgs = [next, busy];
    state = next; blocked = busy;
    // Prefer the authoritative library; fall back to describing the single selected server so older state shapes still render cards.
    const servers = Array.isArray(state?.servers) ? state.servers : state?.server ? [{ id: 'current', name: state.server.name, active: true, state: state.server.state, ownerName: state.server.ownerName ?? null, configured: Boolean(state.server.profile?.executable && state.server.profile?.args?.length) }] : [];
    const active = Boolean(state?.server && (!['offline', 'failed'].includes(state.server.state) || state.server.ownership?.state === 'hosting'));
    library.hidden = false; $('add-server').disabled = busy || active;
    // The list heading and the one-at-a-time rule only mean something once there are worlds (two, for the rule).
    if ($('server-library-title')) $('server-library-title').hidden = servers.length === 0;
    limit.hidden = servers.length < 2;
    if (pendingDelete && !servers.some(s => s.id === pendingDelete)) pendingDelete = null;
    selectionHint.textContent = active ? `Stop ${state.server.name} before switching to another server. Home stays available while it runs.` : '';
    stopFirst.hidden = !active; stopFirst.disabled = busy || !['running', 'starting'].includes(state?.server?.state);
    running.hidden = !active; openRunning.disabled = busy;
    runningTitle.textContent = active ? `${state.server.name} is ${(processLabels[state.server.state] || 'active').toLowerCase()}` : '';
    if ($('rail-add-server')) $('rail-add-server').disabled = busy || active;
    renderRail();
    // Sections that render one selected server are disabled until this PC actually has one.
    for (const name of ['operate', 'console', 'players', 'backups', 'scheduler', 'mods', 'tunnels', 'server-settings', 'server-files']) { const tab = $(name + '-tab'); if (tab) tab.disabled = !state?.server; }
    // The signature follows the display record: every visible address/reachability change must redraw the row.
    const listEl = $('server-list');
    const cardSigs = servers.map(entry => JSON.stringify([entry.id, entry.name, entry.active, entry.state, entry.ownerName, entry.playerPort ?? null, entry.configured, Boolean(entry.group), entry.group?.fingerprint ?? null, Boolean(entry.autoStart), entry.icon ?? null, entry.ownership?.state ?? null, entry.ownership?.owner ?? null, entry.publicReservedAddress ?? null, deletePlayitLine(entry), joinAddressRecord(entry), hostingFor(entry), entry.active ? state?.server?.bedrock?.public ?? null : null]));
    const signature = JSON.stringify(cardSigs);
    const syncRowInteractive = (row, entry) => {
      const disabled = String(busy || (active && !entry?.active));
      row.setAttribute('aria-disabled', disabled);
      row.querySelector('.server-row-name').setAttribute('aria-disabled', disabled);
      row.title = active && !entry?.active ? `Stop ${state.server.name} before switching` : `Open ${entry?.name}`;
      const remove = row.querySelector('button[data-action="delete"]'); if (remove) remove.disabled = busy || active;
      const go = row.querySelector('.delete-confirm-go'); if (go) go.disabled = busy || active;
    };
    if (listEl.dataset.signature === signature) {
      for (const row of listEl.querySelectorAll('.server-row')) syncRowInteractive(row, servers.find(s => s.id === row.dataset.serverId));
      return;
    }
    listEl.dataset.signature = signature;
    // Keyed per-card reconciliation: updating one world never replaces sibling cards, reloads their icons or drops focus.
    const existing = new Map();
    for (const node of listEl.children) if (node.dataset.serverId) existing.set(node.dataset.serverId, node);
    const keep = new Set();
    const rows = servers.map((entry, idx) => {
      const cardSig = cardSigs[idx];
      const prev = existing.get(entry.id);
      if (prev && prev.dataset.cardSignature === cardSig) {
        syncRowInteractive(prev, entry);
        keep.add(prev);
        return prev;
      }
      const hadFocus = prev && (document.activeElement === prev || document.activeElement === prev.querySelector('.server-row-name'));
      const hadDeleteFocus = prev && pendingDelete === entry.id && Boolean(document.activeElement && prev.contains(document.activeElement));
      const prevImg = prev?.querySelector('img.server-photo-img');
      const row = el('li', entry.active ? 'server-row is-current' : 'server-row'); row.dataset.serverId = entry.id; row.dataset.action = 'open'; row.dataset.id = entry.id; row.dataset.cardSignature = cardSig;
      // The same landscape follows a world through renames, reordering and live updates.
      const scene = Array.from(entry.id).reduce((sum, ch, i) => sum + (i + 1) * ch.charCodeAt(0), 0);
      row.dataset.scene = worldScenes[scene % worldScenes.length];
      const top = el('div', 'server-card-top');
      const art = el('span', 'server-card-art'); art.setAttribute('aria-hidden', 'true');
      if (entry.icon && prevImg && prevImg.getAttribute('src') === entry.icon) { art.classList.add('has-photo'); art.append(prevImg); }
      else if (typeof window.seedServerHeader?.paintIcon === 'function') window.seedServerHeader.paintIcon(art, entry.icon ?? null, '<svg class="icon"><use href="#i-cube"/></svg>');
      else art.innerHTML = '<svg class="icon"><use href="#i-cube"/></svg>';
      const hosting = hostingFor(entry);
      top.append(art, hostingIndicator(hosting));
      if (hosting.kind === 'elsewhere') row.classList.add('is-hosted-elsewhere');
      const copy = el('div', 'server-card-copy');
      const open = button(entry.name || 'Untitled server', 'server-row-name');
      open.setAttribute('aria-label', `Open ${open.textContent}`);
      copy.append(open);
      // While a friend hosts a group world the indicator already names them; the local ledger's owner (often the
      // always-on PC) is not who is hosting, so the meta line leaves it out instead of contradicting the indicator.
      const meta = [hosting.kind === 'elsewhere' ? null : whereStored(entry.ownerName), Number.isInteger(entry.playerPort) ? `Port ${entry.playerPort}` : null,
        entry.group ? 'Shared group' : null, entry.autoStart ? 'Auto-start' : null].filter(Boolean);
      copy.append(el('span', 'server-card-meta', meta.join(' · ')));
      if (entry.configured !== true) copy.append(el('span', 'field-help server-card-warning', entry.configured === false ? 'Launch settings need setup' : 'Launch configuration unknown'));
      copy.append(joinAddressRow(entry, hosting));
      // Bedrock needs the address and the port: shown separately, for the selected world that has them.
      const bedrockRow = entry.active && state?.server?.id === entry.id ? seedBedrock?.addressRow(state.server) ?? null : null;
      if (bedrockRow) copy.append(bedrockRow);
      const a = el('div', 'server-row-actions');
      // The list item remains a pointer target, but Open, Copy and Delete are sibling actions.
      row.tabIndex = -1;
      const remove = button('Delete…', 'button button-small button-danger'); remove.dataset.action = 'delete'; remove.dataset.id = entry.id; remove.disabled = busy || active;
      remove.setAttribute('aria-expanded', String(pendingDelete === entry.id)); remove.setAttribute('aria-controls', 'delete-confirm-' + entry.id);
      a.append(remove); row.append(top, copy, a, deleteConfirm(entry, busy || active));
      syncRowInteractive(row, entry);
      if (hadFocus) row.__restoreFocus = true;
      else if (hadDeleteFocus) row.__restoreDeleteFocus = true;
      keep.add(row);
      return row;
    });
    for (const node of [...listEl.children]) if (!keep.has(node)) node.remove();
    rows.forEach((node, index) => {
      if (listEl.children[index] !== node) listEl.insertBefore(node, listEl.children[index] ?? null);
      if (node.__restoreFocus) { delete node.__restoreFocus; node.querySelector('.server-row-name').focus({ preventScroll: true }); }
      else if (node.__restoreDeleteFocus) { delete node.__restoreDeleteFocus; node.querySelector('.delete-confirm-cancel')?.focus({ preventScroll: true }); }
    });
  }
  // Delete is confirmed in the card itself: what goes, what stays, Cancel first. The main process still asks the
  // operating system for the final consent, so a compromised page can never delete a world on its own.
  let pendingDelete = null;
  const handedBack = entry => Boolean(entry.group) && entry.ownership?.state === 'transferred' && entry.ownership?.owner && entry.ownership.owner !== state?.deviceId;
  function deleteConfirm(entry, disabled) {
    const box = el('div', 'delete-confirm'); box.id = 'delete-confirm-' + entry.id; box.hidden = pendingDelete !== entry.id;
    box.setAttribute('role', 'group'); box.setAttribute('aria-labelledby', 'delete-confirm-title-' + entry.id);
    const name = entry.name || 'this world';
    const title = el('strong', 'delete-confirm-title', `Delete ${name} from this PC?`); title.id = 'delete-confirm-title-' + entry.id;
    const detail = el('p', 'delete-confirm-detail', handedBack(entry)
      ? 'This PC leaves the hosting group and deletes its copy of the world and its backups. The group keeps the world. Other worlds are not touched. This cannot be undone.'
      : 'This deletes the world and its backups from this PC. Other worlds and the folder you imported from are not touched. This cannot be undone.');
    const playit = el('p', 'delete-confirm-playit', deletePlayitLine(entry));
    const cancel = button('Cancel', 'button button-small delete-confirm-cancel'); cancel.dataset.deleteCancel = entry.id;
    const go = button('Delete world', 'button button-small button-danger-solid delete-confirm-go'); go.dataset.action = 'delete-confirmed'; go.dataset.id = entry.id; go.disabled = disabled;
    const actions = el('div', 'delete-confirm-actions'); actions.append(cancel, go);
    box.append(title, detail, playit, actions); return box;
  }
  // What also goes from playit.gg: the world's address; this PC's playit agent when no other world here uses it; the
  // group's address when the user owns the group (a member's copy never touches it).
  function deletePlayitLine(entry) {
    if (handedBack(entry)) return 'Also removed from playit.gg: its address on this PC. The group keeps its own address.';
    const lastWorld = !(state?.servers ?? []).some(other => other.id !== entry.id);
    const agent = lastWorld ? ' This PC’s playit agent stops too (no other world uses it).' : '';
    if (!entry.group) return 'Also removed from playit.gg: its address.' + agent;
    const owner = entry.active && $('group-address')?.dataset?.groupOwner === 'true';
    return (owner ? 'Also removed from playit.gg: its address and the group’s address.' : 'Also removed from playit.gg: its address, and the group’s address if you own the group.') + agent;
  }
  function openDeleteConfirm(id) {
    if (pendingDelete && pendingDelete !== id) closeDeleteConfirm(false);
    pendingDelete = id;
    const row = [...$('server-list').querySelectorAll('.server-row')].find(r => r.dataset.serverId === id); if (!row) return;
    row.querySelector('.delete-confirm').hidden = false; row.classList.add('is-confirming');
    row.querySelector('button[data-action="delete"]')?.setAttribute('aria-expanded', 'true');
    row.querySelector('.delete-confirm-cancel')?.focus();
  }
  function closeDeleteConfirm(focus = true) {
    const id = pendingDelete; pendingDelete = null; if (!id) return;
    const row = [...$('server-list').querySelectorAll('.server-row')].find(r => r.dataset.serverId === id); if (!row) return;
    row.querySelector('.delete-confirm').hidden = true; row.classList.remove('is-confirming');
    const remove = row.querySelector('button[data-action="delete"]'); remove?.setAttribute('aria-expanded', 'false');
    if (focus) remove?.focus();
  }
  $('server-list').addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null; if (!target) return;
    const remove = target.closest('button[data-action="delete"]');
    if (remove && !remove.disabled) { if (pendingDelete === remove.dataset.id) closeDeleteConfirm(); else openDeleteConfirm(remove.dataset.id); return; }
    if (target.closest('.delete-confirm-cancel')) { closeDeleteConfirm(); return; }
    // renderer.js runs the delete for this button; the card closes its question either way.
    if (target.closest('.delete-confirm-go') && !target.closest('.delete-confirm-go').disabled) closeDeleteConfirm(false);
  });
  $('server-list').addEventListener('keydown', event => { if (event.key === 'Escape' && pendingDelete) { event.preventDefault(); event.stopPropagation(); closeDeleteConfirm(); } });
  /** The card meta says where the latest copy of the world is kept, in plain words (never "unknown" or "the relay"). */
  function whereStored(ownerName) {
    const name = typeof ownerName === 'string' ? ownerName.trim() : '';
    if (!name) return null;
    if (/^this pc$/i.test(name)) return 'Stored on this PC';
    if (/^the relay$/i.test(name)) return 'Resting with the group';
    return `Latest copy on ${name}’s PC`;
  }
  function notifyCrash(serverId, diagnosis) {
    if (!serverId || !diagnosis) return;
    liveCrashOverride = { serverId, crash: { ...diagnosis, at: Date.now() } };
    dismissedCrashAt = null;
    if (selectedId() === serverId) {
      renderCrashCard();
      if ($('crash-reports-details')?.open) void loadCrashReports();
    }
  }
  // A world that reaches "running" after it was seen starting (Start returned early, or a scheduled/auto start) gets
  // its result toast here; one simply found running (app opened on it) does not. While an action is in flight,
  // renderer.js runAction reports its own result, so this stays quiet to avoid a second toast.
  let lastLifecycle = null;
  function announceTransition(next, busy) {
    const server = next?.server; const now = server ? { id: server.id, state: server.state, name: server.name } : null;
    const prev = lastLifecycle; lastLifecycle = now;
    if (!prev || !now || prev.id !== now.id || prev.state === now.state || busy || next?.busy) return;
    const name = now.name || 'The server';
    if (now.state === 'running' && prev.state === 'starting') window.seedToast?.(`${name} is running`, 'success');
    else if (now.state === 'offline' && prev.state === 'stopping') window.seedToast?.(`${name} stopped`, 'success');
  }
  function update(next, busy) {
    announceTransition(next, busy);
    state = next; blocked = busy;
    if (selectedId() !== dashboardId) {
      selectionGeneration++;
      memoryDirty = false; renderedConsoleKey = null; renderedLines = []; resetRemoteConsole();
      dismissedCrashAt = null; liveCrashOverride = null;
      dashboardRequest++; dashboardInFlight = false; dashboard = null; dashboardId = selectedId(); requestedAt = 0; resetPropertiesAutosave(); resetFiles(); resetSchedule(); resetUpgrade(); resetCrashReports(); clearOperatorConfirm(); clearPlayerConfirm(); clearLeaveConfirm(); clearDisbandConfirm(); $('operator-feedback').textContent = ''; $('schedule-feedback').textContent = ''; $('player-feedback').textContent = ''; $('disband-feedback').textContent = ''; $('hosting-prefs-feedback').textContent = ''; if ($('reset-world-feedback')) $('reset-world-feedback').textContent = ''; renderDashboard();
    }
    syncRoute();
    renderFacts();
    renderCrashStart();
    renderGroupActions();
    if (dashboardPages.has(currentPage) && !blocked && !dashboardInFlight && Date.now() - requestedAt >= DASHBOARD_SAMPLE_INTERVAL) void refreshDashboard();
    syncRemoteConsole();
    renderConsole();
  }
  document.addEventListener?.('visibilitychange', () => syncRemoteConsole(document.visibilityState === 'visible'));
  window.addEventListener?.('seedhost-hosting-changed', () => syncRemoteConsole(true));
  window.seedDashboard = Object.freeze({ bind, update, renderServers, refreshServers, setKeepOnlineAlerts, setNotifyAlerts, selectPage, logsFor, remoteConsoleState, pollRemoteConsoleNow, updateGroupMembership, updateLivePlayers, renderConsole, appendLogLine, clearLogs, notifyCrash, memory });
})();
