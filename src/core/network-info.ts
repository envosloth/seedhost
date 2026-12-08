import { open } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { effectiveServerPort } from './server-properties.js';

type Interfaces = Record<string, Array<{ address: string; family: string | number; internal: boolean }> | undefined>;

// Adapter names that only exist inside virtualization: WSL/Hyper-V (`vEthernet`), VirtualBox,
// VMware, containers, and host-only/tunnel helpers. A friend's PC cannot reach those routes, so
// advertising one sends every invitation to a dead address even though this PC also has a real
// LAN or tailnet address.
const VIRTUAL_ADAPTER = /^(?:docker|br-|veth|virbr|vEthernet|VirtualBox|VMware|VMnet|Hyper-V|Loopback|ZeroTier|Npcap|Teredo|isatap|Bluetooth)/i;
const LOOPBACK_ADAPTER = /^lo\d*$/i;

// Addresses other PCs on the same home network can usually reach. Container/VM bridges and
// public, CGNAT/Tailscale (100.64/10) and loopback addresses are excluded.
export function privateLanAddresses(interfaces: Interfaces = networkInterfaces() as Interfaces): string[] {
  const result: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (LOOPBACK_ADAPTER.test(name) || VIRTUAL_ADAPTER.test(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal || (entry.family !== 'IPv4' && entry.family !== 4)) continue;
      const [a = -1, b = -1] = entry.address.split('.').map(Number);
      if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) result.push(entry.address);
    }
  }
  return [...new Set(result)].slice(0, 4);
}

// Tailscale (CGNAT 100.64.0.0/10) addresses: reachable by the user's own devices on their tailnet.
const TAILSCALE_ADAPTER = /^tailscale/i;

/**
 * Addresses of adapters Tailscale itself names ("Tailscale" on Windows, `tailscale0` on Linux). A 100.64/10
 * address on any other adapter is not proof of a tailnet: Starlink and many CGNAT ISPs hand the physical NIC a
 * carrier-grade NAT address from the same range, which no friend can reach.
 */
export function tailscaleAdapterAddresses(interfaces: Interfaces = networkInterfaces() as Interfaces): string[] {
  const result: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!TAILSCALE_ADAPTER.test(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal || (entry.family !== 'IPv4' && entry.family !== 4)) continue;
      const [a = -1, b = -1] = entry.address.split('.').map(Number);
      if (a === 100 && b >= 64 && b <= 127) result.push(entry.address);
    }
  }
  return [...new Set(result)].slice(0, 2);
}

// Best tailnet candidates, Tailscale's own adapter first. Only when no adapter is named by Tailscale do we fall
// back to a bare 100.64/10 address (other VPN clients name their adapter differently) — that fallback may be a
// CGNAT WAN address, so callers must not label it as a Tailscale route.
export function tailnetAddresses(interfaces: Interfaces = networkInterfaces() as Interfaces): string[] {
  const named = tailscaleAdapterAddresses(interfaces);
  if (named.length) return named;
  const result: string[] = [];
  for (const entries of Object.values(interfaces)) for (const entry of entries ?? []) {
    if (entry.internal || (entry.family !== 'IPv4' && entry.family !== 4)) continue;
    const [a = -1, b = -1] = entry.address.split('.').map(Number);
    if (a === 100 && b >= 64 && b <= 127) result.push(entry.address);
  }
  return [...new Set(result)].slice(0, 2);
}

export async function readServerPort(serverDir: string): Promise<number> {
  try {
    const handle = await open(path.join(serverDir, 'server.properties'), 'r');
    let text: string;
    try { const buffer = Buffer.alloc(65536); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0); text = buffer.subarray(0, bytesRead).toString('utf8'); }
    finally { await handle.close(); }
    // Same Java-compatible reader as launch preflight: a guard must never be given a port the JVM will not bind.
    return effectiveServerPort(text);
  } catch { return 25565; }
}
