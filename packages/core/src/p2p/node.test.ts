import { describe, expect, test } from 'bun:test'
import { isHostName, resolveAddress } from './node.ts'

describe('a fixed address', () => {
  test('a name is one or more labels of letters, digits and hyphens, with a letter somewhere', () => {
    for (const name of ['studio', 'studio-mac.tail1234.ts.net', 'a1.b2']) expect(isHostName(name)).toBe(true)
    for (const name of ['', '1.2.3', '100.64.0.2', '-studio', 'studio-', 'two words', 'a..b', '[::1]', 'a'.repeat(64)]) expect(isHostName(name)).toBe(false)
  })

  test('a name is looked up when it is dialled; an IP is kept, and a name with no answer gives nothing', async () => {
    expect(await resolveAddress('100.64.0.2:47610')).toBe('100.64.0.2:47610')
    expect(await resolveAddress('localhost:47610')).toBe('127.0.0.1:47610')
    expect(await resolveAddress('no-such-device.invalid:47610')).toBeNull()
    // Not a name: left for the dial to refuse.
    expect(await resolveAddress('[::1]:47610')).toBe('[::1]:47610')
  })
})
