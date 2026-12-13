/* Seed Hosting shell: small presentational wiring for the sidebar and server header.
   Renders derived visuals only (initials, badges, icons). It never calls the backend and owns no state. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const watch = (node, render) => { if (!node) return; render(); new MutationObserver(render).observe(node, { childList: true, characterData: true, subtree: true }); };

  // Home reads as a place, not a server.
  document.querySelector('#home-tab use')?.setAttribute('href', '#i-home');

  // Profile chip: the signed-in initial, or a neutral glyph while signed out.
  const avatar = $('profile-avatar');
  watch($('profile-name'), () => {
    const name = ($('profile-name')?.textContent || '').replace(/^@/, '').trim();
    if (avatar) {
      if (name) avatar.textContent = name.slice(0, 1).toUpperCase();
      else if (!avatar.querySelector('svg')) avatar.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20v-1a7 5 0 0 1 14 0v1"/><circle cx="12" cy="7.5" r="4"/></svg>';
      avatar.classList.toggle('is-signed-in', Boolean(name));
    }
    $('profile-open')?.classList.toggle('is-signed-in', Boolean(name));
  });

  // Unread notifications show as a dot-count only when there is something to read.
  const count = $('notifications-count');
  watch(count, () => { const n = Number(count?.textContent || 0); count?.classList.toggle('is-empty', !(n > 0)); });

  // The server header leads with a recognizable tile (replaced by #server-photo-trigger when present).
  const title = document.querySelector('.server-identity .server-title');
  if (title && !title.querySelector('.server-avatar') && !document.getElementById('server-photo-trigger')) {
    const tile = document.createElement('span'); tile.className = 'server-avatar'; tile.setAttribute('aria-hidden', 'true');
    tile.innerHTML = '<svg class="icon"><use href="#i-cube"/></svg>';
    title.prepend(tile);
  }
})();
