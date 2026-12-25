// The index of the release before a folder was listed by this plugin, opened by this one: the migration gives each
// file the id and version the plugin gives, so the first listing writes nothing and reads nothing again.
import { expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { openStore } from '@trove/core/db/store'
import type { Extractor } from '@trove/core/extract/extractor'
import { createIndexer } from '@trove/core/index/indexer'
import { FakeEmbedder } from '@trove/core/testing/fakes'
import { writeV26 } from '@trove/core/testing/v26'
import { folderPlugin } from './plugin.ts'

test('the first listing after the update finds every file as it is stored, and reads only what waited', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-v26-data-')))
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'trove-v26-')))
  writeV26(join(dir, 'v26.db'), root)
  const now = openStore(join(dir, 'v26.db'))
  try {
    // The folder listed by its plugin finds every file as it is stored: nothing is written, and nothing is read again.
    const read: string[] = []
    const extractor: Extractor = { extract: async (abs) => (read.push(basename(abs)), { text: `the words of ${basename(abs)}`, ocrPages: 0, truncated: false }), close: async () => {} }
    const indexer = createIndexer({ store: now, embedder: new FakeEmbedder(), extractor, volumes: null, accounts: { store: now, plugins: [folderPlugin({ watch: false })], secrets: async () => ({}), dir: join(dir, 'fetched') }, power: null, heat: null })
    indexer.setPaused(true)
    const rows = () => JSON.stringify(now.db.query('select * from items order by id').all())
    const before = rows()
    const listed = await indexer.scanSource(1)
    expect(listed).toMatchObject({ files: 6, added: 0, changed: 0, deleted: 0, unchanged: 6 })
    expect(rows()).toBe(before)
    expect(now.stats()).toMatchObject({ items: 8, indexed: 3, pending: 2, errors: 1, metaOnly: 2, queued: 2 })
    // The two that waited are read, and no other.
    indexer.setPaused(false)
    await indexer.start()
    await indexer.idle()
    await indexer.stop()
    expect(read.sort()).toEqual(['long.txt', 'waits.txt'])
    expect(now.getItem(1)).toMatchObject({ state: 'indexed' })
    expect(now.getItem(4)).toMatchObject({ state: 'error', error: 'timeout' })
    expect(now.db.query('pragma foreign_key_check').all()).toEqual([])
  } finally {
    now.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})
