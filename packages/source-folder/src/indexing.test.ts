// Indexing a folder through the plugin as trove runs it: the rules, the watcher, deletes on proof, placeholders
// and datasets, against core's indexer with a store held in memory.
import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { type Extractor } from '@trove/core/extract/extractor'
import { createIndexer, type Indexer, type IndexerOptions } from '@trove/core/index/indexer'
import { type IndexingSettings, indexingInForce } from '@trove/core/settings'
import { FakeStore } from '@trove/core/testing/fake-store'
import { FakeEmbedder, FakeVolumes, fakeVolume } from '@trove/core/testing/fakes'
import { type FolderPluginOptions, folderPlugin } from './plugin.ts'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

function setup({ watch = false, datalessFlag, ...opts }: Partial<IndexerOptions> & FolderPluginOptions & { includeCode?: boolean; root?: string } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-idx-')))
  if (opts.root) mkdirSync(join(dir, opts.root), { recursive: true })
  const store = new FakeStore()
  const vol = fakeVolume('VOL-1', dir)
  const volumes = new FakeVolumes([vol])
  store.upsertVolume({ ...vol, online: true })
  const source = store.addSource({
    plugin: 'folder', name: 'test', volumeUuid: 'VOL-1', root: opts.root ?? '', enabled: true,
    config: { settings: { exclude: [], includeCode: opts.includeCode ?? false, readAnyway: [] }, collections: {} },
  })
  const embedder = new FakeEmbedder()
  const logs: string[] = []
  const plugin = folderPlugin({ watch, watchDebounceMs: 100, ...(datalessFlag === undefined ? {} : { datalessFlag }) })
  const indexer = createIndexer({ store, embedder, volumes, accounts: { store, plugins: [plugin], secrets: async () => ({}), dir: `${dir}-fetched` }, power: null, heat: null, log: (l) => logs.push(l), ...opts })
  cleanups.push(() => {
    // Undo chmod 000 from a test, or rmSync cannot clean up.
    if (process.platform !== 'win32') Bun.spawnSync(['chmod', '-R', 'u+rwx', dir])
    rmSync(dir, { recursive: true, force: true })
  })
  cleanups.push(() => indexer.stop())
  const base = opts.root ? join(dir, opts.root) : dir
  const write = (rel: string, body: string | Uint8Array) => {
    mkdirSync(dirname(join(base, rel)), { recursive: true })
    writeFileSync(join(base, rel), body)
  }
  return { dir, base, store, volumes, source, embedder, indexer, write, logs }
}

/** Polls until `ok` holds. */
async function until(ok: () => boolean, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs
  while (!ok()) {
    if (Date.now() > end) throw new Error('condition not reached')
    await Bun.sleep(20)
  }
}

const chunkText = (store: FakeStore, id: number) => (store.chunks.get(id) ?? []).map((c) => c.text).join(' ')

async function run(indexer: Indexer) {
  await indexer.start()
  await indexer.idle()
}

describe('content handling', () => {
  test('media, unknown and code files (without includeCode) are meta_only', async () => {
    const { store, source, indexer, write, embedder } = setup()
    write('photo.jpg', new Uint8Array([0xff, 0xd8, 0xff]))
    write('song.mp3', 'ID3')
    write('main.ts', 'export const x = 1')
    write('blob.xyz', 'whatever')
    write('fake.txt', new Uint8Array([1, 0, 2]))
    await indexer.scanSource(source.id)
    // Catalogue-only files never enter the queue.
    expect(store.queuedPaths()).toEqual(['fake.txt'])
    await run(indexer)
    for (const p of ['photo.jpg', 'song.mp3', 'main.ts', 'blob.xyz', 'fake.txt']) {
      expect(store.item(source.id, p).state).toBe('meta_only')
      expect(store.chunks.has(store.item(source.id, p).id)).toBe(false)
    }
    expect(store.item(source.id, 'photo.jpg').kind).toBe('image')
    expect(embedder.calls.length).toBe(0)
  })
})

