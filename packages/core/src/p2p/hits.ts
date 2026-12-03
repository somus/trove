import type { ChunkLoc, ItemKind, Peer, SearchHit } from '../types.ts'

const KINDS = new Set<string>(['pdf', 'document', 'spreadsheet', 'presentation', 'text', 'code', 'image', 'audio', 'video', 'archive', 'other'])
const MATCHED = new Set<string>(['keyword', 'semantic', 'name'])
/** Above anything the local scoring produces (z-score, word coverage and exact-match bonuses together stay under 25). */
const MAX_SCORE = 25

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function cleanLoc(v: unknown): ChunkLoc | null {
  if (typeof v !== 'object' || v === null) return null
  const l = v as Record<string, unknown>
  const loc: ChunkLoc = { charStart: num(l.charStart), charEnd: num(l.charEnd) }
  if (typeof l.page === 'number' && Number.isFinite(l.page)) loc.page = l.page
  if (Array.isArray(l.headingPath)) loc.headingPath = l.headingPath.slice(0, 10).map((h) => str(h, 200))
  return loc
}

/**
 * Search hits from another device in the group, rebuilt field by field. A peer is another machine: nothing it sends is trusted
 * for shape, size or score, and it never names a path on this machine or which device it is.
 */
export function cleanPeerHits(result: unknown, peer: Peer, max: number, members: Peer[] = []): SearchHit[] {
  const raw = (result as { hits?: unknown } | null)?.hits
  if (!Array.isArray(raw)) return []
  return raw.slice(0, max).flatMap((h): SearchHit[] => {
    if (typeof h !== 'object' || h === null) return []
    const x = h as Record<string, unknown>
    const p = (typeof x.provenance === 'object' && x.provenance !== null ? x.provenance : {}) as Record<string, unknown>
    if (typeof x.itemId !== 'number' || !Number.isInteger(x.itemId) || typeof x.title !== 'string') return []
    // A device that keeps the others' text may answer for one that is away. It can only name a member, and never
    // the asker's own files as someone else's.
    const of = x.onBehalf === undefined ? peer : members.find((m) => m.id === x.onBehalf)
    if (!of) return []
    return [
      {
        itemId: x.itemId,
        kind: (KINDS.has(x.kind as string) ? x.kind : 'other') as ItemKind,
        title: str(x.title, 500),
        ext: str(x.ext, 20),
        size: num(x.size),
        mtime: num(x.mtime),
        score: Math.min(MAX_SCORE, Math.max(0, num(x.score))),
        snippet: str(x.snippet, 2000),
        loc: cleanLoc(x.loc),
        matched: Array.isArray(x.matched) ? (x.matched.filter((m) => MATCHED.has(m as string)) as SearchHit['matched']) : [],
        provenance: {
          sourceId: num(p.sourceId),
          sourceName: str(p.sourceName, 200),
          volumeUuid: str(p.volumeUuid, 100),
          volumeName: str(p.volumeName, 200),
          online: of === peer && p.online === true,
          folder: str(p.folder, 2000),
          absolutePath: null,
          device: { id: of.id, name: of.name },
        },
      },
    ]
  })
}
