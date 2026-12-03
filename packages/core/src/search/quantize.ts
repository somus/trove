import { EMBEDDING_DIM } from '../types.ts'

/** Fixed symmetric int8 scale for L2-normalised vectors (components stay well inside +-0.5). */
export const INT8_SCALE = 254
export const BINARY_BYTES = EMBEDDING_DIM / 8

/** float32 -> int8 with the fixed scale, clamped to [-127, 127]. */
export function toInt8(vec: Float32Array): Int8Array {
  const out = new Int8Array(vec.length)
  for (let i = 0; i < vec.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(vec[i]! * INT8_SCALE)))
  return out
}

/** Sign bits, MSB first: bit set when the component is > 0. 768 dims -> 96 bytes. */
export function toBinary(vec: Float32Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(vec.length / 8))
  for (let i = 0; i < vec.length; i++) if (vec[i]! > 0) out[i >> 3]! |= 0x80 >> (i & 7)
  return out
}

/** Approximate cosine between a float32 query and an int8 document vector. */
export function dotInt8(q: Float32Array, doc: Int8Array): number {
  let s = 0
  for (let i = 0; i < q.length; i++) s += q[i]! * doc[i]!
  return s / INT8_SCALE
}