describe('controls', () => {

  test('what is left out follows the settings, and a scan says what it left out and why', async () => {
    let settings: IndexingSettings = {}
    const { store, source, indexer, write } = setup({ policy: () => indexingInForce(settings) })
    write('notes.txt', 'the notes of the meeting')
    write('.env', 'SECRET=1')
    write('node_modules/pkg/readme.md', 'a dependency to leave out')
    write('package.json', '{}')
    write('dist/bundle.txt', 'built output of the project')
    write('Archive/old.txt', 'an old note in the archive')
    write('Tool.app/Contents/info.txt', 'inside an app bundle')
    await run(indexer)
    const paths = () => [...store.items.values()].map((i) => i.path).sort()
    expect(paths()).toEqual(['Archive/old.txt', 'notes.txt', 'package.json'])
    expect(indexer.status().sources[source.id]!.leftOut).toEqual({ hidden: { folders: 0, files: 1 }, folder: { folders: 1, files: 0 }, project: { folders: 1, files: 0 }, package: { folders: 1, files: 0 } })
    expect((await indexer.listSkipped(source.id, 10)).sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: '.env', folder: false, why: 'hidden' },
      { path: 'dist', folder: true, why: 'project' },
      { path: 'node_modules', folder: true, why: 'folder' },
      { path: 'Tool.app', folder: true, why: 'package' },
    ])
    // Nothing on the lists is fixed: build folders are let in, hidden files too, and a pattern takes the archive out.
    settings = { exclude: { projectFolders: [], hidden: false, patterns: ['Archive/**'] } }
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(paths()).toEqual(['.env', 'dist/bundle.txt', 'notes.txt', 'package.json'])
    expect(indexer.status().sources[source.id]!.leftOut).toMatchObject({ pattern: { folders: 1, files: 0 } })
  })

  test('which files are never read, and what makes a code project, follow the settings too', async () => {
    let settings: IndexingSettings = {}
    const { store, source, indexer, write } = setup({ policy: () => indexingInForce(settings) })
    write('passwords.txt', 'the wifi password of the centre is written here')
    write('work/Makefile', 'all: build')
    write('work/build/notes.txt', 'notes kept in a folder called build')
    await run(indexer)
    // A password file is listed and not read; a Makefile does not make a project, so its build folder is read.
    expect(store.item(source.id, 'passwords.txt').state).toBe('meta_only')
    expect(store.item(source.id, 'work/build/notes.txt').state).toBe('indexed')
    settings = { unread: { nameHas: [], nameStarts: [] }, exclude: { projectMarkers: ['Makefile'] } }
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(store.item(source.id, 'passwords.txt').state).toBe('indexed')
    expect(store.getItemByPath(source.id, 'work/build/notes.txt')).toBeNull()
  })

  test('live changes through the watcher', async () => {
    const { dir, store, source, indexer, write } = setup({ watch: true })
    write('a.txt', 'before watching')
    await run(indexer)
    write('later/b.txt', 'written while watching')
    // A loaded machine reports a change late: 5 s was once not enough on a CI runner. macOS may so report the making
    // of a.txt after the watcher is up, and the addon drops a file made and deleted in one batch: b.txt comes first.
    await until(() => store.getItemByPath(source.id, 'later/b.txt')?.state === 'indexed', 15_000)
    rmSync(join(dir, 'a.txt'))
    await until(() => !store.getItemByPath(source.id, 'a.txt'), 15_000)
    expect(store.item(source.id, 'later/b.txt').state).toBe('indexed')
    expect(store.getItemByPath(source.id, 'a.txt')).toBeNull()
  }, 35_000)
})

