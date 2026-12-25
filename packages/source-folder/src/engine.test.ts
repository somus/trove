// End to end through createEngine with the plugin as trove runs it: a real store, the watcher and the rules of a folder.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createEngine } from '@trove/core/engine'
import { FakeEmbedder } from '@trove/core/testing/fake-embedder'
import { FakeVolumes, fakeVolume } from '@trove/core/testing/fakes'
import type { Engine, SearchFilters } from '@trove/core/types'
import { folderPlugin } from './plugin.ts'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'trove-folder-engine-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const engines: Engine[] = []
afterEach(async () => {
  for (const e of engines.splice(0)) await e.shutdown()
})

let n = 0
/** A fresh data dir, a corpus folder on volume MAIN and one on the removable volume EXT. */
function workspace() {
  const root = join(base, `ws${++n}`)
  const dataDir = join(root, 'data')
  const main = join(root, 'main')
  const ext = join(root, 'ext')
  mkdirSync(join(main, 'corpus'), { recursive: true })
  mkdirSync(join(ext, 'backup'), { recursive: true })
  const volumes = new FakeVolumes([fakeVolume('MAIN', main), { ...fakeVolume('EXT', ext), isExternal: true, isRemovable: true }])
  const write = (path: string, body: string, mtime?: Date) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
    if (mtime) utimesSync(path, mtime, mtime)
  }
  return { dataDir, corpus: join(main, 'corpus'), backup: join(ext, 'backup'), ext, volumes, write }
}

async function start(dataDir: string, volumes: FakeVolumes) {
  const engine = await createEngine({ dataDir, embedder: new FakeEmbedder(), volumes, power: null, timeZone: 'UTC', log: () => {}, plugins: [folderPlugin({ watchDebounceMs: 100 })] })
  engines.push(engine)
  return engine
}

async function settled(engine: Engine, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const s = await engine.status()
    if (!s.indexing.active && s.stats.queued === 0 && s.stats.pending === 0) return s
    if (Date.now() > end) throw new Error(`indexing did not settle: ${JSON.stringify(s.stats)}`)
    await Bun.sleep(10)
  }
}

async function titles(engine: Engine, query: string, filters?: SearchFilters) {
  const res = await engine.search({ query, limit: 50, ...(filters ? { filters } : {}) })
  return res.hits.map((h) => h.title).sort()
}

/** Polls a search until `ok` holds; the watcher waits for a folder to be quiet first. */
async function eventually(engine: Engine, query: string, ok: (t: string[]) => boolean, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs
  let last: string[] = []
  while (Date.now() < end) {
    last = await titles(engine, query)
    if (ok(last)) return last
    await Bun.sleep(20)
  }
  throw new Error(`search "${query}" never matched; last: ${JSON.stringify(last)}`)
}

test('a folder added with exclusions leaves them out from its first scan', async () => {
  const w = workspace()
  w.write(join(w.corpus, 'notes/garden.md'), 'Tomatoes need full sun.')
  w.write(join(w.corpus, 'Archive/old-garden.md'), 'Tomatoes of an earlier year.')
  const engine = await start(w.dataDir, w.volumes)
  const source = await engine.addSource({ plugin: 'folder', fields: { folder: w.corpus, exclude: ['Archive/**', ' Archive/** '] } })
  expect(source.config.settings.exclude).toEqual(['Archive/**'])
  await settled(engine)
  expect(await titles(engine, 'tomatoes')).toEqual(['garden.md'])
  expect(engine.addSource({ plugin: 'folder', fields: { folder: w.backup, exclude: [''] } })).rejects.toThrow('exclude must be a list')
})

