import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashEmbed } from '../testing/fake-embedder.ts'
import { toBinary, toInt8 } from '../search/quantize.ts'
import type { Item as SourceItem } from '../source/plugin.ts'
import { type FolderSource, MAX_QUEUE_ATTEMPTS, type NewItem } from '../types.ts'
import { openDatabase } from './open.ts'
import { SCHEMA_VERSION, migrate } from './schema.ts'
import { openStore, type TroveStore } from './store.ts'

let dir: string
let file: string
let clock: number
let store: TroveStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trove-store-'))
  file = join(dir, 'index.db')
  clock = 1_700_000_000
  store = openStore(file, { now: () => clock })
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

function addSource() {
  store.upsertVolume({ uuid: 'VOL-1', name: 'Macintosh HD', mountPoint: '/', isExternal: false, isRemovable: false, fsType: 'apfs', online: true })
  return store.addSource({ kind: 'folder', name: 'Docs', volumeUuid: 'VOL-1', root: 'Users/me/Docs', enabled: true, config: { includeCode: false, excludeGlobs: [] } }) as FolderSource
}

const newItem = (sourceId: number, path: string, over: Partial<NewItem> = {}): NewItem => ({
  sourceId,
  path,
  kind: 'text',
  title: path.split('/').pop()!,
  ext: 'txt',
  size: 100,
  mtime: 1_690_000_000,
  birthtime: 1_680_000_000,
  inode: 42,
  ...over,
})

const chunk = (text: string, i = 0) => ({ text, loc: { charStart: i * 100, charEnd: i * 100 + text.length }, vector: hashEmbed(text) })
const count = (sql: string, ...p: Array<string | number>) => (store.db.query(sql).get(...p) as { n: number }).n

test('what was given out is listed newest first, text read in one go as one entry, and only the last 90 days', () => {
  const day = 86_400
  const read = (at: number, what: string, who = 'Server') => store.addGiven({ at, via: 'device', who, act: 'text', what, place: 'Notes', n: 1 }, 60)
  store.addGiven({ at: 1_000, via: 'mcp', who: 'an agent', act: 'search', what: 'kiln', place: null, n: 3 })
  read(100 * day, 'a.txt')
  read(100 * day + 30, 'b.txt')
  read(100 * day + 80, 'c.txt')
  // Another device, another act and a later read each start an entry of their own.
  read(100 * day + 90, 'a.txt', 'Laptop')
  store.addGiven({ at: 100 * day + 95, via: 'device', who: 'Server', act: 'file', what: 'c.txt', place: 'Notes', n: 1 })
  read(100 * day + 100, 'd.txt')
  read(100 * day + 200, 'e.txt')
  // The file an entry is named after, read again, is not one more file.
  read(100 * day + 210, 'e.txt')
  expect(store.listGiven(10).map((g) => [g.who, g.act, g.what, g.n])).toEqual([
    ['Server', 'text', 'e.txt', 1],
    ['Server', 'text', 'd.txt', 1],
    ['Server', 'file', 'c.txt', 1],
    ['Laptop', 'text', 'a.txt', 1],
    ['Server', 'text', 'a.txt', 3],
  ])
  expect(store.listGiven(10).at(-1)).toEqual({ at: 100 * day + 80, via: 'device', who: 'Server', act: 'text', what: 'a.txt', place: 'Notes', n: 3 })
  expect(store.listGiven(2)).toHaveLength(2)
  store.clearGiven()
  expect(store.listGiven(10)).toEqual([])
})

