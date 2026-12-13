import { expect, test } from 'bun:test'
import { tailnetAddress } from './tailscale.ts'

test('the tailnet address is the IPv4 one of a client that is running', () => {
  const self = { TailscaleIPs: ['fd7a:115c:a1e0::1', '100.64.0.2'], DNSName: 'studio.tail1234.ts.net.' }
  expect(tailnetAddress({ BackendState: 'Running', Self: self })).toBe('100.64.0.2')
  // Signed out or stopped, the address it last had is not one the group can reach.
  expect(tailnetAddress({ BackendState: 'Stopped', Self: self })).toBeNull()
  expect(tailnetAddress({ BackendState: 'NeedsLogin', Self: { TailscaleIPs: [] } })).toBeNull()
  expect(tailnetAddress({ BackendState: 'Running', Self: { TailscaleIPs: ['fd7a:115c:a1e0::1'] } })).toBeNull()
  expect(tailnetAddress({ BackendState: 'Running' })).toBeNull()
  expect(tailnetAddress(null)).toBeNull()
})