describe('deletes need positive evidence', () => {
  // chmod takes nothing away on Windows.
  test.skipIf(process.platform === 'win32')('an unreadable folder keeps its items', async () => {
    const { dir, store, source, indexer, write, logs } = setup()
    write('open/a.txt', 'readable')
    write('private/b.txt', 'secret one')
    write('private/deep/c.txt', 'secret two')
    await run(indexer)
    expect(store.stats().indexed).toBe(3)

    chmodSync(join(dir, 'private'), 0o000)
    const r = await indexer.scanSource(source.id)
    expect(r.deleted).toBe(0)
    await indexer.idle()
    expect(store.item(source.id, 'private/b.txt').state).toBe('indexed')
    expect(store.item(source.id, 'private/deep/c.txt').state).toBe('indexed')
    expect(logs.some((l) => l.includes('could not read 1 folder') && l.includes('private'))).toBe(true)

    // Readable again and really emptied: now the deletes go through.
    chmodSync(join(dir, 'private'), 0o755)
    rmSync(join(dir, 'private'), { recursive: true })
    expect((await indexer.scanSource(source.id)).deleted).toBe(2)
    await indexer.idle()
    expect(store.getItemByPath(source.id, 'private/b.txt')).toBeNull()
  })

  test('a file deleted while indexing is paused leaves the index when the watcher reports it', async () => {
    const { dir, store, source, indexer, write } = setup({ watch: true })
    write('kept.txt', 'still here')
    write('removed.txt', 'not for long')
    await run(indexer)
    indexer.setPaused(true)
    unlinkSync(join(dir, 'removed.txt'))
    await until(() => !store.getItemByPath(source.id, 'removed.txt'))
    expect(store.item(source.id, 'kept.txt').state).toBe('indexed')
    expect(store.queue).toEqual([])
  })

  test('a queued file that is gone by its turn leaves the index, and its entry with it', async () => {
    const { dir, store, source, indexer, write, logs } = setup()
    write('a.txt', 'here')
    write('b.txt', 'there')
    await indexer.scanSource(source.id)
    unlinkSync(join(dir, 'a.txt'))
    await indexer.start()
    await indexer.idle()
    expect(store.getItemByPath(source.id, 'a.txt')).toBeNull()
    expect(store.item(source.id, 'b.txt').state).toBe('indexed')
    expect(store.queue).toEqual([])
    // Nothing failed: the file went, and its item with it.
    expect(logs.some((l) => l.includes('not indexed'))).toBe(false)
    expect(store.stats().errors).toBe(0)
  })

  // chmod takes nothing away on Windows.
  test.skipIf(process.platform === 'win32')('a queued file that cannot be looked at by its turn waits, and is read once it can be', async () => {
    const { dir, store, source, indexer, write, logs } = setup()
    write('private/a.txt', 'kept for later')
    await indexer.scanSource(source.id)
    chmodSync(join(dir, 'private'), 0o000)
    await indexer.start()
    await until(() => store.queue[0]?.attempts === 1)
    expect(store.item(source.id, 'private/a.txt').state).toBe('pending')
    expect(store.stats().errors).toBe(0)
    expect(logs.some((l) => l.includes('not indexed'))).toBe(false)

    chmodSync(join(dir, 'private'), 0o755)
    // Its wait is over.
    store.queue[0]!.readyAt = 0
    indexer.wake()
    await until(() => store.item(source.id, 'private/a.txt').state === 'indexed')
    expect(store.queue).toEqual([])
  })

  // Links need a privilege on Windows.
  test.skipIf(process.platform === 'win32')('a file replaced by something that is not read keeps its item', async () => {
    const { dir, store, source, indexer, write } = setup()
    write('a.txt', 'was a file')
    write('b.txt', 'still a file')
    await run(indexer)
    unlinkSync(join(dir, 'a.txt'))
    symlinkSync(join(dir, 'b.txt'), join(dir, 'a.txt'))
    // The listing does not name it, and looking at the path does not say it is gone.
    expect((await indexer.scanSource(source.id)).deleted).toBe(0)
    expect(store.item(source.id, 'a.txt').state).toBe('indexed')

    unlinkSync(join(dir, 'a.txt'))
    expect((await indexer.scanSource(source.id)).deleted).toBe(1)
    expect(store.getItemByPath(source.id, 'a.txt')).toBeNull()
  })

  test.skipIf(process.platform === 'win32')('a folder that cannot be read when the watcher reports it keeps its items', async () => {
    const { dir, store, source, indexer, write } = setup({ watch: true })
    write('private/a.txt', 'secret one')
    write('private/deep/b.txt', 'secret two')
    write('open/c.txt', 'readable')
    await run(indexer)
    chmodSync(join(dir, 'private'), 0o000)
    // What the watcher reports after it has been taken by the time this one is indexed.
    write('open/d.txt', 'written after')
    await until(() => store.getItemByPath(source.id, 'open/d.txt')?.state === 'indexed')
    await Bun.sleep(300)
    await indexer.idle()
    expect(store.item(source.id, 'private/a.txt').state).toBe('indexed')
    expect(store.item(source.id, 'private/deep/b.txt').state).toBe('indexed')
  })

  test('what goes while its volume is unmounted stays until the volume is back and listed', async () => {
    const { dir, store, source, indexer, write, volumes } = setup({ watch: true })
    write('a.txt', 'one')
    write('b.txt', 'two')
    await run(indexer)
    volumes.emit({ type: 'unmount', mountPoint: dir })
    unlinkSync(join(dir, 'b.txt'))
    await Bun.sleep(400)
    await indexer.idle()
    expect(store.item(source.id, 'b.txt').state).toBe('indexed')
    expect((await indexer.scanSource(source.id)).skipped).toBe('offline')

    volumes.emit({ type: 'mount', volume: fakeVolume('VOL-1', dir) })
    await until(() => !store.getItemByPath(source.id, 'b.txt'))
    expect(store.item(source.id, 'a.txt').state).toBe('indexed')
  })

  test('a folder that is turned off still says what its rules leave out', async () => {
    const { store, source, indexer, write } = setup()
    write('.env', 'SECRET=1')
    write('notes.txt', 'plain notes')
    write('node_modules/x/index.js', 'module.exports = 1')
    // Never listed: asked without a session of its own.
    store.updateSource(source.id, { enabled: false })
    const named = async () => (await indexer.listSkipped(source.id, 10)).sort((a, b) => a.path.localeCompare(b.path))
    const both: Awaited<ReturnType<typeof named>> = [
      { path: '.env', folder: false, why: 'hidden' },
      { path: 'node_modules', folder: true, why: 'folder' },
    ]
    expect(await named()).toEqual(both)

    // Listed, then turned off: the counts of its last listing stay, and the paths are named.
    store.updateSource(source.id, { enabled: true })
    await run(indexer)
    store.updateSource(source.id, { enabled: false })
    expect(indexer.status().sources[source.id]!.leftOut).toEqual({ hidden: { folders: 0, files: 1 }, folder: { folders: 1, files: 0 } })
    expect(await named()).toEqual(both)
  })

  test('a case-only rename through the watcher leaves one item', async () => {
    const { dir, store, source, indexer, write } = setup({ watch: true })
    write('Report.txt', 'quarterly report')
    await run(indexer)
    renameSync(join(dir, 'Report.txt'), join(dir, 'report.txt'))
    await until(() => store.getItemByPath(source.id, 'report.txt')?.state === 'indexed' && !store.getItemByPath(source.id, 'Report.txt'))
    expect([...store.items.values()].map((i) => i.path)).toEqual(['report.txt'])
  })
})