test('follows modifications, renames and deletions through the live watcher, and removes a source', async () => {
  const w = workspace()
  w.write(join(w.corpus, 'a.txt'), 'the first draft mentions zebras')
  w.write(join(w.corpus, 'b.txt'), 'giraffes are tall')
  const engine = await start(w.dataDir, w.volumes)
  const source = await engine.addSource({ plugin: 'folder', fields: { folder: w.corpus } })
  await settled(engine)
  expect(await titles(engine, 'zebras')).toEqual(['a.txt'])

  writeFileSync(join(w.corpus, 'a.txt'), 'the second draft mentions okapis')
  await eventually(engine, 'okapis', (t) => t.length === 1)
  expect(await titles(engine, 'zebras')).toEqual([])

  renameSync(join(w.corpus, 'b.txt'), join(w.corpus, 'tall-animals.txt'))
  await eventually(engine, 'giraffes', (t) => t.join() === 'tall-animals.txt')

  unlinkSync(join(w.corpus, 'a.txt'))
  await eventually(engine, 'okapis', (t) => t.length === 0)

  w.write(join(w.corpus, 'deep/new/c.md'), 'lemurs live on Madagascar')
  await eventually(engine, 'lemurs', (t) => t.join() === 'c.md')

  await engine.removeSource({ id: source.id })
  expect(await titles(engine, 'giraffes')).toEqual([])
  expect((await engine.status()).sources).toEqual([])
  await expect(engine.removeSource({ id: source.id })).rejects.toThrow('no source')
  // Longer than the waits above, so a change that is never seen fails in `eventually`, which names it.
}, 60_000)

test('a pattern of one source leaves its folder out of that source only, and comes back when removed', async () => {
  const w = workspace()
  w.write(join(w.corpus, 'Codex/notes.md'), 'pangolins in the first folder')
  w.write(join(w.corpus, 'kept.md'), 'pangolins beside it')
  w.write(join(w.backup, 'Codex/notes.md'), 'pangolins in the second folder')
  const engine = await start(w.dataDir, w.volumes)
  const source = await engine.addSource({ plugin: 'folder', name: 'Corpus', fields: { folder: w.corpus } })
  await engine.addSource({ plugin: 'folder', name: 'Backup', fields: { folder: w.backup } })
  await settled(engine)
  expect(await titles(engine, 'pangolins')).toEqual(['kept.md', 'notes.md', 'notes.md'])

  await engine.setSourceIgnore({ id: source.id, patterns: [' Codex/** ', 'Codex/**'] })
  await eventually(engine, 'pangolins', (t) => t.length === 2)
  const hits = (await engine.search({ query: 'pangolins', limit: 10 })).hits
  expect(hits.map((h) => h.provenance.sourceName).sort()).toEqual(['Backup', 'Corpus'])
  expect((await engine.status()).sources.find((s) => s.source.id === source.id)!.source.config.settings).toMatchObject({ exclude: ['Codex/**'] })
  expect(await engine.listSkipped({ sourceId: source.id })).toEqual([{ path: 'Codex', folder: true, why: 'pattern' }])
  // The watcher follows the pattern too: a new file under the folder is not picked up. It is back once the scan is done.
  while ((await engine.status()).sources.some((x) => x.state === 'scanning')) await Bun.sleep(10)
  w.write(join(w.corpus, 'Codex/later.md'), 'pangolins written afterwards')
  w.write(join(w.corpus, 'beside.md'), 'aardvarks beside it')
  await eventually(engine, 'aardvarks', (t) => t.length === 1)
  expect(await titles(engine, 'pangolins')).toHaveLength(2)

  await engine.setSourceIgnore({ id: source.id, patterns: [] })
  await eventually(engine, 'pangolins', (t) => t.length === 4)
  await expect(engine.setSourceIgnore({ id: 99, patterns: [] })).rejects.toThrow('no source')
  await expect(engine.setSourceIgnore({ id: source.id, patterns: [''] })).rejects.toThrow('glob patterns')
})

test('a folder that becomes a code project drops its build output from the index on the next scan', async () => {
  const w = workspace()
  w.write(join(w.corpus, 'app/dist/changelog.md'), 'Quartz release notes.')
  w.write(join(w.corpus, 'app/guide.md'), 'Quartz user guide.')
  const engine = await start(w.dataDir, w.volumes)
  const source = await engine.addSource({ plugin: 'folder', fields: { folder: w.corpus } })
  await settled(engine)
  expect(await titles(engine, 'quartz')).toEqual(['changelog.md', 'guide.md'])
  w.write(join(w.corpus, 'app/package.json'), '{}')
  await engine.rescanSource({ id: source.id })
  await eventually(engine, 'quartz', (t) => t.length === 1)
  expect(await titles(engine, 'quartz')).toEqual(['guide.md'])
})
