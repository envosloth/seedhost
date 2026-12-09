// "Let Bedrock players join": one switch, shown in Server settings and in the Setup guide, plus the Bedrock
// address row on the server page. Bedrock players need an address AND a port, so both are always shown separately.
(() => {
  const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
  const OFF_HELP = 'Off. Turning it on adds Geyser and Floodgate (downloaded from GeyserMC and checked), so friends on phones, consoles and Windows Bedrock Edition can join without a Java account. Minecraft’s online-mode stays on.';

  /** The switch block. `prefix` keeps ids unique: settings-bedrock-switch, setup-bedrock-switch. */
  function createSwitch(prefix) {
    const section = make('div', 'bedrock-switch'); section.id = `${prefix}-bedrock`;
    const row = make('div', 'setting-row switch-row');
    const input = make('input'); input.type = 'checkbox'; input.id = `${prefix}-bedrock-switch`; input.setAttribute('role', 'switch');
    const label = make('label', 'setting-label', 'Let Bedrock players join '); label.htmlFor = input.id; label.append(make('small', '', 'Geyser + Floodgate'));
    row.append(label, input);
    const help = make('p', 'field-help'); help.id = `${prefix}-bedrock-help`;
    const address = addressBlock(); address.id = `${prefix}-bedrock-address`; address.hidden = true;
    const feedback = make('p', 'field-help'); feedback.id = `${prefix}-bedrock-feedback`; feedback.setAttribute('role', 'status');
    section.append(row, help, address, feedback);
    return section;
  }

  function addressBlock() {
    const block = make('div', 'bedrock-address-row');
    const address = make('code', 'mono bedrock-address'), port = make('code', 'mono bedrock-port');
    block.append(make('span', 'subtle-label', 'BEDROCK ADDRESS'), address, make('span', 'subtle-label', 'PORT'), port);
    return block;
  }

  /** The public Bedrock endpoint the main process attributed to this world, or null. */
  function publicOf(server) {
    const value = server?.bedrock?.public;
    if (!value || typeof value.address !== 'string' || !value.address || !Number.isInteger(value.port)) return null;
    return { address: value.address, port: value.port };
  }

  /**
   * Paint one switch. `editable`: the world is stopped and this PC may change it; `blocker`: why another PC's hold
   * refuses the change right now (group worlds), or null; `busy`: an action is running.
   */
  function render(section, server, { editable, blocker = null, busy = false, group = false } = {}) {
    if (!section) return;
    const prefix = section.id.replace(/-bedrock$/, '');
    const input = section.querySelector(`#${prefix}-bedrock-switch`), help = section.querySelector(`#${prefix}-bedrock-help`);
    const bedrock = server?.bedrock;
    section.hidden = !server;
    if (!bedrock) { input.checked = false; input.disabled = true; help.textContent = 'Select a server to change who can join.'; return; }
    if (section.dataset.pending !== 'true') input.checked = bedrock.enabled === true;
    input.disabled = busy || section.dataset.pending === 'true' || !bedrock.supported && !bedrock.enabled || !editable || Boolean(blocker);
    const lines = [], endpoint = publicOf(server), pending = section.dataset.pending === 'true';
    // While the switch is being applied the feedback line says what is happening; the help never contradicts it.
    if (pending) lines.push(input.checked ? 'Turning on: adding Geyser and Floodgate to this server.' : 'Turning off: removing Geyser and Floodgate from this server.');
    else if (!bedrock.supported && !bedrock.enabled) lines.push(bedrock.reason || 'Bedrock players need a Paper, Purpur, Fabric or NeoForge server.');
    else if (bedrock.enabled) {
      lines.push(endpoint ? 'On: Geyser and Floodgate are installed. Bedrock players join with the address and port below; Java players are unaffected.'
        : 'On: Geyser and Floodgate are installed; Java players are unaffected. The Bedrock address and port show here once this world has a public address.');
      if (Number.isInteger(bedrock.port)) lines.push(`Geyser listens on UDP port ${bedrock.port} on this PC${bedrock.port === 19132 ? '' : ' (19132 was in use)'}.`);
    } else lines.push(OFF_HELP);
    if (pending || busy) { /* busy: an action is running, not a reason to stop the server */ }
    else if (blocker) lines.push(blocker);
    else if (!editable && (bedrock.supported || bedrock.enabled)) lines.push('Stop the server to change this.');
    else if (group) lines.push('Changing it changes it for everyone in your hosting group.');
    help.textContent = lines.join(' ');
    const block = section.querySelector(`#${prefix}-bedrock-address`);
    block.hidden = !(bedrock.enabled && endpoint);
    block.querySelector('.bedrock-address').textContent = endpoint?.address ?? '';
    block.querySelector('.bedrock-port').textContent = endpoint ? String(endpoint.port) : '';
  }

  /** Wire the switch to an action runner (`run(method, payload)` resolves true once verified). */
  function bind(section, { server, run, after }) {
    const prefix = section.id.replace(/-bedrock$/, '');
    const input = section.querySelector(`#${prefix}-bedrock-switch`), feedback = section.querySelector(`#${prefix}-bedrock-feedback`);
    input.addEventListener('change', async () => {
      const current = server();
      if (!current || input.disabled) return;
      const enabled = input.checked;
      section.dataset.pending = 'true'; input.disabled = true;
      feedback.textContent = enabled ? 'Downloading and checking Geyser and Floodgate…' : 'Removing Geyser and Floodgate…';
      try {
        const ok = await run('setBedrock', { id: current.id, enabled });
        feedback.textContent = ok ? (enabled ? 'Bedrock players can join from the next start.' : 'Bedrock players are off; Geyser and Floodgate were removed.') : 'Not changed. Check the message above.';
      } finally { delete section.dataset.pending; after?.(); }
    });
  }

  /** The server page row: Bedrock address and port, separately (Bedrock needs both). */
  function addressRow(server) {
    const endpoint = server?.bedrock?.enabled ? publicOf(server) : null;
    if (!endpoint) return null;
    const row = addressBlock(); row.classList.add('server-card-bedrock'); row.dataset.bedrockFor = server.id;
    row.querySelector('.bedrock-address').textContent = endpoint.address;
    row.querySelector('.bedrock-port').textContent = String(endpoint.port);
    return row;
  }

  window.seedBedrock = Object.freeze({ createSwitch, render, bind, addressRow });
})();
