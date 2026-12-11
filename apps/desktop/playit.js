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
  const groupSection = $('group-address'), groupButton = $('group-address-setup'), groupStatus = $('group-address-status'), groupValue = $('group-address-value');
  // playit turned the group's agent off for the account's agent limit: the way out is playit's own Agents page.
  const groupAgents = $('group-address-agents');
  const overLimit = text => typeof text === 'string' && /more agents than its plan allows|over the agent limit|AgentDisabledOverLimit/i.test(text);
  const showAgentsButton = text => { if (groupAgents) groupAgents.hidden = !overLimit(text); };
  let groupNotice = null; // { serverId, text }: the last setup error stays until another world is opened or it is retried.
  let groupWorking = false;
  const GROUP_BUTTON_TEXT = 'Set up the group’s address…';
  const GROUP_AGAIN_TEXT = 'Set up the group’s address again…';
  const GROUP_GONE_TEXT = 'The group’s address stopped working: its playit agent or tunnel was deleted on playit.gg. The group owner can set it up again.';
  const GROUP_WORKING_TEXT = 'A playit.gg window opened: sign in, then press Create agent. Seed Hosting finishes the rest by itself (about a minute) and says Done here.';
  // Drawn from every state read (and again when renderer.js learns whether this PC owns the group), so the section
  // follows the open world straight away; it is hidden for a world that is not in a hosting group.
  async function showGroupAddress(given) {
    if (!groupStatus || !groupSection) return;
    try {
      const live = given ?? await window.seedhost.call('getState');
      const row = Array.isArray(live?.servers) ? live.servers.find(entry => entry.active) : null;
      groupSection.hidden = !row?.group;
      if (!row?.group) { groupValue.textContent = ''; groupValue.hidden = true; groupButton.hidden = true; return; }
      // Only the group's own shared address counts here: a group without one shows this PC's own address on the
      // Server page instead, and that is never presented as the group's.
      const shared = row.publicJoinAddress?.shared === true ? row.publicJoinAddress : null, owner = groupSection.dataset?.groupOwner === 'true';
      // The group's agent or tunnel was deleted on playit.gg: the address can't answer, and the owner sets it up again.
      const gone = shared?.needsSetup === true;
      groupValue.textContent = shared?.address ?? ''; groupValue.hidden = !shared?.address || gone;
      groupButton.hidden = (Boolean(shared) && !gone) || !owner;
      if (!groupWorking) groupButton.textContent = gone ? GROUP_AGAIN_TEXT : GROUP_BUTTON_TEXT;
      if (gone && !groupWorking && groupSection) groupSection.dataset.state = 'error';
      if (groupNotice && groupNotice.serverId !== row.id) groupNotice = null;
      showAgentsButton(groupWorking ? null : groupNotice?.text ?? null);
      // While the setup runs, the step it is on (waiting for the approval, for playit to see the agent, for the address).
      if (groupWorking) { groupStatus.textContent = typeof live?.groupAddressSetup?.detail === 'string' && live.groupAddressSetup.detail ? live.groupAddressSetup.detail : GROUP_WORKING_TEXT; groupButton.hidden = false; return; }
      groupStatus.textContent = gone ? (typeof shared.detail === 'string' && shared.detail ? shared.detail : GROUP_GONE_TEXT)
        : shared ? (shared.reachability === 'verified' ? 'Verified: Minecraft answered through this address just now.'
          : shared.hosting ? `${row.state === 'running' ? 'This PC is hosting' : 'Someone is hosting'}; Minecraft has not answered through this address yet.`
          : 'Reserved for this group: it answers whenever someone is hosting.')
        : groupNotice ? groupNotice.text
        : owner ? 'No public address is shared with this group yet. Until you set one up, whoever hosts uses their own address (if they have one), so friends need the current host’s own address. Set it up once and every member sees the same address.'
        : 'No public address is shared with this group yet. Until the group owner sets one up, whoever hosts uses their own address (if they have one), so friends need the current host’s own address.';
    } catch { /* a state read failure never blocks the rest of the panel */ }
  }
  if (groupButton) {
    groupButton.addEventListener('click', async () => {
      if (groupButton.disabled) return;
      groupButton.disabled = true; groupNotice = null; showAgentsButton(null);
      // The setup takes a while (sign in, Create agent, then the tunnel): keep showing what is happening until it
      // ends, even while state reads re-render this section.
      groupWorking = true; groupButton.textContent = 'Waiting for playit…';
      if (groupSection) groupSection.dataset.state = 'working';
      groupStatus.textContent = GROUP_WORKING_TEXT;
      const finishLoading = window.seedLoading?.begin('Setting up the group’s address…');
      try {
        const result = await window.seedhost.call('groupAddressSetup');
        groupWorking = false;
        if (groupSection) groupSection.dataset.state = result?.address ? 'ready' : '';
        groupStatus.textContent = result?.address ? `Done: ${result.address} is now the group’s address. Every member sees it, and it answers whenever someone hosts.` : (result?.detail || 'Set up.');
        groupValue.textContent = result?.address ?? ''; groupValue.hidden = !result?.address;
        groupButton.hidden = Boolean(result?.address) && result?.needsSetup !== true;
        if (result?.address) window.seedToast?.(`The group’s address is ready: ${result.address}`, 'success', 6000);
      } catch (error) {
        groupWorking = false;
        // Electron wraps main-process errors ("Error invoking remote method 'seedhost:call': Error: …"): show the reason only.
        const text = String(error?.message || error).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '').replace(/[a-fA-F0-9]{32,}/g, '[redacted]').slice(0, 400);
        if (groupSection) groupSection.dataset.state = 'error';
        groupStatus.textContent = text;
        showAgentsButton(text);
        window.seedToast?.(`The group’s address wasn’t set up: ${text}`, 'error', 8000);
        const live = await window.seedhost.call('getState').catch(() => null);
        groupNotice = { serverId: live?.servers?.find?.(entry => entry.active)?.id ?? null, text };
      }
      finally { groupWorking = false; finishLoading?.(); groupButton.disabled = false; groupButton.textContent = GROUP_BUTTON_TEXT; }
    });
    groupAgents?.addEventListener('click', async () => {
      try { await window.seedhost.call('openSetupLink', { page: 'playit-agents' }); } catch { /* the message names the page too */ }
    });
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('focus', () => { void showGroupAddress(); });
      window.addEventListener('seedhost-state-read', event => { void showGroupAddress(event.detail); });
      window.addEventListener('seedhost-group-address-changed', () => { void showGroupAddress(); });
    }
    void showGroupAddress();
  }
  void action('playitStatus', false);
  // Clear stale reachability on each check; do not connect externally until opted in.
  setInterval(()=>{if(connected&&!busy)void action('playitCheck', false);},60000);
})();
