import { expect, test } from 'bun:test'
import { BUCKET, type CatalogItem, cleanFingerprints, cleanItems, fingerprints } from './catalog.ts'

const item = (itemId: number, title = `file-${itemId}.txt`): CatalogItem => ({ itemId, sourceId: 1, sourceName: 'Docs', path: `notes/${title}`, title, ext: 'txt', kind: 'text', size: 10, mtime: 1_700_000_000, indexedAt: 1_700_000_500, account: 0, authorName: '', authorAddress: '', link: '' })

test('only the bucket of a changed item gets a new hash', () => {
  const items = [1, 2, BUCKET + 1, BUCKET * 5].map((id) => item(id))
  const before = fingerprints(items)
  expect([...before.keys()]).toEqual([0, 1, 5])
  const after = fingerprints([item(1), item(2, 'renamed.txt'), item(BUCKET + 1), item(BUCKET * 5)])
  expect(after.get(0)).not.toBe(before.get(0))
  expect(after.get(1)).toBe(before.get(1))
  expect(after.get(5)).toBe(before.get(5))
  // Sent and read back, the hashes are the same.
  expect(cleanFingerprints(JSON.parse(JSON.stringify({ buckets: [...before] })))).toEqual(before)
})

test('what another device sends is rebuilt, and items of another bucket are left out', () => {
  const sent = { items: [item(3), { ...item(4), kind: 'virus', size: -5, extra: 'x' }, item(BUCKET + 2), item(3), 'junk', { itemId: 'x' }] }
  expect(cleanItems(sent, 0)).toEqual([item(3), { ...item(4), kind: 'other', size: 0 }])
  expect(cleanItems(null, 0)).toEqual([])
  expect(cleanFingerprints({ buckets: [[1, 'abc'], [-1, 'x'], ['2', 'y'], [3]] })).toEqual(new Map([[1, 'abc']]))
})

test('an item longer than a copy keeps is hashed as its copy, so its bucket is not sent again', () => {
  const held = [item(1), { ...item(2), ext: 'pushnotificationmessages', title: 'x'.repeat(600), path: 'p'.repeat(2100) }]
  const copy = cleanItems(JSON.parse(JSON.stringify({ items: held })), 0)
  expect(copy[1]?.ext).toHaveLength(20)
  expect(fingerprints(copy)).toEqual(fingerprints(held))
})
