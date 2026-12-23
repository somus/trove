import { expect, test } from 'bun:test'
import { formatUids, parseUids } from './uids.ts'

test('a set of UIDs is written as ranges and read back', () => {
  expect(formatUids([])).toBe('')
  expect(formatUids([5, 1, 2, 3, 9, 10, 3])).toBe('1:3,5,9:10')
  expect(parseUids('1:3,5,9:10')).toEqual([1, 2, 3, 5, 9, 10])
  expect(parseUids('')).toEqual([])
  const many = Array.from({ length: 100_000 }, (_, i) => i + 1).filter((uid) => uid % 1000 !== 0)
  expect(formatUids(many).length).toBeLessThan(1500)
  expect(parseUids(formatUids(many))).toEqual(many)
})

test('what is not a set of UIDs is refused', () => {
  for (const bad of ['a', '3:1', '0', '1:*', '1,,x']) expect(() => parseUids(bad)).toThrow('not a set of UIDs')
})
