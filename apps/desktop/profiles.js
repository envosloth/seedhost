/* Seed Hosting profiles: everyone's look (colour, bio, photo) wherever a person appears, and the Profile page's
   "Your look" section. Profile data comes only from the main process, which checked every photo's bytes; this file
   still paints a photo only from a data:image PNG/WebP URL, and draws initials with CSS so names read unchanged. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const COLORS = [['sprout', 'Sprout'], ['moss', 'Moss'], ['teal', 'Teal'], ['ocean', 'Ocean'], ['violet', 'Violet'], ['berry', 'Berry'], ['ember', 'Ember'], ['gold', 'Gold'], ['slate', 'Slate']];
  const COLOR_NAMES = new Set(COLORS.map(([name]) => name));
  const MAX_BIO = 80, MAX_PHOTO = 128 * 1024, TTL = 60000, RETRY = 60000, OLD_RECHECK = 10 * 60000;
  const validName = n => typeof n === 'string' && /^[a-z0-9_]{3,24}$/.test(n);
  const toName = n => typeof n === 'string' ? n.replace(/^@/, '').trim().toLowerCase() : '';
  const validPhoto = u => typeof u === 'string' && u.length < 200000 && /^data:image\/(png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(u);
  const validBio = b => typeof b === 'string' && [...b].length <= MAX_BIO && !/[\p{Cc}\u2028\u2029]|(?!\u200d)\p{Cf}/u.test(b);
  const message = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '');
  function clean(p) {
    if (!p || typeof p !== 'object' || !validName(p.username)) return null;
    return { username: p.username, color: COLOR_NAMES.has(p.color) ? p.color : null, bio: validBio(p.bio) ? p.bio : '', photo: validPhoto(p.photo) ? p.photo : null };
  }

  // ---- Shared cache: one batched read for everything on screen, refreshed at most once a minute per person ----
  let account = null, supported = null, checkedAt = 0, failedAt = 0, loadError = false;
  const cache = new Map(), queue = new Set();
  let timer = null, inflight = false, freshWanted = false;
  function want(names, fresh = false) {
    if (!account?.online) return;
    const now = Date.now();
    if (!fresh && ((supported === false && now - checkedAt < OLD_RECHECK) || now - failedAt < RETRY)) return;
    for (const n of names) { if (!validName(n)) continue; const c = cache.get(n); if (fresh || !c || now - c.at >= TTL) queue.add(n); }
    if (fresh) freshWanted = true;
    if (queue.size && !timer) timer = setTimeout(flush, 40);
  }
  async function flush() {
    timer = null;
    if (inflight) { timer = setTimeout(flush, 200); return; }
    if (!account || !queue.size) return;
    const batch = [...queue].slice(0, 100), owner = account.key, fresh = freshWanted;
    batch.forEach(n => queue.delete(n)); freshWanted = false; inflight = true;
    try {
      const reply = await window.seedhost.call('accountProfiles', fresh ? { usernames: batch, fresh: true } : { usernames: batch });
      if (account?.key !== owner) return;
      if (!reply || typeof reply !== 'object' || typeof reply.supported !== 'boolean' || !Array.isArray(reply.profiles)) throw new Error('Invalid profile reply');
      supported = reply.supported; checkedAt = Date.now(); loadError = false;
      const found = new Map();
      for (const p of reply.profiles) { const c = clean(p); if (c && batch.includes(c.username)) found.set(c.username, c); }
      for (const n of batch) cache.set(n, { at: checkedAt, profile: found.get(n) ?? null });
    } catch {
      if (account?.key !== owner) return;
      failedAt = Date.now(); loadError = true;
      // Keep what was already shown; people simply keep their initials until the next try.
      for (const n of batch) if (!cache.has(n)) cache.set(n, { at: failedAt, profile: null });
    } finally {
      inflight = false;
      repaintAll(); renderPage();
      if (queue.size && !timer) timer = setTimeout(flush, 40);
    }
  }
  const profileOf = name => validName(name) ? cache.get(name)?.profile ?? null : null;
  function look(node, name, profile) {
    const initial = (name || '?').slice(0, 1).toUpperCase();
    if (node.dataset.initial !== initial) node.dataset.initial = initial;
    if (profile?.color) { if (node.dataset.profileColor !== profile.color) node.dataset.profileColor = profile.color; }
    else if ('profileColor' in node.dataset) delete node.dataset.profileColor;
    if (profile?.photo && validPhoto(profile.photo)) {
      const nextUrl = `url("${profile.photo}")`;
      if (node.dataset.profilePhoto !== 'true') node.dataset.profilePhoto = 'true';
      if (node.style.getPropertyValue('--profile-photo') !== nextUrl) node.style.setProperty('--profile-photo', nextUrl);
    } else {
      if ('profilePhoto' in node.dataset) delete node.dataset.profilePhoto;
      if (node.style.getPropertyValue('--profile-photo')) node.style.removeProperty('--profile-photo');
    }
  }
  /** Shows `name`'s look on `node` now and keeps it current. Works for any name; only usernames have a profile. */
  function paint(node, rawName) {
    if (!node) return node;
    const name = toName(rawName);
    node.dataset.profileUser = name;
    look(node, name, profileOf(name));
    want([name]);
    return node;
  }
  function repaintAll() {
    for (const node of document.querySelectorAll('[data-profile-user]')) look(node, node.dataset.profileUser, profileOf(node.dataset.profileUser));
    const chip = $('profile-avatar');
    if (chip) {
      if (account) { look(chip, account.username, profileOf(account.username)); delete chip.dataset.initial; }
      else { delete chip.dataset.profileColor; delete chip.dataset.profilePhoto; chip.style.removeProperty('--profile-photo'); }
    }
  }
  function setAccount(status) {
    const next = status?.signedIn && validName(status.username) ? { key: `${status.username}|${status.directoryFingerprint ?? ''}`, username: status.username, online: Boolean(status.online) } : null;
    if ((next?.key ?? '') !== (account?.key ?? '')) {
      cache.clear(); queue.clear(); supported = null; checkedAt = 0; failedAt = 0; loadError = false; draft = null; closeCropper();
      setFeedback('');
    }
    account = next;
    repaintAll(); renderPage();
    if (account) want([account.username]);
  }

  // ---- Profile page: "Your look" ----
  let draft = null, busy = false, crop = null;
  const setFeedback = text => { const n = $('profile-look-feedback'); if (n) n.textContent = text; };
  const current = () => { const saved = account ? profileOf(account.username) : null; return draft ?? { color: saved?.color ?? null, bio: saved?.bio ?? '' }; };
  function renderPage() {
    if (!$('profile-look')) return;
    $('profile-look').hidden = !account;
    if (!account) return;
    const saved = profileOf(account.username), now = current();
    const card = $('profile-card');
    if (now.color) card.dataset.profileColor = now.color; else delete card.dataset.profileColor;
    look($('profile-card-avatar'), account.username, { color: now.color, photo: saved?.photo ?? null });
    $('profile-card-name').textContent = '@' + account.username;
    $('profile-card-bio').textContent = now.bio || 'No bio yet';
    $('profile-card-bio').classList.toggle('is-empty', !now.bio);
    const off = busy || supported !== true || !account.online;
    for (const swatch of $('profile-colors').querySelectorAll('button')) {
      swatch.setAttribute('aria-checked', String((swatch.dataset.color || null) === now.color));
      swatch.disabled = off;
    }
    const bio = $('profile-bio');
    if (draft === null && bio.value !== now.bio) bio.value = now.bio;
    $('profile-bio-count').textContent = `${[...bio.value].length}/${MAX_BIO}`;
    for (const id of ['profile-bio', 'profile-look-save', 'profile-photo-choose', 'profile-photo-remove', 'profile-crop-save', 'profile-crop-zoom']) $(id).disabled = off;
    $('profile-crop-cancel').disabled = busy;
    $('profile-photo-choose').textContent = saved?.photo ? 'Change photo' : 'Upload photo';
    $('profile-photo-remove').hidden = !saved?.photo;
    const note = !account.online ? 'Your account is offline right now, so your look can’t be changed. It will work again once you’re back online.'
      : supported === false ? 'Your account directory hasn’t been updated for profile photos and colours yet, so they can’t be saved. Everything else works as before.'
      : supported === null && loadError ? 'Your profile couldn’t be loaded. Close Profile and open it again to retry.'
      : supported === null ? 'Loading your profile…' : '';
    $('profile-look-note').textContent = note;
    $('profile-look-note').hidden = !note;
  }
  async function run(label, work) {
    if (busy) return;
    busy = true; renderPage();
    const done = window.seedLoading?.begin(label);
    const owner = account?.key;
    try { await work(() => account?.key === owner); }
    catch (e) { if (account?.key === owner) setFeedback(message(e)); }
    finally { done?.(); busy = false; renderPage(); }
  }
  function accept(result, check) {
    const profile = clean(result?.profile);
    if (result?.supported !== true || !profile || profile.username !== account?.username || !check(profile)) throw new Error('Your profile could not be confirmed. Close Profile and open it again to check.');
    cache.set(profile.username, { at: Date.now(), profile });
    repaintAll();
    return profile;
  }
  function buildSwatches() {
    const box = $('profile-colors');
    if (!box) return;
    box.replaceChildren(...[['', 'Default'], ...COLORS].map(([name, label]) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'profile-swatch'; button.setAttribute('role', 'radio'); button.setAttribute('aria-label', label); button.title = label;
      button.dataset.color = name; button.setAttribute('aria-checked', 'false');
      const dot = document.createElement('span'); if (name) dot.dataset.profileColor = name; button.append(dot);
      button.addEventListener('click', () => { if (button.disabled) return; draft = { ...current(), color: name || null }; setFeedback(''); renderPage(); });
      return button;
    }));
  }

  // ---- Photo: choose, crop to a circle, shrink to 256 px and re-encode under 128 KB, all on this PC ----
  const UNREADABLE = 'That file isn’t a picture Seed Hosting can use. Choose a PNG, JPEG or WebP image.';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function geometry(size) {
    const b = crop.bitmap, scale = Math.max(size / b.width, size / b.height) * crop.zoom, w = b.width * scale, h = b.height * scale;
    const maxX = (w - size) / 2 / size, maxY = (h - size) / 2 / size;
    crop.x = clamp(crop.x, -maxX, maxX); crop.y = clamp(crop.y, -maxY, maxY);
    return { x: (size - w) / 2 + crop.x * size, y: (size - h) / 2 + crop.y * size, w, h };
  }
  function draw(canvas) {
    const size = canvas.width, g = geometry(size), x = canvas.getContext('2d');
    x.fillStyle = '#1b2027'; x.fillRect(0, 0, size, size);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(crop.bitmap, g.x, g.y, g.w, g.h);
  }
  function closeCropper() {
    crop?.bitmap?.close?.(); crop = null;
    if ($('profile-cropper')) $('profile-cropper').hidden = true;
  }
  const blobOf = (canvas, type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
  async function encode() {
    for (const side of [256, 192, 128]) {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = side; draw(canvas);
      for (const quality of [0.9, 0.8, 0.7, 0.6, 0.5]) {
        const blob = await blobOf(canvas, 'image/webp', quality);
        if (blob?.type !== 'image/webp') break;
        if (blob.size <= MAX_PHOTO) return blob;
      }
      const png = await blobOf(canvas, 'image/png');
      if (png && png.size <= MAX_PHOTO) return png;
    }
    throw new Error('That picture couldn’t be made small enough. Try a different one.');
  }
  async function base64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }
  function bindPhoto() {
    const canvas = $('profile-crop-canvas');
    if (!canvas) return;
    $('profile-photo-choose').addEventListener('click', () => { if (!$('profile-photo-choose').disabled) $('profile-photo-file').click(); });
    $('profile-photo-file').addEventListener('change', async () => {
      const input = $('profile-photo-file'), file = input.files?.[0];
      input.value = '';
      if (!file || busy || supported !== true) return;
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setFeedback(UNREADABLE); return; }
      if (file.size > 25 * 1024 * 1024) { setFeedback('That picture is too big to open (over 25 MB). Choose a smaller one.'); return; }
      let bitmap;
      try { bitmap = await createImageBitmap(file); } catch { setFeedback(UNREADABLE); return; }
      if (bitmap.width < 16 || bitmap.height < 16) { bitmap.close(); setFeedback('That picture is too small. Choose one at least 16 pixels wide and tall.'); return; }
      closeCropper();
      crop = { bitmap, zoom: 1, x: 0, y: 0 };
      $('profile-crop-zoom').value = '1'; $('profile-cropper').hidden = false;
      setFeedback('');
      draw(canvas); renderPage(); canvas.focus();
    });
    $('profile-crop-zoom').addEventListener('input', () => { if (!crop) return; crop.zoom = clamp(Number($('profile-crop-zoom').value) || 1, 1, 4); draw(canvas); });
    let drag = null;
    canvas.addEventListener('pointerdown', event => { if (!crop || busy) return; drag = { x: event.clientX, y: event.clientY }; canvas.setPointerCapture(event.pointerId); });
    canvas.addEventListener('pointermove', event => {
      if (!drag || !crop) return;
      const box = canvas.getBoundingClientRect();
      crop.x += (event.clientX - drag.x) / box.width; crop.y += (event.clientY - drag.y) / box.height;
      drag = { x: event.clientX, y: event.clientY }; draw(canvas);
    });
    const stop = () => { drag = null; };
    canvas.addEventListener('pointerup', stop); canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('keydown', event => {
      const step = { ArrowLeft: [-0.03, 0], ArrowRight: [0.03, 0], ArrowUp: [0, -0.03], ArrowDown: [0, 0.03] }[event.key];
      if (!step || !crop) return;
      event.preventDefault(); crop.x += step[0]; crop.y += step[1]; draw(canvas);
    });
    $('profile-crop-cancel').addEventListener('click', () => { if (busy) return; closeCropper(); setFeedback(''); renderPage(); });
    $('profile-crop-save').addEventListener('click', () => {
      if ($('profile-crop-save').disabled || !crop) return;
      void run('Saving your profile photo…', async still => {
        setFeedback('Saving your photo…');
        const data = await base64(await encode());
        const result = await window.seedhost.call('accountProfilePhoto', { data });
        if (!still()) return;
        accept(result, p => Boolean(p.photo));
        closeCropper();
        setFeedback('Your new photo is saved. Friends see it the next time their list refreshes.');
      });
    });
    $('profile-photo-remove').addEventListener('click', () => {
      if ($('profile-photo-remove').disabled) return;
      void run('Removing your profile photo…', async still => {
        const result = await window.seedhost.call('accountProfilePhoto', { data: null });
        if (!still()) return;
        accept(result, p => p.photo === null);
        setFeedback('Photo removed. Friends now see your initial on your colour.');
      });
    });
  }
  function bindPage() {
    if (!$('profile-look')) return;
    buildSwatches(); bindPhoto();
    $('profile-bio').addEventListener('input', () => { draft = { ...current(), bio: $('profile-bio').value }; setFeedback(''); renderPage(); });
    $('profile-look-save').addEventListener('click', () => {
      if ($('profile-look-save').disabled) return;
      const next = current(), bio = next.bio.trim();
      if (!validBio(bio)) { setFeedback(`Keep your bio to one line of plain text, up to ${MAX_BIO} characters.`); return; }
      void run('Saving your profile look…', async still => {
        setFeedback('Saving your look…');
        const result = await window.seedhost.call('accountProfileSave', { color: next.color, bio });
        if (!still()) return;
        accept(result, p => p.color === next.color && p.bio === bio);
        draft = null;
        setFeedback('Saved. Friends see your new look the next time their list refreshes.');
      });
    });
    $('profile-open')?.addEventListener('click', () => {
      draft = null; closeCropper(); setFeedback('');
      if (account) { loadError = false; want([account.username], true); }
      renderPage();
    });
    $('profile-dialog')?.addEventListener('close', () => { if (!busy) { draft = null; closeCropper(); setFeedback(''); renderPage(); } });
  }
  bindPage();
  window.seedProfiles = Object.freeze({ setAccount, paint, me: () => account?.username ?? null, colors: COLORS.map(([name]) => name) });
})();
