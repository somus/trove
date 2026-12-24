// The part of the store that is about the other devices of the group: the catalog this device gives them, the copies
// it keeps of theirs (names, and text and vectors when asked to), and the files it wants from them.
import type { Database } from 'bun:sqlite'
import { BUCKET, type CatalogItem } from '../p2p/catalog.ts'
import { nameWords, quote, searchText } from '../search/query-text.ts'
import { VECTOR_KIND } from '../types.ts'
import type { ChunkLoc, Store, Wanted } from '../types.ts'

const REMOTE_COLUMNS = 'r.item_id itemId, r.source_id sourceId, r.source_name sourceName, r.path, r.title, r.ext, r.kind, r.size, r.mtime, r.indexed_at indexedAt, r.account, r.author_name authorName, r.author_address authorAddress, r.link'

type RemoteStore = Pick<Store, 'catalogItems' | 'catalogStamp' | 'remoteCatalog' | 'setRemoteBucket' | 'keepRemoteDevices' | 'wipeRemoteRemoved' | 'remoteHolding' | 'searchRemote' | 'getRemoteItem' | 'remoteSources' | 'remoteTextDue' | 'setRemoteText' | 'remoteText' | 'remoteTextFrequency' | 'searchRemoteText' | 'dropRemoteText' | 'itemVectors' | 'remoteVectorsDue' | 'setRemoteVectors' | 'remoteVectors' | 'remoteVectorStamp' | 'setRemoteThumb' | 'remoteThumb' | 'remotePassages' | 'dropRemoteVectors' | 'addWanted' | 'removeWanted' | 'listWanted'>

