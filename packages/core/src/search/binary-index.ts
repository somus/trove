import type { Database } from 'bun:sqlite'
import { dlopen } from 'bun:ffi'
import { nativePath } from '../paths.ts'
import { EMBEDDING_DIM } from '../types.ts'
import { BINARY_BYTES } from './quantize.ts'

type Kernel = (bits: Uint8Array, keep: Uint8Array, n: number, q: BigUint64Array, dist: Uint16Array, hist: Uint32Array) => void

/** native/kernel/kernel.c in JavaScript, for platforms the library is not built for. On a Mac it takes 7 ms for 200,000 passages against 0.6 ms. */
const scanJs: Kernel = (bits, keep, n, q, dist, hist) => {
  const words = BINARY_BYTES / 4
  const data = new Uint32Array(bits.buffer, bits.byteOffset, n * words)
  const query = new Uint32Array(q.buffer, q.byteOffset, words)
  for (let i = 0, at = 0; i < n; i++, at += words) {
    if (!keep[i]) {
      dist[i] = 0xffff
      continue
    }
    let h = 0
    for (let w = 0; w < words; w++) {
      let x = data[at + w]! ^ query[w]!
      x -= (x >>> 1) & 0x55555555
      x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
      h += (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
    }
    dist[i] = h
    hist[h]!++
  }
}
const load = (): Kernel =>
  process.platform === 'darwin'
    ? (dlopen(nativePath('libtrove-kernel.dylib'), {
        trove_hamming768: { args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr', 'ptr'], returns: 'void' },
      }).symbols.trove_hamming768 as unknown as Kernel)
    : scanJs
let loaded: Kernel | null = null
/** Loaded at the first scan, not with the module. */
const kernel: Kernel = (...args) => (loaded ??= load())(...args)

type Row = { id: number; v: Uint8Array; item: number; kind: number }

/**
 * In-memory copy of every chunk's 96-byte sign-bit vector, scanned with the C popcount kernel.
 * Slots are dense and sorted by chunk id (chunk ids only grow), so a chunk's slot is found by binary search.
 * `refresh()` follows the database: new chunk_vec_bin rows by id, deletions through chunk_tombstones.
 * It works for writes on the same connection and from other processes alike.
 */
export class BinaryIndex {
  private bits = new Uint8Array(0)
  private chunkIds = new Int32Array(0)
  private itemIds = new Int32Array(0)
  private live = new Uint8Array(0)
  /** What each vector was made from (VECTOR_KIND). */
  private kinds = new Uint8Array(0)
  /** Live vectors of each kind. */
  private counts: number[] = []
  private n = 0
  private dead = 0
  private maxChunk = 0
  private tombSeq = 0

  constructor(private db: Database) {
    this.reload()
  }

  /** Live chunk count. */
  get size(): number {
    return this.n - this.dead
  }

  /** Live vectors of one kind. */
  count(kind: number): number {
    return this.counts[kind] ?? 0
  }

  /** How many live vectors of one kind each of these items has. */
  countsOf(items: ReadonlySet<number>, kind: number): Map<number, number> {
    const counts = new Map<number, number>()
    for (let s = 0; s < this.n; s++) {
      const id = this.itemIds[s]!
      if (this.live[s] && this.kinds[s] === kind && items.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  }

  /**
   * The chunk ids of up to `max` live vectors of one kind: all of them, or a random choice that is the same for
   * the same index.
   */
  sample(kind: number, max: number): number[] {
    const ids: number[] = []
    if (this.count(kind) <= max) {
      for (let s = 0; s < this.n; s++) if (this.live[s] && this.kinds[s] === kind) ids.push(this.chunkIds[s]!)
      return ids
    }
    const seen = new Set<number>()
    let seed = 20261127
    // Slots of another kind are passed over, so the draws go on until enough are found.
    for (let i = 0; seen.size < max && i < max * 50; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      const s = Math.floor((seed / 0x80000000) * this.n)
      if (this.live[s] && this.kinds[s] === kind) seen.add(this.chunkIds[s]!)
    }
    return [...seen]
  }

  reload(): void {
    this.bits = new Uint8Array(0)
    this.chunkIds = new Int32Array(0)
    this.itemIds = new Int32Array(0)
    this.live = new Uint8Array(0)
    this.kinds = new Uint8Array(0)
    this.counts = []
    this.n = this.dead = this.maxChunk = 0
    this.tombSeq = (this.db.query('select coalesce(max(seq), 0) s from chunk_tombstones').get() as { s: number }).s
    const total = (this.db.query('select count(*) c from chunk_vec_bin').get() as { c: number }).c
    this.grow(total)
    this.loadFrom(0)
  }

  /** Applies writes committed since the last call. Costs two indexed lookups when nothing changed. */
  refresh(): void {
    const head = this.db
      .query(
        `select (select coalesce(max(chunk_id), 0) from chunk_vec_bin) maxChunk,
                (select coalesce(max(seq), 0) from chunk_tombstones) maxSeq,
                (select min(seq) from chunk_tombstones) minSeq`,
      )
      .get() as { maxChunk: number; maxSeq: number; minSeq: number | null }
    // Tombstones we have not seen were pruned: incremental catch-up is impossible.
    if (head.minSeq !== null && head.minSeq > this.tombSeq + 1 && head.maxSeq > this.tombSeq) return this.reload()
    if (head.maxChunk > this.maxChunk) this.loadFrom(this.maxChunk)
    if (head.maxSeq > this.tombSeq) {
      const q = this.db.query('select seq, chunk_id from chunk_tombstones where seq > ? order by seq')
      for (const r of q.iterate(this.tombSeq) as IterableIterator<{ seq: number; chunk_id: number }>) {
        const s = this.slotOf(r.chunk_id)
        if (s >= 0 && this.live[s]) {
          this.live[s] = 0
          this.dead++
          this.counts[this.kinds[s]!]!--
        }
        this.tombSeq = r.seq
      }
      if (this.dead > 1024 && this.dead * 4 > this.n) this.compact()
    }
  }

  /**
   * The nearest live chunks of one kind by Hamming distance, nearest first, restricted to items where allowItem[id] is 1.
   * Without `perItem`: the k nearest chunks. With it: the nearest chunks of the k nearest items, at most
   * `perItem` per item, so a long document cannot crowd every other item out of the candidates.
   */
  search(qbits: Uint8Array, k: number, allowItem: Uint8Array | null, perItem?: number, kind = 0): Array<{ chunkId: number; itemId: number }> {
    const n = this.n
    let keep = this.live
    const mixed = this.count(kind) !== this.size
    if (allowItem || mixed) {
      keep = new Uint8Array(n)
      for (let s = 0; s < n; s++) keep[s] = this.live[s]! & (allowItem ? (allowItem[this.itemIds[s]!] ?? 0) : 1) & (!mixed || this.kinds[s] === kind ? 1 : 0)
    }
    const q = new BigUint64Array(BINARY_BYTES / 8)
    new Uint8Array(q.buffer).set(qbits)
    const dist = new Uint16Array(Math.max(n, 1))
    const hist = new Uint32Array(EMBEDDING_DIM + 2)
    if (n > 0) kernel(this.bits, keep, n, q, dist, hist)

    if (perItem === undefined) {
      const slots = this.nearest(dist, hist, k)
      return slots.map((s) => ({ chunkId: this.chunkIds[s]!, itemId: this.itemIds[s]! }))
    }
    // Take nearest chunks until k items are covered, widening the pool while it has too few distinct items.
    let pool = k * 4
    for (;;) {
      const slots = this.nearest(dist, hist, pool)
      const taken = new Map<number, number>()
      const out: Array<{ chunkId: number; itemId: number }> = []
      for (const s of slots) {
        const item = this.itemIds[s]!
        const c = taken.get(item) ?? 0
        if (c === 0 && taken.size === k) break
        if (c >= perItem) continue
        taken.set(item, c + 1)
        out.push({ chunkId: this.chunkIds[s]!, itemId: item })
      }
      if (taken.size >= k || slots.length < pool || pool >= n) return out
      pool *= 4
    }
  }

  /** Slots of the k smallest distances, nearest first; `hist` counts rows per distance. */
  private nearest(dist: Uint16Array, hist: Uint32Array, k: number): number[] {
    const n = this.n
    // Smallest threshold with at least k rows at or below it.
    let thr = 0
    let acc = 0
    while (thr <= EMBEDDING_DIM && acc + hist[thr]! < k) acc += hist[thr++]!
    const slots: number[] = []
    for (let s = 0; s < n && slots.length < k; s++) if (dist[s]! < thr) slots.push(s)
    if (thr <= EMBEDDING_DIM) for (let s = 0; s < n && slots.length < k; s++) if (dist[s] === thr) slots.push(s)
    slots.sort((a, b) => dist[a]! - dist[b]!)
    return slots
  }

  private loadFrom(afterChunk: number): void {
    const q = this.db.query(
      'select chunk_id id, v, item_id item, kind from chunk_vec_bin where chunk_id > ? order by chunk_id',
    )
    for (const r of q.iterate(afterChunk) as IterableIterator<Row>) {
      if (this.n === this.live.length) this.grow(this.n + 1)
      const s = this.n++
      this.bits.set(r.v, s * BINARY_BYTES)
      this.chunkIds[s] = r.id
      this.itemIds[s] = r.item
      this.live[s] = 1
      this.kinds[s] = r.kind
      this.counts[r.kind] = (this.counts[r.kind] ?? 0) + 1
      this.maxChunk = r.id
    }
  }

  private grow(min: number): void {
    if (min <= this.live.length) return
    const cap = Math.max(min, Math.ceil(this.live.length * 1.5), 1024)
    const bits = new Uint8Array(cap * BINARY_BYTES)
    bits.set(this.bits.subarray(0, this.n * BINARY_BYTES))
    const chunkIds = new Int32Array(cap)
    chunkIds.set(this.chunkIds.subarray(0, this.n))
    const itemIds = new Int32Array(cap)
    itemIds.set(this.itemIds.subarray(0, this.n))
    const live = new Uint8Array(cap)
    live.set(this.live.subarray(0, this.n))
    const kinds = new Uint8Array(cap)
    kinds.set(this.kinds.subarray(0, this.n))
    this.kinds = kinds
    this.bits = bits
    this.chunkIds = chunkIds
    this.itemIds = itemIds
    this.live = live
  }

  private slotOf(chunkId: number): number {
    let lo = 0
    let hi = this.n - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const v = this.chunkIds[mid]!
      if (v === chunkId) return mid
      if (v < chunkId) lo = mid + 1
      else hi = mid - 1
    }
    return -1
  }

  /** Drops dead slots in place, keeping chunk id order. */
  private compact(): void {
    let w = 0
    for (let s = 0; s < this.n; s++) {
      if (!this.live[s]) continue
      if (w !== s) {
        this.bits.copyWithin(w * BINARY_BYTES, s * BINARY_BYTES, (s + 1) * BINARY_BYTES)
        this.chunkIds[w] = this.chunkIds[s]!
        this.itemIds[w] = this.itemIds[s]!
        this.kinds[w] = this.kinds[s]!
        this.live[w] = 1
      }
      w++
    }
    this.live.fill(0, w, this.n)
    this.n = w
    this.dead = 0
  }
}
