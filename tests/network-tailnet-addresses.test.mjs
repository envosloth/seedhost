// A 100.64/10 address is not proof of a tailnet: Starlink and many CGNAT ISPs hand the physical NIC an address
// from the same range. Only an adapter Tailscale itself names may be used (and labeled) as a tailnet route; the
// bare range stays as a fallback for other VPN clients that name their adapter differently.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tailnetAddresses, tailscaleAdapterAddresses, privateLanAddresses } from '../dist/src/core/network-info.js';

const nic = address => [{ address, family: 4, internal: false, netmask: '255.255.255.0' }];

test('an ISP carrier-grade NAT address never outranks or masquerades as the tailnet route', () => {
  const interfaces = {
    'Ethernet 2': nic('100.72.14.3'),   // Starlink / ISP CGNAT WAN address
    'Tailscale': nic('100.101.5.6'),    // the real tailnet
    'Wi-Fi': nic('192.168.1.20'),
  };
  assert.deepEqual(tailscaleAdapterAddresses(interfaces), ['100.101.5.6']);
  assert.deepEqual(tailnetAddresses(interfaces), ['100.101.5.6'], 'the CGNAT WAN address was advertised first');
  // The labeled route list is built from tailscaleAdapterAddresses, so it cannot label the WAN address Tailscale.
  assert.deepEqual(privateLanAddresses(interfaces), ['192.168.1.20']);
});

test('a bare 100.64/10 address is still a fallback when no adapter is named Tailscale', () => {
  const interfaces = {
    'Ethernet': nic('100.72.14.3'),
    'Wi-Fi': nic('192.168.1.20'),
  };
  assert.deepEqual(tailscaleAdapterAddresses(interfaces), []);
  assert.deepEqual(tailnetAddresses(interfaces), ['100.72.14.3'], 'the tailnet fallback for other VPN clients was lost');
});

test('a Tailscale adapter must still hold a 100.64/10 address to be offered', () => {
  const interfaces = {
    'Tailscale': nic('192.0.2.10'),
    'Ethernet': nic('100.72.14.3'),
  };
  assert.deepEqual(tailscaleAdapterAddresses(interfaces), []);
  assert.deepEqual(tailnetAddresses(interfaces), ['100.72.14.3'], 'fallback applies only when no named tailnet address exists');
});
