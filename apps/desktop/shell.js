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
    if (avatar) { avatar.textContent = name ? name.slice(0, 1).toUpperCase() : '·'; avatar.classList.toggle('is-signed-in', Boolean(name)); }
    $('profile-open')?.classList.toggle('is-signed-in', Boolean(name));
  });

  // Pending friend requests surface on the Friends destination itself.
  const friendsTab = $('friends-tab');
  if (friendsTab && !$('nav-friends-count')) {
    const badge = document.createElement('span'); badge.id = 'nav-friends-count'; badge.className = 'nav-count'; badge.hidden = true; badge.setAttribute('aria-label', 'pending friend requests');
    friendsTab.append(badge);
    watch($('friend-requests-count'), () => { const n = Number($('friend-requests-count')?.textContent || 0); badge.hidden = !(n > 0); badge.textContent = n > 0 ? String(n) : ''; });
  }

  // Unread notifications show as a dot-count only when there is something to read.
  const count = $('notifications-count');
  watch(count, () => { const n = Number(count?.textContent || 0); count?.classList.toggle('is-empty', !(n > 0)); });

  // The server header leads with a recognizable tile, like a launcher's instance header.
  const title = document.querySelector('.server-identity .server-title');
  if (title && !title.querySelector('.server-avatar')) {
    const tile = document.createElement('span'); tile.className = 'server-avatar'; tile.setAttribute('aria-hidden', 'true');
    tile.innerHTML = '<svg class="icon"><use href="#i-cube"/></svg>';
    title.prepend(tile);
  }
})();