describe('watching', () => {
  test('a source folder deleted and recreated is watched again', async () => {
    const { dir, store, source, indexer, write } = setup({ watch: true, root: 'docs', rootCheckMs: 50 })
    write('a.txt', 'first')
    await run(indexer)
    rmSync(join(dir, 'docs'), { recursive: true })
    await until(() => indexer.status().sources[source.id]!.state === 'error')
    // Nothing was deleted: the root itself is gone, so nothing is proven.
    expect(store.getItemByPath(source.id, 'a.txt')).not.toBeNull()

    write('a.txt', 'first')
    await until(() => indexer.status().sources[source.id]!.lastError === null)
    await Bun.sleep(100) // the new subscription is up
    write('later.txt', 'written after the folder came back')
    await until(() => store.getItemByPath(source.id, 'later.txt')?.state === 'indexed')
  })

  test('folders moved in and out go through the folder scan', async () => {
    const { dir, store, source, indexer, write } = setup({ watch: true })
    write('keep.txt', 'stays')
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'trove-out-')))
    cleanups.push(() => rmSync(outside, { recursive: true, force: true }))
    for (let i = 0; i < 30; i++) {
      mkdirSync(join(outside, 'proj', `d${i % 3}`), { recursive: true })
      writeFileSync(join(outside, 'proj', `d${i % 3}`, `f${i}.txt`), `file ${i}`)
    }
    await run(indexer)
    renameSync(join(outside, 'proj'), join(dir, 'proj'))
    await until(() => store.stats().indexed === 31)
    renameSync(join(dir, 'proj'), join(dir, 'renamed'))
    await until(() => store.stats().indexed === 31 && !store.getItemByPath(source.id, 'proj/d0/f0.txt') && !!store.getItemByPath(source.id, 'renamed/d0/f0.txt'))
    // Windows refuses to move a folder while anything has it open, and the walk that followed the rename may still be in it.
    await until(() => {
      try {
        renameSync(join(dir, 'renamed'), join(outside, 'back'))
        return true
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err
        return false
      }
    })
    await until(() => store.stats().items === 1)
    expect(store.item(source.id, 'keep.txt').state).toBe('indexed')
  })

  test('an exception while handling a watcher batch is logged, not thrown', async () => {
    const { store, source, indexer, write, logs } = setup({ watch: true })
    await run(indexer)
    const tx = store.transaction.bind(store)
    store.transaction = () => {
      throw new Error('disk I/O error')
    }
    write('a.txt', 'during the failure')
    await until(() => logs.some((l) => l.includes('disk I/O error')))
    store.transaction = tx
    await Bun.sleep(300) // a failed batch may restart the subscription
    write('b.txt', 'after the failure')
    await until(() => store.getItemByPath(source.id, 'b.txt')?.state === 'indexed')
  })

  test('a renamed volume moves its sources and keeps watching them', async () => {
    const { dir, store, source, indexer, write, volumes } = setup({ watch: true })
    write('a.txt', 'before the rename')
    await run(indexer)
    const moved = `${dir}-renamed`
    cleanups.push(() => rmSync(moved, { recursive: true, force: true }))
    renameSync(dir, moved)
    volumes.emit({ type: 'rename', volume: fakeVolume('VOL-1', moved) })
    expect(store.getVolume('VOL-1')!.mountPoint).toBe(moved)
    await until(() => indexer.status().sources[source.id]!.state === 'idle')
    await Bun.sleep(100)
    writeFileSync(join(moved, 'b.txt'), 'after the rename')
    await until(() => store.getItemByPath(source.id, 'b.txt')?.state === 'indexed')
    expect(store.item(source.id, 'a.txt').state).toBe('indexed')
  })
})

