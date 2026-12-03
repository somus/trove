import type { EmbedDocumentInput, Embedder } from '../types.ts'
import { EMBEDDING_DIM } from '../types.ts'
import { ftsTerms } from '../search/query-text.ts'

/** FNV-1a, 32 bit. */
function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}

/** Hashed bag of words in 768 dims, L2-normalised: texts are "similar" exactly when they share words. */
export function hashEmbed(text: string): Float32Array {
  const v = new Float32Array(EMBEDDING_DIM)
  for (const w of ftsTerms(text)) {
    const h = hash(w)
    v[h % EMBEDDING_DIM]! += h & 0x80000000 ? 1 : -1
  }
  let norm = 0
  for (const x of v) norm += x * x
  norm = Math.sqrt(norm)
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i]! /= norm
  return v
}

/** Deterministic Embedder for tests and benchmarks. Set `fail` to make every call throw. */
export class FakeEmbedder implements Embedder {
  readonly modelId: string = 'fake-hashed-bow-768'
  fail = false
  queries = 0

  async embedDocuments(inputs: EmbedDocumentInput[]): Promise<Float32Array[]> {
    if (this.fail) throw new Error('embedder unavailable')
    return inputs.map((i) => hashEmbed(i.text))
  }

  async embedQuery(text: string): Promise<Float32Array> {
    this.queries++
    if (this.fail) throw new Error('embedder unavailable')
    return hashEmbed(text)
  }

  async stop(): Promise<void> {}
}
