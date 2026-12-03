// Content hashing. SHA-256 via Bun.CryptoHasher runs at ~2.4 GB/s on M1 Pro (ARMv8 SHA extensions), is built in, and
// is cryptographic, so it can double as a dedupe key across volumes. It only runs after a file's metadata changed.
import type { ItemStat } from '../types.ts'

export async function hashFile(path: string): Promise<Uint8Array> {
  const h = new Bun.CryptoHasher('sha256')
  for await (const chunk of Bun.file(path).stream()) h.update(chunk)
  return new Uint8Array(h.digest())
}

export function sameHash(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Size, mtime and inode are trusted when they all match; any difference means "maybe changed" and the hash decides. */
export function statChanged(known: Pick<ItemStat, 'size' | 'mtime' | 'inode'>, now: Pick<ItemStat, 'size' | 'mtime' | 'inode'>): boolean {
  return known.size !== now.size || known.mtime !== now.mtime || known.inode !== now.inode
}
