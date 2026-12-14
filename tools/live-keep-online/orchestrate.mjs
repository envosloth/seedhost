// Orchestrates the live "keep this group online" proof: owner + friend on this Windows PC, the always-on PC on the
// Omarchy mini PC. Everything between the machines goes through the live account directory (this PC reaches it over
// the public internet, forced). Synthetic servers only; playit faked (no agents created).
// Run from this PC (see docs/always-on.md, "Live proof"):
//   AO_DIRECTORY="$(cat apps/desktop/public-account-service.json)" AO_FORCE_PUBLIC=<directory's public IP> AO_MINI_SSH=<user@mini-pc> \
//   TMPDIR=<scratch> node tools/live-keep-online/orchestrate.mjs
// after copying this build's dist/, tools/fake-java-server.mjs, package.json and agent.mjs to the mini PC's
// ~/.cache/hermes-ao (app/ + agent.mjs, node_modules linked from its installed Seed Hosting). Paths below are this rig's.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
const DIRECTORY = process.env.AO_DIRECTORY;
// ssh destination of the always-on mini PC, for example user@100.x.y.z (kept out of the repo).
const MINI_SSH = process.env.AO_MINI_SSH;
if (!MINI_SSH) throw new Error('Set AO_MINI_SSH to the mini PC ssh destination (user@host)');
function agent(command, args, env) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiters = new Map(); let next = 1; let ready;
  const readyP = new Promise(r => { ready = r; });
  createInterface({ input: child.stdout }).on('line', line => {
    let msg; try { msg = JSON.parse(line); } catch { console.log('[agent] ' + line); return; }
    if (msg.id === 0) return ready(msg.value);
    const w = waiters.get(msg.id); waiters.delete(msg.id);
    if (msg.ok) w.resolve(msg.value); else w.reject(new Error(msg.error));
  });
  return { ready: readyP, call(op, args = {}) { const id = next++; child.stdin.write(JSON.stringify({ id, op, args }) + '\n'); return new Promise((resolve, reject) => waiters.set(id, { resolve, reject })); }, end() { child.stdin.end(); return new Promise(r => child.on('exit', r)); } };
}
const t0 = Date.now();
const log = (label, value) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1)}s ${label}: ${JSON.stringify(value)}`);
const results = [];
const check = (what, ok, detail) => { results.push({ what, ok }); log(ok ? 'PASS ' + what : 'FAIL ' + what, detail ?? ''); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const mini = agent('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', MINI_SSH,
  `cd ~/.cache/hermes-ao && SEEDHOST_BASE=$HOME/.cache/hermes-ao/app AO_SCRATCH=$HOME/.cache/hermes-ao/scratch AO_DIRECTORY='${DIRECTORY}' node agent.mjs mini`]);
const win = agent(process.execPath, [new URL('./agent.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'windows'],
  { SEEDHOST_BASE: new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), AO_SCRATCH: (process.env.TMPDIR ?? '.') + '/ao-live-run', AO_FORCE_PUBLIC: process.env.AO_FORCE_PUBLIC ?? '' });
try {
  log('mini PC agent', await mini.ready); log('this PC agent', await win.ready);
  const owner = await win.call('open', { name: 'Angel' }); await win.call('open', { name: 'pugsy' }); const m = await mini.call('open', { name: 'Mini PC' });
  const port = await win.call('freePort');
  const { pin, digest: d0 } = await win.call('createGroup', { name: 'Angel', groupName: 'Live always-on test', port });
  log('owner (this PC) created the group and shared a 16 MB world', { group: pin.slice(0, 8), digest: d0 });
  log('owner status after the upgrade decision', await win.call('status', { name: 'Angel', pin }));
  await mini.call('join', { name: 'Mini PC', code: await win.call('invite', { name: 'Angel' }), display: 'Mini PC' });
  await win.call('join', { name: 'pugsy', code: await win.call('invite', { name: 'Angel' }), display: 'pugsy' });
  log('mini PC and pugsy joined (mini PC across the directory)', true);

  // ---- One switch on the mini PC; the owner allows; the group moves there.
  const noJava = await mini.call('set', { name: 'Mini PC', pin, mode: 'address' });
  check('mini PC asks to keep the group online and waits for the owner', noJava.ok && noJava.status.waitingForOwner, noJava);
  const ownerView = await win.call('status', { name: 'Angel', pin });
  check('the owner sees the request', ownerView.request?.deviceName === 'Mini PC', ownerView.request);
  await win.call('approve', { name: 'Angel', pin, device: ownerView.request.device });
  let moved = 'idle'; for (let i = 0; i < 6 && moved !== 'moved'; i++) { moved = await mini.call('tick', { name: 'Mini PC' }); if (moved !== 'moved') await sleep(3000); }
  check('the group moved to the mini PC by itself', moved === 'moved', moved);
  const miniStatus = await mini.call('status', { name: 'Mini PC', pin });
  check('the mini PC keeps the group online (Address + hand-offs) with the address on its own agent', miniStatus.keptByThisPc && miniStatus.mode === 'address' && !!miniStatus.address, miniStatus);
  const away = await win.call('movedAway', { name: 'Angel', pin });
  check('the owner PC recorded the move as done and no longer serves the group', away.length > 0 && away.every(g => g.movedTo?.done), away);
  log('every member sees who keeps it online', { pugsy: (await win.call('status', { name: 'pugsy', pin })).keptBy, owner: (await win.call('status', { name: 'Angel', pin })).keptBy });

  // ---- Mode A: owner hosts and edits, goes offline; pugsy starts with the latest world.
  log('nobody hosting: the group address answers', await mini.call('probe', { name: 'Mini PC', pin }));
  const ownerStart = await win.call('start', { name: 'Angel', pin }); log('owner presses Start', ownerStart);
  await win.call('echo', { port, label: 'angel-pc' });
  let probe; for (let i = 0; i < 10; i++) { probe = await mini.call('probe', { name: 'Mini PC', pin }); if (probe.play.includes('angel-pc')) break; await sleep(1500); }
  check('the group address reaches the owner while the owner hosts', probe.play === 'angel-pc:hello-from-player', probe);
  const dEdit = await win.call('edit', { name: 'Angel', text: 'owner built a tower' });
  log('owner stops', await win.call('stop', { name: 'Angel' })); await win.call('closeEcho');
  log('the world now rests on the mini PC', await mini.call('state', { name: 'Mini PC' }).catch(e => String(e.message).slice(0, 100)));
  await win.call('closePc', { name: 'Angel' }); log('owner PC goes offline', true);
  const idle = await mini.call('probe', { name: 'Mini PC', pin });
  check('nobody hosting: the address says so (server list)', /nobody is hosting|Nobody is hosting/i.test(idle.ping), idle);
  const friendStart = await win.call('start', { name: 'pugsy', pin });
  check('pugsy starts with the owner offline and gets the latest world', friendStart.started && friendStart.digest === dEdit, { friendStart, expected: dEdit });
  await win.call('echo', { port, label: 'pugsy-pc' });
  for (let i = 0; i < 10; i++) { probe = await mini.call('probe', { name: 'Mini PC', pin }); if (probe.play.includes('pugsy-pc')) break; await sleep(1500); }
  check('the same address now reaches pugsy', probe.play === 'pugsy-pc:hello-from-player', probe);
  const dFriend = await win.call('edit', { name: 'pugsy', text: 'pugsy planted a farm' });
  log('pugsy stops (hands back)', await win.call('stop', { name: 'pugsy' })); await win.call('closeEcho');
  await sleep(8000);
  check('Address + hand-offs never runs the world on the mini PC', (await mini.call('state', { name: 'Mini PC' }).catch(() => ({ state: null }))).state !== 'running');

  // ---- Mode B: the mini PC runs the world when nobody else does.
  const toServer = await mini.call('set', { name: 'Mini PC', pin, mode: 'server' });
  check('switch to Address + server on the mini PC', toServer.ok && toServer.status.mode === 'server', toServer);
  const running = await mini.call('waitState', { name: 'Mini PC', want: 'running', ms: 90000 });
  check('the mini PC runs the world itself, with pugsy\'s latest edits', running.state === 'running' && running.digest === dFriend, { running, expected: dFriend });
  await mini.call('echo', { port, label: 'mini-pc' });
  for (let i = 0; i < 10; i++) { probe = await mini.call('probe', { name: 'Mini PC', pin }); if (probe.play.includes('mini-pc')) break; await sleep(1500); }
  check('the group address reaches the world on the mini PC', probe.play === 'mini-pc:hello-from-player', probe);
  const dMini = await mini.call('edit', { name: 'Mini PC', text: 'a player on the mini PC dug a mine' });
  const yieldStart = await win.call('start', { name: 'pugsy', pin });
  check('pugsy presses Start: hosting moves to pugsy with the mini PC\'s latest world', yieldStart.started && yieldStart.digest === dMini, { yieldStart, expected: dMini });
  check('the mini PC stopped its own copy', (await mini.call('state', { name: 'Mini PC' })).state !== 'running');
  await mini.call('closeEcho');
  await win.call('echo', { port, label: 'pugsy-pc' });
  for (let i = 0; i < 10; i++) { probe = await mini.call('probe', { name: 'Mini PC', pin }); if (probe.play.includes('pugsy-pc')) break; await sleep(1500); }
  check('the address follows to pugsy', probe.play === 'pugsy-pc:hello-from-player', probe);
  const dFriend2 = await win.call('edit', { name: 'pugsy', text: 'pugsy built a bridge' });
  log('pugsy stops', await win.call('stop', { name: 'pugsy' })); await win.call('closeEcho');
  const again = await mini.call('waitState', { name: 'Mini PC', want: 'running', ms: 90000 });
  check('the mini PC runs the world again, with pugsy\'s edits', again.state === 'running' && again.digest === dFriend2, { again, expected: dFriend2 });
  const busy = await win.call('start', { name: 'pugsy', pin }); // A repeat: Start again right away moves it once more.
  check('pugsy can take it over again straight away', busy.started && busy.digest === dFriend2, busy);
  if (busy.started) log('pugsy stops', await win.call('stop', { name: 'pugsy' }));
  const again2 = await mini.call('waitState', { name: 'Mini PC', want: 'running', ms: 90000 });
  check('and the mini PC picks it up again after', again2.state === 'running' && again2.digest === dFriend2, again2);

  // ---- Back to Address + hand-offs: the mini PC stops the world it ran by itself and stores it.
  await mini.call('set', { name: 'Mini PC', pin, mode: 'address' });
  const parked = await mini.call('waitState', { name: 'Mini PC', want: 'offline', ms: 60000 });
  check('back to Address + hand-offs: the mini PC stops running the world', parked.state === 'offline' && parked.digest === dFriend2, parked);
  // ---- The always-on PC goes offline (Seed Hosting closed there), then comes back.
  await mini.call('closePc', { name: 'Mini PC' });
  const offline = await win.call('start', { name: 'pugsy', pin });
  check('always-on PC offline: Start says so clearly', !offline.started && /offline right now/i.test(offline.error), offline);
  await mini.call('reopenPc', { name: 'Mini PC' });
  let back;
  for (let i = 0; i < 8; i++) { back = await win.call('start', { name: 'pugsy', pin }); if (back.started) break; await sleep(4000); }
  check('once it is back, pugsy starts again with the latest world', back.started && back.digest === dFriend2, back);
  if (back.started) log('pugsy stops', await win.call('stop', { name: 'pugsy' }));
  log('mini PC still keeps the group online after its restart', await mini.call('status', { name: 'Mini PC', pin }));
  log('keep-online logs (mini PC)', await mini.call('logs'));
  log('keep-online logs (this PC)', await win.call('logs'));
} catch (error) { results.push({ what: 'run', ok: false }); console.log('ERROR ' + (error.stack ?? error)); }
finally {
  await Promise.all([win.end(), mini.end()]);
  const failed = results.filter(r => !r.ok);
  console.log(`LIVE RESULT: ${failed.length ? 'FAIL' : 'PASS'} (${results.length - failed.length}/${results.length} checks)`);
  for (const f of failed) console.log('  failed: ' + f.what);
}
