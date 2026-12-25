import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type TroveStore } from '../db/store.ts'
import { EMBEDDING_DIM } from '../types.ts'
import { BinaryIndex } from './binary-index.ts'
import { toBinary } from './quantize.ts'

let dir: string
let store: TroveStore

// Deterministic pseudo-random unit vectors.
function vec(seed: number): Float32Array {
  const v = new Float32Array(EMBEDDING_DIM)
  let x = seed * 2654435761
  for (let i = 0; i < v.length; i++) {
    x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0
    v[i] = (x >>> 0) / 2 ** 32 - 0.5
  }
  return v
}

function addItems(from: number, to: number): number[] {
  const out: number[] = []
  store.transaction(() => {
    for (let k = from; k < to; k++) {
      const id = store.upsertItem({ sourceId: 1, path: `f${k}.txt`, kind: 'text', title: `f${k}.txt`, ext: 'txt', size: 1, mtime: k, birthtime: null, inode: null })
      store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [{ text: `t${k}`, loc: { charStart: 0, charEnd: 2 }, vector: vec(k) }] })
      out.push(id)
    }
  })
  return out
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trove-bin-'))
  store = openStore(join(dir, 'index.db'))
  store.upsertVolume({ uuid: 'V', name: 'V', mountPoint: '/', isExternal: false, isRemovable: false, fsType: 'apfs', online: true })
  store.addSource({ plugin: 'folder', name: 'S', volumeUuid: 'V', root: '', enabled: true, config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} } })
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

test('exact vector is the nearest; filters and deletions (with compaction) apply', () => {
  const items = addItems(0, 3000)
  const index = new BinaryIndex(store.db)
  expect(index.size).toBe(3000)
  expect(index.search(toBinary(vec(1234)), 5, null)[0]!.itemId).toBe(items[1234]!)

  const allow = new Uint8Array(items.at(-1)! + 1)
  allow[items[7]!] = 1
  allow[items[8]!] = 1
  expect(new Set(index.search(toBinary(vec(1234)), 5, allow).map((c) => c.itemId))).toEqual(new Set([items[7]!, items[8]!]))

  // Delete 2000 items: more than a quarter of the slots, so the index compacts.
  store.transaction(() => {
    for (const id of items.slice(0, 2000)) store.deleteItem(id)
  })
  index.refresh()
  expect(index.size).toBe(1000)
  expect(index.search(toBinary(vec(1234)), 3000, null).every((c) => c.itemId > items[1999]!)).toBe(true)
  expect(index.search(toBinary(vec(2500)), 1, null)[0]!.itemId).toBe(items[2500]!)

  const more = addItems(3000, 3010)
  index.refresh()
  expect(index.size).toBe(1010)
  expect(index.search(toBinary(vec(3005)), 1, null)[0]!.itemId).toBe(more[5]!)
})

test('a read-only connection follows the writer, and reloads after tombstones were pruned', () => {
  const items = addItems(0, 10)
  const reader = openStore(join(dir, 'index.db'), { readonly: true })
  try {
    const index = new BinaryIndex(reader.db)
    expect(index.size).toBe(10)
    store.deleteItem(items[3]!)
    addItems(10, 12)
    index.refresh()
    expect(index.size).toBe(11)
    expect(index.search(toBinary(vec(3)), 11, null).map((c) => c.itemId)).not.toContain(items[3]!)

    // The writer deletes more and prunes every tombstone but the newest: the reader cannot catch up incrementally.
    store.deleteItem(items[4]!)
    store.deleteItem(items[5]!)
    store.db.run('delete from chunk_tombstones where seq < (select max(seq) from chunk_tombstones)')
    index.refresh()
    expect(index.size).toBe(9)
    expect(index.search(toBinary(vec(4)), 9, null).map((c) => c.itemId)).not.toContain(items[4]!)
  } finally {
    reader.close()
  }
})
