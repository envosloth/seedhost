#!/usr/bin/env node
// Account directory: metadata and hashed credentials only. No worlds, game gateway or relay trust.
import { parseArgs } from 'node:util';
import path from 'node:path';
import { AccountService, accountEndpoint } from '../core/accounts.js';
import { loadOrCreateRelayIdentity } from '../core/relay.js';
import { durableJSON } from '../core/relay-friends-store.js';
const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    host: { type: 'string' },
    port: { type: 'string' },
    advertise: { type: 'string' },
    'advertise-port': { type: 'string' },
    'client-config': { type: 'string' },
    'proxy-protocol-from': { type: 'string' },
    'max-connections': { type: 'string' },
    'rendezvous-total': { type: 'string' },
    'rendezvous-per-host': { type: 'string' },
    'rendezvous-per-client': { type: 'string' },
  },
});
if (!values.root) throw new Error('Usage: node dist/src/accounts/cli.js --root <private directory> [--host 127.0.0.1] [--port 47640] [--advertise <reachable host>] [--advertise-port <public proxy port>] [--client-config <json file>] [--proxy-protocol-from <forwarder IPs, comma separated>] [--max-connections 2048] [--rendezvous-total 800] [--rendezvous-per-host 64] [--rendezvous-per-client 48]');
const intOption = (name: string, raw: string | undefined, min: number, max: number): number | undefined => {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid --${name} (expected integer ${min}-${max})`);
  return n;
};
const port = Number(values.port ?? 47640); if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
const maxConnections = intOption('max-connections', values['max-connections'], 64, 10000);
const total = intOption('rendezvous-total', values['rendezvous-total'], 16, 5000);
const perHost = intOption('rendezvous-per-host', values['rendezvous-per-host'], 4, 512);
const perClient = intOption('rendezvous-per-client', values['rendezvous-per-client'], 4, 512);
const identity = await loadOrCreateRelayIdentity(values.root);
const service = new AccountService(values.root, identity, {
  rendezvous: { ...(total !== undefined ? { total } : {}), ...(perHost !== undefined ? { perHost } : {}), ...(perClient !== undefined ? { perClient } : {}) },
});
// Only a local Tailscale Funnel/serve forwarder may report the real client address (PROXY v1), for per-IP limits.
const proxyProtocolFrom = values['proxy-protocol-from']?.split(',').map(v => v.trim()).filter(Boolean);
await service.listen({
  host: values.host ?? '127.0.0.1',
  port,
  ...(proxyProtocolFrom?.length ? { proxyProtocolFrom } : {}),
  ...(maxConnections !== undefined ? { maxConnections } : {}),
});
try {
  const host = values.advertise ?? service.endpoint!.host;
  const config = accountEndpoint({ host, port: values['advertise-port'] === undefined ? service.endpoint!.port : Number(values['advertise-port']), fingerprint: identity.fingerprint });
  if (values['client-config']) await durableJSON(path.resolve(values['client-config']), config);
  console.log('ACCOUNT_SERVICE=' + JSON.stringify(config));
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; await service.close(); process.exit(0); };
  process.once('SIGTERM', () => void stop()); process.once('SIGINT', () => void stop());
} catch (e) { await service.close(); throw e; }
