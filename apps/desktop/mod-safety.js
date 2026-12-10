/* Mods tab safety card and the "Undo the last mod change" buttons. Presentation only: the backend checks and fixes. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const UNDO_HINT = /Undo the last mod change/;

  /** Plain progress text for the backend's busy sub-steps that matter to people ("updating Fabric Loader to 0.20.1"). */
  function busyText(busy) {
    const loader = /: updating Fabric Loader to (\S+)$/.exec(String(busy || ''));
    return loader ? `Updating Fabric Loader to ${loader[1]} so your mods work…` : null;
  }

  function render(state, blocked) {
    const card = $('mod-safety');
    if (!card) return;
    const safety = state?.server?.modSafety;
    const notice = safety?.notice ?? null;
    const undo = Boolean(safety?.undo?.available);
    const fixes = notice?.fixes ?? [];
    const problem = notice?.problem ?? null;
    card.hidden = !(fixes.length || problem || undo);
    card.classList.toggle('is-problem', Boolean(problem));
    card.classList.toggle('is-fixed', !problem && Boolean(fixes.length));
    $('mod-safety-title').textContent = problem
      ? (/^Didn’t /.test(problem) ? 'This change wasn’t made' : 'The server can’t start with these mods yet')
      : fixes.length ? 'Seed Hosting fixed this by itself' : 'Your mods changed since this world last started';
    $('mod-safety-text').textContent = problem ?? (fixes.length ? '' : 'If the server doesn’t start now, put back the mods that last worked.');
    $('mod-safety-text').hidden = !$('mod-safety-text').textContent;
    const list = $('mod-safety-fixes');
    list.replaceChildren(...fixes.map((fix) => { const item = document.createElement('li'); item.textContent = `${fix}.`; return item; }));
    list.hidden = !fixes.length;
    $('mod-undo').hidden = !undo;
    $('mod-undo').disabled = Boolean(blocked);
    // The red banner offers the same undo when a Start failed after a mod change.
    const bannerUndo = $('error-undo-mods');
    if (bannerUndo) {
      bannerUndo.hidden = !(undo && !$('error-banner').hidden && UNDO_HINT.test($('error-text').textContent));
      bannerUndo.disabled = Boolean(blocked);
    }
  }

  window.seedModSafety = Object.freeze({ render, busyText });
})();
