// An index as schema 26 held it, the last before a file of a folder had the id and version its plugin gives: a
// folder with a file of every state, a folder that reads code, and an account. For the test of the migration here,
// and for the one in packages/source-folder that lists the folder after it.
import { Database } from 'bun:sqlite'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { migrate } from '../db/schema.ts'

/** Writes the index to `old`, and the files it describes into `root`. */
export function writeV26(old: string, root: string): void {
  const raw = new Database(old, { create: true })
  raw.run('pragma foreign_keys = on')
  migrate(raw, 26)
  raw.run(`insert into volumes values ('V', 'HD', '${root}', 0, 0, 'apfs', 1, 1)`)
  raw.run(`insert into sources(id, kind, name, plugin, volume_uuid, root, config, created_at) values
    (1, 'folder', 'Docs', 'folder', 'V', '', '{"includeCode":false,"excludeGlobs":[]}', 1),
    (2, 'account', 'me@example.com', 'imap', null, null, '{"settings":{},"collections":{}}', 1),
    (3, 'folder', 'Code', 'folder', 'V', 'code', '{"includeCode":true,"excludeGlobs":[]}', 1)`)
  // A file of every state, each as the folder indexer stored it from the file that is on disk.
  const files: Array<[id: number, path: string, kind: string, state: string, hash: string, indexedAt: number | null, error: string | null]> = [
    [1, 'read.txt', 'text', 'indexed', "x'01'", 5, null],
    [2, 'sub/waits.txt', 'text', 'pending', 'null', null, null],
    [3, 'long.txt', 'text', 'pending', "x''", 5, 'the first 64 of 300 passages are indexed; the rest follows'],
    [4, 'broken.txt', 'text', 'error', 'null', null, 'timeout'],
    [5, 'photo.jpg', 'image', 'meta_only', 'null', 5, null],
    [6, 'tool.ts', 'code', 'meta_only', 'null', 5, null],
  ]
  const add = raw.query(`insert into items(id, source_id, kind, path, title, ext, size, mtime, birthtime, inode, state, content_hash, indexed_at, error) values (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  mkdirSync(join(root, 'sub'))
  for (const [id, path, kind, state, , indexedAt, error] of files) {
    writeFileSync(join(root, path), `the words of ${path}`)
    const s = statSync(join(root, path))
    add.run(id, kind, path, basename(path), path.split('.').pop()!, s.size, Math.floor(s.mtimeMs / 1000), s.birthtimeMs > 0 ? Math.floor(s.birthtimeMs / 1000) : null, s.ino, state, null, indexedAt, error)
  }
  for (const [id, , , , hash] of files) raw.run(`update items set content_hash = ${hash} where id = ${id}`)
  raw.run(`insert into items(id, source_id, kind, path, title, ext, size, mtime, birthtime, state, external_id, version) values
    (11, 2, 'message', 'Inbox/Read', 'Read', '', 10, 100, null, 'indexed', 'm1', '7'),
    (12, 3, 'code', 'main.ts', 'main.ts', 'ts', 10, 100, null, 'indexed', null, null)`)
  raw.run(`insert into chunks(item_id, ord, text, loc) values (1, 0, 'forty-two heron feathers', '{}'), (3, 0, 'the opening', '{}')`)
  raw.run(`insert into index_queue(item_id, reason, enqueued_at, prio) values (2, 'new', 1, 1), (3, 'rest', 1, 5)`)
  raw.close()
}
