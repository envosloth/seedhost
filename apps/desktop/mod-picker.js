// Shared parts of the two Modrinth browsers (the setup guide's mod step and the Mods tab): the Filters dropdown and
// the "where should this mod go?" choice. One implementation for both places. Plain DOM only: no Node, no IPC —
// renderer.js wires these to its searches and installs, and the backend still validates every payload.
(() => {
  'use strict';
  const freeze = list => Object.freeze(list.map(entry => Object.freeze(entry)));
  /** Modrinth categories, in plain words. Values must match the backend's fixed MOD_CATEGORIES list. */
  const CATEGORIES = freeze([['', 'Any'], ['optimization', 'Performance'], ['adventure', 'Adventure'], ['magic', 'Magic'], ['technology', 'Technology'],
    ['storage', 'Storage'], ['utility', 'Utility'], ['decoration', 'Decoration'], ['worldgen', 'World generation'], ['mobs', 'Mobs'], ['food', 'Food'],
    ['equipment', 'Equipment'], ['transportation', 'Transport'], ['game-mechanics', 'Game mechanics'], ['economy', 'Economy'], ['management', 'Server tools'], ['library', 'Libraries']]);
  /** "Works on": where a mod runs. Values must match the backend's MOD_ENVIRONMENTS. */
  const ENVIRONMENTS = freeze([['', 'Any'], ['server', 'Runs on the server'], ['client', 'Players’ game only'], ['both', 'Needs both']]);
  const PLACES = Object.freeze({
    server: Object.freeze({ label: 'Server (everyone gets it automatically)', title: 'Server', detail: 'everyone gets it automatically', short: 'Server', note: 'It runs on your server, so everyone who joins gets it automatically.' }),
    client: Object.freeze({ label: 'Players’ game (client pack)', title: 'Players’ game', detail: 'client pack', short: 'Players’ game', note: 'It goes in the client pack: each player adds it to their own game.' }),
    both: Object.freeze({ label: 'Both: server + client pack', title: 'Both', detail: 'server + client pack', short: 'Server + players’ game', note: 'It goes on the server and in the client pack, so players have it too.' }),
  });
  const ORDER = ['server', 'client', 'both'];

  function targetsFor(value) {
    if (value === 'server') return ['server'];
    if (value === 'client') return ['client'];
    if (value === 'both') return ['server', 'client'];
    throw new Error('Unknown mod placement');
  }

  /** Which places make sense for a Modrinth search hit, which one to start on, and why the others are refused. */
  function placementChoices(hit, { plugin = false } = {}) {
    const title = String(hit?.title || 'This mod');
    const known = value => value === 'required' || value === 'optional' || value === 'unsupported';
    let sides = Array.isArray(hit?.sides) && hit.sides.length ? hit.sides : null;
    if (!sides && (known(hit?.clientSide) || known(hit?.serverSide))) {
      sides = [...(hit.serverSide !== 'unsupported' ? ['server'] : []), ...(hit.clientSide !== 'unsupported' ? ['client'] : [])];
    }
    if (!sides || !sides.length) sides = ['server', 'client']; // Unknown support is not refused here; the installer checks it.
    const canServer = sides.includes('server'), canClient = !plugin && sides.includes('client');
    const needsBoth = !plugin && hit?.clientSide === 'required' && hit?.serverSide === 'required' && canServer && canClient;
    const noServer = `${title} only works in players’ games, not on a server.`;
    const noClient = plugin ? 'Plugins only run on the server.' : `${title} only works on the server, not in players’ games.`;
    const both = `${title} is needed on the server and in players’ games.`;
    const reasons = {
      server: !canServer ? noServer : needsBoth ? both : '',
      client: !canClient ? noClient : needsBoth ? both : '',
      both: !canServer ? noServer : !canClient ? noClient : '',
    };
    const options = ORDER.map(value => ({ value, label: PLACES[value].label, title: PLACES[value].title, detail: PLACES[value].detail, disabled: Boolean(reasons[value]), reason: reasons[value] }));
    const placement = Array.isArray(hit?.placement) ? hit.placement : [];
    let selected = plugin ? 'server' : placement.includes('server') && placement.includes('client') ? 'both' : placement.includes('client') && !placement.includes('server') ? 'client' : 'server';
    if (options.find(o => o.value === selected)?.disabled) selected = options.find(o => !o.disabled)?.value ?? null;
    return { title, options, selected, note: selected ? PLACES[selected].note : `${title} can’t be added here.` };
  }
  const placeLabel = value => PLACES[value]?.short ?? '';
  const noteFor = value => PLACES[value]?.note ?? '';

  let serial = 0;
  const make = (tag, className, text) => { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
  function icon(id) {
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
    svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', '#' + id); svg.append(use); return svg;
  }

  /**
   * The "Where should <mod> go?" choice shown inside a search result. Esc cancels, Enter confirms; nothing is added
   * until the confirm button. onConfirm(value) receives 'server' | 'client' | 'both'.
   */
  function createPlacementChooser({ hit, plugin = false, value = null, actionLabel = 'Install', disabled = false, onConfirm, onCancel, onPick }) {
    const choice = placementChoices(hit, { plugin });
    let current = value && !choice.options.find(o => o.value === value)?.disabled ? value : choice.selected;
    const id = `mod-placement-${++serial}`;
    const root = make('div', 'mod-placement-chooser');
    root.setAttribute('role', 'group'); root.setAttribute('aria-labelledby', id + '-title');
    const heading = make('p', 'mod-placement-title', `Where should ${choice.title} go?`); heading.id = id + '-title';
    const group = make('div', 'mod-placement-options'); group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-labelledby', heading.id);
    const note = make('p', 'mod-placement-note', current ? noteFor(current) : choice.note); note.setAttribute('aria-live', 'polite');
    for (const option of choice.options) {
      const label = make('label', 'mod-placement-option');
      const input = make('input'); input.type = 'radio'; input.name = id; input.value = option.value;
      input.checked = option.value === current; input.disabled = option.disabled || disabled;
      const copy = make('span', 'mod-placement-copy');
      copy.append(make('strong', '', option.title), make('span', 'mod-placement-detail', option.detail));
      if (option.reason) { const why = make('small', 'mod-placement-reason', option.reason); why.id = `${id}-${option.value}-why`; input.setAttribute('aria-describedby', why.id); copy.append(why); }
      label.append(input, copy); group.append(label);
    }
    const actions = make('div', 'mod-placement-actions');
    const confirm = make('button', 'button button-small button-primary mod-placement-confirm', actionLabel); confirm.type = 'button';
    confirm.disabled = disabled || !current;
    const cancel = make('button', 'button button-small mod-placement-cancel', 'Cancel'); cancel.type = 'button';
    actions.append(confirm, cancel);
    root.append(heading, group, note, actions);
    group.addEventListener('change', event => {
      if (event.target?.type !== 'radio' || event.target.disabled) return;
      current = event.target.value; note.textContent = noteFor(current); confirm.disabled = disabled || !current;
      onPick?.(current);
    });
    confirm.addEventListener('click', () => { if (!confirm.disabled && current) onConfirm?.(current); });
    cancel.addEventListener('click', () => onCancel?.());
    root.addEventListener('keydown', event => {
      // Never let Esc close the setup guide, nor Enter submit the form around the browser.
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel?.(); }
      else if (event.key === 'Enter' && event.target?.type === 'radio') { event.preventDefault(); event.stopPropagation(); if (!confirm.disabled && current) onConfirm?.(current); }
    });
    root.focusChoice = () => (group.querySelector('input:checked:enabled') || group.querySelector('input:enabled') || cancel).focus();
    return root;
  }

  /**
   * The Filters button + dropdown. `sort` is the browser's existing <select> (still the single sort value); category
   * and "works on" live here. `extras` adds sections (the Mods tab's game version). onChange() runs a fresh search.
   */
  function createFilters({ id, host, sort, defaultSort = 'downloads', extras = [], onChange }) {
    const state = { category: '', environment: '', plugin: false, disabled: false };
    const button = make('button', 'button button-small mod-filters-button'); button.type = 'button'; button.id = `${id}-button`;
    button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-controls', `${id}-panel`);
    const badge = make('span', 'mod-filters-count'); badge.hidden = true; badge.setAttribute('aria-hidden', 'true');
    button.append(icon('i-filter'), document.createTextNode('Filters'), badge);
    const panel = make('div', 'mod-filters-panel'); panel.id = `${id}-panel`; panel.setAttribute('popover', 'auto');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-labelledby', `${id}-title`);
    const head = make('div', 'mod-filters-head');
    const title = make('p', 'mod-filters-title', 'Filters'); title.id = `${id}-title`;
    const reset = make('button', 'text-button mod-filters-reset', 'Reset'); reset.type = 'button';
    head.append(title, reset); panel.append(head);
    const sections = {};
    const section = (key, heading, entries) => {
      const box = make('section', 'mod-filters-section'); box.dataset.filter = key;
      const h = make('h3', '', heading); h.id = `${id}-${key}-heading`; box.append(h);
      if (entries) {
        const chips = make('div', 'filter-chips'); chips.setAttribute('role', 'radiogroup'); chips.setAttribute('aria-labelledby', h.id);
        for (const [value, text] of entries) {
          const chip = make('label', 'filter-chip'); const input = make('input'); input.type = 'radio'; input.name = `${id}-${key}`; input.value = value;
          chip.append(input, make('span', '', text)); chips.append(chip);
        }
        box.append(chips);
      }
      sections[key] = box; panel.append(box); return box;
    };
    section('sort', 'Sort by', [...sort.options].map(option => [option.value, option.textContent]));
    section('category', 'Category', CATEGORIES);
    section('environment', 'Works on', ENVIRONMENTS);
    for (const extra of extras) section(extra.key, extra.title).append(extra.node);
    const foot = make('div', 'mod-filters-foot');
    const done = make('button', 'button button-small button-primary mod-filters-done', 'Done'); done.type = 'button';
    foot.append(done); panel.append(foot);
    host.replaceChildren(button, panel);
    button.popoverTargetElement = panel; button.popoverTargetAction = 'toggle';

    const radios = key => [...sections[key].querySelectorAll('.filter-chips input')];
    const activeCount = () => (sort.value !== defaultSort ? 1 : 0) + (state.category ? 1 : 0) + (state.environment && !state.plugin ? 1 : 0);
    const label = (list, value) => list.find(([v]) => v === value)?.[1] ?? '';
    function sync(options = {}) {
      if ('disabled' in options) state.disabled = Boolean(options.disabled);
      if ('plugin' in options) state.plugin = Boolean(options.plugin);
      sections.environment.hidden = state.plugin;
      for (const input of radios('sort')) { input.checked = input.value === sort.value; input.disabled = state.disabled || sort.disabled; }
      for (const input of radios('category')) { input.checked = input.value === state.category; input.disabled = state.disabled; }
      for (const input of radios('environment')) { input.checked = input.value === state.environment; input.disabled = state.disabled || state.plugin; }
      const count = activeCount();
      badge.hidden = !count; badge.textContent = count ? String(count) : '';
      if (count) button.setAttribute('aria-label', `Filters, ${count} active`); else button.removeAttribute('aria-label');
      button.classList.toggle('has-filters', Boolean(count));
    }
    sections.sort.addEventListener('change', event => {
      if (event.target?.type !== 'radio' || event.target.disabled) return;
      sort.value = event.target.value; sync(); sort.dispatchEvent(new Event('change', { bubbles: true }));
    });
    for (const key of ['category', 'environment']) sections[key].addEventListener('change', event => {
      if (event.target?.type !== 'radio' || event.target.disabled) return;
      state[key] = event.target.value; sync(); onChange?.();
    });
    reset.addEventListener('click', () => {
      sort.value = defaultSort; state.category = ''; state.environment = ''; sync(); onChange?.();
    });
    done.addEventListener('click', () => panel.hidePopover());

    function place() {
      if (!panel.matches(':popover-open')) return;
      const r = button.getBoundingClientRect(), gap = 6, edge = 12;
      const width = Math.min(380, innerWidth - edge * 2);
      const left = Math.max(edge, Math.min(r.right - width, innerWidth - width - edge));
      const below = innerHeight - r.bottom - gap - edge, above = r.top - gap - edge;
      panel.style.width = width + 'px'; panel.style.left = left + 'px';
      if (below >= 280 || below >= above) { panel.style.top = (r.bottom + gap) + 'px'; panel.style.bottom = 'auto'; panel.style.maxHeight = Math.max(160, below) + 'px'; }
      else { panel.style.top = 'auto'; panel.style.bottom = (innerHeight - r.top + gap) + 'px'; panel.style.maxHeight = Math.max(160, above) + 'px'; }
    }
    const reposition = event => { if (!panel.contains(event?.target)) place(); };
    panel.addEventListener('toggle', event => {
      const open = event.newState === 'open';
      button.setAttribute('aria-expanded', String(open));
      if (open) {
        place(); addEventListener('resize', place); document.addEventListener('scroll', reposition, true);
        (panel.querySelector('.filter-chips input:checked:enabled') || panel.querySelector('input:enabled, button:enabled'))?.focus();
      } else {
        removeEventListener('resize', place); document.removeEventListener('scroll', reposition, true);
        const active = document.activeElement;
        if (!active || active === document.body || panel.contains(active)) button.focus();
      }
    });
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); panel.hidePopover(); button.focus(); }
      // The setup guide's browser sits inside the create form: Enter on a choice must never create the world.
      else if (event.key === 'Enter' && event.target?.tagName === 'INPUT' && event.target.type === 'radio') { event.preventDefault(); event.target.click(); }
    });
    sync();
    return Object.freeze({
      button, panel, sync,
      value(options = {}) {
        const plugin = 'plugin' in options ? Boolean(options.plugin) : state.plugin;
        return { ...(state.category ? { category: state.category } : {}), ...(state.environment && !plugin ? { environment: state.environment } : {}) };
      },
      /** Plain words for the active category / "works on" choices, for the results line. */
      describe() { return [state.category && label(CATEGORIES, state.category), !state.plugin && state.environment && label(ENVIRONMENTS, state.environment)].filter(Boolean); },
      open(focusSelector) {
        if (!panel.matches(':popover-open')) panel.showPopover();
        if (focusSelector) panel.querySelector(focusSelector)?.focus();
      },
      close() { if (panel.matches(':popover-open')) panel.hidePopover(); },
    });
  }

  window.seedModPicker = Object.freeze({ CATEGORIES, ENVIRONMENTS, placementChoices, targetsFor, placeLabel, createPlacementChooser, createFilters });
})();
