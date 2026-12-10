/* Shared modal dialog for choosing where a shared world is downloaded or where a server's files and backups move. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const stripIpc = error => String(error?.message || error || '').replace(/^Error invoking remote method '[^']+': Error: /, '').trim();

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'unknown';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
  }

  let session = null;

  function setProblem(text, severity = 'error') {
    const node = $('location-dialog-problem');
    if (!text) {
      node.hidden = true;
      node.textContent = '';
      node.classList.remove('notice-warning');
      return;
    }
    node.textContent = text;
    node.classList.toggle('notice-warning', severity === 'warning');
    node.hidden = false;
  }

  function renderDialog() {
    if (!session) return;
    const { mode, info, choice, browsing, browseError } = session;
    const isMove = mode === 'move';
    const reserve = typeof info.reserveBytes === 'number' && Number.isFinite(info.reserveBytes) ? info.reserveBytes : 1024 ** 3;
    const required = isMove
      ? (typeof info.worldBytes === 'number' && Number.isFinite(info.worldBytes) ? info.worldBytes : 0)
      : (typeof info.requiredBytes === 'number' && Number.isFinite(info.requiredBytes) ? info.requiredBytes
        : typeof info.worldBytes === 'number' && Number.isFinite(info.worldBytes) ? info.worldBytes * 2 : 0);

    $('location-dialog-eyebrow').textContent = isMove ? 'MOVE SERVER FILES' : 'SHARED WORLD STORAGE';
    $('location-dialog-title').textContent = isMove
      ? `Move “${info.serverName || 'this server'}”`
      : `Choose where to save “${info.groupName || 'this shared world'}”`;
    $('location-dialog-lead').textContent = isMove
      ? 'Copies this world, its mods, settings and backups to the new folder, checks every file, then deletes the old copy. Java and other files Seed Hosting shares between servers stay where they are.'
      : 'This shared world isn’t on this PC yet. Choose where to save its files and backups, or keep Seed Hosting’s own folder.';

    const sizeBar = $('location-dialog-size');
    if (isMove) {
      sizeBar.hidden = false;
      sizeBar.textContent = typeof info.worldBytes === 'number'
        ? `Total to move: ${formatBytes(info.worldBytes)} (server files and backups)`
        : 'Size will be calculated when moving starts.';
    } else {
      sizeBar.hidden = false;
      sizeBar.textContent = typeof info.worldBytes === 'number'
        ? `World size: ${formatBytes(info.worldBytes)} · Needs about ${formatBytes(required)} on the chosen drive (world and backup copy)`
        : 'World size will be checked when downloading.';
    }

    $('location-choice-label').textContent = isMove ? 'NEW LOCATION' : 'DOWNLOAD LOCATION';
    $('location-confirm').textContent = isMove ? 'Move files here' : 'Download & start';

    let blocked = browsing;
    let problemText = '';
    let problemSeverity = 'error';

    if (choice.kind === 'pick-needed') {
      $('location-choice-badge').textContent = 'Not chosen yet';
      $('location-choice-path').textContent = 'Choose a destination folder below…';
      $('location-choice-free').textContent = 'Currently stored in Seed Hosting’s default folder.';
      blocked = true;
    } else {
      const badgeLabel = choice.kind === 'default'
        ? 'Default folder'
        : choice.kind === 'remembered'
          ? 'Remembered folder'
          : 'Selected folder';
      $('location-choice-badge').textContent = badgeLabel;
      $('location-choice-path').textContent = choice.displayPath || '—';
      $('location-choice-free').textContent = typeof choice.freeBytes === 'number'
        ? `${formatBytes(choice.freeBytes)} free on this drive`
        : 'Free space on this drive could not be read.';
    }

    if (info.blocker) {
      problemText = info.blocker;
      blocked = true;
    } else if (browseError) {
      problemText = browseError;
      blocked = true;
    } else if (choice.kind !== 'pick-needed' && choice.problem) {
      problemText = choice.problem;
      blocked = true;
    } else if (choice.kind !== 'pick-needed' && typeof choice.freeBytes === 'number') {
      if (!isMove && choice.kind === 'default' && choice.freeBytes < required + reserve) {
        // Accepting the default never blocks a shared world: the download checks the drive itself and stops safely.
        problemText = `This drive may not have enough free space (${formatBytes(choice.freeBytes)} free). The download checks again and stops without changing anything if the world doesn’t fit.`;
        problemSeverity = 'warning';
      } else if (choice.freeBytes < required + reserve) {
        problemText = required > 0
          ? `Not enough free space on this drive: needs ${formatBytes(required)} plus ${formatBytes(reserve)} to spare, and only ${formatBytes(choice.freeBytes)} is free. Free up space or choose another drive.`
          : `Not enough free space on this drive: only ${formatBytes(choice.freeBytes)} is free (Seed Hosting keeps ${formatBytes(reserve)} to spare). Choose another drive.`;
        blocked = true;
      } else if (choice.freeBytes < required + reserve * 2) {
        problemText = `Low free space on this drive (${formatBytes(choice.freeBytes)} free). It should fit, but a drive with more room is safer.`;
        problemSeverity = 'warning';
      }
    }

    setProblem(problemText, problemSeverity);
    $('location-use-default').hidden = isMove && info.isDefault === true;
    $('location-use-default').disabled = browsing;
    $('location-browse').disabled = browsing;
    $('location-cancel').disabled = browsing;
    $('location-dialog-close').disabled = browsing;
    $('location-confirm').disabled = blocked;
    $('location-dialog-note').textContent = isMove
      ? 'Your choice is remembered for next time. If Seed Hosting closes during the move, it finishes or undoes it safely the next time it opens.'
      : 'Your choice is remembered for next time. Press “Use default” any time to return to Seed Hosting’s default folder.';
  }

  function finish(result) {
    if (!session) return;
    const { resolve, opener } = session;
    session = null;
    const dialog = $('server-location-dialog');
    if (dialog?.open) dialog.close();
    if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
    resolve(result);
  }

  function bindOnce() {
    const dialog = $('server-location-dialog');
    if (!dialog || dialog.dataset.bound === '1') return;
    dialog.dataset.bound = '1';

    $('location-use-default').addEventListener('click', () => {
      if (!session || session.browsing) return;
      session.browseError = '';
      session.choice = {
        kind: 'default',
        displayPath: session.info.defaultFolder,
        freeBytes: session.info.defaultFreeBytes ?? null,
        problem: null,
        token: null,
      };
      renderDialog();
    });

    $('location-browse').addEventListener('click', async () => {
      if (!session || session.browsing) return;
      session.browsing = true;
      session.browseError = '';
      renderDialog();
      try {
        const picked = await window.seedhost.call('pickServerLocation', { serverId: session.serverId });
        if (!session) return;
        if (picked) {
          session.choice = {
            kind: 'picked',
            displayPath: picked.serverFolder || picked.folder,
            freeBytes: picked.freeBytes ?? null,
            problem: picked.problem ?? null,
            token: picked.token ?? null,
          };
        }
      } catch (error) {
        if (session) session.browseError = stripIpc(error) || 'Could not inspect that folder.';
      } finally {
        if (session) {
          session.browsing = false;
          renderDialog();
        }
      }
    });

    $('location-confirm').addEventListener('click', () => {
      if (!session || session.browsing || $('location-confirm').disabled) return;
      if (session.choice.kind === 'pick-needed') return;
      finish({ confirmed: true, locationToken: session.choice.kind === 'default' ? null : session.choice.token });
    });

    const cancel = () => {
      if (!session || session.browsing) return;
      finish({ confirmed: false, locationToken: undefined });
    };
    $('location-cancel').addEventListener('click', cancel);
    $('location-dialog-close').addEventListener('click', cancel);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      cancel();
    });
  }

  function openDialog(mode, info, serverId, options = {}) {
    bindOnce();
    const dialog = $('server-location-dialog');
    if (!dialog) return Promise.resolve({ confirmed: false, locationToken: undefined });
    if (session) finish({ confirmed: false, locationToken: undefined });

    const last = info?.last && typeof info.last.folder === 'string' ? info.last : null;
    let initialChoice;
    if (mode === 'shared') {
      if (last && !last.problem && last.token) {
        initialChoice = { kind: 'remembered', displayPath: last.serverFolder || last.folder, freeBytes: last.freeBytes ?? null, problem: null, token: last.token };
      } else {
        initialChoice = { kind: 'default', displayPath: info.defaultFolder, freeBytes: info.defaultFreeBytes ?? null, problem: null, token: null };
      }
    } else if (options.preferDefault === true && !info.isDefault) {
      initialChoice = { kind: 'default', displayPath: info.defaultFolder, freeBytes: info.defaultFreeBytes ?? null, problem: null, token: null };
    } else {
      if (last && !last.problem && last.token) {
        initialChoice = { kind: 'remembered', displayPath: last.serverFolder || last.folder, freeBytes: last.freeBytes ?? null, problem: null, token: last.token };
      } else if (!info.isDefault) {
        initialChoice = { kind: 'default', displayPath: info.defaultFolder, freeBytes: info.defaultFreeBytes ?? null, problem: null, token: null };
      } else {
        initialChoice = { kind: 'pick-needed', displayPath: '', freeBytes: null, problem: null, token: null };
      }
    }

    return new Promise(resolve => {
      session = { mode, info, serverId, choice: initialChoice, browsing: false, browseError: '', resolve, opener: document.activeElement };
      renderDialog();
      dialog.showModal();
      const focusTarget = $('location-confirm').disabled ? $('location-browse') : $('location-confirm');
      focusTarget.focus();
    });
  }

  window.seedLocationDialog = Object.freeze({
    formatBytes,
    chooseForShared: info => openDialog('shared', info, null),
    chooseForMove: (info, serverId, options) => openDialog('move', info, serverId, options ?? {}),
  });
})();
