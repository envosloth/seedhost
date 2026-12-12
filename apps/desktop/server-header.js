/* World header photo cropper (64x64 Minecraft server-icon.png) and top-right public address bubble.
   Uses only validated PNG data URLs from the main process; never touches Node or the filesystem. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const validIcon = u => typeof u === 'string' && u.length < 200000 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(u);
  const validAddr = v => typeof v === 'string' && v.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(v);
  const ONLINE_STATES = new Set(['reachable', 'live', 'verified', 'reserved', 'ready', 'ok', 'running']);
  const STARTING_STATES = new Set(['downloading', 'awaiting-approval', 'starting', 'connecting', 'verifying', 'checking', 'creating', 'pending']);
  function keepOnlinePhase(k) {
    if (!k || k.mode === 'off') return null;
    if (!k.keptByThisPc && !k.addressPhase && !validAddr(k.address)) return null;
    if (k.addressPhase === 'online' || k.addressPhase === 'setup' || k.addressPhase === 'needs-setup' || k.addressPhase === 'error') return k.addressPhase;
    if (ONLINE_STATES.has(k.addressState) && validAddr(k.address)) return 'online';
    if (k.addressState === 'error') return 'error';
    if (k.addressState === 'off' || k.addressState === 'none') return 'needs-setup';
    if (STARTING_STATES.has(k.addressState)) return 'setup';
    return k.keptByThisPc ? 'needs-setup' : null;
  }
  const UNREADABLE = 'Choose a PNG, JPEG or WebP picture.';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function paintIcon(container, iconUrl, fallbackHtml) {
    if (!container) return container;
    if (validIcon(iconUrl)) {
      const existing = container.querySelector('img.server-photo-img');
      if (existing && existing.getAttribute('src') === iconUrl) return container;
      const img = document.createElement('img');
      img.className = 'server-photo-img';
      img.alt = '';
      img.src = iconUrl;
      container.replaceChildren(img);
      container.classList.add('has-photo');
    } else {
      if (container.classList.contains('has-photo') || !container.firstElementChild) {
        container.classList.remove('has-photo');
        container.innerHTML = fallbackHtml;
      }
    }
    return container;
  }

  // ---- Top-right address bubble ----
  let lastCtx = null;
  let copiedUntil = 0;
  let copiedTimer = null;

  function addressInfo(ctx) {
    const state = ctx?.state, server = state?.server;
    if (!server) return { address: null, stateName: 'not-set', label: 'Not set up', display: 'No public address' };
    const entry = Array.isArray(state.servers) ? state.servers.find(s => s.id === server.id) ?? null : null;
    if (state.addressHealth?.deleted?.some(row => row.serverId === server.id)) return { address: null, stateName: 'not-set', label: 'Not set up', display: 'Address removed' };
    const raw = entry?.publicJoinAddress;
    const record = raw && typeof raw === 'object' && raw.source === 'playit' && raw.targetServerId === entry.id && validAddr(raw.address)
      ? { address: raw.address.trim(), reachability: raw.reachability === 'verified' ? 'verified' : 'unverified', shared: raw.shared === true, hosting: raw.hosting === true, needsSetup: raw.needsSetup === true }
      : null;
    const remote = Boolean(entry?.group && entry?.ownership?.owner && entry.ownership.owner !== state.deviceId);
    const hostedBy = ctx.hostedBy || null;
    let hostAddress = null;
    try { hostAddress = hostedBy ? window.seedHosting?.currentStats?.(server.id)?.reply?.endpoint?.address ?? null : null; } catch { hostAddress = null; }
    const k = ctx.keepOnline;
    const kept = Boolean(server.group && k && k.mode !== 'off');
    const keptHere = Boolean(kept && k.keptByThisPc);
    const keepPhase = kept ? keepOnlinePhase(k) : null;
    const keepAddr = kept && validAddr(k.address) ? k.address.trim() : null;
    const usableRecord = remote && !record?.shared ? null : record;
    const shown = keepAddr || (!usableRecord?.needsSetup ? usableRecord?.address : null) || (validAddr(hostAddress) ? hostAddress.trim() : null);
    const pub = ctx.publicStatus;
    if (!shown) {
      if (kept && keepPhase) {
        if (keepPhase === 'setup') return { address: null, stateName: 'starting', label: 'Starting', display: 'Setting up address…', openTarget: 'peers' };
        if (keepPhase === 'error') return { address: null, stateName: 'problem', label: 'Offline', display: 'Group address offline', openTarget: 'peers' };
        return { address: null, stateName: 'problem', label: keptHere ? 'Needs setup' : 'Offline', display: keptHere ? 'Set up group address' : 'Group address offline', openTarget: 'peers' };
      }
      if (usableRecord?.needsSetup) {
        return { address: null, stateName: 'problem', label: 'Offline', display: 'Group address offline', openTarget: kept ? 'peers' : 'tunnels' };
      }
      const settingUp = Boolean(!server.group && pub && STARTING_STATES.has(pub.state));
      return settingUp
        ? { address: null, stateName: 'starting', label: 'Starting', display: 'Setting up address…', openTarget: 'tunnels' }
        : { address: null, stateName: 'not-set', label: 'Not set up', display: 'No public address', openTarget: kept ? 'peers' : 'tunnels' };
    }
    if (kept && k.online === false) {
      return { address: shown || null, stateName: 'problem', label: 'Offline', display: shown || 'Group address offline', openTarget: 'peers' };
    }
    if (keepAddr && (keepPhase === 'error' || keepPhase === 'needs-setup')) {
      return { address: shown, stateName: 'problem', label: 'Offline', display: shown, openTarget: 'peers' };
    }
    const isOnline = Boolean(
      usableRecord?.reachability === 'verified'
      || (hostedBy && validAddr(hostAddress))
      || (keepAddr && keepPhase === 'online')
      || (!server.group && pub && ONLINE_STATES.has(pub.state))
    );
    const isStarting = !isOnline && Boolean(
      server.state === 'starting'
      || (usableRecord?.shared && usableRecord?.hosting)
      || (keepAddr && keepPhase === 'setup')
      || (!server.group && server.state === 'running' && pub && STARTING_STATES.has(pub.state))
    );
    const stateName = isOnline ? 'online' : isStarting ? 'starting' : 'offline';
    const label = isOnline ? 'Online' : isStarting ? 'Starting' : 'Offline';
    return { address: shown, stateName, label, display: shown, openTarget: kept ? 'peers' : 'tunnels' };
  }

  function renderAddressBubble(ctx = lastCtx) {
    const bubble = $('header-address-bubble');
    if (!bubble || !ctx) return;
    const server = ctx.state?.server;
    bubble.hidden = !server;
    if (!server) return;
    const info = addressInfo(ctx);
    const copied = Boolean(info.address && Date.now() < copiedUntil);
    bubble.dataset.state = info.stateName;
    bubble.dataset.address = info.address || '';
    bubble.dataset.openTarget = info.openTarget || 'tunnels';
    const hint = info.address ? 'Click to copy address' : info.openTarget === 'peers' ? 'Click to open Sharing → Group' : 'Click to set up a public address';
    bubble.dataset.hint = hint;
    bubble.removeAttribute('title');
    bubble.setAttribute('aria-label', info.address ? `${info.address}, ${info.label}. Click to copy.` : `Public address ${info.label}. Open ${info.openTarget === 'peers' ? 'Group' : 'Addresses'}.`);
    bubble.classList.toggle('is-copied', copied);
    const val = $('header-address-value'), st = $('header-address-status');
    if (val) { val.textContent = info.display; val.classList.toggle('is-missing', !info.address); }
    if (st) st.textContent = copied ? 'Copied' : info.label;
  }

  // ---- Server photo dialog + draggable square cropper ----
  let crop = null; // { bitmap, drawX, drawY, drawW, drawH, x, y, side } in canvas px
  let photoBusy = false;
  let photoServerId = null;

  function setPhotoFeedback(text, isError = false) {
    const el = $('server-photo-feedback');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-error', Boolean(text && isError));
  }

  function closeCropper() {
    crop?.bitmap?.close?.();
    crop = null;
    if ($('server-photo-cropper')) $('server-photo-cropper').hidden = true;
  }

  function initCropGeometry(canvas, bitmap) {
    const pad = 10, avail = canvas.width - pad * 2;
    const scale = Math.min(avail / bitmap.width, avail / bitmap.height);
    const drawW = bitmap.width * scale, drawH = bitmap.height * scale;
    const drawX = (canvas.width - drawW) / 2, drawY = (canvas.height - drawH) / 2;
    const side = Math.min(drawW, drawH);
    crop = { bitmap, drawX, drawY, drawW, drawH, side, x: drawX + (drawW - side) / 2, y: drawY + (drawH - side) / 2 };
  }

  function clampCrop() {
    if (!crop) return;
    const maxSide = Math.min(crop.drawW, crop.drawH);
    crop.side = clamp(crop.side, Math.max(24, maxSide * 0.25), maxSide);
    crop.x = clamp(crop.x, crop.drawX, crop.drawX + crop.drawW - crop.side);
    crop.y = clamp(crop.y, crop.drawY, crop.drawY + crop.drawH - crop.side);
  }

  function drawCropper() {
    const canvas = $('server-photo-canvas');
    if (!canvas || !crop) return;
    clampCrop();
    const x = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
    x.clearRect(0, 0, w, h);
    x.fillStyle = '#14171c';
    x.fillRect(0, 0, w, h);
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(crop.bitmap, crop.drawX, crop.drawY, crop.drawW, crop.drawH);
    // Dim outside the square selection.
    x.fillStyle = 'rgba(0, 0, 0, 0.58)';
    x.fillRect(0, 0, w, crop.y);
    x.fillRect(0, crop.y + crop.side, w, h - (crop.y + crop.side));
    x.fillRect(0, crop.y, crop.x, crop.side);
    x.fillRect(crop.x + crop.side, crop.y, w - (crop.x + crop.side), crop.side);
    // Crisp square frame + rule-of-thirds guides.
    x.strokeStyle = '#3ecf8e';
    x.lineWidth = 2;
    x.strokeRect(crop.x + 1, crop.y + 1, crop.side - 2, crop.side - 2);
    x.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    x.lineWidth = 1;
    for (const f of [1 / 3, 2 / 3]) {
      x.beginPath(); x.moveTo(crop.x + crop.side * f, crop.y); x.lineTo(crop.x + crop.side * f, crop.y + crop.side); x.stroke();
      x.beginPath(); x.moveTo(crop.x, crop.y + crop.side * f); x.lineTo(crop.x + crop.side, crop.y + crop.side * f); x.stroke();
    }
  }

  async function encode64Png() {
    if (!crop) throw new Error('Choose a photo first.');
    const scaleX = crop.bitmap.width / crop.drawW, scaleY = crop.bitmap.height / crop.drawH;
    const sx = clamp((crop.x - crop.drawX) * scaleX, 0, crop.bitmap.width - 1);
    const sy = clamp((crop.y - crop.drawY) * scaleY, 0, crop.bitmap.height - 1);
    const sw = clamp(crop.side * scaleX, 1, crop.bitmap.width - sx);
    const sh = clamp(crop.side * scaleY, 1, crop.bitmap.height - sy);
    const out = document.createElement('canvas');
    out.width = 64; out.height = 64;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(crop.bitmap, sx, sy, sw, sh, 0, 0, 64, 64);
    const blob = await new Promise(resolve => out.toBlob(resolve, 'image/png'));
    if (!blob || blob.size > 128 * 1024) throw new Error('That photo could not be saved as a 64 × 64 PNG.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }

  function renderPhotoUi() {
    const server = lastCtx?.state?.server;
    const trigger = $('server-photo-trigger');
    if (trigger) {
      const slot = trigger.querySelector('.server-photo-slot') || trigger;
      paintIcon(slot, server?.icon ?? null, '<svg class="icon" aria-hidden="true"><use href="#i-cube"/></svg>');
      const canEdit = Boolean(lastCtx?.canEditPhoto) && !lastCtx?.blocked;
      const hint = !server ? ''
        : canEdit ? 'Click to set server photo'
        : lastCtx?.photoBlockReason || 'Stop the server to change its photo';
      trigger.disabled = !canEdit;
      trigger.dataset.hint = hint;
      trigger.title = hint;
      trigger.setAttribute('aria-label', server?.icon ? 'Change server photo' : 'Set server photo');
    }
    const dialog = $('server-photo-dialog');
    if (dialog?.open) {
      if (!server || server.id !== photoServerId) { closeCropper(); dialog.close(); return; }
      paintIcon($('server-photo-preview'), server.icon ?? null, '<svg class="icon" aria-hidden="true"><use href="#i-cube"/></svg>');
      const canEdit = Boolean(lastCtx?.canEditPhoto) && !lastCtx?.blocked && !photoBusy;
      $('server-photo-choose').disabled = !canEdit;
      $('server-photo-choose').textContent = server.icon ? 'Change photo' : 'Upload photo';
      $('server-photo-remove').hidden = !server.icon;
      $('server-photo-remove').disabled = !canEdit;
      $('server-photo-save').disabled = !canEdit || !crop;
      $('server-photo-crop-size').disabled = !canEdit || !crop;
      $('server-photo-cancel').disabled = photoBusy;
    }
  }

  function openPhotoDialog() {
    const server = lastCtx?.state?.server, dialog = $('server-photo-dialog');
    if (!server || !dialog || !lastCtx?.canEditPhoto || lastCtx?.blocked) return;
    photoServerId = server.id;
    closeCropper();
    setPhotoFeedback('');
    if (!dialog.open) dialog.showModal();
    renderPhotoUi();
    $('server-photo-choose')?.focus();
  }

  function bind() {
    const bubble = $('header-address-bubble');
    bubble?.addEventListener('click', async () => {
      const address = bubble.dataset.address;
      if (!address) { window.seedDashboard?.selectPage(bubble.dataset.openTarget === 'peers' ? 'peers' : 'tunnels', true); return; }
      try {
        await navigator.clipboard.writeText(address);
        copiedUntil = Date.now() + 1500;
        renderAddressBubble();
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => { copiedUntil = 0; renderAddressBubble(); }, 1550);
        window.seedToast?.('Join address copied', 'success');
      } catch {
        window.seedToast?.('Couldn’t copy the address.', 'error');
      }
    });

    $('server-photo-trigger')?.addEventListener('click', openPhotoDialog);
    $('server-photo-close')?.addEventListener('click', () => { if (!photoBusy) { closeCropper(); $('server-photo-dialog')?.close(); } });
    $('server-photo-dialog')?.addEventListener('close', () => { if (!photoBusy) { closeCropper(); setPhotoFeedback(''); } });
    $('server-photo-choose')?.addEventListener('click', () => { if (!$('server-photo-choose').disabled) $('server-photo-file')?.click(); });

    $('server-photo-file')?.addEventListener('change', async () => {
      const input = $('server-photo-file'), file = input.files?.[0];
      input.value = '';
      if (!file || photoBusy) return;
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setPhotoFeedback(UNREADABLE, true); return; }
      if (file.size > 25 * 1024 * 1024) { setPhotoFeedback('Choose a picture under 25 MB.', true); return; }
      let bitmap;
      try { bitmap = await createImageBitmap(file); } catch { setPhotoFeedback(UNREADABLE, true); return; }
      if (bitmap.width < 16 || bitmap.height < 16) { bitmap.close(); setPhotoFeedback('Choose a picture at least 16 × 16 pixels.', true); return; }
      closeCropper();
      const canvas = $('server-photo-canvas');
      initCropGeometry(canvas, bitmap);
      $('server-photo-crop-size').value = '100';
      $('server-photo-cropper').hidden = false;
      setPhotoFeedback('');
      drawCropper();
      renderPhotoUi();
      canvas.focus();
    });

    $('server-photo-crop-size')?.addEventListener('input', () => {
      if (!crop) return;
      const pct = clamp(Number($('server-photo-crop-size').value) || 100, 25, 100) / 100;
      const cx = crop.x + crop.side / 2, cy = crop.y + crop.side / 2;
      crop.side = Math.min(crop.drawW, crop.drawH) * pct;
      crop.x = cx - crop.side / 2; crop.y = cy - crop.side / 2;
      drawCropper();
    });

    const canvas = $('server-photo-canvas');
    let drag = null;
    canvas?.addEventListener('pointerdown', event => {
      if (!crop || photoBusy) return;
      drag = { x: event.clientX, y: event.clientY };
      canvas.setPointerCapture?.(event.pointerId);
    });
    canvas?.addEventListener('pointermove', event => {
      if (!drag || !crop) return;
      const box = canvas.getBoundingClientRect();
      const scaleX = canvas.width / Math.max(box.width, 1), scaleY = canvas.height / Math.max(box.height, 1);
      crop.x += (event.clientX - drag.x) * scaleX;
      crop.y += (event.clientY - drag.y) * scaleY;
      drag = { x: event.clientX, y: event.clientY };
      drawCropper();
    });
    const stopDrag = () => { drag = null; };
    canvas?.addEventListener('pointerup', stopDrag);
    canvas?.addEventListener('pointercancel', stopDrag);
    canvas?.addEventListener('keydown', event => {
      const step = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -6], ArrowDown: [0, 6] }[event.key];
      if (!step || !crop) return;
      event.preventDefault();
      crop.x += step[0]; crop.y += step[1];
      drawCropper();
    });

    $('server-photo-cancel')?.addEventListener('click', () => { if (!photoBusy) { closeCropper(); setPhotoFeedback(''); renderPhotoUi(); } });
    $('server-photo-save')?.addEventListener('click', async () => {
      if (!crop || photoBusy || !lastCtx?.runAction || !photoServerId) return;
      photoBusy = true; setPhotoFeedback('Saving server photo…'); renderPhotoUi();
      try {
        const data = await encode64Png();
        const ok = await lastCtx.runAction('setServerIcon', { id: photoServerId, data }, () => {
          closeCropper();
          $('server-photo-dialog')?.close();
          window.seedToast?.('Server photo saved', 'success');
        }, reason => setPhotoFeedback(reason, true));
        if (!ok && !$('server-photo-feedback').textContent) setPhotoFeedback('Couldn’t save server photo.', true);
      } catch (e) {
        setPhotoFeedback(String(e?.message || e), true);
      } finally { photoBusy = false; renderPhotoUi(); }
    });
    $('server-photo-remove')?.addEventListener('click', async () => {
      if (photoBusy || !lastCtx?.runAction || !photoServerId) return;
      photoBusy = true; setPhotoFeedback('Removing server photo…'); renderPhotoUi();
      try {
        await lastCtx.runAction('setServerIcon', { id: photoServerId, data: null }, () => {
          closeCropper();
          $('server-photo-dialog')?.close();
          window.seedToast?.('Server photo removed', 'success');
        }, reason => setPhotoFeedback(reason, true));
      } finally { photoBusy = false; renderPhotoUi(); }
    });

    window.addEventListener('seedhost-host-stats', () => renderAddressBubble());
  }

  function sync(ctx) {
    lastCtx = ctx;
    renderPhotoUi();
    renderAddressBubble(ctx);
  }

  bind();
  function refreshAddress(nextKeepOnline) {
    if (arguments.length > 0 && lastCtx) lastCtx = { ...lastCtx, keepOnline: nextKeepOnline };
    renderAddressBubble();
  }
  window.seedServerHeader = Object.freeze({ sync, paintIcon, refreshAddress, openPhotoDialog });
})();
