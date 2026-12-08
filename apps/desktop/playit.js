(() => {
  const $ = id => document.getElementById(id);
  let busy = false, connected = false, address = '';
  function display(result) {
    connected = result?.connected === true;
    address = typeof result?.address === 'string' ? result.address : '';
    $('playit-address').textContent = address;
    $('playit-status').textContent = result?.detail || 'Not checked.';
    controls();
  }
  function controls() {
    for (const id of ['playit-connect','playit-check','playit-create','playit-disconnect','playit-setup']) $(id).disabled = busy;
    $('playit-create').disabled = busy || !connected;
    $('playit-disconnect').disabled = busy || !connected;
    $('playit-copy').disabled = busy || !address;
  }
  async function action(method, foreground = true) {
    if (busy) return;
    busy = true; controls();
    const finishLoading = foreground ? window.seedLoading?.begin(method === 'playitCheck' ? 'Checking the public address…' : 'Setting up the public address…') : null;
    if (method !== 'playitSetup') { address = ''; $('playit-address').textContent = ''; $('playit-status').textContent = 'Checking…'; }
    try {
      const r = await window.seedhost.call(method);
      if (r) display(r);
      else if (method !== 'playitSetup') display(await window.seedhost.call('playitStatus'));
    } catch { display({connected,detail:'Could not complete playit setup. Check the agent and try again.'}); }
    finally { finishLoading?.(); busy = false; controls(); }
  }
  for (const [id,method] of [['playit-connect','playitImport'],['playit-check','playitCheck'],['playit-create','playitCreate'],['playit-disconnect','playitDisconnect'],['playit-setup','playitSetup']]) $(id).addEventListener('click',()=>action(method));
  $('playit-copy').addEventListener('click',async()=>{
    if(!address || busy)return;
    try { await navigator.clipboard.writeText(address); $('playit-status').textContent = 'Address copied. Share it with your Minecraft Java friends.'; }
    catch { $('playit-status').textContent = 'Select the address above and copy it manually.'; }
  });
  // A hosting group has ONE public address. The owner approves the group's own playit agent here once; after that
  // whoever holds the hosting lease publishes the address from their own PC, and every member sees the same name.
  const groupButton = $('group-address-setup'), groupStatus = $('group-address-status'), groupValue = $('group-address-value');
  async function showGroupAddress() {
    if (!groupStatus) return;
    try {
      const live = await window.seedhost.call('getState');
      const row = Array.isArray(live?.servers) ? live.servers.find(entry => entry.active) : null;
      if (!row?.group) { groupStatus.textContent = 'This world is not part of a hosting group.'; groupValue.textContent = ''; groupButton.hidden = true; return; }
      groupButton.hidden = false;
      const shared = row.publicJoinAddress;
      groupValue.textContent = shared?.address ?? '';
      groupStatus.textContent = !shared ? 'No public address is shared with this group yet.'
        : shared.reachability === 'verified' ? 'Live from the PC that is hosting right now.'
        : 'Reserved for this group: it answers whenever someone is hosting.';
    } catch { /* a state read failure never blocks the rest of the panel */ }
  }
  if (groupButton) {
    groupButton.addEventListener('click', async () => {
      if (groupButton.disabled) return;
      groupButton.disabled = true;
      groupStatus.textContent = 'Approving the group’s own playit agent…';
      try {
        const result = await window.seedhost.call('groupAddressSetup');
        groupStatus.textContent = result?.address ? 'Shared with the whole group: ' + result.address : (result?.detail || 'Set up.');
        groupValue.textContent = result?.address ?? '';
      } catch (error) { groupStatus.textContent = String(error?.message || error).replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 240); }
      finally { groupButton.disabled = false; }
    });
    if (typeof window.addEventListener === 'function') window.addEventListener('focus', () => { void showGroupAddress(); });
    void showGroupAddress();
  }
  void action('playitStatus', false);
  // Clear stale reachability on each check; do not connect externally until opted in.
  setInterval(()=>{if(connected&&!busy)void action('playitCheck', false);},60000);
})();
