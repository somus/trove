import type { Database } from 'bun:sqlite'
import { nameDate, nameWords, searchText } from '../search/query-text.ts'
import { existsSync, statSync } from 'node:fs'
import type {
  AccountStore,
  ChunkLoc,
  ChunkInput,
  Context,
  Given,
  ItemStat,
  ItemState,
  NewItem,
  QueueEntry,
  QueueOp,
  Source,
  SourceStats,
  Store,
  StoreStats,
  StoredVector,
  SyncState,
} from '../types.ts'
import type { Account, Person } from '../source/plugin.ts'
import { EMBEDDING_DIM, MAX_QUEUE_ATTEMPTS, VECTOR_KIND } from '../types.ts'
import { passageHash, writeItemDates } from './schema.ts'
import { toBinary, toInt8 } from '../search/quantize.ts'
import { recipientMatches, senderMatches } from '../search/filter-sql.ts'
import { openDatabase } from './open.ts'
import { remoteStore } from './remote-store.ts'
import { type ItemRow, type SourceRow, type VolumeRow, toItem, toSource, toVolume } from './rows.ts'

/** Opens kept: years of use for one person, and a bound on the table. */
const MAX_OPENS = 20_000
const MAX_GIVEN = 10_000
const GIVEN_KEPT_S = 90 * 86_400

/** The Store plus its connection, which the searcher queries directly. */
export interface TroveStore extends Store, AccountStore {
  readonly db: Database
  readonly readonly: boolean
}

export interface OpenStoreOptions {
  /** Reader processes open the file read-only; it must already be migrated by the writer. */
  readonly?: boolean
  /** Clock in unix seconds, injectable for tests. */
  now?: () => number
}

/** Failed queue entries wait 60 s, doubling per attempt, at most a day. */
const BACKOFF_BASE_S = 60
const BACKOFF_MAX_S = 86_400
/** How long the second pass over a long file may wait behind other work. */
const REST_MAX_WAIT_S = 600

/** Item removals after which the next checkpoint merges the name index. */
const NAME_INDEX_MERGE_AFTER = 1000

/** Passages written per transaction when a long document is stored in slices. */
const CONTENT_SLICE = 250

/** Tombstones kept after a checkpoint so readers in other processes can catch up incrementally. */
const TOMBSTONES_KEPT = 100_000

// The stat (or kind) differs from the stored row: the content must be processed again.
const STAT_CHANGED = `(items.size is not excluded.size or items.mtime is not excluded.mtime
  or items.inode is not excluded.inode or items.birthtime is not excluded.birthtime or items.kind is not excluded.kind)`

