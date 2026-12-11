// "Free up space": scan first, show what can be cleared by category with sizes, let the person untick, then clear
// and say exactly how much was freed. One component, used on a world's Backups tab (this world's backups and logs,
// plus app-wide leftovers and caches) and in App settings → Storage (every world). Nothing is cleared without the
// person pressing "Free up …" on a preview of exactly that.
'use strict';
(() => {
  const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
  const size = bytes => bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  /** Plain names and one-line hover descriptions, in the order the core reports them. */
  const CATEGORIES = {
    'old-backups': ['Old backups', 'Backups beyond what Keep backups saves. Pinned ones stay.'],
    'unused-store': ['Unused backup data', 'Saved files no backup uses any more.'],
    'old-server-copies': ['Old server copies', 'Server folders left behind by restores and hand-offs.'],
    'unfinished': ['Unfinished downloads', 'Copies and downloads that were interrupted.'],
    'mod-downloads': ['Mod download leftovers', 'Temporary files from adding or updating mods.'],
    'java-runtimes': ['Unused Java', 'Java versions no world uses. Downloaded again when needed.'],
    'old-updates': ['Old app updates', 'Update downloads that are already installed.'],
    'old-logs': ['Old logs and crash reports', 'Archived server logs. The newest crash report stays.'],
    'startup-cache': ['Startup cache', 'Java startup files from older versions. Starts stay normal.'],
  };
  let hooks = null;
  const panels = [];

  function createPanel({ prefix, scope, title, hint }) {
    const panel = make('section', 'free-space-panel card'); panel.id = `${prefix}-panel`; panel.hidden = true;
    panel.setAttribute('aria-labelledby', `${prefix}-title`);
    const head = make('div', 'compact-heading');
    const heading = make('h3', '', title); heading.id = `${prefix}-title`; heading.dataset.hint = hint;
    const close = make('button', 'text-button free-space-close', 'Close'); close.type = 'button';
    head.append(heading, close);
    const status = make('p', 'field-help free-space-status'); status.setAttribute('role', 'status');
    const list = make('ul', 'free-space-list'); list.setAttribute('aria-label', 'What can be freed');
    const actions = make('div', 'free-space-actions');
    const confirm = make('button', 'button button-primary free-space-confirm'); confirm.type = 'button'; confirm.id = `${prefix}-confirm`;
    const cancel = make('button', 'button button-quiet free-space-cancel', 'Cancel'); cancel.type = 'button';
    actions.append(confirm, cancel);
    const result = make('p', 'free-space-result'); result.id = `${prefix}-result`; result.setAttribute('role', 'status');
    panel.append(head, status, list, actions, result);

    // closed | scanning | preview | freeing | done | failed. Re-renders of the rest of the app never reset this.
    let phase = 'closed', scan = null;
    const chosen = () => [...list.querySelectorAll('input[type=checkbox]')].filter(box => box.checked).map(box => box.closest('[data-category]').dataset.category);
    const chosenBytes = () => chosen().reduce((sum, id) => sum + (scan?.categories.find(entry => entry.id === id)?.bytes ?? 0), 0);

    function buildList() {
      const rows = (scan?.categories ?? []).filter(entry => entry.bytes > 0 && CATEGORIES[entry.id]);
      list.replaceChildren(...rows.map(entry => {
        const [label, description] = CATEGORIES[entry.id];
        const row = make('li', 'free-space-row'); row.dataset.category = entry.id;
        const field = make('label', 'free-space-field');
        const box = make('input'); box.type = 'checkbox'; box.checked = Boolean(entry.selected); box.id = `${prefix}-${entry.id}`;
        const name = make('span', 'free-space-label', label); name.dataset.hint = description;
        field.append(box, name, make('span', 'free-space-size', size(entry.bytes)));
        row.append(field);
        return row;
      }));
    }

    function render() {
      const busy = !hooks || hooks.isBusy();
      const blocker = hooks?.blocker(scope) ?? null;
      panel.hidden = phase === 'closed';
      const nothing = phase === 'preview' && !list.children.length;
      status.textContent = phase === 'scanning' ? 'Checking what can be freed…'
        : phase === 'freeing' ? 'Freeing up space…'
        : phase === 'failed' ? 'Couldn’t check. Try again.'
        : nothing ? 'Nothing to free: no old backups, leftovers or caches.'
        : phase === 'preview' ? 'Pick what to clear.' : '';
      status.hidden = !status.textContent;
      status.classList.toggle('is-empty', nothing);
      list.hidden = phase !== 'preview' && phase !== 'freeing';
      actions.hidden = !(phase === 'preview' && !nothing) && phase !== 'freeing';
      const bytes = chosenBytes();
      confirm.textContent = phase === 'freeing' ? 'Freeing up…' : bytes ? `Free up ${size(bytes)}` : 'Free up space';
      confirm.disabled = phase !== 'preview' || !bytes || busy || Boolean(blocker);
      cancel.disabled = phase === 'freeing';
      for (const box of list.querySelectorAll('input')) box.disabled = phase !== 'preview';
      result.hidden = phase !== 'done';
      close.hidden = phase === 'freeing' || phase === 'scanning';
    }

    async function open() {
      if (phase === 'scanning' || phase === 'freeing' || !hooks) return;
      phase = 'scanning'; scan = null; list.replaceChildren(); result.textContent = ''; render();
      panel.scrollIntoView?.({ block: 'nearest' });
      let answer = null;
      const ok = await hooks.runAction('scanStorage', { scope }, value => { answer = value; });
      if (!ok || !answer || !Array.isArray(answer.categories)) { phase = 'failed'; render(); return; }
      scan = answer; buildList(); phase = 'preview'; render();
      (list.querySelector('input') ?? close).focus();
    }

    async function free() {
      if (phase !== 'preview' || confirm.disabled) return;
      const categories = chosen();
      phase = 'freeing'; render();
      let answer = null;
      const ok = await hooks.runAction('freeUpSpace', { scope, categories }, value => { answer = value; });
      if (!ok || !answer) { phase = 'preview'; render(); return; }
      const freed = Number(answer.freedBytes) || 0;
      result.textContent = freed ? `Freed ${size(freed)}.` : 'Nothing was freed. Files may be in use.';
      result.classList.toggle('is-success', freed > 0);
      phase = 'done'; render();
      if (freed) window.seedToast?.(`Freed ${size(freed)}`, 'success', 3000);
      hooks.afterFree?.(scope);
      close.focus();
    }

    function shut() { if (phase === 'freeing') return; phase = 'closed'; scan = null; list.replaceChildren(); render(); hooks?.focusAfterClose?.(scope); }

    list.addEventListener('change', render);
    confirm.addEventListener('click', () => void free());
    cancel.addEventListener('click', shut);
    close.addEventListener('click', shut);
    panel.addEventListener('keydown', event => { if (event.key === 'Escape' && phase !== 'freeing') { event.stopPropagation(); shut(); } });
    const api = { scope, element: panel, open, close: shut, render, isOpen: () => phase !== 'closed', reset: () => { if (phase !== 'freeing' && phase !== 'scanning') shut(); } };
    panels.push(api);
    return api;
  }

  /** Mount the world panel under the Backups actions and the app-wide one in App settings → Storage. */
  function bind(callbacks) {
    hooks = callbacks;
    const world = createPanel({ prefix: 'free-space', scope: 'world', title: 'Free up space', hint: 'Your world, pinned backups and anything in use are never touched.' });
    const actions = document.getElementById('clean-up')?.closest('.page-actions');
    if (actions) actions.after(world.element); else document.getElementById('snapshot-history')?.before(world.element);
    const app = createPanel({ prefix: 'settings-free-space', scope: 'app', title: 'What can be freed', hint: 'Covers every world. Worlds, pinned backups and anything in use are never touched.' });
    document.getElementById('settings-storage-card')?.append(app.element);
    document.getElementById('settings-free-space')?.addEventListener('click', () => { if (!document.getElementById('settings-free-space').disabled) void app.open(); });
    return { world, app };
  }

  function render() { for (const panel of panels) panel.render(); }
  window.seedStorage = Object.freeze({ bind, render, size });
})();
