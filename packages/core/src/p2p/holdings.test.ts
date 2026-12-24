import { describe, expect, test } from 'bun:test'
import { FakeStore } from '../testing/fake-store.ts'
import { createHoldings } from './holdings.ts'

const none = () => ({ devices: [], sourceIds: [] })

describe('what the other devices hold', () => {
  test('a device may hold what it was sent, and does hold what it says it does', () => {
    const h = createHoldings(new FakeStore(), none)
    h.sent('a', [1, 2])
    expect(h.of('a', [1, 2, 3])).toEqual([{ id: 1, sure: false }, { id: 2, sure: false }])
    h.reported('a', [2])
    expect(h.of('a', [1, 2, 3])).toEqual([{ id: 2, sure: true }])
    h.reported('a', [])
    expect(h.of('a', [1, 2, 3])).toEqual([])
    expect(h.of('b', [1, 2, 3])).toEqual([])
  })

  test('a report counts only for what the device was once sent, whatever it says', () => {
    const h = createHoldings(new FakeStore(), none)
    h.sent('a', [1, 2])
    h.reported('a', [2, 2, 7, -1, 1.5, '1', null, Number.MAX_VALUE])
    expect(h.of('a', [1, 2, 7])).toEqual([{ id: 2, sure: true }])
    // Given up, it is not taken back on the device's word alone.
    h.reported('a', 'all of it')
    h.reported('a', [2])
    expect(h.of('a', [1, 2, 7])).toEqual([])
    // A list of any length is read only so far.
    h.sent('a', [3])
    h.reported('a', [...Array.from({ length: 10_000 }, () => 9), 3])
    expect(h.of('a', [3])).toEqual([])
  })

  test('it is kept over a restart, and forgotten with the device', () => {
    const store = new FakeStore()
    const h = createHoldings(store, none)
    h.sent('a', [1])
    h.reported('a', [1])
    h.sent('b', [1])
    const later = createHoldings(store, () => ({ devices: ['c'], sourceIds: [1] }))
    expect([later.of('a', [1]), later.of('b', [1]), later.of('c', [1])]).toEqual([[{ id: 1, sure: true }], [{ id: 1, sure: false }], []])
    later.keep(['b'])
    expect(createHoldings(store, none).of('a', [1])).toEqual([])
  })

  test('a group from before this was written down may hold what is listed now', () => {
    const h = createHoldings(new FakeStore(), () => ({ devices: ['a'], sourceIds: [1, 4] }))
    expect(h.of('a', [1, 2, 4])).toEqual([{ id: 1, sure: false }, { id: 4, sure: false }])
  })
})
