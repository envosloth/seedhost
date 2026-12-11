/* "Someone else is hosting" on Home and on the server page, with the host PC's live stats.
 * Pure mapping (homeState, statsView) plus a small controller that polls only while the relevant page is on screen:
 * the Home overview while Home is open, the host stats while that server's page is open. No Node access. */
'use strict';
(() => {
  const POLL_MS = 5000;        // Home overview poll: about every five seconds while Home is viewed
  const STATS_POLL_MS = 1000;  // host stats poll: about once a second while this server's page is open
  const STALE_MS = 5000;       // readings older than 5 seconds are shown as stale
  const WAIT_MS = 12000;       // how long to wait for a host's first sample before calling it unavailable
  const clean = (value, max = 60) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const nameOf = value => clean(value) || 'another PC';
  const LOCAL = { running: 'Running on this PC', starting: 'Starting on this PC', stopping: 'Stopping on this PC' };

  /** Home card state: this PC first, then a live remote host of a group server, otherwise stopped. Unknown is never "hosted". */
  function homeState(entry, remote, deviceId) {
    if (entry && entry.active === true && LOCAL[entry.state]) return { kind: 'here', label: LOCAL[entry.state], live: entry.state === 'running' };
    if (entry && entry.group && remote && remote.hosting === true && remote.holderIsThisPc !== true && typeof remote.holder === 'string' && remote.holder !== deviceId) {
      const holderName = nameOf(remote.holderName);
      return { kind: 'elsewhere', label: 'Hosted by ' + holderName, holderName, live: true };
    }
    if (entry && entry.state === 'failed') return { kind: 'failed', label: 'Failed', live: false };
    return { kind: 'stopped', label: 'Stopped', live: false };
  }

  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const gb = mib => (mib / 1024).toFixed(1);
  function duration(seconds) {
    const s = Math.floor(seconds);
    if (s < 60) return s + ' s';
    const minutes = Math.floor(s / 60), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    if (days) return `${days} d ${hours % 24} h`;
    if (hours) return `${hours} h ${minutes % 60} min`;
    return minutes + ' min';
  }
  const ago = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? s + 's' : duration(s); };

  /** Banner view for one server page. `snapshot` = { reply, fetchedAt, error, firstAskedAt } on this PC's clock. */
  function statsView(snapshot, now) {
    const reply = snapshot && snapshot.reply;
    if (!reply) {
      return snapshot && snapshot.error ? { kind: 'unavailable', message: 'Live stats are unavailable right now: ' + clean(snapshot.error, 160) + ' Seed Hosting keeps trying while this page is open.', rows: [] }
        : { kind: 'waiting', message: 'Checking who is hosting…', rows: [] };
    }
    if (reply.hosting !== true || reply.holderIsThisPc === true) return { kind: 'not-hosting', rows: [] };
    const holderName = nameOf(reply.holderName);
    const base = { holderName, address: reply.endpoint && typeof reply.endpoint.address === 'string' ? clean(reply.endpoint.address, 120) || null : null,
      sinceAt: finite(reply.hostingForMs) ? snapshot.fetchedAt - reply.hostingForMs : null, hostingForMs: finite(reply.hostingForMs) ? reply.hostingForMs + (now - snapshot.fetchedAt) : null };
    const stats = reply.stats;
    if (!stats) {
      return now - snapshot.firstAskedAt > WAIT_MS
        ? { ...base, kind: 'unavailable', message: `${holderName}’s PC isn’t sharing live stats right now. It may be running an older Seed Hosting.`, rows: [] }
        : { ...base, kind: 'waiting', message: `Asking ${holderName}’s PC for live stats…`, rows: [] };
    }
    const age = (finite(reply.statsAgeMs) ? reply.statsAgeMs : 0) + Math.max(0, now - snapshot.fetchedAt);
    const stale = age > STALE_MS;
    const rows = [
      { id: 'cpu', label: 'CPU', value: finite(stats.cpuPercent) ? `${Math.round(stats.cpuPercent * 10) / 10}%` : 'Measuring…' },
      { id: 'ram', label: 'RAM', value: finite(stats.memoryUsedMiB) && finite(stats.memoryTotalMiB) && stats.memoryTotalMiB > 0 ? `${gb(stats.memoryUsedMiB)} / ${gb(stats.memoryTotalMiB)} GB` : 'Unavailable' },
      { id: 'server', label: 'Server memory', value: finite(stats.serverMemoryMiB) ? (stats.serverMemoryMiB < 1024 ? `${Math.round(stats.serverMemoryMiB)} MB` : `${gb(stats.serverMemoryMiB)} GB`) : 'Unavailable' },
      { id: 'players', label: 'Players online', value: finite(stats.playersOnline) ? (finite(stats.playersMax) ? `${stats.playersOnline} / ${stats.playersMax}` : String(stats.playersOnline)) : 'Unavailable' },
      { id: 'uptime', label: 'Uptime', value: finite(stats.uptimeSeconds) ? duration(stats.uptimeSeconds) : 'Unavailable' },
    ];
    return { ...base, kind: stale ? 'stale' : 'live', updated: stale ? `Last updated ${ago(age)} ago` : `Live · updated ${ago(age)} ago`, rows,
      message: stale ? `${holderName}’s PC hasn’t sent fresh numbers for a while; these may be out of date.` : '' };
  }

  /**
   * Record a stats reply. The wait before "isn't sharing live stats" starts again whenever a different PC hosts, or
   * the same host stops sending stats: a new host gets the same grace as the first one did when the page opened.
   */
  function noteStatsReply(snapshot, reply, now) {
    const holder = reply && reply.hosting === true ? String(reply.holder ?? '') : '';
    if (reply && reply.hosting === true && !reply.stats && (snapshot.waitHolder !== holder || snapshot.hadStats)) snapshot.firstAskedAt = now;
    snapshot.waitHolder = holder; snapshot.hadStats = Boolean(reply && reply.stats);
    snapshot.reply = reply; snapshot.fetchedAt = now; snapshot.error = null;
  }

  // ---------------------------------------------------------------- controller (browser only)
  let state = null, overview = new Map(), overviewTimer = null, overviewInFlight = false, overviewSignature = '';
  let statsFor = null, statsTimer = null, statsInFlight = false, snapshot = null, banner = null;
  const $ = id => document.getElementById(id);
  const visible = () => document.visibilityState !== 'hidden';
  const call = (method, payload) => typeof window.seedhost?.call === 'function' ? window.seedhost.call(method, payload) : Promise.reject(new Error('The desktop bridge is unavailable'));
  const reason = error => clean(error && error.message ? error.message : error, 160) || 'unknown error';
  const groupServers = () => (Array.isArray(state?.servers) ? state.servers : []).filter(entry => entry && entry.group);
  const homeOpen = () => Boolean($('home-panel')) && !$('home-panel').hidden && visible();
  const serverOpen = () => Boolean(document.body?.classList.contains('in-workspace')) && Boolean(state?.server?.group) && visible();

  function remoteFor(id) { return overview.get(id) ?? null; }
  function currentStats(id) { return typeof id === 'string' && id && statsFor === id && snapshot ? { ...snapshot } : null; }
  function notifyStats(id) {
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('seedhost-host-stats', { detail: { serverId: id, snapshot: snapshot && statsFor === id ? { ...snapshot } : null } }));
    }
  }
  /** The name of the other PC that is live-hosting this group server right now, or null. The server page's own stats
   * reply wins once it has one (it is fresher); until then Home's overview answers. Unknown is never "hosted". */
  function hostedElsewhere(id) {
    if (typeof id !== 'string' || !id) return null;
    if (statsFor === id && snapshot && snapshot.reply) {
      const reply = snapshot.reply;
      return reply.hosting === true && reply.holderIsThisPc !== true ? nameOf(reply.holderName) : null;
    }
    const remote = remoteFor(id);
    return remote && remote.hosting === true && remote.holderIsThisPc !== true && (typeof remote.holder !== 'string' || remote.holder !== state?.deviceId) ? nameOf(remote.holderName) : null;
  }
  // The server header (renderer.js) reads hostedElsewhere(); tell it when the answer for the open server changes.
  let announced = null;
  function announce() {
    const id = state?.server?.id ?? null, holder = id ? hostedElsewhere(id) : null, key = JSON.stringify([id, holder]);
    if (key === announced) return;
    const first = announced === null; announced = key;
    if (first && !holder) return;
    window.dispatchEvent(new CustomEvent('seedhost-hosting-changed', { detail: { serverId: id, holderName: holder } }));
  }

  async function fetchOverview() {
    overviewInFlight = true;
    try {
      const result = await call('groupHostingOverview');
      overview = new Map((Array.isArray(result) ? result : []).filter(entry => entry && typeof entry.serverId === 'string').map(entry => [entry.serverId, entry]));
    } catch { overview = new Map(); }
    finally {
      overviewInFlight = false;
      const signature = JSON.stringify([...overview.entries()].map(([id, e]) => [id, e.hosting, e.holder, e.holderName, e.holderIsThisPc]));
      if (signature !== overviewSignature) { overviewSignature = signature; window.seedDashboard?.refreshServers?.(); announce(); }
      overviewTimer = setTimeout(() => { overviewTimer = null; sync(); }, POLL_MS);
    }
  }

  async function fetchStats() {
    const id = statsFor; statsInFlight = true;
    try {
      const reply = await call('groupHostStats', { id });
      if (statsFor !== id) return;
      if (!reply || typeof reply !== 'object' || reply.serverId !== id) throw new Error('The reply belongs to a different server.');
      noteStatsReply(snapshot, reply, Date.now());
    } catch (error) { if (statsFor === id) snapshot.error = reason(error); }
    finally {
      statsInFlight = false;
      if (statsFor === id) { renderBanner(); announce(); notifyStats(id); statsTimer = setTimeout(() => { statsTimer = null; sync(); }, STATS_POLL_MS); }
    }
  }
  function stopStats() { const prev = statsFor; statsFor = null; snapshot = null; clearTimeout(statsTimer); statsTimer = null; if (prev) notifyStats(prev); }

  function sync() {
    if (homeOpen() && groupServers().length) { if (!overviewTimer && !overviewInFlight) void fetchOverview(); }
    else { clearTimeout(overviewTimer); overviewTimer = null; }
    if (serverOpen()) {
      const id = state.server.id;
      if (statsFor !== id) { stopStats(); statsFor = id; snapshot = { reply: null, fetchedAt: 0, error: null, firstAskedAt: Date.now(), waitHolder: null, hadStats: false }; }
      if (!statsTimer && !statsInFlight) void fetchStats();
    } else if (statsFor !== null) stopStats();
    renderBanner();
    announce();
  }

  function element(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function buildBanner() {
    const section = element('section', 'hosted-elsewhere'); section.id = 'hosted-elsewhere'; section.hidden = true;
    section.setAttribute('aria-labelledby', 'hosted-elsewhere-title');
    const head = element('div', 'hosted-elsewhere-head');
    const dot = element('span', 'hosting-dot'); dot.setAttribute('aria-hidden', 'true');
    const copy = element('div', 'hosted-elsewhere-copy');
    const title = element('strong', '', ''); title.id = 'hosted-elsewhere-title';
    const meta = element('p', 'hosted-elsewhere-meta');
    const since = element('span', '', ''); since.id = 'hosted-elsewhere-since';
    const addressLabel = element('span', 'subtle-label', 'Address');
    const address = element('code', 'mono', ''); address.id = 'hosted-elsewhere-address';
    meta.append(since, addressLabel, address); copy.append(title, meta);
    const updated = element('span', 'hosted-elsewhere-updated', ''); updated.id = 'hosted-elsewhere-updated'; updated.setAttribute('role', 'status');
    head.append(dot, copy, updated);
    const grid = element('dl', 'hosted-elsewhere-stats'); grid.id = 'hosted-elsewhere-stats'; grid.setAttribute('aria-label', 'Host PC live stats');
    for (const [id, label] of [['cpu', 'PC CPU'], ['ram', 'PC RAM'], ['server', 'Server memory'], ['players', 'Players online'], ['uptime', 'Uptime']]) {
      const cell = element('div', 'metric well'); const value = element('dd', '', '—'); value.id = 'hosted-elsewhere-' + id;
      cell.append(element('dt', '', label), value); grid.append(cell);
    }
    const message = element('p', 'field-help hosted-elsewhere-message', ''); message.id = 'hosted-elsewhere-message';
    section.append(head, grid, message);
    return section;
  }
  function sinceText(view, now) {
    const at = new Date(view.sinceAt);
    const clock = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return `Since ${clock} (${duration(Math.max(0, (view.hostingForMs ?? now - view.sinceAt) / 1000))})`;
  }
  const setText = (node, next) => { if (node && node.textContent !== next) node.textContent = next; };
  function renderBanner() {
    if (!banner) return;
    const now = Date.now();
    let view = statsFor && snapshot ? statsView(snapshot, now) : null;
    let holder = null;
    if (view && view.kind !== 'not-hosting' && view.holderName) holder = view.holderName;
    // Before the first stats reply, Home's overview already knows who hosts: show the banner straight away.
    else if (view && !snapshot.reply && hostedElsewhere(statsFor)) {
      holder = hostedElsewhere(statsFor);
      view = { ...view, address: null, sinceAt: null, hostingForMs: null, message: view.kind === 'waiting' ? `Asking ${holder}’s PC for live stats…` : view.message };
    }
    banner.hidden = !holder || !serverOpen();
    if (banner.hidden) return;
    if (banner.dataset.statsState !== view.kind) banner.dataset.statsState = view.kind;
    setText($('hosted-elsewhere-title'), `${holder} is hosting this server`);
    setText($('hosted-elsewhere-since'), view.sinceAt === null ? 'Hosting now' : sinceText(view, now));
    setText($('hosted-elsewhere-address'), view.address || 'Not published yet');
    const updatedText = view.updated || (view.kind === 'unavailable' ? 'Stats unavailable' : view.message || 'Connecting…');
    setText($('hosted-elsewhere-updated'), updatedText);
    const values = Object.fromEntries(view.rows.map(row => [row.id, row.value]));
    for (const id of ['cpu', 'ram', 'server', 'players', 'uptime']) setText($('hosted-elsewhere-' + id), values[id] ?? '—');
    // Keep the stats grid rendered with placeholder dashes while waiting so arriving values never jump the layout.
    $('hosted-elsewhere-stats').hidden = !view.rows.length && view.kind !== 'waiting';
    // Waiting status lives in the banner header so the transition from waiting -> live causes zero vertical shift.
    const showMessage = Boolean(view.message) && view.kind !== 'waiting';
    setText($('hosted-elsewhere-message'), showMessage ? view.message : '');
    $('hosted-elsewhere-message').hidden = !showMessage;
  }

  function start() {
    banner = buildBanner();
    const header = $('server-workspace-header');
    const identity = header?.querySelector('.server-identity');
    if (identity) identity.after(banner); else if (header) header.prepend(banner);
    window.addEventListener('seedhost-state-read', event => { state = event.detail; sync(); });
    window.addEventListener('seedhost-page-changed', sync);
    document.addEventListener('visibilitychange', sync);
  }

  window.seedHosting = Object.freeze({ homeState, statsView, noteStatsReply, remoteFor, hostedElsewhere, currentStats, POLL_MS, STATS_POLL_MS, STALE_MS });
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    // Deferred scripts run while readyState is 'interactive', before dashboard.js has built the server header.
    if (document.readyState === 'complete') start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