describe('cloud placeholders and large files', () => {
  // SF_DATALESS cannot be set by a user process; UF_HIDDEN (chflags hidden) stands in for it.
  const UF_HIDDEN = 0x8000
  const chflags = (flag: string, path: string) => expect(Bun.spawnSync(['chflags', flag, path]).exitCode).toBe(0)

  // chflags and file flags are macOS.
  test.skipIf(process.platform !== 'darwin')('dataless files are catalogued without being read, and indexed once downloaded', async () => {
    const { dir, store, source, indexer, write, embedder } = setup({ datalessFlag: UF_HIDDEN })
    write('cloud.txt', 'only in iCloud')
    write('local.txt', 'on disk')
    chflags('hidden', join(dir, 'cloud.txt'))
    await run(indexer)
    expect(store.item(source.id, 'cloud.txt').state).toBe('meta_only')
    expect(embedder.calls.flat().some((c) => c.text.includes('iCloud'))).toBe(false)

    chflags('nohidden', join(dir, 'cloud.txt'))
    await indexer.scanSource(source.id)
    await indexer.idle()
    expect(store.item(source.id, 'cloud.txt').state).toBe('indexed')

    // Evicted again: the indexed text stays.
    chflags('hidden', join(dir, 'cloud.txt'))
    await indexer.scanSource(source.id)
    await indexer.idle()
    expect(store.item(source.id, 'cloud.txt').state).toBe('indexed')
    expect(store.chunks.get(store.item(source.id, 'cloud.txt').id)!.length).toBe(1)
  })

  test.skipIf(process.platform !== 'darwin')('a file evicted before its turn is found by its name, and nothing failed', async () => {
    const { dir, store, source, indexer, write, logs } = setup({ datalessFlag: UF_HIDDEN })
    write('cloud.txt', 'only in iCloud by now')
    await indexer.scanSource(source.id)
    expect(store.item(source.id, 'cloud.txt').state).toBe('pending')
    chflags('hidden', join(dir, 'cloud.txt'))
    await indexer.start()
    await until(() => store.item(source.id, 'cloud.txt').state === 'meta_only')
    await indexer.idle()
    expect(store.queue).toEqual([])
    expect(store.stats().errors).toBe(0)
    expect(logs.some((l) => l.includes('not indexed'))).toBe(false)
  })

  /** A recording of `windows` windows, each a WAV of one byte that says which it is; `asked` takes the second each reading starts from. */
  const recording = (windows: number, asked: number[] = []): Extractor => ({
    audioExts: new Set(['m4a']),
    extract: async (_abs, c) =>
      c.mode !== 'audio'
        ? { text: 'short', ocrPages: 0, truncated: false }
        : {
            text: '',
            ocrPages: 0,
            truncated: false,
            sound: async function* (from) {
              asked.push(from)
              for (let i = from / 5; i < windows; i++) yield { start: i * 5, data: new Uint8Array([i]) }
            },
          },
    close: async () => {},
  })
  const heard = () => new Float32Array(768).fill(1 / Math.sqrt(768))

  /** A recording of 70 seconds: fourteen windows of sound, and three stretches to write down, in the second of which nothing is said. */
  const spoken: Extractor = {
    audioExts: new Set(['m4a']),
    extract: async () => ({
      text: '',
      ocrPages: 0,
      truncated: false,
      sound: async function* (from) {
        for (let i = from / 5; i < 14; i++) yield { start: i * 5, data: new Uint8Array([i]) }
      },
      speech: async function* (from) {
        for (let i = from / 30; i < 3; i++) yield { start: i * 30, data: new Uint8Array([i]) }
      },
    }),
    close: async () => {},
  }
  const transcriber = (heardAt: number[] = []) => ({
    transcribe: async (wav: Uint8Array) => (heardAt.push(wav[0]!), ['the budget meeting is on friday', '', 'bring the maths books'][wav[0]!]!),
    stop: async () => {},
  })
})