export function remoteStore(db: Database, tx: <T>(fn: () => T) => T): RemoteStore {
  /** Moves with every change to remote_vec: the in-memory copy of it is reloaded when this differs. */
  let vecStamp = 0
  /**
   * The index of kept text holds a removed row's words until its parts are merged, and the log beside the index
   * holds what was written before. Rows of tables are written over as they go (`secure_delete`, see open.ts).
   */
  const wipe = () => {
    db.run("insert into remote_text(remote_text) values ('optimize')")
    db.run('pragma wal_checkpoint(truncate)')
  }
  return {
    wipeRemoteRemoved: wipe,
    catalogItems(sourceIds, bucket) {
      return db
        .query(
          `select i.id itemId, i.source_id sourceId, s.name sourceName, i.path, i.title, i.ext, i.kind, i.size, i.mtime,
                  case when i.state = 'indexed' and s.kind <> 'account' then coalesce(i.indexed_at, 0) else 0 end indexedAt,
                  s.kind = 'account' account, coalesce(i.author_name, '') authorName, coalesce(i.author_address, '') authorAddress, coalesce(i.link, '') link
           from items i join sources s on s.id = i.source_id
           where i.source_id in (select value from json_each(?)) and i.id >= ? and i.id < ? order by i.id`,
        )
        .iterate(JSON.stringify(sourceIds), bucket === undefined ? 0 : bucket * BUCKET, bucket === undefined ? Number.MAX_SAFE_INTEGER : (bucket + 1) * BUCKET) as IterableIterator<CatalogItem>
    },
    catalogStamp(sourceIds) {
      return JSON.stringify(
        db
          .query(
            `select count(*), coalesce(max(id), 0), total(mtime), total(size), total(case when state = 'indexed' then indexed_at else 0 end)
             from items where source_id in (select value from json_each(?))`,
          )
          .values(JSON.stringify(sourceIds))[0],
      )
    },
    remoteCatalog(device) {
      return db.query(`select ${REMOTE_COLUMNS} from remote_items r where r.device = ? order by r.item_id`).iterate(device) as IterableIterator<CatalogItem>
    },
    setRemoteBucket(device, bucket, items) {
      tx(() => {
        const [from, to] = [bucket * BUCKET, (bucket + 1) * BUCKET]
        // Rows are updated in place: a row's id ties it to its name index entry and to any text kept for it.
        const old = new Map((db.query('select item_id itemId, id from remote_items where device = ? and item_id >= ? and item_id < ?').all(device, from, to) as Array<{ itemId: number; id: number }>).map((r) => [r.itemId, r.id]))
        const insert = db.query('insert into remote_items(device, item_id, source_id, source_name, path, title, ext, kind, size, mtime, indexed_at, account, author_name, author_address, link) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        const update = db.query('update remote_items set source_id = ?, source_name = ?, path = ?, title = ?, ext = ?, kind = ?, size = ?, mtime = ?, indexed_at = ?, account = ?, author_name = ?, author_address = ?, link = ? where id = ?')
        const unname = db.query('delete from remote_fts where rowid = ?')
        const name = db.query('insert into remote_fts(rowid, title, words, path) values (?, ?, ?, ?)')
        for (const i of items) {
          let id = old.get(i.itemId)
          if (id === undefined) id = Number(insert.run(device, i.itemId, i.sourceId, i.sourceName, i.path, i.title, i.ext, i.kind, i.size, i.mtime, i.indexedAt, i.account, i.authorName, i.authorAddress, i.link).lastInsertRowid)
          else {
            update.run(i.sourceId, i.sourceName, i.path, i.title, i.ext, i.kind, i.size, i.mtime, i.indexedAt, i.account, i.authorName, i.authorAddress, i.link, id)
            unname.run(id)
            old.delete(i.itemId)
          }
          // The folders count as part of the name; the file name itself is already the title.
          // A message is found by its sender as a file is by its folders.
          name.run(id, i.title, nameWords(i.title), `${i.path.slice(0, Math.max(0, i.path.lastIndexOf('/')))} ${i.authorName} ${i.authorAddress}`.trim())
        }
        for (const id of old.values()) {
          unname.run(id)
          db.query('delete from remote_text where rowid = ?').run(id)
          vecStamp += db.query('delete from remote_vec where remote_id = ?').run(id).changes
          db.query('delete from remote_thumbs where remote_id = ?').run(id)
          db.query('delete from remote_items where id = ?').run(id)
        }
      })
    },
    keepRemoteDevices(keep) {
      let removed = 0
      tx(() => {
        const list = JSON.stringify(keep)
        const gone = '(select id from remote_items where device not in (select value from json_each(?)))'
        db.query(`delete from remote_fts where rowid in ${gone}`).run(list)
        db.query(`delete from remote_text where rowid in ${gone}`).run(list)
        vecStamp += db.query(`delete from remote_vec where remote_id in ${gone}`).run(list).changes
        db.query(`delete from remote_thumbs where remote_id in ${gone}`).run(list)
        removed = db.query('delete from remote_items where device not in (select value from json_each(?))').run(list).changes
        db.query('delete from wanted where device not in (select value from json_each(?))').run(list)
      })
      if (removed) wipe()
    },
    remoteHolding(devices, phrases) {
      const has = 'r.id in (select rowid from remote_text where remote_text match ? union select rowid from remote_fts where remote_fts match ?)'
      const rows = db.query(`select r.id from remote_items r where r.device in (select value from json_each(?)) and ${phrases.map(() => has).join(' and ')}`).values(JSON.stringify(devices), ...phrases.flatMap((p) => [p, p])) as number[][]
      return rows.map(([id]) => id!)
    },
    searchRemote(devices, terms, filters, limit, only) {
      if (!devices.length || !terms.length) return []
      const query = db.query(
        `select r.device, ${REMOTE_COLUMNS} from remote_fts f join remote_items r on r.id = f.rowid
         where remote_fts match ? and r.device in (select value from json_each(?))
           and (? is null or r.kind in (select value from json_each(?)))
           and (? is null or r.ext in (select value from json_each(?)))
           and r.mtime >= ? and r.mtime < ?
           and (? is null or exists (select 1 from json_each(?) w where lower(r.author_name || ' ' || r.author_address) like '%' || w.value || '%'))
           and (? is null or r.id in (select value from json_each(?)))
         order by f.rank, r.mtime desc limit ?`,
      )
      const run = (match: string) =>
        query.all(
          match,
          JSON.stringify(devices),
          ...[filters.kinds, filters.exts].flatMap((list) => (list ? [1, JSON.stringify(list)] : [null, '[]'])),
          filters.modified?.from ?? -Number.MAX_SAFE_INTEGER,
          filters.modified?.to ?? Number.MAX_SAFE_INTEGER,
          ...(filters.from ? [1, JSON.stringify(filters.from.map((w) => w.toLowerCase()))] : [null, '[]']),
          ...(only ? [1, JSON.stringify(only)] : [null, '[]']),
          limit,
        ) as Array<CatalogItem & { device: string }>
      // Every word first; failing that, the files with most of them.
      const all = run(terms.map(quote).join(' AND '))
      return all.length || terms.length < 2 ? all : run(terms.map(quote).join(' OR '))
    },
    getRemoteItem(device, itemId) {
      return db.query(`select ${REMOTE_COLUMNS} from remote_items r where device = ? and item_id = ?`).get(device, itemId) as CatalogItem | null
    },
    remoteSources(device) {
      return db.query('select source_id id, source_name name, count(*) files, sum(text_at > 0) kept, max(account) account from remote_items where device = ? group by 1, 2 order by 2').all(device) as Array<{ id: number; name: string; files: number; kept: number; account: number }>
    },
    remoteTextDue(device, limit) {
      return (db.query('select item_id itemId, indexed_at indexedAt from remote_items where device = ? and indexed_at > text_at limit ?').all(device, limit) as Array<{ itemId: number; indexedAt: number }>)
    },
    setRemoteText(device, itemId, indexedAt, text) {
      tx(() => {
        const row = db.query('select id from remote_items where device = ? and item_id = ?').get(device, itemId) as { id: number } | null
        if (!row) return
        db.query('delete from remote_text where rowid = ?').run(row.id)
        const plain = searchText(text)
        if (text) db.query('insert into remote_text(rowid, text, original) values (?, ?, ?)').run(row.id, plain, plain === text ? null : text)
        db.query('update remote_items set text_at = ? where id = ?').run(indexedAt, row.id)
      })
    },
    remoteText(device, itemId) {
      const row = db.query('select coalesce(t.original, t.text) text from remote_items r join remote_text t on t.rowid = r.id where r.device = ? and r.item_id = ?').get(device, itemId) as { text: string } | null
      return row?.text ?? null
    },
    remoteTextFrequency(phrases, cap) {
      const count = db.query('select count(*) n from (select rowid from remote_text where remote_text match ? limit ?)')
      return {
        // One row per kept text: counted without reading the texts.
        files: (db.query('select count(*) n from remote_text_docsize').get() as { n: number }).n,
        df: phrases.map((p) => (count.get(quote(p), cap) as { n: number }).n),
      }
    },
    searchRemoteText(devices, phrases, every, filters, limit, only) {
      if (!devices.length || !phrases.length) return []
      const rows = db
        .query(
          `select r.id, r.device, ${REMOTE_COLUMNS}, snippet(remote_text, 0, char(1), char(2), '…', 32) snippet
           from remote_text t join remote_items r on r.id = t.rowid
           where remote_text match ? and r.device in (select value from json_each(?))
             and (? is null or r.kind in (select value from json_each(?)))
             and (? is null or r.ext in (select value from json_each(?)))
             and r.mtime >= ? and r.mtime < ?
             and (? is null or r.id in (select value from json_each(?)))
           order by t.rank limit ?`,
        )
        .all(
          phrases.map(quote).join(every ? ' AND ' : ' OR '),
          JSON.stringify(devices),
          ...[filters.kinds, filters.exts].flatMap((list) => (list ? [1, JSON.stringify(list)] : [null, '[]'])),
          filters.modified?.from ?? -Number.MAX_SAFE_INTEGER,
          filters.modified?.to ?? Number.MAX_SAFE_INTEGER,
          ...(only ? [1, JSON.stringify(only)] : [null, '[]']),
          limit,
        ) as Array<CatalogItem & { id: number; device: string; snippet: string }>
      // Which of the phrases each file has: all of them when every one was asked for.
      const ids = JSON.stringify(rows.map((r) => r.id))
      const within = db.query('select rowid id from remote_text where remote_text match ? and rowid in (select value from json_each(?))')
      const found = phrases.map((p) => (every ? null : new Set((within.all(quote(p), ids) as Array<{ id: number }>).map((r) => r.id))))
      return rows.map(({ id, ...r }) => ({ ...r, has: found.map((f) => !f || f.has(id)) }))
    },
    dropRemoteText() {
      tx(() => {
        db.run('delete from remote_text')
        db.run('delete from remote_vec')
        db.run('update remote_items set text_at = 0, vec_at = 0')
        vecStamp++
      })
      wipe()
    },
    itemVectors(itemId, from, limit, media = false) {
      const rows = db
        .query(
          `select v.v, c.text, b.kind, c.loc from chunks c join chunk_vec_i8 v on v.chunk_id = c.id join chunk_vec_bin b on b.chunk_id = c.id
           where c.item_id = ? and c.ord >= ? ${media ? '' : `and b.kind = ${VECTOR_KIND.text}`} order by c.ord limit ?`,
        )
        .all(itemId, from, limit) as Array<{ v: Uint8Array; text: string; kind: number; loc: string }>
      return rows.map(({ loc, ...r }) => ({ ...r, second: (JSON.parse(loc) as ChunkLoc).second }))
    },
    remoteVectorsDue(device, limit) {
      return db.query('select item_id itemId, indexed_at indexedAt from remote_items where device = ? and indexed_at > vec_at limit ?').all(device, limit) as Array<{ itemId: number; indexedAt: number }>
    },
    setRemoteVectors(device, itemId, indexedAt, passages) {
      tx(() => {
        const row = db.query('select id from remote_items where device = ? and item_id = ?').get(device, itemId) as { id: number } | null
        if (!row) return
        db.query('delete from remote_vec where remote_id = ?').run(row.id)
        const insert = db.query('insert into remote_vec(remote_id, v, snippet, kind) values (?, ?, ?, ?)')
        for (const p of passages) insert.run(row.id, p.v, p.snippet, p.kind ?? VECTOR_KIND.text)
        db.query('update remote_items set vec_at = ? where id = ?').run(indexedAt, row.id)
        vecStamp++
      })
    },
    remoteVectors() {
      return { stamp: vecStamp, rows: db.query('select id, remote_id remoteId, v, kind from remote_vec order by id').iterate() as IterableIterator<{ id: number; remoteId: number; v: Uint8Array; kind: number }> }
    },
    remoteVectorStamp() {
      return vecStamp
    },
    setRemoteThumb(device, itemId, mtime, data) {
      db.query('insert or replace into remote_thumbs(remote_id, mtime, data) select id, ?, ? from remote_items where device = ? and item_id = ?').run(mtime, data, device, itemId)
    },
    remoteThumb(device, itemId) {
      return db.query('select t.mtime, t.data from remote_thumbs t join remote_items r on r.id = t.remote_id where r.device = ? and r.item_id = ?').get(device, itemId) as { mtime: number; data: Uint8Array } | null
    },
    remotePassages(ids, devices, only) {
      return db
        .query(
          `select v.id, v.snippet, r.device, ${REMOTE_COLUMNS} from remote_vec v join remote_items r on r.id = v.remote_id
           where v.id in (select value from json_each(?)) and r.device in (select value from json_each(?))
             and (? is null or r.id in (select value from json_each(?)))`,
        )
        .all(JSON.stringify(ids), JSON.stringify(devices), ...(only ? [1, JSON.stringify(only)] : [null, '[]'])) as Array<CatalogItem & { device: string; id: number; snippet: string }>
    },
    dropRemoteVectors() {
      tx(() => {
        db.run('delete from remote_vec')
        db.run('update remote_items set vec_at = 0')
        vecStamp++
      })
    },
    addWanted(want) {
      db.query('insert or replace into wanted(device, item_id, name, dir, at) values (?, ?, ?, ?, ?)').run(want.device, want.itemId, want.name, want.dir, want.at)
    },
    removeWanted(device, itemId) {
      db.query('delete from wanted where device = ? and item_id = ?').run(device, itemId)
    },
    listWanted(device) {
      return db.query('select device, item_id itemId, name, dir, at from wanted where ? is null or device = ? order by at').all(device ?? null, device ?? null) as Wanted[]
    },
  }
}
