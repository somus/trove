// The catalog: the names, sizes and dates of the files a device shares, copied to every other device in its group
// so they still show up in a search while the device that holds them is asleep. No text is copied.
//
// The copy is kept current without the sender tracking changes: items fall into buckets by id, each side hashes its
// buckets, and only the ones that differ are sent again.

import { createHash } from 'node:crypto'
import type { ItemKind } from '../types.ts'

/** Items per bucket. A bucket is one reply, which has to fit the transport's limit even with long paths. */
export const BUCKET = 512
const MAX_BUCKETS = 20_000
const KINDS = new Set<string>(['pdf', 'document', 'spreadsheet', 'presentation', 'text', 'code', 'image', 'audio', 'video', 'archive', 'message', 'other'])

export interface CatalogItem {
  itemId: number
  sourceId: number
  sourceName: string
  /** Path relative to the source root. */
  path: string
  title: string
  ext: string
  kind: ItemKind
  size: number
  /** Unix seconds. */
  mtime: number
  /** When its device last indexed its text, unix seconds; 0 if it has not. A device keeping text fetches it again when this moves. */
  indexedAt: number
  /** 1 for an item of an account, whose text and vectors are never copied. */
  account: number
  /** Who sent a message, and its standard address (`mid:`); empty for a file. */
  authorName: string
  authorAddress: string
  link: string
}

const bucketOf = (itemId: number) => Math.floor(itemId / BUCKET)
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0)

/**
 * An item within the bounds a copy of it is kept to. The device that holds the file hashes it in this form too:
 * hashed as it is, a file whose extension or path is longer than a copy keeps would never match its copy, and its
 * bucket would be sent again at every round.
 */
function bounded(i: CatalogItem): CatalogItem {
  return {
    itemId: i.itemId,
    sourceId: int(i.sourceId),
    sourceName: str(i.sourceName, 200),
    path: str(i.path, 2000),
    title: str(i.title, 500),
    ext: str(i.ext, 20),
    kind: (KINDS.has(i.kind) ? i.kind : 'other') as ItemKind,
    size: Math.max(0, int(i.size)),
    mtime: int(i.mtime),
    indexedAt: Math.max(0, int(i.indexedAt)),
    account: i.account ? 1 : 0,
    authorName: str(i.authorName, 200),
    authorAddress: str(i.authorAddress, 320),
    link: /^mid:/.test(str(i.link, 1000)) ? str(i.link, 1000) : '',
  }
}

/** One hash per bucket of `items`, which must be in id order. Both sides compute it from their own rows. */
export function fingerprints(items: Iterable<CatalogItem>): Map<number, string> {
  const out = new Map<number, string>()
  let bucket = -1
  let hash = createHash('sha1')
  const close = () => {
    if (bucket >= 0) out.set(bucket, hash.digest('hex').slice(0, 16))
  }
  for (const raw of items) {
    const i = bounded(raw)
    if (bucketOf(i.itemId) !== bucket) {
      close()
      bucket = bucketOf(i.itemId)
      hash = createHash('sha1')
    }
    // A file is hashed as releases before accounts hashed it, so a device on one of those still matches its copy.
    hash.update(JSON.stringify([i.itemId, i.sourceId, i.sourceName, i.path, i.title, i.ext, i.kind, i.size, i.mtime, i.indexedAt, ...(i.account ? [i.authorName, i.authorAddress, i.link] : [])]))
  }
  close()
  return out
}

/** A device's bucket hashes as it sent them. Another machine's word: anything malformed is left out. */
export function cleanFingerprints(raw: unknown): Map<number, string> {
  const list = (raw as { buckets?: unknown } | null)?.buckets
  const out = new Map<number, string>()
  if (!Array.isArray(list)) return out
  for (const entry of list.slice(0, MAX_BUCKETS)) {
    if (Array.isArray(entry) && Number.isInteger(entry[0]) && entry[0] >= 0 && typeof entry[1] === 'string') out.set(entry[0], entry[1].slice(0, 16))
  }
  return out
}


/** The items of one bucket as a device sent them, rebuilt field by field. Items of another bucket are left out. */
export function cleanItems(raw: unknown, bucket: number): CatalogItem[] {
  const list = (raw as { items?: unknown } | null)?.items
  if (!Array.isArray(list)) return []
  const seen = new Set<number>()
  return list.slice(0, BUCKET).flatMap((x): CatalogItem[] => {
    const i = x as Record<string, unknown> | null
    if (typeof i !== 'object' || i === null || !Number.isInteger(i.itemId) || bucketOf(i.itemId as number) !== bucket || seen.has(i.itemId as number)) return []
    seen.add(i.itemId as number)
    return [bounded(i as unknown as CatalogItem)]
  })
}
