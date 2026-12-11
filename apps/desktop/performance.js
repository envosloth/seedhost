/* Live Performance card (Overview): one honest view for a server running on this PC or on a group member's PC.
 * Pure mapping (view, History) plus a small controller that samples at ~1s while Overview is visible, stops when
 * hidden/minimised or on another tab, and keeps a rolling 3-minute chart history across re-renders and tab switches.
 * No Node access. */
'use strict';
(() => {
  const STALE_MS = 5000;
  const HISTORY_MS = 180000;
  const POLL_MS = 1000;
  const REMOTE_DEDUP_MS = 250;

  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const clean = (value, max = 60) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const hostPc = holderName => { const n = clean(holderName); return n ? `${n}\u2019s PC` : 'another PC'; };
  const fmtPercent = value => `${Number(value.toFixed(2))}%`;
  const fmtMemory = mib => mib >= 1024 ? `${Number((mib / 1024).toFixed(1))} GiB` : `${Number(mib.toFixed(2))} MiB`;
  function fmtPcMemory(usedMiB, totalMiB) {
    if (!finite(usedMiB) || !finite(totalMiB) || !(totalMiB > 0)) return null;
    return totalMiB >= 1024
      ? `${Number((usedMiB / 1024).toFixed(1))} / ${Number((totalMiB / 1024).toFixed(1))} GiB`
      : `${Math.round(usedMiB)} / ${Math.round(totalMiB)} MiB`;
  }
  function fmtUptime(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    const d = Math.floor(total / 86400), h = Math.floor((total % 86400) / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
  }
  const fmtAgo = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? `${s}s` : fmtUptime(s); };

  function tickView(stats) {
    const hasTps = finite(stats?.tps), hasMspt = finite(stats?.mspt);
    if (!hasTps && !hasMspt) return null;
    const status = (hasTps && stats.tps < 15) || (hasMspt && stats.mspt > 75) ? 'overloaded'
      : (hasTps && stats.tps < 18.5) || (hasMspt && stats.mspt > 50) ? 'lagging'
      : 'healthy';
    const parts = [];
    if (hasTps) parts.push(`${stats.tps.toFixed(1)} TPS`);
    if (hasMspt) parts.push(`${stats.mspt.toFixed(1)} ms/tick`);
    return { status, detail: parts.join(' \u00b7 ') };
  }

  /**
   * Pure view model for the Performance card.
   * `input`: { where: 'here'|'remote', holderName?: string|null, running: boolean, stats: LiveStats|null, ageMs: number|null, fetchedAt: number }
   */
  function view(input, now = Date.now()) {
    const remote = input?.where === 'remote';
    const who = remote ? hostPc(input?.holderName) : 'this PC';
    const hostPill = remote ? `On ${who}` : 'On this PC';
    const help = remote
      ? `Live stats from ${who}.`
      : 'Live samples from this PC.';
    const missingCell = (detail = '') => ({ value: 'Unavailable', missing: true, detail });
    // Before the first reading arrives a cell is "Measuring…" (muted), never "Unavailable": nothing has failed yet.
    const pendingCell = () => ({ value: 'Measuring\u2026', missing: true, pending: true, detail: '' });

    if (!input?.running) {
      return {
        state: 'offline', where: remote ? 'remote' : 'here', hostPill, help,
        updated: input?.phase === 'starting' ? 'Starting\u2026' : input?.phase === 'stopping' ? 'Stopping\u2026' : 'Not running',
        cpu: missingCell(), memory: missingCell(), pc: missingCell(), uptime: missingCell(),
        tick: null, players: null, ageMs: null,
      };
    }
    const stats = input.stats;
    if (!stats || typeof stats !== 'object') {
      return {
        state: 'waiting', where: remote ? 'remote' : 'here', hostPill, help,
        updated: remote ? `Waiting for ${who}\u2026` : 'Measuring\u2026',
        cpu: pendingCell(), memory: pendingCell(), pc: pendingCell(), uptime: pendingCell(),
        tick: null, players: null, ageMs: null,
      };
    }

    const sinceFetch = finite(input.fetchedAt) ? Math.max(0, now - input.fetchedAt) : 0;
    const ageMs = (finite(input.ageMs) ? input.ageMs : 0) + sinceFetch;
    const stale = ageMs > STALE_MS;
    const state = stale ? 'stale' : 'live';
    const updated = stale
      ? (remote ? `Waiting for ${who}\u2026 (last update ${fmtAgo(ageMs)} ago)` : `Waiting for a fresh reading\u2026 (last update ${fmtAgo(ageMs)} ago)`)
      : `Updated ${fmtAgo(ageMs)} ago`;

    const hasServerCpu = finite(stats.serverCpuPercent);
    const cpu = {
      value: hasServerCpu ? fmtPercent(stats.serverCpuPercent) : 'Unavailable',
      missing: !hasServerCpu,
      detail: finite(stats.cpuPercent) ? `Whole PC: ${fmtPercent(stats.cpuPercent)}` : 'Whole PC: measuring\u2026',
    };
    const hasMemory = finite(stats.serverMemoryMiB);
    const memory = {
      value: hasMemory ? fmtMemory(stats.serverMemoryMiB) : 'Unavailable',
      missing: !hasMemory,
      detail: finite(stats.serverMemoryMaxMiB) && stats.serverMemoryMaxMiB > 0 ? `of ${fmtMemory(stats.serverMemoryMaxMiB)} allowed` : '',
    };
    const pcText = fmtPcMemory(stats.memoryUsedMiB, stats.memoryTotalMiB);
    const pc = { value: pcText ?? 'Unavailable', missing: pcText === null, detail: '' };
    const hasUptime = finite(stats.uptimeSeconds);
    const uptimeSeconds = hasUptime ? (stale ? stats.uptimeSeconds : stats.uptimeSeconds + ageMs / 1000) : null;
    const uptime = {
      value: uptimeSeconds !== null ? fmtUptime(uptimeSeconds) : 'Unavailable',
      missing: uptimeSeconds === null,
      detail: '',
    };
    const players = finite(stats.playersOnline)
      ? (finite(stats.playersMax) ? `${stats.playersOnline} / ${stats.playersMax}` : String(stats.playersOnline))
      : null;

    return {
      state, where: remote ? 'remote' : 'here', hostPill, help, updated,
      cpu, memory, pc, uptime, tick: tickView(stats), players, ageMs,
    };
  }

  /** Rolling time-windowed series per (server, host) key. Survives re-renders and tab switches. */
  class History {
    constructor(windowMs = HISTORY_MS) {
      this.windowMs = windowMs;
      this.series = new Map();
    }
    add(key, at, sample) {
      if (typeof key !== 'string' || !key || !finite(at) || !sample || typeof sample !== 'object') return;
      let metrics = this.series.get(key);
      if (!metrics) { metrics = new Map(); this.series.set(key, metrics); }
      const cutoff = at - this.windowMs;
      for (const [name, value] of Object.entries(sample)) {
        if (!finite(value)) continue;
        let list = metrics.get(name);
        if (!list) { list = []; metrics.set(name, list); }
        const last = list.length ? list[list.length - 1] : null;
        if (last && at <= last.t) continue;
        list.push({ t: at, v: value });
        while (list.length && list[0].t < cutoff) list.shift();
      }
    }
    points(key, metric, now = Date.now()) {
      const list = this.series.get(key)?.get(metric);
      if (!list || !list.length) return new Array();
      const cutoff = now - this.windowMs;
      return Array.from(list.filter(point => point.t >= cutoff && point.t <= now + 60000));
    }
  }

  // ---------------------------------------------------------------- controller (browser only)
  const $ = id => typeof document?.getElementById === 'function' ? document.getElementById(id) : null;
  const visible = () => typeof document !== 'undefined' && document.visibilityState !== 'hidden' && document.hidden !== true;
  const inWorkspace = () => Boolean(document?.body?.classList?.contains('in-workspace'));
  const overviewOpen = () => inWorkspace() && Boolean($('operate-panel')) && !$('operate-panel').hidden && visible();
  const selectedId = () => state?.servers?.find(s => s.active)?.id ?? state?.server?.id ?? null;
  const call = (method, payload) => typeof window.seedhost?.call === 'function'
    ? window.seedhost.call(method, payload)
    : Promise.reject(new Error('The desktop bridge is unavailable'));

  const history = new History(HISTORY_MS);
  const remoteSnapshots = new Map(); // serverId -> snapshot from hosting.js
  const remoteLastAdded = new Map(); // historyKey -> last recorded sampleAt ms

  let state = null;
  let localFor = null, localTimer = null, localInFlight = false, localReading = null;
  let dashboardFallback = null;
  let tickTimer = null;

  function remoteInfoFor(id) {
    if (!id || !state?.server || state.server.id !== id || !state.server.group) return null;
    if (state.server.state === 'running') return null;
    const snap = remoteSnapshots.get(id) ?? window.seedHosting?.currentStats?.(id) ?? null;
    if (snap && snap.reply) {
      const r = snap.reply;
      if (r.hosting !== true || r.holderIsThisPc === true) return null;
      return {
        holder: typeof r.holder === 'string' ? r.holder : '',
        holderName: clean(r.holderName) || 'another PC',
        stats: r.stats ?? null,
        ageMs: r.stats ? (finite(r.statsAgeMs) ? r.statsAgeMs : 0) : null,
        fetchedAt: snap.fetchedAt,
        error: snap.error ?? null,
      };
    }
    let elsewhere = null;
    try { elsewhere = window.seedHosting?.hostedElsewhere?.(id) ?? null; } catch { elsewhere = null; }
    if (!elsewhere) return null;
    return {
      holder: '',
      holderName: elsewhere,
      stats: null,
      ageMs: null,
      fetchedAt: Date.now(),
      error: snap?.error ?? null,
    };
  }

  function recordRemoteSnapshot(serverId, snap) {
    if (!serverId) return;
    if (snap) remoteSnapshots.set(serverId, snap);
    else remoteSnapshots.delete(serverId);
    const reply = snap?.reply;
    if (!reply || reply.hosting !== true || reply.holderIsThisPc === true || !reply.stats) return;
    const ageMs = finite(reply.statsAgeMs) ? reply.statsAgeMs : 0;
    if (ageMs > STALE_MS) return;
    const sampleAt = Math.max(0, (finite(snap.fetchedAt) ? snap.fetchedAt : Date.now()) - ageMs);
    const key = `${serverId}:remote:${reply.holder || clean(reply.holderName) || 'other'}`;
    const prevAt = remoteLastAdded.get(key);
    if (prevAt !== undefined && sampleAt < prevAt + REMOTE_DEDUP_MS) return;
    remoteLastAdded.set(key, sampleAt);
    history.add(key, sampleAt, { cpu: reply.stats.serverCpuPercent, memory: reply.stats.serverMemoryMiB });
  }

  function shouldPollLocal(id) {
    return Boolean(id && overviewOpen() && state?.server?.id === id && state.server.state === 'running' && !remoteInfoFor(id));
  }

  function stopLocal() {
    clearTimeout(localTimer);
    localTimer = null;
  }

  async function fetchLocal() {
    const id = selectedId();
    if (!shouldPollLocal(id) || localInFlight) return;
    localFor = id;
    localInFlight = true;
    try {
      const reply = await call('getServerPerformance', { id });
      if (localFor !== id || selectedId() !== id) return;
      if (reply && typeof reply === 'object' && reply.serverId === id && reply.stats) {
        const fetchedAt = Date.now();
        localReading = { serverId: id, reply, fetchedAt, error: reply.error ?? null };
        if (reply.state === 'running') {
          const at = finite(reply.sampledAt) ? reply.sampledAt : fetchedAt;
          history.add(`${id}:here`, at, { cpu: reply.stats.serverCpuPercent, memory: reply.stats.serverMemoryMiB });
        }
      }
    } catch (error) {
      if (localFor === id && localReading?.serverId === id) {
        localReading = { ...localReading, error: clean(error?.message || error, 160) };
      }
    } finally {
      localInFlight = false;
      if (shouldPollLocal(id)) {
        render();
        localTimer = setTimeout(() => { localTimer = null; sync(); }, POLL_MS);
      } else {
        stopLocal();
        render();
      }
    }
  }

  function paintSparkline(svgId, points, maxHint = null) {
    const svg = $(svgId);
    if (!svg) return;
    const line = svg.querySelector('.metric-spark-line');
    const area = svg.querySelector('.metric-spark-area');
    if (!line || !area) return;
    if (!points || points.length < 2) {
      line.setAttribute('points', '');
      area.setAttribute('d', '');
      return;
    }
    const values = points.map(p => p.v);
    const ceiling = finite(maxHint) && maxHint > 0 ? Math.max(maxHint, ...values) : Math.max(...values, 1);
    const min = 0, span = Math.max(ceiling - min, 0.01);
    const pts = values.map((v, i) => {
      const x = ((i / (values.length - 1)) * 120).toFixed(1);
      const y = (24 - ((v - min) / span) * 20).toFixed(1);
      return `${x},${y}`;
    });
    line.setAttribute('points', pts.join(' '));
    area.setAttribute('d', `M0,26 L${pts.join(' L')} L120,26 Z`);
  }

  function setMetric(id, cell, detailId = null) {
    const node = $(id);
    if (node) {
      node.textContent = cell.value;
      node.classList.toggle('is-missing', Boolean(cell.missing));
      node.classList.toggle('is-pending', Boolean(cell.pending));
    }
    if (detailId && $(detailId)) $(detailId).textContent = cell.detail || '';
  }

  function applyTickDom(status, detailText, canProbe) {
    const badge = $('tick-health-badge'), detail = $('tick-health-detail'), probe = $('probe-tps');
    if (badge) {
      const label = status === 'healthy' ? 'Healthy' : status === 'lagging' ? 'Lagging' : status === 'overloaded' ? 'Overloaded' : status === 'unavailable' ? 'Unavailable' : 'Offline';
      badge.textContent = label;
      badge.className = 'badge' + (status === 'healthy' ? ' is-running' : status === 'lagging' ? ' is-working' : status === 'overloaded' ? ' is-failed' : '');
    }
    if (detail) detail.textContent = detailText;
    if (probe && typeof canProbe === 'boolean') probe.disabled = !canProbe;
  }

  function currentViewModel(now = Date.now()) {
    const id = selectedId();
    if (!id) return { id: null, model: view({ where: 'here', running: false, stats: null, ageMs: 0, fetchedAt: now }, now), mode: 'offline', key: null, pid: null, notice: '', memoryMaxMiB: null, localTick: null, remote: null };
    const remote = remoteInfoFor(id);
    if (remote) {
      const model = view({ where: 'remote', holderName: remote.holderName, running: true, stats: remote.stats, ageMs: remote.ageMs, fetchedAt: remote.fetchedAt }, now);
      const key = `${id}:remote:${remote.holder || clean(remote.holderName) || 'other'}`;
      const notice = remote.error
        ? `Live stats are unavailable right now: ${clean(remote.error, 160)}`
        : model.state === 'stale' ? `${hostPc(remote.holderName)} hasn\u2019t sent fresh numbers for a moment; these values may be out of date.` : '';
      return { id, model, mode: 'remote', key, pid: null, notice, memoryMaxMiB: remote.stats?.serverMemoryMaxMiB ?? null, localTick: null, remote };
    }
    const localRunning = state?.server?.id === id && state.server.state === 'running';
    if (localRunning) {
      const live = localReading?.serverId === id ? localReading : null;
      const stats = live?.reply?.stats ?? null;
      const model = view({ where: 'here', running: true, stats, ageMs: 0, fetchedAt: live?.fetchedAt ?? now }, now);
      const notice = live?.error || '';
      const localTick = live?.reply?.tickHealth ?? (dashboardFallback?.serverId === id ? dashboardFallback.tickHealth : null);
      return { id, model, mode: 'local', key: `${id}:here`, pid: finite(live?.reply?.pid) ? live.reply.pid : null, notice, memoryMaxMiB: stats?.serverMemoryMaxMiB ?? null, localTick, remote: null };
    }
    // Stopped locally: honour a test/legacy getServerDashboard performance payload when present (no live local polling).
    const fb = dashboardFallback?.serverId === id ? dashboardFallback.performance : null;
    const hasFb = Boolean(fb && (finite(fb.cpuPercent) || finite(fb.memoryMiB) || finite(fb.uptimeSeconds) || finite(fb.pid)));
    if (hasFb) {
      const stats = {
        cpuPercent: null, memoryUsedMiB: null, memoryTotalMiB: null,
        serverMemoryMiB: finite(fb.memoryMiB) ? fb.memoryMiB : null,
        playersOnline: null, playersMax: null,
        uptimeSeconds: finite(fb.uptimeSeconds) ? fb.uptimeSeconds : null,
        serverCpuPercent: finite(fb.cpuPercent) ? fb.cpuPercent : null,
        serverMemoryMaxMiB: finite(fb.memoryMaxMiB) ? fb.memoryMaxMiB : null,
        tps: null, mspt: null,
      };
      const base = view({ where: 'here', running: true, stats, ageMs: 0, fetchedAt: now }, now);
      // Fallback dashboard readings carry no whole-PC CPU or PC memory, and preserve exact sampled uptime without ticking on.
      base.cpu.detail = '';
      base.uptime = { value: finite(fb.uptimeSeconds) ? fmtUptime(fb.uptimeSeconds) : 'Unavailable', missing: !finite(fb.uptimeSeconds), detail: '' };
      base.updated = fb.sampledAt ? `Sampled ${new Date(fb.sampledAt).toLocaleTimeString()}` : 'Sampled';
      const notice = fb.error || (fb.sampledAt ? `Sampled ${new Date(fb.sampledAt).toLocaleString()}` : '');
      return { id, model: base, mode: 'fallback', key: `${id}:here`, pid: finite(fb.pid) ? fb.pid : null, notice, memoryMaxMiB: stats.serverMemoryMaxMiB, localTick: dashboardFallback?.tickHealth ?? null, remote: null };
    }
    const phase = state?.server?.id === id && ['starting', 'stopping'].includes(state.server.state) ? state.server.state : null;
    const model = view({ where: 'here', running: false, phase, stats: null, ageMs: 0, fetchedAt: now }, now);
    const notice = fb?.error || '';
    return { id, model, mode: 'offline', key: null, pid: null, notice, memoryMaxMiB: null, localTick: null, remote: null };
  }

  function renderTick(ctx, options = null) {
    const { model, mode, localTick, remote } = ctx;
    const canProbe = options && typeof options.canProbe === 'boolean' ? options.canProbe : undefined;
    if (mode === 'remote') {
      if (model.tick) {
        applyTickDom(model.tick.status, model.tick.detail, false);
      } else {
        const who = clean(remote?.holderName) || 'Another PC';
        applyTickDom('unavailable', `${who} is hosting \u2014 tick speed isn\u2019t reported yet.`, false);
      }
      return true;
    }
    if (mode === 'local') {
      const t = localTick;
      const parts = [];
      if (finite(t?.tps1m)) parts.push(`${t.tps1m.toFixed(1)} TPS` + (finite(t?.tps5m) ? ` (${t.tps5m.toFixed(1)} 5m)` : ''));
      if (finite(t?.mspt)) parts.push(`${t.mspt.toFixed(1)} ms/tick`);
      if (t?.overloadCount5m > 0) parts.push(`${t.overloadCount5m} overload warning${t.overloadCount5m === 1 ? '' : 's'} (5m)`);
      if (parts.length) {
        applyTickDom(t?.status || model.tick?.status || 'healthy', parts.join(' \u00b7 '), canProbe);
      } else if (model.tick) {
        applyTickDom(model.tick.status, model.tick.detail, canProbe);
      } else {
        applyTickDom(t?.status && t.status !== 'offline' ? t.status : 'healthy', 'Running smoothly. Click Check TPS to query the server directly.', canProbe);
      }
      return true;
    }
    return false;
  }

  function render() {
    const card = $('performance-card');
    if (!card) return;
    const now = Date.now();
    const ctx = currentViewModel(now);
    const { model, mode, key, pid, notice, memoryMaxMiB } = ctx;

    card.dataset.state = model.state;
    card.dataset.host = model.where;
    if ($('performance-host')) {
      $('performance-host').textContent = model.hostPill;
      $('performance-host').className = 'badge performance-host-pill' + (model.where === 'remote' ? ' is-elsewhere' : model.state === 'live' ? ' is-running' : '');
    }
    if ($('performance-updated')) $('performance-updated').textContent = model.updated;
    if ($('performance-help')) {
      $('performance-help').textContent = model.help;
      $('performance-help').dataset.hint = 'Unavailable means no measurement, not zero usage.';
    }

    setMetric('performance-cpu', model.cpu, 'performance-cpu-detail');
    setMetric('performance-memory', model.memory, 'performance-memory-detail');
    setMetric('performance-pc', model.pc);
    setMetric('performance-uptime', model.uptime);

    if ($('performance-pid')) $('performance-pid').textContent = pid !== null ? String(pid) : 'Unavailable';
    if ($('performance-pid-wrap')) $('performance-pid-wrap').hidden = pid === null;
    if ($('performance-notice')) {
      $('performance-notice').textContent = notice;
      $('performance-notice').hidden = !notice;
    }

    if (key && mode !== 'offline') {
      paintSparkline('performance-cpu-spark', history.points(key, 'cpu', now));
      paintSparkline('performance-memory-spark', history.points(key, 'memory', now), memoryMaxMiB);
    } else {
      paintSparkline('performance-cpu-spark', []);
      paintSparkline('performance-memory-spark', []);
    }

    renderTick(ctx);

    if (mode === 'remote' || mode === 'local') {
      const playersNode = $('overview-players');
      if (playersNode) {
        if (model.players !== null) playersNode.textContent = model.players;
        else if (mode === 'remote') playersNode.textContent = '\u2014';
      }
    }
  }

  function syncTickTimer() {
    const id = selectedId();
    const active = overviewOpen() && Boolean(id && (remoteInfoFor(id) || (state?.server?.id === id && state.server.state === 'running')));
    if (active && !tickTimer) {
      tickTimer = setInterval(() => {
        if (!overviewOpen()) { clearInterval(tickTimer); tickTimer = null; return; }
        render();
      }, 1000);
    } else if (!active && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function sync() {
    const id = selectedId();
    if (localReading && (localReading.serverId !== id || state?.server?.state !== 'running')) localReading = null;
    if (shouldPollLocal(id)) {
      if (localFor !== id) { stopLocal(); localFor = id; }
      if (!localTimer && !localInFlight) void fetchLocal();
    } else {
      stopLocal();
      localFor = null;
    }
    syncTickTimer();
    render();
  }

  function setDashboard(next) {
    dashboardFallback = next ?? null;
    if (next?.serverId && next.performance) {
      const p = next.performance;
      if (finite(p.sampledAt) && (finite(p.cpuPercent) || finite(p.memoryMiB))) {
        history.add(`${next.serverId}:here`, p.sampledAt, { cpu: p.cpuPercent, memory: p.memoryMiB });
      }
    }
    render();
  }

  function setTickHealth(serverId, sample) {
    if (!serverId) return;
    if (localReading && localReading.serverId === serverId && localReading.reply) {
      localReading = { ...localReading, reply: { ...localReading.reply, tickHealth: sample } };
    }
    if (dashboardFallback && dashboardFallback.serverId === serverId) {
      dashboardFallback = { ...dashboardFallback, tickHealth: sample };
    }
    render();
  }

  function playersFor(serverId) {
    if (!serverId || serverId !== selectedId()) return null;
    const ctx = currentViewModel(Date.now());
    if (ctx.mode !== 'remote' && ctx.mode !== 'local') return null;
    return ctx.model.players;
  }

  function renderTickHealthOverride(tickHealth, options) {
    const ctx = currentViewModel(Date.now());
    if (ctx.mode === 'local' && tickHealth && !ctx.localTick) ctx.localTick = tickHealth;
    return renderTick(ctx, options);
  }

  function start() {
    window.addEventListener('seedhost-state-read', event => { state = event.detail; sync(); });
    window.addEventListener('seedhost-page-changed', sync);
    window.addEventListener('seedhost-hosting-changed', sync);
    window.addEventListener('seedhost-host-stats', event => {
      const detail = event?.detail;
      if (detail?.serverId) recordRemoteSnapshot(detail.serverId, detail.snapshot ?? null);
      sync();
    });
    document.addEventListener('visibilitychange', sync);
  }

  window.seedPerformance = Object.freeze({
    view, History, STALE_MS, HISTORY_MS, POLL_MS,
    setDashboard, setTickHealth, playersFor, renderTickHealth: renderTickHealthOverride, render,
  });

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    if (document.readyState === 'complete') start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