describe('folders that look like a dataset', () => {
  /** Pictures are read, by a model that counts what it is given. */
  function pictures(opts: Partial<IndexerOptions> & FolderPluginOptions = {}) {
    const extractor: Extractor = {
      pictureExts: new Set(['jpg']),
      extract: async (_abs, c) => (c.mode === 'picture' ? { text: '', picture: new Uint8Array([1]), ocrPages: 0, truncated: false } : { text: 'a note kept with the pictures', ocrPages: 0, truncated: false }),
      close: async () => {},
    }
    const t = setup({ extractor, policy: () => ({ ...indexingInForce(), pictures: true }), ...opts })
    let read = 0
    t.embedder.embedPictures = async (images) => images.map(() => (read++, new Float32Array(768).fill(1 / Math.sqrt(768))))
    // Big enough to be read as a picture (MIN_PICTURE_BYTES).
    const photos = (dir: string, names: string[]) => names.forEach((n) => t.write(`${dir}/${n}`, new Uint8Array(8192)))
    return { ...t, photos, read: () => read }
  }
  const numbered = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `${String(from + i).padStart(12, '0')}.jpg`)
  const states = (store: FakeStore, prefix: string) => {
    const n: Record<string, number> = {}
    for (const it of store.items.values()) if (it.path.startsWith(prefix)) n[it.state] = (n[it.state] ?? 0) + 1
    return n
  }

  test('its pictures are listed by name and the source says so; a camera folder, the root and its documents are read', async () => {
    const { store, source, indexer, photos, write, read } = pictures()
    photos('coco', numbered(300))
    write('coco/README.txt', 'the validation pictures of the dataset')
    photos('Camera', Array.from({ length: 300 }, (_, i) => `IMG_${1000 + i}.jpg`))
    photos('', numbered(300))
    await run(indexer)
    expect(states(store, 'coco/')).toEqual({ meta_only: 300, indexed: 1 })
    expect(states(store, 'Camera/')).toEqual({ indexed: 300 })
    expect(store.item(source.id, '000000000000.jpg').state).toBe('indexed')
    expect(read()).toBe(600)
    expect(indexer.status().sources[source.id]!.leftOut).toEqual({ dataset: { folders: 1, files: 300 } })
    expect(await indexer.listSkipped(source.id, 10)).toEqual([{ path: 'coco', folder: true, why: 'dataset', files: 300 }])
  })

  test('with pictures off nothing is said of it', async () => {
    const { store, source, indexer, photos } = pictures({ policy: () => ({ ...indexingInForce(), pictures: false }) })
    photos('coco', numbered(300))
    await run(indexer)
    expect(states(store, 'coco/')).toEqual({ meta_only: 300 })
    expect(indexer.status().sources[source.id]!.leftOut).toEqual({})
    expect(await indexer.listSkipped(source.id, 10)).toEqual([])
  })

  test('read anyway, it is read; undone, it goes back to names', async () => {
    const { store, source, indexer, photos, read } = pictures()
    photos('data/coco', numbered(300))
    await run(indexer)
    expect(read()).toBe(0)
    store.updateSource(source.id, { config: { ...source.config, settings: { ...source.config.settings, readAnyway: ['data'] } } })
    await indexer.rescan(source.id)
    // Not reported once the folder is listed with it.
    expect(indexer.status().sources[source.id]!.leftOut).toEqual({})
    await indexer.idle()
    expect(states(store, 'data/coco/')).toEqual({ indexed: 300 })
    expect(read()).toBe(300)
    expect(await indexer.listSkipped(source.id, 10)).toEqual([])

    store.updateSource(source.id, { config: { ...source.config, settings: { ...source.config.settings, readAnyway: [] } } })
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(states(store, 'data/coco/')).toEqual({ meta_only: 300 })
    expect(store.chunks.get(store.item(source.id, 'data/coco/000000000000.jpg').id)).toEqual([])
    expect(indexer.status().sources[source.id]!.leftOut).toEqual({ dataset: { folders: 1, files: 300 } })
  })

  test('undone while it is read, nothing read in it stays read, the files read since the last write included', async () => {
    const { store, source, indexer, photos, embedder } = pictures()
    photos('data/coco', numbered(300))
    await run(indexer)
    let read = 0
    embedder.embedPictures = async (images) => {
      // Mid round, with files read whose writes wait for the batch: the user undoes it, and the scan runs at once.
      if (++read === 20) {
        store.updateSource(source.id, { config: { ...source.config, settings: { ...source.config.settings, readAnyway: [] } } })
        await indexer.rescan(source.id)
      }
      return images.map(() => new Float32Array(768).fill(1 / Math.sqrt(768)))
    }
    store.updateSource(source.id, { config: { ...source.config, settings: { ...source.config.settings, readAnyway: ['data'] } } })
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(read).toBeGreaterThanOrEqual(20)
    expect(states(store, 'data/coco/')).toEqual({ meta_only: 300 })
  })

  test('a folder that grows past the bar on a rescan goes back to names, and stays so until it shrinks well below it', async () => {
    const { dir, store, source, indexer, photos, read } = pictures()
    photos('export', numbered(299))
    await run(indexer)
    expect(states(store, 'export/')).toEqual({ indexed: 299 })
    photos('export', numbered(1, 299))
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(states(store, 'export/')).toEqual({ meta_only: 300 })
    // 250 is under the bar to become a dataset, not under the one to stay one.
    for (const n of numbered(50)) rmSync(join(dir, 'export', n))
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(states(store, 'export/')).toEqual({ meta_only: 250 })
    for (const n of numbered(51, 50)) rmSync(join(dir, 'export', n))
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(states(store, 'export/')).toEqual({ indexed: 199 })
    expect(read()).toBe(299 + 199)
  })

  test('files that arrive through the watcher follow their folder, and the one that makes it a dataset turns the rest back to names', async () => {
    const { store, source, indexer, photos } = pictures({ watch: true })
    photos('export', numbered(299))
    await run(indexer)
    expect(states(store, 'export/')).toEqual({ indexed: 299 })
    photos('export', numbered(1, 299))
    await until(() => states(store, 'export/').meta_only === 300, 10_000)
    expect(indexer.status().sources[source.id]!.leftOut).toMatchObject({ dataset: { folders: 1, files: 300 } })
    photos('export', numbered(1, 300))
    await until(() => store.getItemByPath(source.id, 'export/000000000300.jpg') !== null, 10_000)
    await indexer.idle()
    expect(states(store, 'export/')).toEqual({ meta_only: 301 })
  })
})
