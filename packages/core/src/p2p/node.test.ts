import { describe, expect, test } from 'bun:test'
import { isHostName, joinCode, peerVersion, resolveAddress, sentVersion } from './node.ts'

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

describe('the digits two devices show while one waits to be let in', () => {
  test('are the same on both, and other digits for another device or another invite', () => {
    const code = joinCode('00ff', 'inviter', 'joiner')
    expect(code).toMatch(/^\d{3} \d{3}$/)
    expect(joinCode('00FF', 'inviter', 'joiner')).toBe(code)
    expect(joinCode('00ff', 'inviter', 'another')).not.toBe(code)
    expect(joinCode('00fe', 'inviter', 'joiner')).not.toBe(code)
    expect(joinCode('00ff', 'joiner', 'inviter')).not.toBe(code)
  })
})

describe('the version of another device', () => {
  const flag = (sent: unknown) => peerVersion(sentVersion(sent), '0.3.11')
  test('one on an older release, or one that sent none or something that is not three numbers, is older', () => {
    expect(flag('0.3.9')).toEqual({ version: '0.3.9', older: true, newer: false })
    expect(flag(undefined)).toEqual({ version: null, older: true, newer: false })
    for (const sent of ['0.3.11-beta', 'v0.3.11', '1.2', 42, `1.2.${'3'.repeat(30)}`, '<b>9.9.9</b>']) expect(flag(sent)).toEqual({ version: null, older: true, newer: false })
  })
  test('one on the same or a newer release is not, and one not heard from yet is not known', () => {
    expect(flag('0.3.11')).toEqual({ version: '0.3.11', older: false, newer: false })
    expect(flag('0.4.0')).toEqual({ version: '0.4.0', older: false, newer: true })
    expect(peerVersion(undefined, '0.3.11')).toEqual({ version: null, older: false, newer: false })
  })
})
