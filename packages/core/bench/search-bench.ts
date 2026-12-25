// Search benchmark on a synthetic index.
//   bun packages/core/bench/search-bench.ts [chunks=200000] [dbFile]
// Builds the DB once (10 chunks per item, 10 sources, Zipf pseudo-word text, hashed bag-of-words vectors),
// reuses it when dbFile exists, then reports index load time and warm p50/p95 per query shape.
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/db/store.ts'
import { BinaryIndex } from '../src/search/binary-index.ts'
import { FakeEmbedder, hashEmbed } from '../src/testing/fake-embedder.ts'
import { createSearcher } from '../src/search/searcher.ts'
import type { SearchRequest } from '../src/types.ts'

const N = Number(process.argv[2] ?? 200_000)
const file = process.argv[3] ?? join(tmpdir(), `trove-bench-${N}.db`)
const CHUNKS_PER_ITEM = 10
const SOURCES = 10
const WORDS_PER_CHUNK = 60
const VOCAB = 30_000
const T_END = 1_760_000_000
const YEAR = 365 * 86_400

let seed = 42
const rand = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}

const SYL = ['ka', 'lo', 'mi', 'ra', 'tu', 'shi', 'ne', 'po', 'zu', 'del', 'fa', 'gor', 'vin', 'qe', 'bra', 'hul']
const vocab = Array.from({ length: VOCAB }, (_, i) => {
  let w = ''
  let x = i + 17
  do {
    w += SYL[x % SYL.length]
    x = Math.floor(x / SYL.length)
  } while (x > 0)
  return w
})
// Zipf(1): word rank r has weight 1/r.
const cum = new Float64Array(VOCAB)
for (let i = 0, acc = 0; i < VOCAB; i++) cum[i] = acc += 1 / (i + 1)
const word = () => {
  const t = rand() * cum[VOCAB - 1]!
  let lo = 0
  let hi = VOCAB - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cum[mid]! < t) lo = mid + 1
    else hi = mid
  }
  return vocab[lo]!
}

function build() {
  const store = openStore(file)
  const t0 = performance.now()
  store.upsertVolume({ uuid: 'BENCH', name: 'Bench', mountPoint: '/', isExternal: false, isRemovable: false, fsType: 'apfs', online: true })
  for (let s = 0; s < SOURCES; s++) {
    store.addSource({ plugin: 'folder', name: `S${s}`, volumeUuid: 'BENCH', root: `bench/s${s}`, enabled: true, config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} } })
  }
  const items = N / CHUNKS_PER_ITEM
  for (let start = 0; start < items; start += 500) {
    store.transaction(() => {
      for (let k = start; k < Math.min(items, start + 500); k++) {
        const title = `${word()} ${word()} ${k}.pdf`
        const id = store.upsertItem({
          sourceId: (k % SOURCES) + 1,
          path: `${word()}/${title}`,
          kind: 'pdf',
          title,
          ext: 'pdf',
          size: 10_000,
          mtime: T_END - Math.floor(rand() * YEAR),
          birthtime: null,
          inode: null,
        })
        const chunks = Array.from({ length: CHUNKS_PER_ITEM }, (_, c) => {
          const words = Array.from({ length: WORDS_PER_CHUNK }, word)
          if (c === 0) words.push(`INV-${2020 + (k % 6)}-${String(k).padStart(6, '0')}`)
          const text = words.join(' ')
          return { text, loc: { page: c + 1, charStart: 0, charEnd: text.length }, vector: hashEmbed(text) }
        })
        store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks })
      }
    })
  }
  store.db.run(`insert into chunks_fts(chunks_fts) values ('optimize')`)
  store.checkpoint()
  console.log(`built ${N} chunks in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(store.stats().dbBytes / 1e6).toFixed(0)} MB: ${file}`)
  store.close()
}

if (!existsSync(file)) build()

const store = openStore(file, { readonly: true })
const df = (w: string) => (store.db.query('select count(*) n from chunks_fts where chunks_fts match ?').get(`"${w}"`) as { n: number }).n

let t = performance.now()
const index = new BinaryIndex(store.db)
console.log(`in-memory index load: ${(performance.now() - t).toFixed(0)} ms for ${index.size} chunks`)

const embedder = new FakeEmbedder()
const searcher = createSearcher({ store, embedder })
const unmitigated = createSearcher({ store, embedder, commonTermDocs: Infinity })

const mid = () => vocab[200 + Math.floor(rand() * 1800)]!
const filtered = { sourceIds: [3], modified: { from: T_END - YEAR / 10, to: T_END } }
const shapes: Array<[string, () => SearchRequest, typeof searcher]> = [
  ['hybrid, 2 mid-frequency words', () => ({ text: `${mid()} ${mid()}`, filters: {}, limit: 20 }), searcher],
  ['hybrid, 2 words + filter (1%)', () => ({ text: `${mid()} ${mid()}`, filters: filtered, limit: 20 }), searcher],
  ['hybrid, 1 word + source filter (10%)', () => ({ text: mid(), filters: { sourceIds: [3] }, limit: 20 }), searcher],
  ['keyword mode, 2 words', () => ({ text: `${mid()} ${mid()}`, filters: {}, limit: 20, mode: 'keyword' }), searcher],
  ['hybrid, identifier', () => ({ text: `INV-2022-${String(Math.floor(rand() * (N / 10))).padStart(6, '0')}`, filters: {}, limit: 20 }), searcher],
  ['hybrid, mid-frequency + common word', () => ({ text: `${mid()} ${vocab[0]}`, filters: {}, limit: 20 }), searcher],
  ['hybrid, common words only (mitigated)', () => ({ text: `${vocab[0]} ${vocab[1]}`, filters: {}, limit: 20 }), searcher],
  ['hybrid, common words only (no mitigation)', () => ({ text: `${vocab[0]} ${vocab[1]}`, filters: {}, limit: 20 }), unmitigated],
  ['hybrid, common words + filter (mitigated)', () => ({ text: `${vocab[0]} ${vocab[1]}`, filters: filtered, limit: 20 }), searcher],
  ['hybrid, common words + filter (no mitigation)', () => ({ text: `${vocab[0]} ${vocab[1]}`, filters: filtered, limit: 20 }), unmitigated],
  ['empty text + filter (recent items)', () => ({ text: '', filters: filtered, limit: 20 }), searcher],
]
console.log(`df: ${vocab[0]}=${df(vocab[0]!)}, ${vocab[1]}=${df(vocab[1]!)}, mid-frequency ~${df(vocab[1000]!)}`)

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length * p) / 100))]!
const rows: Array<Record<string, string | number>> = []
for (const [name, make, s] of shapes) {
  const times: number[] = []
  let hits = 0
  for (let i = 0; i < 55; i++) {
    const r = make()
    t = performance.now()
    const res = await s.search(r)
    if (i >= 5) {
      times.push(performance.now() - t)
      hits += res.hits.length
    }
  }
  rows.push({ query: name, 'p50 ms': +pct(times, 50).toFixed(2), 'p95 ms': +pct(times, 95).toFixed(2), 'avg hits': hits / 50 })
}
console.table(rows)
store.close()
