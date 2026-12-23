// A search's results as the caller gets them: each file with its snippet, where in it the match is, and where the
// file is.
import { join } from 'node:path'
import { type ChunkLoc, type ItemKind, type SearchHit, VECTOR_KIND } from '../types.ts'
import { SPEECH_SECONDS } from '../extract/audio.ts'
import { dotInt8 } from './quantize.ts'
import { plainSnippet } from './query-text.ts'
import { SNIPPET_TOKENS } from './scoring.ts'
import type { Database } from 'bun:sqlite'
import type { Acc, MatchedIn } from './arms.ts'

/** 75 as "1:15", 3725 as "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.floor(seconds)
  const mm = String(Math.floor(s / 60) % 60)
  const ss = String(s % 60).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

export type Scored = { itemId: number; score: number; acc: Acc | null; shown?: { chunk: number; in: MatchedIn } }

export function createResults({ db }: { db: Database }) {
  /**
   * The second within a written passage of a recording (SPEECH_SECONDS from `from`) where the window of sound
   * closest to the query starts: a passage starts every thirty seconds, so its own second can be that much early.
   */
  function heardAt(qvec: Float32Array, itemId: number, from: number): number | null {
    const windows = db
      .query(
        `select json_extract(c.loc, '$.second') second, v.v from chunks c
         join chunk_vec_bin b on b.chunk_id = c.id and b.kind = ${VECTOR_KIND.audio} join chunk_vec_i8 v on v.chunk_id = c.id
         where c.item_id = ? and json_extract(c.loc, '$.second') >= ? and json_extract(c.loc, '$.second') < ?`,
      )
      .all(itemId, from, from + SPEECH_SECONDS) as Array<{ second: number; v: Uint8Array }>
    let best: { second: number; score: number } | null = null
    for (const w of windows) {
      const score = dotInt8(qvec, new Int8Array(w.v.buffer, w.v.byteOffset, w.v.byteLength))
      if (!best || score > best.score) best = { second: w.second, score }
    }
    return best?.second ?? null
  }

  function hits(scored: Scored[], snippetMatch: string | null, terms: string[], prefixLast = false, qvec: Float32Array | null = null): SearchHit[] {
    if (!scored.length) return []
    const rows = db
      .query(
        // An account has no volume: it is online unless its last sync failed, and its items have no path to open.
        `select i.id, i.kind, i.title, i.ext, i.size, i.mtime, i.path, i.source_id, i.author_name, i.author_address, i.link, s.name source_name, s.root,
           v.uuid volume_uuid, v.name volume_name, v.mount_point, v.online,
           (select y.error from source_sync y where y.source_id = s.id) sync_error
         from items i join sources s on s.id = i.source_id left join volumes v on v.uuid = s.volume_uuid
         where i.id in (select value from json_each(?))`,
      )
      .all(JSON.stringify(scored.map((s) => s.itemId))) as Array<{
      id: number
      kind: string
      title: string
      ext: string
      size: number
      mtime: number
      path: string
      source_id: number
      author_name: string | null
      author_address: string | null
      link: string | null
      source_name: string
      root: string | null
      volume_uuid: string | null
      volume_name: string | null
      mount_point: string | null
      online: number | null
      sync_error: string | null
    }>
    const byId = new Map(rows.map((r) => [r.id, r]))
    const chunkQ = db.query('select text, loc from chunks where id = ?')
    const snippetQ = db.query(`select snippet(chunks_fts, 0, char(1), char(2), '…', ${SNIPPET_TOKENS}) s from chunks_fts where chunks_fts match ? and rowid = ?`)

    return scored.flatMap(({ itemId, score, acc, shown }): SearchHit[] => {
      const r = byId.get(itemId)
      if (!r) return []
      let snippet = ''
      let loc: ChunkLoc | null = null
      if (shown) {
        const c = chunkQ.get(shown.chunk) as { text: string; loc: string } | null
        if (c) {
          loc = JSON.parse(c.loc) as ChunkLoc
          if (shown.chunk === acc?.keywordChunk && snippetMatch) snippet = (snippetQ.get(snippetMatch, shown.chunk) as { s: string } | null)?.s ?? ''
          if (!snippet) snippet = plainSnippet(c.text, terms, undefined, prefixLast)
          // The words said keep the passage; the moment is where in it the sound is closest to the query.
          if (loc.second !== undefined && c.text && qvec) loc.second = heardAt(qvec, itemId, loc.second) ?? loc.second
          // Where it is in the recording, before the words said there. A passage of sound has no words to show.
          if (loc.second !== undefined) snippet = c.text ? `at ${clock(loc.second)}: ${snippet}` : `at ${clock(loc.second)}`
        }
      }
      const account = r.volume_uuid === null
      const online = account ? r.sync_error === null : r.online === 1 && r.mount_point !== null
      const slash = r.path.lastIndexOf('/')
      return [
        {
          itemId,
          kind: r.kind as ItemKind,
          title: r.title,
          ext: r.ext,
          size: r.size,
          mtime: r.mtime,
          score,
          snippet,
          loc,
          matched: acc ? (['keyword', 'semantic', 'name'] as const).filter((m) => acc.matched.has(m)) : [],
          ...(shown ? { matchedIn: shown.in } : {}),
          ...(r.author_name !== null || r.author_address !== null ? { author: { ...(r.author_name === null ? {} : { name: r.author_name }), ...(r.author_address === null ? {} : { address: r.author_address }) } } : {}),
          ...(r.link === null ? {} : { link: r.link }),
          provenance: {
            sourceId: r.source_id,
            sourceName: r.source_name,
            volumeUuid: r.volume_uuid ?? '',
            volumeName: r.volume_name ?? '',
            online,
            folder: slash < 0 ? '' : r.path.slice(0, slash),
            absolutePath: online && !account ? join(r.mount_point!, r.root!, r.path) : null,
            ...(account ? { account: true as const } : {}),
          },
        },
      ]
    })
  }

  return { hits }
}
