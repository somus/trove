import type { Person } from '../source/plugin.ts'
import type { ChunkLoc, ItemKind, Peer, RemoteMessage, SearchHit } from '../types.ts'

const KINDS = new Set<string>(['pdf', 'document', 'spreadsheet', 'presentation', 'text', 'code', 'image', 'audio', 'video', 'archive', 'message', 'other'])
const MATCHED = new Set<string>(['keyword', 'semantic', 'name'])
/** Above anything the local scoring produces (z-score, word coverage and exact-match bonuses together stay under 25). */
const MAX_SCORE = 25

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function cleanPerson(v: unknown): Person | null {
  if (typeof v !== 'object' || v === null) return null
  const p = v as Record<string, unknown>
  const person = { ...(typeof p.name === 'string' && p.name ? { name: str(p.name, 200) } : {}), ...(typeof p.address === 'string' && p.address ? { address: str(p.address, 320) } : {}) }
  return person.name || person.address ? person : null
}

/** What another device says of where a message is read. Each is opened by this system, so only its own form is taken. */
function cleanLinks(x: Record<string, unknown>): { link?: string; webLink?: string } {
  return {
    ...(typeof x.link === 'string' && /^mid:[^\s]{1,1000}$/i.test(x.link) ? { link: x.link } : {}),
    ...(typeof x.webLink === 'string' && /^https:\/\/[^\s]{1,2000}$/i.test(x.webLink) ? { webLink: x.webLink } : {}),
  }
}

/** The accounts a device says it shares: a few, by id and name. */
export function cleanPeerAccounts(result: unknown): Array<{ id: number; name: string }> {
  const listed = (result as { accounts?: unknown } | null)?.accounts
  if (!Array.isArray(listed)) return []
  return listed.slice(0, 100).flatMap((a) => {
    const x = (typeof a === 'object' && a !== null ? a : {}) as Record<string, unknown>
    return typeof x.id === 'number' && Number.isInteger(x.id) && typeof x.name === 'string' && x.name ? [{ id: x.id, name: str(x.name, 200) }] : []
  })
}

/** A message read from another device, rebuilt field by field as its hits are. */
export function cleanPeerMessage(result: unknown, peer: { id: string; name: string }): RemoteMessage {
  const x = (typeof result === 'object' && result !== null ? result : {}) as Record<string, unknown>
  if (typeof x.itemId !== 'number' || !Number.isInteger(x.itemId)) throw new Error('no such message')
  const author = cleanPerson(x.author)
  return {
    itemId: x.itemId,
    title: str(x.title, 500),
    mtime: num(x.mtime),
    ...(author ? { author } : {}),
    ...cleanLinks(x),
    text: str(x.text, 2_000_000),
    truncated: x.truncated === true,
    ...(typeof x.quoted === 'string' && x.quoted ? { quoted: str(x.quoted, 2_000_000) } : {}),
    recipients: (Array.isArray(x.recipients) ? x.recipients.slice(0, 500) : []).flatMap((r) => cleanPerson(r) ?? []),
    attachments: (Array.isArray(x.attachments) ? x.attachments.slice(0, 200) : []).flatMap((a) => {
      const f = (typeof a === 'object' && a !== null ? a : {}) as Record<string, unknown>
      if (typeof f.itemId !== 'number' || !Number.isInteger(f.itemId)) return []
      return [{ itemId: f.itemId, title: str(f.title, 500), ext: str(f.ext, 20), kind: (KINDS.has(f.kind as string) && f.kind !== 'message' ? f.kind : 'other') as ItemKind, size: num(f.size) }]
    }),
    device: { id: peer.id, name: peer.name },
  }
}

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
    const account = p.account === true
    const author = account ? cleanPerson(x.author) : null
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
        ...(author ? { author } : {}),
        ...(account ? cleanLinks(x) : {}),
        provenance: {
          sourceId: num(p.sourceId),
          sourceName: str(p.sourceName, 200),
          volumeUuid: str(p.volumeUuid, 100),
          volumeName: str(p.volumeName, 200),
          online: of === peer && p.online === true,
          folder: str(p.folder, 2000),
          absolutePath: null,
          ...(account ? { account: true as const } : {}),
          device: { id: of.id, name: of.name },
        },
      },
    ]
  })
}
