// Search by meaning over the vectors kept for other devices (remote_vec). They are held in memory as one block
// and scanned whole for each query: tens of thousands of passages take a few tens of milliseconds, with no native
// library, which a device that indexes nothing does not have.

import { INT8_SCALE } from '../search/quantize.ts'
import { clock, SCORING, STATS_MIN, STD_FLOOR } from '../search/searcher.ts'
import type { TroveStore } from '../db/store.ts'
import { EMBEDDING_DIM, VECTOR_KIND } from '../types.ts'

/** How much of a passage is kept beside its vector, to show with a result. */
export const PASSAGE_SNIPPET_CHARS = 240

/** A reply to `vectors` from another device, rebuilt: nothing it sends is trusted for shape or size. */
export function cleanPassages(page: unknown, max: number): Array<{ v: Uint8Array; snippet: string; kind: number }> {
  const raw = (page as { passages?: unknown } | null)?.passages
  if (!Array.isArray(raw)) return []
  return raw.slice(0, max).flatMap((p) => {
    const { v, snippet, kind, second } = (typeof p === 'object' && p !== null ? p : {}) as { v?: unknown; snippet?: unknown; kind?: unknown; second?: unknown }
    if (typeof v !== 'string' || v.length > 2 * EMBEDDING_DIM) return []
    const bytes = new Uint8Array(Buffer.from(v, 'base64'))
    if (bytes.length !== EMBEDDING_DIM) return []
    const media = kind === VECTOR_KIND.picture || kind === VECTOR_KIND.audio
    // What a picture shows or a recording says has no words to show: its moment, when it has one.
    const moment = media && typeof second === 'number' && second >= 0 && Number.isFinite(second) ? `at ${clock(second)}` : ''
    return [{ v: bytes, snippet: media ? moment : typeof snippet === 'string' ? snippet.slice(0, PASSAGE_SNIPPET_CHARS) : '', kind: media ? kind : VECTOR_KIND.text }]
  })
}

export interface KeptVectors {
  /**
   * The kept passages nearest to the query, at most one per file and `limit` in all, best first. A passage counts
   * as the local search counts one: it stands out from the rest for this query and reaches the similarity floor.
   */
  search(qvec: Float32Array, limit: number): Array<{ id: number; score: number }>
}

/** The floor and step of a kind of vector that is judged by how far it clears a floor, as the local search judges it. */
const FLOORS: Record<number, { floor: number; step: number }> = {
  [VECTOR_KIND.picture]: { floor: SCORING.pictureFloor, step: SCORING.pictureStep },
  [VECTOR_KIND.audio]: { floor: SCORING.audioFloor, step: SCORING.audioStep },
}

export function keptVectors(store: Pick<TroveStore, 'remoteVectors' | 'remoteVectorStamp'>): KeptVectors {
  let held: { stamp: number; n: number; vecs: Int8Array; ids: Int32Array; files: Int32Array; kinds: Uint8Array } | null = null
  function load() {
    const { stamp, rows } = store.remoteVectors()
    const all = [...rows]
    const vecs = new Int8Array(all.length * EMBEDDING_DIM)
    all.forEach((r, i) => vecs.set(new Int8Array(r.v.buffer, r.v.byteOffset, EMBEDDING_DIM), i * EMBEDDING_DIM))
    return { stamp, n: all.length, vecs, ids: Int32Array.from(all, (r) => r.id), files: Int32Array.from(all, (r) => r.remoteId), kinds: Uint8Array.from(all, (r) => r.kind ?? VECTOR_KIND.text) }
  }
  return {
    search(qvec, limit) {
      if (!held || held.stamp !== store.remoteVectorStamp()) held = load()
      const { n, vecs, ids, files, kinds } = held
      if (!n) return []
      const sims = new Float32Array(n)
      let texts = 0
      let sum = 0
      let squares = 0
      for (let i = 0, at = 0; i < n; i++) {
        let s = 0
        for (let d = 0; d < EMBEDDING_DIM; d++) s += qvec[d]! * vecs[at++]!
        s /= INT8_SCALE
        sims[i] = s
        if (kinds[i] !== VECTOR_KIND.text) continue
        texts++
        sum += s
        squares += s * s
      }
      const mean = texts ? sum / texts : 0
      const std = Math.max(STD_FLOOR, Math.sqrt(Math.max(0, texts ? squares / texts - mean * mean : 0)))
      // Too few passages to judge "stands out" by: any passage with something in common counts, as in the local search.
      const judged = texts >= STATS_MIN
      const best = new Map<number, { id: number; score: number }>()
      for (let i = 0; i < n; i++) {
        const sim = sims[i]!
        const media = FLOORS[kinds[i]!]
        const score = media ? SCORING.zGate + (sim - media.floor) / media.step : judged ? (sim - mean) / std : SCORING.zGate + sim
        if (media ? sim < media.floor : judged ? sim < SCORING.semanticFloor || score < SCORING.zGate : sim <= 0) continue
        const file = files[i]!
        if (!best.has(file) || best.get(file)!.score < score) best.set(file, { id: ids[i]!, score })
      }
      return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit)
    },
  }
}