export function openStore(dbFile: string, opts: OpenStoreOptions = {}): TroveStore {
  const readonly = opts.readonly ?? false
  const db = openDatabase(dbFile, { readonly })
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000))
  const json = (ids: number[]) => JSON.stringify(ids)

  const tx = <T>(fn: () => T): T => db.transaction(fn).immediate()
  /** Items deleted since the name index was last merged. */
  let removed = 0

  function insertChunks(itemId: number, chunks: ChunkInput[], firstOrd: number) {
    const insChunk = db.query('insert into chunks(item_id, ord, text, norm, loc, hash) values (?, ?, ?, ?, ?, ?) returning id')
    const { title } = db.query('select title from items where id = ?').get(itemId) as { title: string }
    const insBin = db.query('insert into chunk_vec_bin(chunk_id, item_id, v, kind) values (?, ?, ?, ?)')
    const insI8 = db.query('insert into chunk_vec_i8(chunk_id, v) values (?, ?)')
    chunks.forEach((c, i) => {
      // What the keyword index holds for the passage, kept only when it is not the text itself.
      const plain = searchText(c.text)
      const { id } = insChunk.get(itemId, firstOrd + i, c.text, plain === c.text ? null : plain, JSON.stringify(c.loc), c.media ? null : passageHash(title, c.text)) as { id: number }
      const stored = c.vector instanceof Float32Array ? { bin: toBinary(c.vector), i8: new Uint8Array(toInt8(c.vector).buffer) } : c.vector
      insBin.run(id, itemId, stored.bin, c.media ? VECTOR_KIND[c.media] : VECTOR_KIND.text)
      insI8.run(id, stored.i8)
    })
  }

  const getSource = (id: number): Source | null => {
    const r = db.query('select * from sources where id = ?').get(id) as SourceRow | null
    return r ? toSource(r) : null
  }

  const contextOf = (id: number): Context | null => {
    const r = db.query('select id, name from contexts where id = ?').get(id) as { id: number; name: string } | null
    if (!r) return null
    const ids = db.query('select source_id from context_sources where context_id = ? order by source_id').values(id) as number[][]
    return { id: r.id, name: r.name, sourceIds: ids.map((x) => x[0]!) }
  }

  const store: TroveStore = {
    db,
    readonly,

    close() {
      db.close()
    },

    getMeta(key) {
      const r = db.query('select value from meta where key = ?').get(key) as { value: string } | null
      return r?.value ?? null
    },
    setMeta(key, value) {
      db.query('insert or replace into meta(key, value) values (?, ?)').run(key, value)
    },

    upsertVolume(v) {
      db.query(
        `insert into volumes(uuid, name, mount_point, is_external, is_removable, fs_type, online, last_seen_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(uuid) do update set name = excluded.name, mount_point = excluded.mount_point,
           is_external = excluded.is_external, is_removable = excluded.is_removable, fs_type = excluded.fs_type,
           online = excluded.online, last_seen_at = excluded.last_seen_at`,
      ).run(v.uuid, v.name, v.mountPoint, +v.isExternal, +v.isRemovable, v.fsType, +v.online, now())
    },
    listVolumes() {
      return (db.query('select * from volumes order by name').all() as VolumeRow[]).map(toVolume)
    },
    getVolume(uuid) {
      const r = db.query('select * from volumes where uuid = ?').get(uuid) as VolumeRow | null
      return r ? toVolume(r) : null
    },
    setVolumeMount(uuid, mountPoint) {
      db.query('update volumes set mount_point = ?, online = ?, last_seen_at = ? where uuid = ?').run(
        mountPoint,
        mountPoint === null ? 0 : 1,
        now(),
        uuid,
      )
    },

    addSource(s) {
      const folder = s.kind === 'folder'
      const r = db
        .query(
          `insert into sources(kind, name, plugin, volume_uuid, root, enabled, config, created_at)
           values (?, ?, ?, ?, ?, ?, ?, ?) returning *`,
        )
        .get(s.kind, s.name, folder ? 'folder' : s.plugin, folder ? s.volumeUuid : null, folder ? s.root : null, +s.enabled, JSON.stringify(s.config), now()) as SourceRow
      return toSource(r)
    },
    listSources() {
      return (db.query('select * from sources order by id').all() as SourceRow[]).map(toSource)
    },
    getSource,
    updateSource(id, patch) {
      db.query(
        `update sources set name = coalesce(?, name), enabled = coalesce(?, enabled), config = coalesce(?, config)
         where id = ?`,
      ).run(
        patch.name ?? null,
        patch.enabled === undefined ? null : +patch.enabled,
        patch.config ? JSON.stringify(patch.config) : null,
        id,
      )
    },
    removeSource(id) {
      tx(() => db.query('delete from sources where id = ?').run(id))
      // Its items go with it.
      removed += NAME_INDEX_MERGE_AFTER
    },

    listContexts() {
      const ids = db.query('select id from contexts order by name, id').values() as number[][]
      return ids.map((r) => contextOf(r[0]!)!)
    },
    saveContext(c) {
      return tx(() => {
        let id = c.id
        if (id === undefined) {
          id = (db.query('insert into contexts(name) values (?) returning id').get(c.name) as { id: number }).id
        } else {
          if (db.query('update contexts set name = ? where id = ?').run(c.name, id).changes === 0) {
            throw new Error(`context ${id} not found`)
          }
          db.query('delete from context_sources where context_id = ?').run(id)
        }
        const add = db.query('insert or ignore into context_sources(context_id, source_id) values (?, ?)')
        for (const sid of c.sourceIds) add.run(id, sid)
        return contextOf(id)!
      })
    },
    removeContext(id) {
      db.query('delete from contexts where id = ?').run(id)
    },

    thumbsDue(after, limit) {
      const rows = db
        .query(
          `select i.* from volumes v join sources s on s.volume_uuid = v.uuid join items i on i.source_id = s.id
           where v.online = 1 and v.mount_point is not null and (v.is_external = 1 or v.is_removable = 1)
             and i.kind in ('image', 'video') and i.id > ?
             and not exists (select 1 from thumbs t where t.item_id = i.id and t.mtime = i.mtime)
           order by i.id limit ?`,
        )
        .all(after, limit) as ItemRow[]
      return rows.map(toItem)
    },
    setThumb(itemId, mtime, data) {
      db.query('insert or replace into thumbs(item_id, mtime, data) select id, ?, ? from items where id = ?').run(mtime, data, itemId)
    },
    thumb(itemId) {
      return db.query('select mtime, data from thumbs where item_id = ?').get(itemId) as { mtime: number; data: Uint8Array } | null
    },
    syncState(sourceId) {
      const r = db.query('select * from source_sync where source_id = ?').get(sourceId) as
        | { cursor: string | null; complete: number; account: string | null; error: string | null; sign_in_failed: number; synced_at: number | null }
        | null
      if (!r) return { cursor: null, complete: false, account: null, error: null, signInFailed: false, syncedAt: null }
      return { cursor: r.cursor, complete: r.complete === 1, account: r.account === null ? null : (JSON.parse(r.account) as Account), error: r.error, signInFailed: r.sign_in_failed === 1, syncedAt: r.synced_at }
    },
    setSyncState(sourceId, patch) {
      const s: SyncState = { ...store.syncState(sourceId), ...patch }
      db.query(
        `insert or replace into source_sync(source_id, cursor, complete, account, error, sign_in_failed, synced_at) values (?, ?, ?, ?, ?, ?, ?)`,
      ).run(sourceId, s.cursor, +s.complete, s.account === null ? null : JSON.stringify(s.account), s.error, +s.signInFailed, s.syncedAt)
    },
    upsertAccountItem(sourceId, item, as) {
      return tx(() => {
        let parentId: number | null = null
        if (item.parent !== undefined) {
          const parent = db.query('select id from items where source_id = ? and external_id = ?').get(sourceId, item.parent) as { id: number } | null
          if (!parent) throw new Error(`item ${item.id} came with ${item.parent}, which is not stored`)
          parentId = parent.id
        }
        // A slash inside a name would read as one more folder of the trail.
        const pathOf = (trail: string[]) => [...trail, item.name].map((part) => part.replaceAll('/', '-')).join('/')
        const path = pathOf(item.trail)
        const { id } = db
          .query(
            `insert into items(source_id, kind, path, title, words, name_date, ext, size, mtime, birthtime, state, external_id, version, parent_id, author_name, author_address, link)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
             on conflict(source_id, external_id) where external_id is not null do update set
               state = case when items.version is not excluded.version then 'pending' else items.state end,
               error = case when items.version is not excluded.version then null else items.error end,
               kind = excluded.kind, path = excluded.path, title = excluded.title, words = excluded.words,
               name_date = excluded.name_date, ext = excluded.ext, size = excluded.size, mtime = excluded.mtime,
               birthtime = excluded.birthtime, version = excluded.version, parent_id = excluded.parent_id,
               author_name = excluded.author_name, author_address = excluded.author_address, link = excluded.link
             returning id`,
          )
          .get(
            sourceId,
            as.kind,
            path,
            item.name,
            nameWords(item.name),
            nameDate(item.name),
            as.ext,
            item.size ?? 0,
            Math.floor(item.modifiedAt / 1000),
            item.createdAt === undefined ? null : Math.floor(item.createdAt / 1000),
            item.id,
            item.version,
            parentId,
            item.author?.name ?? null,
            item.author?.address ?? null,
            // A link is handed to the system to open: only the kinds that open mail or a web page are kept.
            item.link && /^(message|mid|https):/i.test(item.link) ? item.link : null,
          ) as { id: number }
        db.query('delete from recipients where item_id = ?').run(id)
        const add = db.query('insert into recipients(item_id, ord, name, address) values (?, ?, ?, ?)')
        item.recipients?.forEach((p, ord) => add.run(id, ord, p.name ?? null, p.address ?? null))
        db.query('delete from item_places where item_id = ?').run(id)
        const place = db.query('insert or ignore into item_places(item_id, path) values (?, ?)')
        for (const trail of item.also ?? []) place.run(id, pathOf(trail))
        return id
      })
    },
    getItemByExternalId(sourceId, externalId) {
      const r = db.query('select * from items where source_id = ? and external_id = ?').get(sourceId, externalId) as ItemRow | null
      return r ? toItem(r) : null
    },
    deleteAccountItem(sourceId, externalId) {
      // What came with it goes too, through parent_id.
      removed += tx(() => db.query('delete from items where source_id = ? and external_id = ?').run(sourceId, externalId).changes)
    },
    accountItemsDue(sourceIds, limit) {
      if (!sourceIds.length) return []
      // Messages before what came with them: a scanned PDF takes a minute to read, and a year of mail would wait behind it.
      const rows = db.query(`select * from items where source_id in (${sourceIds.map(() => '?').join(',')}) and state = 'pending' and external_id is not null order by parent_id is not null, mtime desc limit ?`).all(...sourceIds, limit) as ItemRow[]
      return rows.map(toItem)
    },
    resetAccountItems(sourceId) {
      // No version stands for not named yet: any version a plugin gives differs from it, so the item is fetched again.
      db.query('update items set version = null where source_id = ? and external_id is not null').run(sourceId)
    },
    sweepAccountItems(sourceId) {
      const gone = tx(() => db.query('delete from items where source_id = ? and external_id is not null and version is null').run(sourceId).changes)
      removed += gone
      return gone
    },
    senderNamed(words, sourceIds) {
      if (!words.trim()) return null
      const m = senderMatches(words)
      const r = db
        .query(
          `select coalesce(i.author_name, i.author_address) label from items i
           where (i.author_name is not null or i.author_address is not null) and ${m.where}${sourceIds ? ' and i.source_id in (select value from json_each(?))' : ''}
           group by label order by count(*) desc, label limit 1`,
        )
        .get(...m.params, ...(sourceIds ? [JSON.stringify(sourceIds)] : [])) as { label: string } | null
      return r?.label ?? null
    },
    recipientNamed(words, sourceIds) {
      if (!words.trim()) return null
      const m = recipientMatches(words)
      const r = db
        .query(
          `select coalesce(r.name, r.address) label from recipients r${sourceIds ? ' join items i on i.id = r.item_id' : ''}
           where (r.name is not null or r.address is not null) and ${m.where}${sourceIds ? ' and i.source_id in (select value from json_each(?))' : ''}
           group by label order by count(*) desc, label limit 1`,
        )
        .get(...m.params, ...(sourceIds ? [JSON.stringify(sourceIds)] : [])) as { label: string } | null
      return r?.label ?? null
    },
    retryAccountItems(sourceId) {
      db.query(`update items set state = 'pending', error = null where source_id = ? and external_id is not null and state = 'error'`).run(sourceId)
    },
    attachments(itemId) {
      return (db.query('select * from items where parent_id = ? order by path').all(itemId) as ItemRow[]).map(toItem)
    },
    recipients(itemId) {
      const rows = db.query('select name, address from recipients where item_id = ? order by ord').all(itemId) as Array<{ name: string | null; address: string | null }>
      return rows.map((r): Person => ({ ...(r.name === null ? {} : { name: r.name }), ...(r.address === null ? {} : { address: r.address }) }))
    },
    alsoIn(itemId) {
      const paths = db.query('select path from item_places where item_id = ? order by path').values(itemId) as string[][]
      return paths.map(([path]) => path!.slice(0, Math.max(0, path!.lastIndexOf('/'))))
    },
    getItem(id) {
      const r = db.query('select * from items where id = ?').get(id) as ItemRow | null
      return r ? toItem(r) : null
    },
    getItemByPath(sourceId, path) {
      const r = db.query('select * from items where source_id = ? and path = ?').get(sourceId, path) as ItemRow | null
      return r ? toItem(r) : null
    },
    *iterateItemStats(sourceId) {
      const q = db.query('select id, path, size, mtime, birthtime, inode, state from items where source_id = ?')
      for (const r of q.iterate(sourceId) as IterableIterator<ItemStat & { id: number; state: ItemState }>) {
        yield { id: r.id, path: r.path, size: r.size, mtime: r.mtime, birthtime: r.birthtime, inode: r.inode, state: r.state }
      }
    },
    upsertItem(item: NewItem) {
      const r = db
        .query(
          `insert into items(source_id, kind, path, title, words, name_date, ext, size, mtime, birthtime, inode, state)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
           on conflict(source_id, path, coalesce(external_id, '')) do update set
             title = case when ${STAT_CHANGED} then excluded.title else items.title end,
             words = case when ${STAT_CHANGED} then excluded.words else items.words end,
             name_date = case when ${STAT_CHANGED} then excluded.name_date else items.name_date end,
             state = case when ${STAT_CHANGED} then 'pending' else items.state end,
             error = case when ${STAT_CHANGED} then null else items.error end,
             kind = excluded.kind, ext = excluded.ext, size = excluded.size, mtime = excluded.mtime,
             birthtime = excluded.birthtime, inode = excluded.inode
           returning id`,
        )
        .get(
          item.sourceId,
          item.kind,
          item.path,
          item.title,
          nameWords(item.title),
          nameDate(item.title),
          item.ext,
          item.size,
          item.mtime,
          item.birthtime,
          item.inode,
        ) as { id: number }
      return r.id
    },
    setItemContent(itemId, content) {
      for (const c of content.chunks) {
        if (c.vector instanceof Float32Array && c.vector.length !== EMBEDDING_DIM) throw new Error(`chunk vector has ${c.vector.length} dims, expected ${EMBEDDING_DIM}`)
      }
      tx(() => {
        const updated = db
          .query(
            `update items set content_hash = ?, title = coalesce(?, title), state = 'indexed', error = null, indexed_at = ?, listened = ?
             where id = ?`,
          )
          .run(content.contentHash, content.title ?? null, now(), +(content.listened ?? false), itemId)
        if (updated.changes === 0) throw new Error(`item ${itemId} not found`)
        db.query('delete from chunks where item_id = ?').run(itemId)
        insertChunks(itemId, content.chunks, 0)
        writeItemDates(db, itemId, content.chunks.map((c) => c.text), content.days)
        // An empty hash marks a first pass; the saved extraction is for the pass that follows.
        if (content.contentHash.length > 0) db.query('delete from extract_cache where item_id = ?').run(itemId)
      })
    },
    async setItemContentSliced(itemId, content) {
      for (const c of content.chunks) {
        if (c.vector instanceof Float32Array && c.vector.length !== EMBEDDING_DIM) throw new Error(`chunk vector has ${c.vector.length} dims, expected ${EMBEDDING_DIM}`)
      }
      // 'pending' with no hash until the last slice: a crash part way leaves an item the next scan indexes again.
      const marked = tx(() => db.query("update items set state = 'pending', content_hash = null where id = ?").run(itemId).changes)
      if (marked === 0) throw new Error(`item ${itemId} not found`)
      const drop = db.query('delete from chunks where id in (select id from chunks where item_id = ? limit ?)')
      while (tx(() => drop.run(itemId, CONTENT_SLICE).changes) > 0) await Bun.sleep(0)
      for (let i = 0; i < content.chunks.length; i += CONTENT_SLICE) {
        tx(() => insertChunks(itemId, content.chunks.slice(i, i + CONTENT_SLICE), i))
        await Bun.sleep(0)
      }
      tx(() => {
        db.query("update items set content_hash = ?, title = coalesce(?, title), state = 'indexed', error = null, indexed_at = ?, listened = ? where id = ?").run(
          content.contentHash,
          content.title ?? null,
          now(),
          +(content.listened ?? false),
          itemId,
        )
        writeItemDates(db, itemId, content.chunks.map((c) => c.text), content.days)
        db.query('delete from extract_cache where item_id = ?').run(itemId)
      })
    },
    saveExtract(itemId, contentHash, data) {
      db.query('insert or replace into extract_cache(item_id, content_hash, data) values (?, ?, ?)').run(itemId, contentHash, data)
    },
    loadExtract(itemId, contentHash) {
      const r = db.query('select data from extract_cache where item_id = ? and content_hash = ?').get(itemId, contentHash) as { data: string } | null
      return r?.data ?? null
    },
    storedVectors(title, texts) {
      const q = db.query(
        `select i8.v i8, b.v bin from chunks c join chunk_vec_i8 i8 on i8.chunk_id = c.id join chunk_vec_bin b on b.chunk_id = c.id
         where c.hash = ? limit 1`,
      )
      return texts.map((text) => q.get(passageHash(title, text)) as StoredVector | null)
    },
    recordOpen(open) {
      tx(() => {
        db.query('insert into opens(at, query, item_id, rank) values (?, ?, ?, ?)').run(open.at, open.query, open.itemId, open.rank)
        db.query('delete from opens where id <= (select max(id) from opens) - ?').run(MAX_OPENS)
      })
    },
    opensOf(itemIds) {
      return db
        .query('select item_id itemId, at, query from opens where item_id in (select value from json_each(?)) order by at desc')
        .all(JSON.stringify(itemIds)) as Array<{ itemId: number; at: number; query: string }>
    },
    recentOpens(limit) {
      return db.query('select item_id itemId, max(at) at from opens group by item_id order by at desc, itemId desc limit ?').all(limit) as Array<{ itemId: number; at: number }>
    },
    recentQueries(limit) {
      // With max() beside it, a bare column is taken from the row that holds the maximum: the query as last typed.
      const rows = db.query("select trim(query) query, max(id) last from opens where trim(query) <> '' group by lower(trim(query)) order by last desc limit ?").all(limit) as Array<{ query: string }>
      return rows.map((r) => r.query)
    },
    openCount() {
      return (db.query('select count(*) n from opens').get() as { n: number }).n
    },
    clearOpens() {
      db.run('delete from opens')
    },
    addGiven(g, joinWithin) {
      tx(() => {
        const last = joinWithin ? (db.query('select id, act, at, what, place from given where via = ? and who = ? order by id desc limit 1').get(g.via, g.who) as { id: number; act: string; at: number; what: string; place: string | null } | null) : null
        // The file the entry is named after, read again, is not one more file.
        const more = last && last.what === g.what && last.place === g.place ? 0 : g.n
        if (last && last.act === g.act && g.at - last.at <= joinWithin!) return void db.query('update given set n = n + ?, at = ? where id = ?').run(more, g.at, last.id)
        db.query('insert into given(at, via, who, act, what, place, n) values (?, ?, ?, ?, ?, ?, ?)').run(g.at, g.via, g.who, g.act, g.what, g.place, g.n)
        db.query('delete from given where id <= (select max(id) from given) - ? or at < ?').run(MAX_GIVEN, g.at - GIVEN_KEPT_S)
      })
    },
    listGiven(limit) {
      return db.query('select at, via, who, act, what, place, n from given order by id desc limit ?').all(limit) as Given[]
    },
    clearGiven() {
      db.run('delete from given')
    },
    ...remoteStore(db, tx),
    moveItem(sourceId, from, to) {
      return tx(() => {
        const get = db.query('select id, title, ext, kind, size, mtime, inode, state from items where source_id = ? and path = ?')
        type Row = { id: number; title: string; ext: string; kind: string; size: number; mtime: number; inode: number | null; state: string }
        const old = get.get(sourceId, from) as Row | null
        const fresh = get.get(sourceId, to) as Row | null
        // The same file under a new path: same inode, size and modification time. Only content worth keeping moves.
        if (!old || !fresh || old.state !== 'indexed' || old.inode === null) return false
        if (old.inode !== fresh.inode || old.size !== fresh.size || old.mtime !== fresh.mtime) return false
        db.query('delete from items where id = ?').run(fresh.id)
        db.query('delete from index_queue where source_id = ? and path in (?, ?)').run(sourceId, from, to)
        // A title taken from the document stays; one that was the file name follows the rename.
        const title = old.title === from.slice(from.lastIndexOf('/') + 1) ? fresh.title : old.title
        db.query('update items set path = ?, title = ?, words = ?, name_date = ?, ext = ?, kind = ? where id = ?').run(to, title, nameWords(title), nameDate(title), fresh.ext, fresh.kind, old.id)
        return true
      })
    },
    setItemState(itemId, state, error) {
      tx(() => {
        // meta_only items carry no content; drop chunks left from an earlier indexing, and the hash of the bytes
        // they were made from, so the file is read again when it is to be read (not taken for unchanged).
        // pending and error keep old chunks searchable until the item is indexed again.
        if (state === 'meta_only') db.query('delete from chunks where item_id = ?').run(itemId)
        db.query(
          `update items set state = ?1, error = ?2,
             indexed_at = case when ?1 in ('indexed', 'meta_only') then ?3 else indexed_at end,
             content_hash = case when ?1 = 'meta_only' then null else content_hash end
           where id = ?4`,
        ).run(state, error ?? null, now(), itemId)
      })
    },
    invalidateEmbeddings() {
      tx(() => {
        db.run('delete from chunk_vec_bin')
        db.run('delete from chunk_vec_i8')
        db.run("update items set state = 'pending', content_hash = null where state = 'indexed'")
      })
    },
    mediaVectors(itemId) {
      const rows = db
        .query(
          `select b.kind, c.loc, i8.v i8, b.v bin from chunks c join chunk_vec_i8 i8 on i8.chunk_id = c.id join chunk_vec_bin b on b.chunk_id = c.id
           where c.item_id = ? and b.kind != ${VECTOR_KIND.text} order by c.ord`,
        )
        .all(itemId) as Array<{ kind: number; loc: string; i8: Uint8Array; bin: Uint8Array }>
      return rows.map((r) => ({ media: r.kind === VECTOR_KIND.picture ? ('picture' as const) : ('audio' as const), second: (JSON.parse(r.loc) as ChunkLoc).second ?? 0, vector: { i8: r.i8, bin: r.bin } }))
    },
    untranscribed() {
      return db
        .query(
          "select source_id sourceId, path from items where listened = 0 and kind in ('audio', 'video') and state = 'indexed'",
        )
        .all() as Array<{ sourceId: number; path: string }>
    },
    failedItems(sourceId, limit) {
      return db
        .query<{ path: string; error: string }, [number, number]>("select path, coalesce(error, '') error from items where state = 'error' and source_id = ? order by path limit ?")
        .all(sourceId, limit)
    },
    queuedKinds(kinds) {
      return (
        db
          .query(
            `select count(*) n from index_queue q join items i on i.source_id = q.source_id and i.path = q.path
             where q.op = 'upsert' and i.kind in (select value from json_each(?))`,
          )
          .get(JSON.stringify(kinds)) as { n: number }
      ).n
    },
    reopenNoted(text) {
      return tx(() =>
        db
          .query<{ sourceId: number; path: string }, [string]>(
            "update items set state = 'pending', content_hash = null where state = 'indexed' and instr(error, ?) > 0 returning source_id as sourceId, path",
          )
          .all(text),
      )
    },
    deleteItem(id) {
      removed += tx(() => db.query('delete from items where id = ?').run(id).changes)
    },
    deleteItemByPath(sourceId, path) {
      removed += tx(() => db.query('delete from items where source_id = ? and path = ?').run(sourceId, path).changes)
    },

    enqueue(entries) {
      tx(() => {
        // Delete then insert gives a coalesced entry a new id (ids are never reused, schema v17), so it moves to the
        // back of the queue, and an entry that was being worked on when this came in cannot remove it when it is
        // completed. Not INSERT OR REPLACE: its implicit delete skips the trigger that maintains the queue count.
        const del = db.query('delete from index_queue where source_id = ? and path = ?')
        // prio is the queue order, see peekQueue.
        const insert = (conflict: string) =>
          db.query(
            `insert into index_queue(source_id, path, op, reason, enqueued_at, prio)
             select ?1, ?2, ?3, ?4, ?5, case when ?3 = 'delete' then 0 else
               (case when ?4 = 'rest' then 5 when i.kind in ('audio', 'video') then 4 when i.kind = 'image' then 3
                     when coalesce(i.size, 0) > 1048576 then 2 else 1 end) * 10000000000000
               + 9999999999999 - coalesce(i.mtime, 0) end
             from (select 1) left join items i on i.source_id = ?1 and i.path = ?2 where true ${conflict}`,
          )
        const ins = insert('')
        // A scan finds every file that is still waiting and queues it again as 'resume'; one already queued stays as it is.
        const insResume = insert('on conflict(source_id, path) do nothing')
        const t = now()
        for (const e of entries) {
          if (e.reason === 'resume') {
            insResume.run(e.sourceId, e.path, e.op, e.reason, t)
            continue
          }
          del.run(e.sourceId, e.path)
          ins.run(e.sourceId, e.path, e.op, e.reason, t)
        }
      })
    },
    peekQueue(limit) {
      const rows = db
        .query(
          // Removals first (cheap, and they shrink the work). Then what is quickest to read, each group newest first,
          // so search is useful early: files of text under 1 MB, larger ones, pictures, recordings and videos. The
          // second pass over a long file ('rest') comes after everything else.
          // That order is the prio column, set when an entry is queued and read here through its index.
          `select q.id, q.source_id, q.path, q.op, q.reason, q.attempts from index_queue q
           where q.not_before <= ? order by q.prio, q.id limit ?`,
        )
        .all(now(), limit) as Array<{ id: number; source_id: number; path: string; op: string; reason: string; attempts: number }>
      // A second pass that has waited REST_MAX_WAIT_S goes first: in a folder that never goes quiet it would wait forever.
      const overdue = db
        .query(
          `select id, source_id, path, op, reason, attempts from index_queue
           where reason = 'rest' and enqueued_at <= ? and not_before <= ? order by enqueued_at limit ?`,
        )
        .all(now() - REST_MAX_WAIT_S, now(), limit) as typeof rows
      if (overdue.length) {
        const ids = new Set(overdue.map((r) => r.id))
        rows.splice(0, rows.length, ...[...overdue, ...rows.filter((r) => !ids.has(r.id))].slice(0, limit))
      }
      return rows.map(
        (r): QueueEntry => ({ id: r.id, sourceId: r.source_id, path: r.path, op: r.op as QueueOp, reason: r.reason, attempts: r.attempts }),
      )
    },
    completeQueue(ids) {
      db.query('delete from index_queue where id in (select value from json_each(?))').run(json(ids))
    },
    failQueue(id, error, final = false) {
      const r = db.query('select attempts from index_queue where id = ?').get(id) as { attempts: number } | null
      if (final || (r && r.attempts + 1 >= MAX_QUEUE_ATTEMPTS)) {
        db.query('delete from index_queue where id = ?').run(id)
        return
      }
      db.query(
        `update index_queue set attempts = attempts + 1, last_error = ?,
           not_before = ? + min(?, ? * (1 << min(attempts, 20)))
         where id = ?`,
      ).run(error, now(), BACKOFF_MAX_S, BACKOFF_BASE_S, id)
    },

    transaction: tx,
    checkpoint() {
      db.query('delete from chunk_tombstones where seq <= (select max(seq) from chunk_tombstones) - ?').run(TOMBSTONES_KEPT)
      // Removed items leave their entries in the name index until its segments are merged; after a large removal
      // (a folder dropped, a new skip rule) that was most of the index.
      if (removed >= NAME_INDEX_MERGE_AFTER) {
        db.run("insert into items_fts(items_fts) values ('optimize')")
        removed = 0
      }
      db.run('pragma wal_checkpoint(truncate)')
    },
    // Both read trigger-maintained counters (schema v2), so a status event costs a few indexed lookups.
    stats(): StoreStats {
      const s = db
        .query(
          `select coalesce(sum(n), 0) items, coalesce(sum(case when state = 'indexed' then n end), 0) "indexed",
             coalesce(sum(case when state = 'meta_only' then n end), 0) metaOnly,
             coalesce(sum(case when state = 'pending' then n end), 0) pending,
             coalesce(sum(case when state = 'error' then n end), 0) errors,
             (select n from row_counts where name = 'chunks') chunks, (select n from row_counts where name = 'queue') queued,
             (select page_count * page_size from pragma_page_count(), pragma_page_size()) bytes
           from item_counts`,
        )
        .get() as Omit<StoreStats, 'dbBytes'> & { bytes: number }
      const wal = `${dbFile}-wal`
      const walBytes = existsSync(wal) ? statSync(wal).size : 0
      const { bytes, ...rest } = s
      return { ...rest, dbBytes: bytes + walBytes }
    },
    sourceStats(sourceId): SourceStats {
      return db
        .query(
          `select coalesce(sum(n), 0) items, coalesce(sum(case when state = 'indexed' then n end), 0) "indexed",
             coalesce(sum(case when state = 'meta_only' then n end), 0) metaOnly,
             coalesce(sum(case when state = 'pending' then n end), 0) pending,
             coalesce(sum(case when state = 'error' then n end), 0) errors
           from item_counts where source_id = ?`,
        )
        .get(sourceId) as SourceStats
    },
  }
  return store
}