describe('migrations', () => {
  test('fresh file gets the full schema and meta', () => {
    expect(store.getMeta('schema_version')).toBe(String(SCHEMA_VERSION))
    expect(store.getMeta('embedding_dim')).toBe('768')
    expect(store.getMeta('quantization')).toBe('int8:fixed254+binary:sign-msb')
    expect(store.getMeta('embedding_model')).toBeNull()
    const tables = (store.db.query("select name from sqlite_schema where type = 'table'").values() as string[][]).map((r) => r[0])
    for (const t of ['volumes', 'sources', 'contexts', 'context_sources', 'items', 'items_fts', 'chunks', 'chunks_fts', 'chunk_vec_bin', 'chunk_vec_i8', 'chunk_tombstones', 'index_queue', 'meta']) {
      expect(tables).toContain(t)
    }
    expect((store.db.query('pragma journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal')
    expect((store.db.query('pragma foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1)
  })

  test('reopening is a no-op and keeps data; readers open read-only', () => {
    store.setMeta('embedding_model', 'm1')
    store.close()
    store = openStore(file)
    expect(store.getMeta('embedding_model')).toBe('m1')
    const reader = openStore(file, { readonly: true })
    expect(reader.getMeta('schema_version')).toBe(String(SCHEMA_VERSION))
    expect(() => reader.setMeta('x', 'y')).toThrow()
    reader.close()
  })

  test('v5 to v6 indexes the words inside names written as one', () => {
    const file = join(dir, 'v5.db')
    const raw = new Database(file, { create: true })
    migrate(raw, 5)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (1, 'folder', 'S', 'V', 'r', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, state) values
      (1, 1, 'code', 'app/QuickTerminalScreen.swift', 'QuickTerminalScreen.swift', 'swift', 1, 1, 'meta_only'),
      (2, 1, 'text', 'notes/plain name.txt', 'plain name.txt', 'txt', 1, 1, 'meta_only')`)
    raw.close()

    const store = openStore(file)
    try {
      const named = (match: string) => (store.db.query('select rowid id from items_fts where items_fts match ?').all(match) as Array<{ id: number }>).map((r) => r.id)
      expect(named('terminal screen')).toEqual([1])
      expect(named('plain')).toEqual([2])
      // The triggers keep the new column in step.
      store.db.run('delete from items where id = 1')
      expect(named('terminal')).toEqual([])
      expect(store.db.query("insert into items_fts(items_fts) values ('integrity-check')").run()).toBeDefined()
    } finally {
      store.close()
    }
  })

  test('v12 to v13 indexes every text again with vowel signs inside their words, and keeps what was written', () => {
    const file = join(dir, 'v12.db')
    const raw = new Database(file, { create: true })
    migrate(raw, 12)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (1, 'folder', 'S', 'V', 'r', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, state) values
      (1, 1, 'text', '\u0926\u093E\u0928/\u0930\u0938\u0940\u0926.txt', '\u0930\u0938\u0940\u0926.txt', 'txt', 1, 1, 'indexed'),
      (2, 1, 'text', 'b.txt', 'b.txt', 'txt', 1, 1, 'indexed')`)
    raw.run(`insert into chunks(item_id, ord, text, loc) values (1, 0, '\u0926\u093E\u0928 \u0915\u0940 \u0930\u0938\u0940\u0926', '{}'), (2, 0, 'the first \u0926\u093F\u0928 of regis\u00ADtration', '{}')`)
    raw.run(`insert into remote_items(id, device, item_id, source_id, source_name, path, title, ext, kind, size, mtime, indexed_at, text_at) values
      (7, 'dev', 1, 1, 'Docs', '\u0926\u093E\u0928/notes.txt', 'notes.txt', 'txt', 'text', 1, 1, 5, 5)`)
    raw.run(`insert into remote_fts(rowid, title, words, path) values (7, 'notes.txt', '', '\u0926\u093E\u0928')`)
    raw.run(`insert into remote_text(rowid, text) values (7, 'kept regis\u00ADtration \u0926\u093F\u0928')`)
    raw.close()

    const store = openStore(file)
    try {
      const ids = (table: string, match: string) => (store.db.query(`select rowid id from ${table} where ${table} match ?`).all(match) as Array<{ id: number }>).map((r) => r.id)
      // "daan" and "din" are different words again, in text, in names and in what is kept for other devices.
      expect(ids('chunks_fts', '\u0926\u093E\u0928')).toEqual([1])
      expect(ids('chunks_fts', '\u0926\u093F\u0928')).toEqual([2])
      expect(ids('items_fts', '\u0926\u093E\u0928')).toEqual([1])
      expect(ids('items_fts', '\u0926\u093F\u0928')).toEqual([])
      expect(ids('remote_fts', '\u0926\u093E\u0928')).toEqual([7])
      expect(ids('remote_text', '\u0926\u093F\u0928')).toEqual([7])
      expect(ids('remote_text', '\u0926\u093E\u0928')).toEqual([])
      // A word broken by a soft hyphen is one word to search, and still as written to read.
      expect(ids('chunks_fts', 'registration')).toEqual([2])
      expect(ids('remote_text', 'registration')).toEqual([7])
      expect(store.remoteText('dev', 1)).toBe('kept regis\u00ADtration \u0926\u093F\u0928')
      expect(store.itemVectors(2, 0, 1)).toEqual([])
      expect((store.db.query('select text, norm from chunks where item_id = 2').get() as { text: string; norm: string }).text).toContain('regis\u00ADtration')
      // The triggers follow the new form, and the indexes are sound.
      store.db.run('delete from chunks where item_id = 2')
      expect(ids('chunks_fts', 'registration')).toEqual([])
      for (const t of ['chunks_fts', 'items_fts']) expect(store.db.query(`insert into ${t}(${t}) values ('integrity-check')`).run()).toBeDefined()
    } finally {
      store.close()
    }
  })

  test('v13 to v14 sets the words of Chinese and Thai text apart, in what is already indexed', () => {
    const file = join(dir, 'v13.db')
    const raw = new Database(file, { create: true })
    migrate(raw, 13)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (1, 'folder', 'S', 'V', 'r', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    // As a device on schema 13 holds them: indexed as written, a sentence one word.
    raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, state) values
      (1, 1, 'text', '\u9884\u7B97\u62A5\u544A.txt', '\u9884\u7B97\u62A5\u544A.txt', 'txt', 1, 1, 'indexed'), (2, 1, 'text', 'plain.txt', 'plain.txt', 'txt', 1, 1, 'indexed')`)
    raw.run(`insert into chunks(item_id, ord, text, loc) values (1, 0, '\u6211\u4EEC\u660E\u5929\u53BB\u5317\u4EAC\u5F00\u4F1A\u8BA8\u8BBA\u9884\u7B97', '{}'), (2, 0, 'plain words only', '{}')`)
    raw.run(`insert into remote_items(id, device, item_id, source_id, source_name, path, title, ext, kind, size, mtime, indexed_at, text_at) values
      (7, 'dev', 1, 1, 'Docs', '\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19.txt', '\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19.txt', 'txt', 'text', 1, 1, 5, 5)`)
    raw.run(`insert into remote_fts(rowid, title, words, path) values (7, '\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19.txt', '', '')`)
    raw.run(`insert into remote_text(rowid, text) values (7, '\u0E09\u0E31\u0E19\u0E08\u0E30\u0E44\u0E1B\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21\u0E17\u0E35\u0E48\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19')`)
    const ids = (db: Database, table: string, match: string) => (db.query(`select rowid id from ${table} where ${table} match ?`).all(match) as Array<{ id: number }>).map((r) => r.id)
    // "budget" is not a word of its own there yet.
    expect(ids(raw, 'chunks_fts', '\u9884\u7B97')).toEqual([])
    raw.close()

    const store = openStore(file)
    try {
      // Chinese "budget" and "Beijing", in the text and the file's name; Thai "meeting" and "school" in what is kept.
      expect(ids(store.db, 'chunks_fts', '\u9884\u7B97')).toEqual([1])
      expect(ids(store.db, 'chunks_fts', '\u5317\u4EAC')).toEqual([1])
      expect(ids(store.db, 'chunks_fts', 'plain')).toEqual([2])
      expect(ids(store.db, 'items_fts', '\u9884\u7B97')).toEqual([1])
      expect(ids(store.db, 'remote_fts', '\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21')).toEqual([7])
      expect(ids(store.db, 'remote_text', '\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19')).toEqual([7])
      // What was written is still what is read.
      expect(store.remoteText('dev', 1)).toBe('\u0E09\u0E31\u0E19\u0E08\u0E30\u0E44\u0E1B\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21\u0E17\u0E35\u0E48\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19')
      expect(store.db.query('select text from chunks where item_id = 1').get()).toEqual({ text: '\u6211\u4EEC\u660E\u5929\u53BB\u5317\u4EAC\u5F00\u4F1A\u8BA8\u8BBA\u9884\u7B97' })
      expect(store.db.query('select norm from chunks where item_id = 2').get()).toEqual({ norm: null })
    } finally {
      store.close()
    }
  })

  test('v14 to v15 keeps every vector, as one made from text', () => {
    const file = join(dir, 'v14.db')
    const raw = new Database(file, { create: true })
    migrate(raw, 14)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (1, 'folder', 'S', 'V', 'r', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, state) values (1, 1, 'text', 'a.txt', 'a.txt', 'txt', 1, 1, 'indexed')`)
    raw.run(`insert into chunks(id, item_id, ord, text, loc) values (5, 1, 0, 'words', '{}')`)
    raw.query('insert into chunk_vec_bin(chunk_id, item_id, v) values (5, 1, ?)').run(new Uint8Array(96))
    raw.close()

    const store = openStore(file)
    try {
      expect(store.db.query('select chunk_id, kind from chunk_vec_bin').all()).toEqual([{ chunk_id: 5, kind: 0 }])
    } finally {
      store.close()
    }
  })

  test('v16 to v18 keeps the queue and never reuses its ids, marks what was listened to, and reads emptied media again', () => {
    const file = join(dir, 'v16.db')
    const raw = new Database(file, { create: true })
    migrate(raw, 16)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (1, 'folder', 'S', 'V', 'r', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, state, content_hash) values
      (1, 1, 'audio', 'said.m4a', 'said.m4a', 'm4a', 1, 1, 'indexed', x'01'), (2, 1, 'audio', 'rain.m4a', 'rain.m4a', 'm4a', 1, 1, 'indexed', x'02'),
      (3, 1, 'image', 'emptied.jpg', 'emptied.jpg', 'jpg', 1, 1, 'indexed', x'03'), (4, 1, 'text', 'empty.txt', 'empty.txt', 'txt', 1, 1, 'indexed', x'04')`)
    raw.run(`insert into chunks(id, item_id, ord, text, loc) values (1, 1, 0, 'the budget', '{}'), (2, 1, 1, '', '{}'), (3, 2, 0, '', '{}')`)
    raw.query('insert into chunk_vec_bin(chunk_id, item_id, v, kind) values (1, 1, ?, 0), (2, 1, ?, 2), (3, 2, ?, 2)').run(new Uint8Array(96), new Uint8Array(96), new Uint8Array(96))
    raw.run(`insert into index_queue(id, source_id, path, op, reason, enqueued_at, prio) values (5, 1, 'a.txt', 'upsert', 'new', 1, 7), (9, 1, 'b.txt', 'upsert', 'new', 1, 8)`)
    raw.close()

    const store = openStore(file)
    try {
      expect(store.peekQueue(10).map((e) => [e.id, e.path])).toEqual([[5, 'a.txt'], [9, 'b.txt']])
      expect(store.stats().queued).toBe(2)
      store.completeQueue([9])
      store.enqueue([{ sourceId: 1, path: 'c.txt', op: 'upsert', reason: 'new' }])
      expect(store.peekQueue(10).find((e) => e.path === 'c.txt')!.id).toBe(10)
      expect(store.stats().queued).toBe(2)
      // The one with words was listened to; the other is listened to once.
      expect(store.untranscribed()).toEqual([{ sourceId: 1, path: 'rain.m4a' }])
      // A picture taken for unchanged when it was turned on again, with no content: read again. A text file can be empty.
      expect(store.getItem(3)).toMatchObject({ state: 'pending', contentHash: null })
      expect(store.getItem(4)).toMatchObject({ state: 'indexed' })
      expect(store.sourceStats(1)).toMatchObject({ indexed: 3, pending: 1 })
    } finally {
      store.close()
    }
  })

  test('v18 to v19 puts what is already queued in the order of what is quickest to read', () => {
    const file = join(dir, 'v18.db')
    const raw = new Database(file, { create: true })
    migrate(raw, 18)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (1, 'folder', 'S', 'V', 'r', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, state) values
      (1, 1, 'image', 'new.jpg', 'new.jpg', 'jpg', 1, 300, 'pending'), (2, 1, 'video', 'clip.mp4', 'clip.mp4', 'mp4', 1, 400, 'pending'),
      (3, 1, 'text', 'old.txt', 'old.txt', 'txt', 1, 100, 'pending'), (4, 1, 'text', 'long.txt', 'long.txt', 'txt', 1, 500, 'pending')`)
    // As v18 ordered them: by date alone, the video and the picture ahead of the text file.
    raw.run(`insert into index_queue(source_id, path, op, reason, enqueued_at, prio) values
      (1, 'clip.mp4', 'upsert', 'new', 1, 19999999999599), (1, 'new.jpg', 'upsert', 'new', 1, 19999999999699),
      (1, 'old.txt', 'upsert', 'new', 1, 19999999999899), (1, 'long.txt', 'upsert', 'rest', unixepoch(), 39999999999499),
      (1, 'gone.txt', 'delete', 'vanished', 1, 0)`)
    raw.close()

    const store = openStore(file)
    try {
      expect(store.peekQueue(10).map((e) => e.path)).toEqual(['gone.txt', 'old.txt', 'new.jpg', 'clip.mp4', 'long.txt'])
    } finally {
      store.close()
    }
  })

  test('v20 to v21 forgets that another device had no picture of a file, and keeps the pictures it sent', () => {
    const file = join(dir, 'v20.db')
    const raw = new Database(file, { create: true })
    migrate(raw, 20)
    raw.run(`insert into remote_thumbs(remote_id, mtime, data) values (1, 100, x''), (2, 200, x'ffd8ffd9')`)
    raw.close()

    const store = openStore(file)
    try {
      expect(store.db.query('select remote_id, mtime from remote_thumbs').all()).toEqual([{ remote_id: 2, mtime: 200 }])
    } finally {
      store.close()
    }
  })

  test('v1 to v2 keeps data and foreign keys, stops id reuse and seeds the counters', () => {
    // A populated schema-1 file, written with plain SQL as the v1 store would have.
    const v1File = join(dir, 'v1.db')
    const raw = new Database(v1File, { create: true })
    raw.run('pragma foreign_keys = on')
    migrate(raw, 1)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    for (const id of [1, 2, 3]) raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (${id}, 'folder', 'S${id}', 'V', 'r${id}', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    raw.run(`insert into contexts(id, name) values (1, 'A'), (2, 'B')`)
    raw.run('insert into context_sources values (1, 1), (1, 2), (2, 2)')
    raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, state) values
      (1, 1, 'text', 'a.txt', 'a.txt', 'txt', 1, 1, 'indexed'), (2, 2, 'text', 'b.txt', 'b.txt', 'txt', 1, 1, 'meta_only'),
      (3, 2, 'text', 'c.txt', 'c.txt', 'txt', 1, 1, 'pending')`)
    raw.run(`insert into chunks(item_id, ord, text, loc) values (1, 0, 'alpha beta', '{}'), (1, 1, 'gamma', '{}')`)
    raw.run(`insert into index_queue(source_id, path, op, reason, enqueued_at) values (2, 'c.txt', 'upsert', 'scan', 1)`)
    raw.run('delete from contexts where id = 2')
    raw.close()

    const v2 = openStore(v1File)
    try {
      expect(v2.getMeta('schema_version')).toBe(String(SCHEMA_VERSION))
      expect(v2.listSources().map((s) => s.id)).toEqual([1, 2, 3])
      expect(v2.listContexts()).toEqual([{ id: 1, name: 'A', sourceIds: [1, 2] }])
      expect(v2.stats()).toMatchObject({ items: 3, indexed: 1, metaOnly: 1, pending: 1, chunks: 2, queued: 1 })
      expect(v2.sourceStats(2)).toEqual({ items: 2, indexed: 0, metaOnly: 1, pending: 1, errors: 0 })
      expect((v2.db.query(`select count(*) n from chunks_fts where chunks_fts match 'gamma'`).get() as { n: number }).n).toBe(1)
      // Foreign keys still point at the rebuilt tables and still cascade.
      expect(() => v2.upsertItem(newItem(99, 'x.txt'))).toThrow(/FOREIGN KEY/)
      v2.removeSource(2)
      expect(v2.listContexts()).toEqual([{ id: 1, name: 'A', sourceIds: [1] }])
      expect(v2.stats()).toMatchObject({ items: 1, queued: 0 })
      // Removed ids are never handed out again.
      const cfg = { includeCode: false, excludeGlobs: [] }
      v2.removeSource(3)
      expect(v2.addSource({ kind: 'folder', name: 'New', volumeUuid: 'V', root: 'new', enabled: true, config: cfg }).id).toBe(4)
      // Context 2 was deleted before the upgrade, above the highest id left, so it is not known to be taken.
      const c = v2.saveContext({ name: 'C', sourceIds: [] })
      expect(c.id).toBe(2)
      v2.removeContext(c.id)
      expect(v2.saveContext({ name: 'D', sourceIds: [] }).id).toBe(3)
      expect((v2.db.query('pragma foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1)
    } finally {
      v2.close()
    }
  })

  test('v22 to v23 keeps files, name search, counters and source ids, and lets a source have no volume', () => {
    const old = join(dir, 'v22.db')
    const raw = new Database(old, { create: true })
    raw.run('pragma foreign_keys = on')
    migrate(raw, 22)
    raw.run(`insert into volumes values ('V', 'HD', '/', 0, 0, 'apfs', 1, 1)`)
    for (const id of [1, 2, 3]) raw.run(`insert into sources(id, kind, name, volume_uuid, root, config, created_at) values (${id}, 'folder', 'S${id}', 'V', 'r${id}', '{"includeCode":false,"excludeGlobs":[]}', 1)`)
    raw.run(`insert into items(id, source_id, kind, path, title, words, ext, size, mtime, inode, state, listened) values
      (1, 1, 'text', 'notes/garden.txt', 'garden.txt', '', 'txt', 100, 1690000000, 42, 'indexed', 0),
      (5, 2, 'audio', 'talk.mp3', 'talk.mp3', '', 'mp3', 1, 1, null, 'pending', 1)`)
    raw.run(`insert into chunks(item_id, ord, text, loc) values (1, 0, 'tomatoes', '{}')`)
    raw.run(`insert into index_queue(source_id, path, op, reason, enqueued_at) values (2, 'talk.mp3', 'upsert', 'scan', 1)`)
    raw.run('delete from sources where id = 3')
    raw.close()

    const now = openStore(old)
    try {
      expect(now.getMeta('schema_version')).toBe(String(SCHEMA_VERSION))
      expect(now.listSources().map((s) => [s.id, s.kind, s.name])).toEqual([[1, 'folder', 'S1'], [2, 'folder', 'S2']])
      expect(now.getItem(1)).toMatchObject({ path: 'notes/garden.txt', state: 'indexed', inode: 42, externalId: null, parentId: null, author: null, link: null })
      expect(now.stats()).toMatchObject({ items: 2, indexed: 1, pending: 1, chunks: 1, queued: 1 })
      expect(now.untranscribed()).toEqual([])
      // The name index was not rebuilt: it still names the rows by their ids.
      expect(now.db.query(`select rowid from items_fts where items_fts match 'garden'`).values()).toEqual([[1]])
      // A file seen again is the same row, and a rename reaches the name index.
      expect(now.upsertItem(newItem(1, 'notes/garden.txt', { size: 200 }))).toBe(1)
      expect(now.getItem(1)!.state).toBe('pending')
      now.db.run(`update items set title = 'orchard.txt', path = 'notes/orchard.txt' where id = 1`)
      expect(now.db.query(`select rowid from items_fts where items_fts match 'orchard'`).values()).toEqual([[1]])
      // Source 3 was removed before the upgrade: its id stays taken.
      const cfg = { includeCode: false, excludeGlobs: [] }
      expect(now.addSource({ kind: 'folder', name: 'New', volumeUuid: 'V', root: 'new', enabled: true, config: cfg }).id).toBe(4)
      expect(() => now.addSource({ kind: 'folder', name: 'Twice', volumeUuid: 'V', root: 'new', enabled: true, config: cfg })).toThrow(/UNIQUE/)
      const mail = now.addSource({ kind: 'account', name: 'me@example.org', plugin: 'imap', enabled: true, config: { settings: { host: 'mail.example.org' }, collections: {} } })
      expect(now.getSource(mail.id)).toEqual(mail)
      expect(mail).toMatchObject({ kind: 'account', plugin: 'imap' })
      // Foreign keys point at the tables made again, and still cascade.
      now.removeSource(1)
      expect(now.getItem(1)).toBeNull()
      expect(now.stats()).toMatchObject({ items: 1, chunks: 0 })
    } finally {
      now.close()
    }
  })

  test('v24 to v25 keeps an account\'s items, which are in no other place until they are listed again', () => {
    const old = join(dir, 'v24.db')
    const raw = new Database(old, { create: true })
    raw.run('pragma foreign_keys = on')
    migrate(raw, 24)
    raw.run(`insert into sources(id, kind, name, plugin, config, created_at) values (1, 'account', 'me@gmail.com', 'imap', '{"settings":{},"collections":{}}', 1)`)
    raw.run(`insert into items(id, source_id, kind, path, title, words, ext, size, mtime, state, external_id, version) values
      (1, 1, 'message', 'Receipts/Invoice', 'Invoice', '', '', 100, 1690000000, 'indexed', 'm:9:1:[Gmail]/All Mail', '1')`)
    raw.run(`insert into chunks(item_id, ord, text, loc) values (1, 0, 'forty-two heron feathers', '{}')`)
    raw.close()

    const now = openStore(old)
    try {
      expect(now.getMeta('schema_version')).toBe(String(SCHEMA_VERSION))
      expect(now.getItem(1)).toMatchObject({ path: 'Receipts/Invoice', state: 'indexed' })
      expect(now.alsoIn(1)).toEqual([])
      now.upsertAccountItem(1, { id: 'm:9:1:[Gmail]/All Mail', version: '1', name: 'Invoice', trail: ['Receipts'], also: [['Inbox']], collection: 'Receipts', modifiedAt: 1_690_000_000_000, content: 'text' }, { kind: 'message', ext: '' })
      expect(now.alsoIn(1)).toEqual(['Inbox'])
      expect(now.getItem(1)!.state).toBe('indexed')
      expect(now.stats()).toMatchObject({ items: 1, chunks: 1 })
    } finally {
      now.close()
    }
  })

  test('a newer schema is refused', () => {
    store.setMeta('schema_version', String(SCHEMA_VERSION + 1))
    expect(() => openDatabase(file)).toThrow(/newer/)
    expect(() => openDatabase(file, { readonly: true })).toThrow(/schema/)
  })
})

describe('accounts', () => {
  const account = () => store.addSource({ kind: 'account', name: 'me@example.org', plugin: 'imap', enabled: true, config: { settings: { host: 'mail.example.org' }, collections: { Junk: true } } })
  const message = (id: string, over: Partial<SourceItem> = {}): SourceItem => ({
    id,
    version: '1',
    name: 'Re: lunch',
    trail: ['Inbox'],
    collection: 'Inbox',
    modifiedAt: 1_700_000_000_500,
    content: 'text',
    ...over,
  })
  const asMessage = { kind: 'text' as const, ext: '' }

  test('two items of an account can share a path, and are told apart by the ids its plugin gave', () => {
    const s = account()
    const a = store.upsertAccountItem(s.id, message('m1', { author: { name: 'Priya', address: 'priya@example.org' }, link: 'message:%3Cm1%3E' }), asMessage)
    const b = store.upsertAccountItem(s.id, message('m2', { recipients: [{ address: 'me@example.org' }, { name: 'Tom' }] }), asMessage)
    expect(b).not.toBe(a)
    expect(store.getItemByExternalId(s.id, 'm1')).toMatchObject({ id: a, path: 'Inbox/Re: lunch', title: 'Re: lunch', mtime: 1_700_000_000, state: 'pending', version: '1', author: { name: 'Priya', address: 'priya@example.org' }, link: 'message:%3Cm1%3E' })
    expect(store.getItem(b)).toMatchObject({ path: 'Inbox/Re: lunch', author: null, link: null })
    expect(store.recipients(b)).toEqual([{ address: 'me@example.org' }, { name: 'Tom' }])
    expect(store.sourceStats(s.id)).toMatchObject({ items: 2, pending: 2 })
    // Found by name like a file.
    expect(store.db.query(`select rowid from items_fts where items_fts match 'lunch' order by rowid`).values()).toEqual([[a], [b]])
  })

  test('an item is read again only when its version changed', () => {
    const s = account()
    const id = store.upsertAccountItem(s.id, message('m1', { recipients: [{ name: 'Tom' }] }), asMessage)
    store.setItemState(id, 'indexed')
    // Moved to another mailbox, the same words.
    expect(store.upsertAccountItem(s.id, message('m1', { trail: ['Archive', '2024'] }), asMessage)).toBe(id)
    expect(store.getItem(id)).toMatchObject({ path: 'Archive/2024/Re: lunch', state: 'indexed' })
    expect(store.recipients(id)).toEqual([])
    store.upsertAccountItem(s.id, message('m1', { version: '2', name: 'Budget 2024/25' }), asMessage)
    expect(store.getItem(id)).toMatchObject({ path: 'Inbox/Budget 2024-25', title: 'Budget 2024/25', state: 'pending', version: '2' })
  })

  test('the other places of an item are kept as the paths it would have there, and follow what its plugin says last', () => {
    const s = account()
    const m = store.upsertAccountItem(s.id, message('m1', { also: [['Clubs', 'Chess'], ['Receipts'], ['Receipts']] }), asMessage)
    const file = store.upsertAccountItem(s.id, message('m1/1', { name: 'menu.pdf', trail: ['Inbox', 'Re: lunch'], also: [['Receipts', 'Re: lunch']], parent: 'm1', content: 'file' }), { kind: 'pdf', ext: 'pdf' })
    expect(store.db.query('select path from item_places where item_id = ? order by path').values(m)).toEqual([['Clubs/Chess/Re: lunch'], ['Receipts/Re: lunch']])
    expect(store.alsoIn(m)).toEqual(['Clubs/Chess', 'Receipts'])
    expect(store.alsoIn(file)).toEqual(['Receipts/Re: lunch'])
    store.setItemState(m, 'indexed')
    // One label taken off: the same words, so nothing is read again.
    store.upsertAccountItem(s.id, message('m1', { also: [['Receipts']] }), asMessage)
    expect(store.alsoIn(m)).toEqual(['Receipts'])
    expect(store.getItem(m)!.state).toBe('indexed')
    store.upsertAccountItem(s.id, message('m1'), asMessage)
    expect(store.alsoIn(m)).toEqual([])
    store.deleteAccountItem(s.id, 'm1')
    expect(count('select count(*) n from item_places')).toBe(0)
  })

  test('what came with an item names it as its parent and goes when it goes', () => {
    const s = account()
    expect(() => store.upsertAccountItem(s.id, message('m1/1', { name: 'menu.pdf', parent: 'm1', content: 'file' }), { kind: 'pdf', ext: 'pdf' })).toThrow(/not stored/)
    const m = store.upsertAccountItem(s.id, message('m1'), asMessage)
    const file = store.upsertAccountItem(s.id, message('m1/1', { name: 'menu.pdf', trail: ['Inbox', 'Re: lunch'], parent: 'm1', content: 'file', size: 2048 }), { kind: 'pdf', ext: 'pdf' })
    expect(store.getItem(file)).toMatchObject({ parentId: m, kind: 'pdf', ext: 'pdf', size: 2048, path: 'Inbox/Re: lunch/menu.pdf' })
    store.upsertAccountItem(s.id, message('m2'), asMessage)
    store.deleteAccountItem(s.id, 'm1')
    expect(store.getItem(m)).toBeNull()
    expect(store.getItem(file)).toBeNull()
    expect(store.sourceStats(s.id).items).toBe(1)
    store.removeSource(s.id)
    expect(store.stats().items).toBe(0)
  })

  test('the items of an account still to read are its messages, newest first, and then what came with them', () => {
    const s = account()
    const old = store.upsertAccountItem(s.id, message('m1', { modifiedAt: 1_000_000 }), asMessage)
    const late = store.upsertAccountItem(s.id, message('m2', { modifiedAt: 2_000_000 }), asMessage)
    const file = store.upsertAccountItem(s.id, message('m2/1', { name: 'menu.pdf', parent: 'm2', content: 'file', modifiedAt: 2_000_000 }), { kind: 'pdf', ext: 'pdf' })
    expect(store.accountItemsDue([s.id], 10).map((i) => i.id)).toEqual([late, old, file])
    store.setItemState(late, 'indexed')
    expect(store.accountItemsDue([s.id], 1).map((i) => i.id)).toEqual([old])
  })

  test('where reading an account stands is kept per source and goes with it', () => {
    const s = account()
    expect(store.syncState(s.id)).toEqual({ cursor: null, complete: false, account: null, error: null, signInFailed: false, syncedAt: null })
    const found = { label: 'me@example.org', collections: [{ id: 'Inbox', name: 'Inbox' }, { id: 'Junk', name: 'Junk', offByDefault: true }] }
    store.setSyncState(s.id, { cursor: 'uid:40', account: found, syncedAt: clock })
    store.setSyncState(s.id, { error: 'the password was refused', signInFailed: true })
    expect(store.syncState(s.id)).toEqual({ cursor: 'uid:40', complete: false, account: found, error: 'the password was refused', signInFailed: true, syncedAt: clock })
    store.removeSource(s.id)
    expect(store.db.query('select count(*) n from source_sync').get()).toEqual({ n: 0 })
  })

  test('a file of a folder keeps one row per path beside an account', () => {
    const folder = addSource()
    account()
    const id = store.upsertItem(newItem(folder.id, 'a.txt'))
    expect(store.upsertItem(newItem(folder.id, 'a.txt', { size: 5 }))).toBe(id)
    expect(store.getItemByPath(folder.id, 'a.txt')!.id).toBe(id)
    expect(store.stats().items).toBe(1)
  })
})

describe('volumes, sources, contexts', () => {
  test('volume mount and unmount', () => {
    addSource()
    expect(store.getVolume('VOL-1')).toMatchObject({ online: true, mountPoint: '/', lastSeenAt: clock })
    clock += 10
    store.setVolumeMount('VOL-1', null)
    expect(store.getVolume('VOL-1')).toMatchObject({ online: false, mountPoint: null, lastSeenAt: clock })
    store.setVolumeMount('VOL-1', '/Volumes/X')
    expect(store.getVolume('VOL-1')).toMatchObject({ online: true, mountPoint: '/Volumes/X' })
    expect(store.listVolumes()).toHaveLength(1)
  })

  test('source CRUD and contexts', () => {
    const s = addSource()
    expect(s).toMatchObject({ id: 1, root: 'Users/me/Docs', enabled: true, config: { includeCode: false }, createdAt: clock })
    store.updateSource(s.id, { name: 'Papers', enabled: false, config: { includeCode: true, excludeGlobs: ['*.log'], readAnyway: ['Data/coco'] } })
    expect(store.getSource(s.id)).toMatchObject({ name: 'Papers', enabled: false, config: { includeCode: true, excludeGlobs: ['*.log'], readAnyway: ['Data/coco'] } })
    store.updateSource(s.id, { enabled: true })
    expect(store.getSource(s.id)).toMatchObject({ name: 'Papers', enabled: true })
    const s2 = store.addSource({ kind: 'folder', name: 'B', volumeUuid: 'VOL-1', root: 'b', enabled: true, config: { includeCode: false, excludeGlobs: [] } })
    const c = store.saveContext({ name: 'NGO', sourceIds: [s.id, s2.id] })
    expect(c).toEqual({ id: 1, name: 'NGO', sourceIds: [s.id, s2.id] })
    expect(store.saveContext({ id: c.id, name: 'NGO 2', sourceIds: [s2.id] })).toEqual({ id: 1, name: 'NGO 2', sourceIds: [s2.id] })
    store.removeSource(s2.id)
    expect(store.listContexts()).toEqual([{ id: 1, name: 'NGO 2', sourceIds: [] }])
    store.removeContext(c.id)
    expect(store.listContexts()).toEqual([])
    expect(store.listSources().map((x) => x.id)).toEqual([s.id])
  })
})

describe('items', () => {
  test('upsert state transitions', () => {
    const s = addSource()
    const id = store.upsertItem(newItem(s.id, 'a/report.txt'))
    expect(store.getItem(id)).toMatchObject({ state: 'pending', path: 'a/report.txt', title: 'report.txt', inode: 42 })

    store.setItemContent(id, { contentHash: new Uint8Array([1, 2]), title: 'Quarterly Report', chunks: [chunk('hello world')] })
    expect(store.getItem(id)).toMatchObject({ state: 'indexed', title: 'Quarterly Report', contentHash: new Uint8Array([1, 2]), indexedAt: clock })

    // Same stat: nothing changes, the document title survives.
    expect(store.upsertItem(newItem(s.id, 'a/report.txt'))).toBe(id)
    expect(store.getItem(id)).toMatchObject({ state: 'indexed', title: 'Quarterly Report' })

    // Changed mtime: back to pending, file name title.
    store.upsertItem(newItem(s.id, 'a/report.txt', { mtime: 1_690_000_100 }))
    expect(store.getItem(id)).toMatchObject({ state: 'pending', title: 'report.txt', mtime: 1_690_000_100 })

    store.setItemState(id, 'error', 'boom')
    expect(store.getItem(id)).toMatchObject({ state: 'error', error: 'boom' })
    store.upsertItem(newItem(s.id, 'a/report.txt', { mtime: 1_690_000_100 }))
    expect(store.getItem(id)).toMatchObject({ state: 'error', error: 'boom' })
    store.upsertItem(newItem(s.id, 'a/report.txt', { mtime: 1_690_000_100, size: 5 }))
    expect(store.getItem(id)).toMatchObject({ state: 'pending', error: null, size: 5 })

    expect(store.getItemByPath(s.id, 'a/report.txt')?.id).toBe(id)
    expect([...store.iterateItemStats(s.id)]).toEqual([{ id, path: 'a/report.txt', size: 5, mtime: 1_690_000_100, birthtime: 1_680_000_000, inode: 42, state: 'pending' }])
  })

  test('a file is stored with the dates in its text and those that are its own', () => {
    const s = addSource()
    const id = store.upsertItem(newItem(s.id, 'IMG_0042.jpg'))
    const taken = Date.UTC(2024, 5, 14, 12) / 1000
    store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [], days: [taken] })
    expect(store.db.query('select day, lead from item_dates where item_id = ?').all(id)).toEqual([{ day: taken, lead: 2 }])
    store.setItemContent(id, { contentHash: new Uint8Array([2]), chunks: [] })
    expect(store.db.query('select day from item_dates where item_id = ?').all(id)).toEqual([])
  })

  test('setItemContent replaces chunks and vectors; meta_only drops them', () => {
    const s = addSource()
    const id = store.upsertItem(newItem(s.id, 'x.txt'))
    store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [chunk('alpha beta', 0), chunk('gamma delta', 1)] })
    const first = store.db.query('select id from chunks where item_id = ? order by ord').values(id) as number[][]
    expect(first).toHaveLength(2)
    const v = hashEmbed('alpha beta')
    const blob = (table: string) => (store.db.query(`select v from ${table} where chunk_id = ?`).get(first[0]![0]!) as { v: Uint8Array }).v
    expect([...blob('chunk_vec_bin')]).toEqual([...toBinary(v)])
    expect([...new Int8Array(blob('chunk_vec_i8').buffer)]).toEqual([...toInt8(v)])
    expect(JSON.parse((store.db.query('select loc from chunks where id = ?').get(first[1]![0]!) as { loc: string }).loc)).toEqual({ charStart: 100, charEnd: 111 })

    store.setItemContent(id, { contentHash: new Uint8Array([2]), chunks: [chunk('epsilon')] })
    const second = store.db.query('select id from chunks where item_id = ?').values(id) as number[][]
    expect(second).toHaveLength(1)
    expect(second[0]![0]!).toBeGreaterThan(first[1]![0]!) // ids are never reused
    expect(count('select count(*) n from chunk_vec_bin')).toBe(1)
    expect(count('select count(*) n from chunk_vec_i8')).toBe(1)
    expect(count('select count(*) n from chunk_tombstones')).toBe(2)
    expect(count(`select count(*) n from chunks_fts where chunks_fts match 'alpha'`)).toBe(0)
    expect(count(`select count(*) n from chunks_fts where chunks_fts match 'epsilon'`)).toBe(1)

    store.setItemState(id, 'meta_only')
    expect(count('select count(*) n from chunks')).toBe(0)
    // Without its content it keeps no hash either: the same bytes are read again when it is to be read again.
    expect(store.getItem(id)).toMatchObject({ state: 'meta_only', contentHash: null })

    expect(() => store.setItemContent(id, { contentHash: new Uint8Array(), chunks: [{ text: 'x', loc: { charStart: 0, charEnd: 1 }, vector: new Float32Array(3) }] })).toThrow(/dims/)
    expect(() => store.setItemContent(9999, { contentHash: new Uint8Array(), chunks: [] })).toThrow(/not found/)
  })

  test('setItemContentSliced stores a long document like setItemContent, replacing what was there', async () => {
    const s = addSource()
    const id = store.upsertItem(newItem(s.id, 'long.txt'))
    store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: Array.from({ length: 300 }, (_, i) => chunk(`old${i}`, i)) })
    const chunks = Array.from({ length: 620 }, (_, i) => chunk(`passage${i} common`, i))
    await store.setItemContentSliced(id, { contentHash: new Uint8Array([2]), title: 'Long', chunks })
    expect(store.getItem(id)).toMatchObject({ state: 'indexed', title: 'Long', contentHash: new Uint8Array([2]) })
    expect(store.db.query('select ord, text from chunks where item_id = ? order by ord').values(id)).toEqual(chunks.map((c, i) => [i, c.text]))
    expect(count('select count(*) n from chunk_vec_bin')).toBe(620)
    expect(count('select count(*) n from chunk_vec_i8')).toBe(620)
    expect(count(`select count(*) n from chunks_fts where chunks_fts match 'common'`)).toBe(620)
    expect(count(`select count(*) n from chunks_fts where chunks_fts match 'old7'`)).toBe(0)
    expect(store.stats().chunks).toBe(620)
    await expect(store.setItemContentSliced(9999, { contentHash: new Uint8Array(), chunks: [] })).rejects.toThrow(/not found/)
  })

  test('moveItem gives an indexed item its new path and keeps its content; anything else is left alone', () => {
    const s = addSource()
    const old = store.upsertItem(newItem(s.id, 'notes/a.txt', { inode: 7 }))
    store.setItemContent(old, { contentHash: new Uint8Array([1]), chunks: [chunk('alpha beta')] })
    store.upsertItem(newItem(s.id, 'archive/b.md', { inode: 7, ext: 'md' }))
    store.upsertItem(newItem(s.id, 'archive/c.txt', { inode: 8 }))
    store.enqueue([
      { sourceId: s.id, path: 'notes/a.txt', op: 'delete', reason: 'vanished' },
      { sourceId: s.id, path: 'archive/b.md', op: 'upsert', reason: 'new' },
    ])
    expect(store.moveItem(s.id, 'notes/a.txt', 'archive/c.txt')).toBe(false) // another file
    expect(store.moveItem(s.id, 'notes/a.txt', 'archive/b.md')).toBe(true)
    expect(store.getItemByPath(s.id, 'notes/a.txt')).toBeNull()
    expect(store.getItemByPath(s.id, 'archive/b.md')).toMatchObject({ id: old, title: 'b.md', ext: 'md', state: 'indexed' })
    expect(count('select count(*) n from chunks where item_id = ?', old)).toBe(1)
    expect(count(`select count(*) n from items_fts where items_fts match 'archive'`)).toBe(2)
    expect(count(`select count(*) n from items_fts where items_fts match 'notes'`)).toBe(0)
    expect(store.peekQueue(10)).toEqual([])
    expect(store.stats()).toMatchObject({ items: 2, queued: 0 })
  })

  test('a saved extraction is returned for the same bytes only, and dropped once the item is stored in full', () => {
    const s = addSource()
    const id = store.upsertItem(newItem(s.id, 'long.pdf'))
    store.setItemContent(id, { contentHash: new Uint8Array(0), chunks: [chunk('opening')] })
    store.saveExtract(id, new Uint8Array([9]), '{"text":"all of it"}')
    expect(store.loadExtract(id, new Uint8Array([8]))).toBeNull()
    expect(store.loadExtract(id, new Uint8Array([9]))).toBe('{"text":"all of it"}')
    store.setItemContent(id, { contentHash: new Uint8Array([9]), chunks: [chunk('opening'), chunk('the rest', 1)] })
    expect(store.loadExtract(id, new Uint8Array([9]))).toBeNull()
  })

  test('deletes cascade to chunks, vectors, FTS and name index', () => {
    const s = addSource()
    const a = store.upsertItem(newItem(s.id, 'a.txt'))
    const b = store.upsertItem(newItem(s.id, 'b.txt'))
    store.setItemContent(a, { contentHash: new Uint8Array([1]), chunks: [chunk('one'), chunk('two', 1)] })
    store.setItemContent(b, { contentHash: new Uint8Array([1]), chunks: [chunk('three')] })
    store.deleteItem(a)
    expect(count('select count(*) n from chunks')).toBe(1)
    expect(count('select count(*) n from chunk_vec_i8')).toBe(1)
    expect(count(`select count(*) n from items_fts where items_fts match 'a'`)).toBe(0)
    store.deleteItemByPath(s.id, 'b.txt')
    expect(count('select count(*) n from chunks')).toBe(0)
    const c = store.upsertItem(newItem(s.id, 'c.txt'))
    store.setItemContent(c, { contentHash: new Uint8Array([1]), chunks: [chunk('four')] })
    store.enqueue([{ sourceId: s.id, path: 'c.txt', op: 'upsert', reason: 'scan' }])
    store.removeSource(s.id)
    for (const t of ['items', 'chunks', 'chunk_vec_bin', 'chunk_vec_i8', 'index_queue']) expect(count(`select count(*) n from ${t}`)).toBe(0)
    expect(count(`select count(*) n from chunks_fts where chunks_fts match 'four'`)).toBe(0)
    expect(count('select count(*) n from chunk_tombstones')).toBe(4)
  })

  test('transaction rolls back on throw and nests', () => {
    const s = addSource()
    expect(() =>
      store.transaction(() => {
        store.upsertItem(newItem(s.id, 'a.txt'))
        throw new Error('nope')
      }),
    ).toThrow('nope')
    expect(store.getItemByPath(s.id, 'a.txt')).toBeNull()
    store.transaction(() => {
      const id = store.upsertItem(newItem(s.id, 'b.txt'))
      store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [chunk('b')] })
    })
    expect(store.getItemByPath(s.id, 'b.txt')?.state).toBe('indexed')
  })

  test('stats', () => {
    const s = addSource()
    const a = store.upsertItem(newItem(s.id, 'a.txt'))
    store.setItemContent(a, { contentHash: new Uint8Array([1]), chunks: [chunk('one'), chunk('two', 1)] })
    store.setItemState(store.upsertItem(newItem(s.id, 'b.jpg')), 'meta_only')
    store.setItemState(store.upsertItem(newItem(s.id, 'c.pdf')), 'error', 'bad')
    store.upsertItem(newItem(s.id, 'd.txt'))
    store.enqueue([{ sourceId: s.id, path: 'd.txt', op: 'upsert', reason: 'scan' }])
    const st = store.stats()
    expect(st).toMatchObject({ items: 4, indexed: 1, metaOnly: 1, pending: 1, errors: 1, chunks: 2, queued: 1 })
    expect(st.dbBytes).toBeGreaterThan(0)
    store.checkpoint()
  })

  test('the files that could not be read are listed with why, and a queued recording is told apart from queued documents', () => {
    const s = addSource()
    store.setItemState(store.upsertItem(newItem(s.id, 'z.mp4', { kind: 'video', ext: 'mp4' })), 'error', 'the file could not be read: no video stream')
    store.setItemState(store.upsertItem(newItem(s.id, 'a.pdf')), 'error', 'encrypted')
    store.upsertItem(newItem(s.id, 'b.txt'))
    expect(store.failedItems(s.id, 10)).toEqual([{ path: 'a.pdf', error: 'encrypted' }, { path: 'z.mp4', error: 'the file could not be read: no video stream' }])
    expect(store.failedItems(s.id, 1)).toHaveLength(1)
    store.enqueue([{ sourceId: s.id, path: 'b.txt', op: 'upsert', reason: 'scan' }])
    expect(store.queuedKinds(['audio', 'video'])).toBe(0)
    store.enqueue([{ sourceId: s.id, path: 'z.mp4', op: 'upsert', reason: 'scan' }])
    expect(store.queuedKinds(['audio', 'video'])).toBe(1)
    expect(store.queuedKinds(['audio'])).toBe(0)
  })
})

describe('recordings', () => {
  test('a recording without text is one to write down, and hands back the vectors of its sound as they are stored', () => {
    const s = addSource()
    const sound = (second: number) => ({ text: '', loc: { charStart: 0, charEnd: 0, second }, vector: hashEmbed(`sound ${second}`), media: 'audio' as const })
    const id = store.upsertItem(newItem(s.id, 'memos/call.m4a', { kind: 'audio', ext: 'm4a' }))
    store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [sound(0), sound(5)] })
    const notes = store.upsertItem(newItem(s.id, 'notes.txt'))
    store.setItemContent(notes, { contentHash: new Uint8Array([2]), chunks: [chunk('hello world')] })
    expect(store.untranscribed()).toEqual([{ sourceId: s.id, path: 'memos/call.m4a' }])

    const kept = store.mediaVectors(id)
    expect(kept.map((k) => [k.media, k.second, k.vector.i8.length, k.vector.bin.length])).toEqual([['audio', 0, 768, 96], ['audio', 5, 768, 96]])
    const said = { text: 'the budget meeting is on friday', loc: { charStart: 0, charEnd: 31, second: 0 }, vector: hashEmbed('the budget meeting is on friday') }
    store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [said, ...kept.map((k) => ({ text: '', loc: { charStart: 0, charEnd: 0, second: k.second }, vector: k.vector, media: k.media }))], listened: true })
    expect(store.untranscribed()).toEqual([])
    expect(store.mediaVectors(id)).toEqual(kept)
  })

  test('a recording listened to in which nothing is said is not one to write down; read again without listening, it is', () => {
    const s = addSource()
    const sound = { text: '', loc: { charStart: 0, charEnd: 0, second: 0 }, vector: hashEmbed('rain'), media: 'audio' as const }
    const id = store.upsertItem(newItem(s.id, 'rain.m4a', { kind: 'audio', ext: 'm4a' }))
    store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [sound], listened: true })
    expect(store.untranscribed()).toEqual([])
    store.setItemContent(id, { contentHash: new Uint8Array([2]), chunks: [sound] })
    expect(store.untranscribed()).toEqual([{ sourceId: s.id, path: 'rain.m4a' }])
  })
})

describe('maintained counters', () => {
  test('match row counts after random writes', () => {
    const s = addSource()
    const other = store.addSource({ ...s, root: 'other' })
    let seed = 7
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % n
    }
    const states = ['pending', 'indexed', 'meta_only', 'error'] as const
    for (let i = 0; i < 400; i++) {
      const src = rnd(2) ? s.id : other.id
      const path = `f${rnd(40)}.txt`
      const op = rnd(7)
      if (op === 0) store.deleteItemByPath(src, path)
      else if (op === 1) store.enqueue([{ sourceId: src, path, op: 'upsert', reason: 'scan' }])
      else if (op === 2) store.completeQueue(store.peekQueue(3).map((e) => e.id))
      else {
        const id = store.upsertItem(newItem(src, path, { mtime: rnd(3) }))
        const state = states[rnd(4)]!
        if (state === 'indexed') store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [chunk('a'), chunk('b', 1)].slice(0, 1 + rnd(2)) })
        else if (state !== 'pending') store.setItemState(id, state, 'x')
      }
    }
    store.invalidateEmbeddings()
    const actual = (sid: number) =>
      store.db
        .query(
          `select count(*) items, coalesce(sum(state = 'indexed'), 0) "indexed", coalesce(sum(state = 'meta_only'), 0) metaOnly,
             coalesce(sum(state = 'pending'), 0) pending, coalesce(sum(state = 'error'), 0) errors from items where source_id = ?`,
        )
        .get(sid)
    expect(store.sourceStats(s.id)).toEqual(actual(s.id) as never)
    expect(store.sourceStats(other.id)).toEqual(actual(other.id) as never)
    expect(store.stats()).toMatchObject({
      items: count('select count(*) n from items'),
      chunks: count('select count(*) n from chunks'),
      queued: count('select count(*) n from index_queue'),
    })
    store.removeSource(other.id)
    expect(store.sourceStats(other.id)).toEqual({ items: 0, indexed: 0, metaOnly: 0, pending: 0, errors: 0 })
    expect(store.stats()).toMatchObject({ items: count('select count(*) n from items'), chunks: count('select count(*) n from chunks'), queued: count('select count(*) n from index_queue') })
  })
})

describe('index queue', () => {
  test('coalesces by (source, path): the later entry wins, and removals come out first', () => {
    const s = addSource()
    store.enqueue([
      { sourceId: s.id, path: 'a', op: 'upsert', reason: 'scan' },
      { sourceId: s.id, path: 'b', op: 'upsert', reason: 'scan' },
    ])
    store.enqueue([{ sourceId: s.id, path: 'a', op: 'delete', reason: 'fsevent' }])
    const q = store.peekQueue(10)
    expect(q.map((e) => [e.path, e.op, e.reason])).toEqual([
      ['a', 'delete', 'fsevent'],
      ['b', 'upsert', 'scan'],
    ])
    expect(store.peekQueue(1)).toHaveLength(1)
    store.completeQueue([q[0]!.id])
    expect(store.peekQueue(10).map((e) => e.path)).toEqual(['b'])
  })

  test('order: removals, then text, large files, pictures, recordings and videos, each newest first, then second passes', () => {
    const s = addSource()
    store.upsertItem(newItem(s.id, 'old.txt', { mtime: 1_600_000_000 }))
    store.upsertItem(newItem(s.id, 'new.txt', { mtime: 1_700_000_000 }))
    store.upsertItem(newItem(s.id, 'big.pdf', { mtime: 1_750_000_000, size: 5_000_000 }))
    store.upsertItem(newItem(s.id, 'long.txt', { mtime: 1_760_000_000 }))
    store.upsertItem(newItem(s.id, 'old.jpg', { kind: 'image', mtime: 1_770_000_000 }))
    store.upsertItem(newItem(s.id, 'new.jpg', { kind: 'image', mtime: 1_780_000_000, size: 5_000_000 }))
    store.upsertItem(newItem(s.id, 'talk.m4a', { kind: 'audio', mtime: 1_790_000_000 }))
    store.upsertItem(newItem(s.id, 'clip.mp4', { kind: 'video', mtime: 1_795_000_000 }))
    store.enqueue([
      { sourceId: s.id, path: 'talk.m4a', op: 'upsert', reason: 'new' },
      { sourceId: s.id, path: 'clip.mp4', op: 'upsert', reason: 'new' },
      { sourceId: s.id, path: 'old.jpg', op: 'upsert', reason: 'new' },
      { sourceId: s.id, path: 'new.jpg', op: 'upsert', reason: 'new' },
      { sourceId: s.id, path: 'long.txt', op: 'upsert', reason: 'rest' },
      { sourceId: s.id, path: 'big.pdf', op: 'upsert', reason: 'new' },
      { sourceId: s.id, path: 'old.txt', op: 'upsert', reason: 'new' },
      { sourceId: s.id, path: 'new.txt', op: 'upsert', reason: 'new' },
      { sourceId: s.id, path: 'gone.txt', op: 'delete', reason: 'vanished' },
    ])
    expect(store.peekQueue(10).map((e) => e.path)).toEqual(['gone.txt', 'new.txt', 'old.txt', 'big.pdf', 'new.jpg', 'old.jpg', 'clip.mp4', 'talk.m4a', 'long.txt'])
  })

  test('a second pass that has waited ten minutes goes ahead of everything else', () => {
    const s = addSource()
    store.upsertItem(newItem(s.id, 'long.txt'))
    store.upsertItem(newItem(s.id, 'new.txt'))
    store.enqueue([{ sourceId: s.id, path: 'long.txt', op: 'upsert', reason: 'rest' }])
    clock += 599
    store.enqueue([{ sourceId: s.id, path: 'new.txt', op: 'upsert', reason: 'new' }])
    expect(store.peekQueue(10).map((e) => e.path)).toEqual(['new.txt', 'long.txt'])
    clock += 1
    expect(store.peekQueue(10).map((e) => e.path)).toEqual(['long.txt', 'new.txt'])
    expect(store.peekQueue(1).map((e) => e.path)).toEqual(['long.txt'])
  })

  test("a 'resume' entry leaves one that is already queued as it is", () => {
    const s = addSource()
    store.enqueue([{ sourceId: s.id, path: 'a', op: 'upsert', reason: 'changed' }])
    const [before] = store.peekQueue(10)
    store.failQueue(before!.id, 'boom')
    store.enqueue([
      { sourceId: s.id, path: 'a', op: 'upsert', reason: 'resume' },
      { sourceId: s.id, path: 'b', op: 'upsert', reason: 'resume' },
    ])
    clock += 3600
    expect(store.peekQueue(10).map((e) => [e.id, e.path, e.reason, e.attempts])).toEqual([
      [before!.id, 'a', 'changed', 1],
      [expect.any(Number), 'b', 'resume', 0],
    ])
    expect(store.stats().queued).toBe(2)
  })

  test('completing an entry that was being worked on leaves the one queued for its file since', () => {
    const s = addSource()
    store.enqueue([{ sourceId: s.id, path: 'talk.m4a', op: 'upsert', reason: 'new' }])
    const [reading] = store.peekQueue(10)
    // Deleted while it was read: the new entry replaces it, and must survive the read's end.
    store.enqueue([{ sourceId: s.id, path: 'talk.m4a', op: 'delete', reason: 'vanished' }])
    store.completeQueue([reading!.id])
    expect(store.peekQueue(10).map((e) => [e.path, e.op])).toEqual([['talk.m4a', 'delete']])
    expect(store.stats().queued).toBe(1)
  })

  test('failures back off exponentially; re-enqueue resets', () => {
    const s = addSource()
    store.enqueue([{ sourceId: s.id, path: 'a', op: 'upsert', reason: 'scan' }])
    const [e] = store.peekQueue(10)
    store.failQueue(e!.id, 'timeout')
    expect(store.peekQueue(10)).toEqual([])
    clock += 59
    expect(store.peekQueue(10)).toEqual([])
    clock += 1
    expect(store.peekQueue(10)).toMatchObject([{ attempts: 1 }])
    store.failQueue(e!.id, 'timeout')
    clock += 119
    expect(store.peekQueue(10)).toEqual([])
    clock += 1
    expect(store.peekQueue(10)).toMatchObject([{ attempts: 2 }])
    store.failQueue(e!.id, 'timeout')
    const nb = (store.db.query('select not_before n from index_queue').get() as { n: number }).n
    expect(nb - clock).toBe(240)
    store.enqueue([{ sourceId: s.id, path: 'a', op: 'upsert', reason: 'fsevent' }])
    expect(store.peekQueue(10)).toMatchObject([{ attempts: 0, reason: 'fsevent' }])
  })

  test('an entry is dropped after MAX_QUEUE_ATTEMPTS failures', () => {
    const s = addSource()
    store.enqueue([{ sourceId: s.id, path: 'a', op: 'upsert', reason: 'scan' }])
    const [e] = store.peekQueue(10)
    for (let i = 0; i < MAX_QUEUE_ATTEMPTS - 1; i++) store.failQueue(e!.id, 'timeout')
    expect(store.stats().queued).toBe(1)
    store.failQueue(e!.id, 'timeout')
    expect(store.stats().queued).toBe(0)
  })

})

test('what another device stopped sharing cannot be read out of the file', () => {
  const n = 400
  const item = (i: number) => ({ itemId: i + 1, sourceId: 1 + (i % 2), sourceName: 'Mail', path: `Inbox/x${i}aardvarkmemo`, title: `x${i}aardvarkmemo`, ext: '', kind: 'message' as const, size: 1, mtime: 1, indexedAt: 5, account: 1, authorName: `x${i}numbatsender`, authorAddress: `x${i}numbat@example.com`, link: '' })
  const keep = (device: string) => {
    store.setRemoteBucket(device, 0, Array.from({ length: n }, (_, i) => item(i)))
    for (let i = 0; i < n; i++) store.setRemoteText(device, i + 1, 5, `the x${i}bilbyletter is enclosed`)
  }
  const words = ['aardvarkmemo', 'numbatsender', 'numbat@example.com', 'bilbyletter']
  const found = () => {
    const raw = ['', '-wal'].map((end) => (existsSync(file + end) ? readFileSync(file + end).toString('latin1').toLowerCase() : '')).join('')
    return words.filter((w) => raw.includes(w))
  }
  keep('dev')
  store.checkpoint()
  // All of it is there to be found while it is kept.
  expect(found()).toEqual(words)

  // The device left the group.
  store.keepRemoteDevices([])
  expect(found()).toEqual([])

  // One of its two folders is no longer shared: the catalog comes without that folder's files.
  keep('dev')
  store.setRemoteBucket('dev', 0, [])
  store.wipeRemoteRemoved()
  expect(found()).toEqual([])

  // Text is no longer kept for other devices: the names stay, the text goes.
  keep('dev')
  store.dropRemoteText()
  expect(found()).toEqual(words.filter((w) => w !== 'bilbyletter'))
})
