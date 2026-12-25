import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { type Extractor, Unreadable } from '../extract/extractor.ts'
import { TextTimeout, TIMEOUTS_IN_A_ROW } from '../extract/ocr.ts'
import { EmbedderUnavailableError } from '../embed/embedder.ts'
import { type IndexingSettings, indexingInForce } from '../settings.ts'
import { createIndexer, SPEECH_REASON, type Indexer, type IndexerOptions, OCR_OFF_NOTE } from './indexer.ts'
import { withinHours } from './power.ts'
import { FakeStore } from '../testing/fake-store.ts'
import type { FolderSource } from '../types.ts'
import { FakeEmbedder, FakeVolumes, fakeVolume } from '../testing/fakes.ts'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

function setup(opts: Partial<IndexerOptions> & { includeCode?: boolean; root?: string } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-idx-')))
  if (opts.root) mkdirSync(join(dir, opts.root), { recursive: true })
  const store = new FakeStore()
  const vol = fakeVolume('VOL-1', dir)
  const volumes = new FakeVolumes([vol])
  store.upsertVolume({ ...vol, online: true })
  const source = store.addSource({
    kind: 'folder', name: 'test', volumeUuid: 'VOL-1', root: opts.root ?? '', enabled: true,
    config: { includeCode: opts.includeCode ?? false, excludeGlobs: [] },
  })
  const embedder = new FakeEmbedder()
  const logs: string[] = []
  const indexer = createIndexer({ store, embedder, volumes, watch: false, watchDebounceMs: 100, power: null, heat: null, log: (l) => logs.push(l), ...opts })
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

describe('scan diffing', () => {
  test('new files are catalogued before extraction, then indexed', async () => {
    const { store, source, indexer, write } = setup()
    write('a.txt', 'Alpha file about apples.')
    write('docs/b.md', '# Bee\n\nBees make honey.')
    const r = await indexer.scanSource(source.id)
    expect(r).toMatchObject({ files: 2, added: 2, changed: 0, deleted: 0, unchanged: 0 })
    // Findable by name right away: metadata rows exist, still pending.
    expect(store.item(source.id, 'a.txt')).toMatchObject({ state: 'pending', kind: 'text', ext: 'txt', title: 'a.txt' })
    expect(store.queuedPaths().sort()).toEqual(['a.txt', 'docs/b.md'])

    await run(indexer)
    const a = store.item(source.id, 'a.txt')
    expect(a.state).toBe('indexed')
    expect(a.contentHash?.length).toBe(32)
    expect(chunkText(store, a.id)).toContain('Alpha file about apples.')
    const b = store.chunks.get(store.item(source.id, 'docs/b.md').id)!
    expect(b[0]!.loc).toMatchObject({ charStart: 0, headingPath: ['Bee'] })
    expect((b[0]!.vector as Float32Array).length).toBe(768)
    expect(store.queue).toEqual([])
    expect(store.checkpoints).toBeGreaterThan(0)
  })

  test('changed, deleted and unchanged files', async () => {
    const { dir, store, source, indexer, write, embedder } = setup()
    write('keep.txt', 'unchanged text')
    write('edit.txt', 'the first version of this')
    write('gone.txt', 'soon deleted')
    await indexer.scanSource(source.id)
    await run(indexer)
    const callsBefore = embedder.calls.length

    write('edit.txt', 'the second, longer version of this')
    unlinkSync(join(dir, 'gone.txt'))
    const r = await indexer.scanSource(source.id)
    expect(r).toMatchObject({ files: 2, added: 0, changed: 1, deleted: 1, unchanged: 1 })
    // What is gone leaves the index with the scan; only what is to be read is queued.
    expect(store.queuedPaths()).toEqual(['edit.txt'])
    expect(store.items.size).toBe(2)
    await indexer.idle()

    expect(store.getItemByPath(source.id, 'gone.txt')).toBeNull()
    expect(chunkText(store, store.item(source.id, 'edit.txt').id)).toBe('the second, longer version of this')
    expect(store.item(source.id, 'keep.txt').state).toBe('indexed')
    expect(embedder.calls.length).toBe(callsBefore + 1)

    const again = await indexer.scanSource(source.id)
    expect(again).toMatchObject({ added: 0, changed: 0, deleted: 0, unchanged: 2 })
    expect(store.queue).toEqual([])
  })

  test('a touch with the same bytes does not re-extract', async () => {
    const { dir, store, source, indexer, write, embedder } = setup()
    write('t.txt', 'same bytes forever')
    await indexer.scanSource(source.id)
    await run(indexer)
    const before = store.item(source.id, 't.txt')
    const calls = embedder.calls.length

    const later = new Date(Date.now() + 60_000)
    utimesSync(join(dir, 't.txt'), later, later)
    const r = await indexer.scanSource(source.id)
    expect(r.changed).toBe(1)
    expect(store.item(source.id, 't.txt').state).toBe('pending')
    await indexer.idle()

    const after = store.item(source.id, 't.txt')
    expect(after.state).toBe('indexed')
    expect(after.mtime).toBe(Math.floor(later.getTime() / 1000))
    expect(after.mtime).not.toBe(before.mtime)
    expect(embedder.calls.length).toBe(calls)
  })

  test('a moved or renamed file keeps its passages and is not embedded again', async () => {
    const { dir, store, source, indexer, write, embedder } = setup()
    write('notes/a.txt', 'the same words before and after')
    write('other.txt', 'untouched')
    await indexer.scanSource(source.id)
    await run(indexer)
    const before = store.item(source.id, 'notes/a.txt')
    const calls = embedder.calls.length

    mkdirSync(join(dir, 'archive'))
    renameSync(join(dir, 'notes/a.txt'), join(dir, 'archive/b.txt'))
    await indexer.scanSource(source.id)
    await indexer.idle()

    expect(store.getItemByPath(source.id, 'notes/a.txt')).toBeNull()
    expect(store.item(source.id, 'archive/b.txt')).toMatchObject({ id: before.id, state: 'indexed', title: 'b.txt' })
    expect(chunkText(store, before.id)).toBe('the same words before and after')
    expect(embedder.calls.length).toBe(calls)
    expect(store.queue).toEqual([])
  })

  test('a long file is extracted once: its second pass reuses the text of the first', async () => {
    const extracted: string[] = []
    const long = Array.from({ length: 4000 }, (_, i) => `Sentence number ${i} of a very long report about nothing in particular.`).join(' ')
    const extractor: Extractor = {
      async extract(abs) {
        extracted.push(basename(abs))
        // By the clock, slow enough to be worth keeping.
        if (abs.endsWith('long.txt')) setSystemTime(new Date(Date.now() + 1100))
        return { text: abs.endsWith('long.txt') ? long : 'short', ocrPages: 0, truncated: false }
      },
      async close() {},
    }
    cleanups.push(() => void setSystemTime())
    const { dir, store, source, indexer, write } = setup({ extractor })
    for (let i = 0; i < 5; i++) {
      write(`small${i}.txt`, `small ${i}`)
      utimesSync(join(dir, `small${i}.txt`), 1_600_000_000, 1_600_000_000)
    }
    write('long.txt', 'x')
    await indexer.scanSource(source.id)
    await run(indexer)

    expect(extracted.filter((n) => n === 'long.txt')).toHaveLength(1)
    // The first pass really happened (the fake store keeps what was saved).
    expect(store.extracts.has(store.item(source.id, 'long.txt').id)).toBe(true)
    const item = store.item(source.id, 'long.txt')
    expect(item.state).toBe('indexed')
    expect(item.contentHash!.length).toBeGreaterThan(0)
    expect(store.chunks.get(item.id)!.length).toBeGreaterThan(128)
  })

  test('newest files are processed first', async () => {
    const { dir, store, source, indexer, write, embedder } = setup()
    for (const [name, age] of [['old.txt', 3000], ['new.txt', 10], ['mid.txt', 500]] as const) {
      write(name, `${name} has some content here`)
      const t = new Date(Date.now() - age * 1000)
      utimesSync(join(dir, name), t, t)
    }
    await indexer.scanSource(source.id)
    await run(indexer)
    expect(embedder.calls.map((c) => c[0]!.title)).toEqual(['new.txt', 'mid.txt', 'old.txt'])
    expect(store.stats().indexed).toBe(3)
  })
})

describe('volumes', () => {
  test('an offline volume is skipped and keeps its items', async () => {
    const { dir, store, source, indexer, write } = setup()
    write('a.txt', 'on the drive')
    await indexer.scanSource(source.id)
    await run(indexer)

    store.setVolumeMount('VOL-1', null)
    rmSync(join(dir, 'a.txt'))
    const r = await indexer.scanSource(source.id)
    expect(r.skipped).toBe('offline')
    expect(store.item(source.id, 'a.txt').state).toBe('indexed')
    expect(store.queue).toEqual([])
    expect(indexer.status().sources[source.id]!.state).toBe('offline')
  })

  test('a missing root is an error, not a mass delete', async () => {
    const { dir, store, source, indexer, write } = setup()
    write('sub/a.txt', 'inside')
    store.updateSource(source.id, {})
    const held = store.sources.get(source.id) as FolderSource
    held.root = 'sub'
    await indexer.scanSource(source.id)
    rmSync(join(dir, 'sub'), { recursive: true })
    const r = await indexer.scanSource(source.id)
    expect(r.skipped).toBe('missing_root')
    expect(store.getItemByPath(source.id, 'a.txt')).not.toBeNull()
    expect(indexer.status().sources[source.id]).toMatchObject({ state: 'error' })
  })

  test('unmount sets the volume offline; mount rescans it', async () => {
    const { dir, store, source, indexer, write, volumes } = setup()
    write('a.txt', 'first')
    await run(indexer)
    volumes.emit({ type: 'unmount', mountPoint: dir })
    expect(store.getVolume('VOL-1')!.online).toBe(false)

    write('b.txt', 'added while unplugged')
    volumes.emit({ type: 'mount', volume: fakeVolume('VOL-1', dir) })
    expect(store.getVolume('VOL-1')!.online).toBe(true)
    await Bun.sleep(20)
    await indexer.idle()
    expect(store.item(source.id, 'b.txt').state).toBe('indexed')
  })

  test('start marks volumes that are no longer mounted offline', async () => {
    const { store, indexer, volumes } = setup()
    volumes.mounted = []
    await run(indexer)
    expect(store.getVolume('VOL-1')!.online).toBe(false)
  })
})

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

  test('includeCode indexes source code', async () => {
    const { store, source, indexer, write } = setup({ includeCode: true })
    write('main.ts', 'export function greet() { return "hello" }')
    await indexer.scanSource(source.id)
    await run(indexer)
    expect(store.item(source.id, 'main.ts')).toMatchObject({ kind: 'code', state: 'indexed' })
  })

  test('one bad file never stops the loop', async () => {
    const { dir, store, source, indexer, write, embedder, logs } = setup()
    write('good1.txt', 'fine content')
    write('poison.txt', 'POISON makes the embedder throw')
    write('broken.pdf', '%PDF-1.7 not really')
    write('good2.md', '# Fine\n\nalso fine')
    embedder.failOn = /POISON/
    await indexer.scanSource(source.id)
    await run(indexer)

    expect(store.item(source.id, 'good1.txt').state).toBe('indexed')
    expect(store.item(source.id, 'good2.md').state).toBe('indexed')
    for (const p of ['poison.txt', 'broken.pdf']) {
      const it = store.item(source.id, p)
      expect(it.state).toBe('error')
      expect(it.error).toBeTruthy()
      // failQueue keeps the entry with backoff.
      expect(store.queue.find((q) => q.itemId === it.id)?.attempts).toBe(1)
    }
    expect(store.item(source.id, 'poison.txt').error).toContain('fake embedder failure')
    // The log says which file and why, and what the scan before it found.
    expect(logs.some((l) => l.startsWith(`not indexed: ${join(dir, 'poison.txt')}: `) && l.includes('fake embedder failure'))).toBe(true)
    expect(logs.some((l) => /^scan of test done in \d+ s: 4 files, 4 added, 0 changed, 0 deleted$/.test(l))).toBe(true)
  })
})

describe('controls', () => {
  test('pause and resume', async () => {
    const { store, source, indexer, write, embedder, logs } = setup()
    write('a.txt', 'paused content')
    indexer.setPaused(true)
    await indexer.start()
    await Bun.sleep(150)
    expect(embedder.calls.length).toBe(0)
    expect(store.item(source.id, 'a.txt').state).toBe('pending')
    expect(indexer.status()).toMatchObject({ paused: true, pauseReason: 'user' })
    expect(indexer.status().sources[source.id]!.state).toBe('paused')

    indexer.setPaused(false)
    await indexer.idle()
    expect(store.item(source.id, 'a.txt').state).toBe('indexed')
    expect(indexer.status()).toMatchObject({ paused: false, pauseReason: null })
    expect(logs.filter((l) => l.startsWith('indexing '))).toEqual(['indexing paused on request', 'indexing resumed on request'])
  })

  test('low battery pauses embedding', async () => {
    let level = 10
    const { store, source, indexer, write, embedder } = setup({ power: async () => ({ onBattery: true, percent: level }) })
    write('a.txt', 'battery content')
    await indexer.start()
    await Bun.sleep(150)
    expect(indexer.status()).toMatchObject({ paused: true, pauseReason: 'battery' })
    expect(embedder.calls.length).toBe(0)
    expect(store.item(source.id, 'a.txt').state).toBe('pending')
    level = 80
  })

  test('on battery only what changed in the last day is indexed, until the setting or the power says otherwise', async () => {
    let onBattery = true
    let settings: IndexingSettings = {}
    const { dir, store, source, indexer, write } = setup({ power: async () => ({ onBattery, percent: 80 }), policy: () => indexingInForce(settings) })
    write('today.txt', 'the note written just now')
    write('backlog.txt', 'a file from a folder added long ago')
    const old = new Date(Date.now() - 3 * 86_400_000)
    utimesSync(join(dir, 'backlog.txt'), old, old)
    await indexer.start()
    await until(() => store.getItemByPath(source.id, 'today.txt')?.state === 'indexed')
    await Bun.sleep(100)
    expect(store.item(source.id, 'backlog.txt').state).toBe('pending')
    expect(indexer.status()).toMatchObject({ paused: true, pauseReason: 'battery' })
    // 'all' goes on as on mains power.
    settings = { onBattery: 'all' }
    await indexer.policyChanged()
    await until(() => store.item(source.id, 'backlog.txt').state === 'indexed')
    expect(indexer.status()).toMatchObject({ paused: false, pauseReason: null })
    // 'nothing' waits for everything, and mains power lifts it.
    settings = { onBattery: 'nothing' }
    await indexer.policyChanged()
    write('later.txt', 'written while waiting for power')
    await indexer.scanSource(source.id)
    await Bun.sleep(100)
    expect(store.item(source.id, 'later.txt').state).toBe('pending')
    expect(indexer.status().pauseReason).toBe('battery')
    onBattery = false
    await indexer.policyChanged()
    await until(() => store.item(source.id, 'later.txt').state === 'indexed')
  })

  test('indexing waits while the machine is hot and outside the hours set, and says which', async () => {
    let hot = true
    let settings: IndexingSettings = {}
    let now = new Date(2026, 5, 1, 14, 0)
    const { store, source, indexer, write, logs } = setup({ heat: async () => (hot ? 2 : 0), clock: () => now, policy: () => indexingInForce(settings) })
    write('a.txt', 'some words to index later')
    await indexer.start()
    await Bun.sleep(100)
    expect(indexer.status().pauseReason).toBe('heat')
    expect(store.item(source.id, 'a.txt').state).toBe('pending')
    // Turned off in the settings, heat is not a reason to wait; the hours are.
    settings = { pauseWhenHot: false, hours: { from: '22:00', to: '07:00' } }
    await indexer.policyChanged()
    expect(indexer.status().pauseReason).toBe('hours')
    now = new Date(2026, 5, 1, 23, 30)
    await indexer.policyChanged()
    await until(() => store.item(source.id, 'a.txt').state === 'indexed')
    expect(indexer.status().pauseReason).toBeNull()
    // Each wait is in the log with its reason, and how long it lasted once it is over.
    expect(logs.filter((l) => l.startsWith('indexing wait')).map((l) => l.replace(/\d+ s/, 'N s'))).toEqual([
      'indexing waits because the machine is hot',
      'indexing waited N s because the machine is hot',
      'indexing waits because it is outside the hours set',
      'indexing waited N s because it is outside the hours set',
    ])
    expect([withinHours({ from: '22:00', to: '07:00' }, new Date(2026, 5, 1, 6, 59)), withinHours({ from: '22:00', to: '07:00' }, new Date(2026, 5, 1, 7, 0)), withinHours({ from: '09:00', to: '17:00' }, new Date(2026, 5, 1, 12, 0)), withinHours({ from: '09:00', to: '17:00' }, new Date(2026, 5, 1, 17, 0))]).toEqual([true, false, true, false])
  })

  test('indexing rests between batches while the machine is warm, longer the longer it stays warm', async () => {
    let level = 1
    const { store, source, embedder, indexer, write, logs } = setup({ heat: async () => level, policy: () => indexingInForce({ slowWhenWarm: true }) })
    const embed = embedder.embedDocuments.bind(embedder)
    embedder.embedDocuments = async (docs) => {
      await Bun.sleep(40)
      return embed(docs)
    }
    await indexer.start()
    // Warm at the start and at three more readings: the rest is twice the time a batch took.
    for (let i = 0; i < 3; i++) await indexer.policyChanged()
    expect(indexer.status()).toMatchObject({ pauseReason: null, slowed: true })
    const began = Date.now()
    write('a.txt', 'some words to index at a slower pace')
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(store.item(source.id, 'a.txt').state).toBe('indexed')
    expect(Date.now() - began).toBeGreaterThanOrEqual(110)
    // Cool again: the rest halves at each reading and then ends.
    level = 0
    for (let i = 0; i < 4; i++) await indexer.policyChanged()
    expect(indexer.status().slowed).toBe(false)
    expect(logs.filter((l) => l.includes('pace') || l.includes('rests')).map((l) => l.replace(/\d+ s/, 'N s'))).toEqual([
      'indexing rests between batches because the machine is warm',
      'indexing is at its full pace again: the machine was warm for N s',
    ])
  })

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

  test('status reports progress and a change callback fires', async () => {
    const seen: number[] = []
    const { indexer, write, embedder } = setup({ onStatus: (s) => seen.push(s.chunksPerSecond) })
    embedder.delayMs = 120
    for (let i = 0; i < 5; i++) write(`f${i}.txt`, `file number ${i} of five`)
    await run(indexer)
    await until(() => !indexer.status().active)
    expect(Math.max(...seen)).toBeGreaterThan(0)
    // Idle again: no rate, no current file.
    expect(indexer.status()).toMatchObject({ active: false, chunksPerSecond: 0, currentPath: null })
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
    expect(logs.some((l) => l.includes('could not read 1 folder') && l.includes('private (EACCES)'))).toBe(true)

    // Readable again and really emptied: now the deletes go through.
    chmodSync(join(dir, 'private'), 0o755)
    rmSync(join(dir, 'private'), { recursive: true })
    expect((await indexer.scanSource(source.id)).deleted).toBe(2)
    await indexer.idle()
    expect(store.getItemByPath(source.id, 'private/b.txt')).toBeNull()
  })

  test('a volume that goes offline during the walk deletes nothing', async () => {
    const { dir, store, source, indexer, write } = setup()
    write('a.txt', 'one')
    write('b.txt', 'two')
    await run(indexer)
    rmSync(join(dir, 'b.txt'))
    // The unmount lands while the walk is running (between its write batch and the delete pass).
    const tx = store.transaction.bind(store)
    store.transaction = (fn) => {
      const r = tx(fn)
      store.setVolumeMount('VOL-1', null)
      return r
    }
    const r = await indexer.scanSource(source.id)
    store.transaction = tx
    expect(r.deleted).toBe(0)
    expect(store.queue).toEqual([])
    expect(store.getItemByPath(source.id, 'b.txt')).not.toBeNull()
  })

  test('a source folder renamed while its queue drains keeps every item, and is picked up when it returns', async () => {
    const { dir, store, source, indexer, write } = setup({ root: 'docs', rootCheckMs: 50 })
    for (let i = 0; i < 5; i++) write(`n${i}.txt`, `note ${i}`)
    write('gone.txt', 'deleted before the move')
    await run(indexer)
    indexer.setPaused(true)
    rmSync(join(dir, 'docs', 'gone.txt'))
    // What is gone leaves the index when it is listed, paused or not.
    await indexer.scanSource(source.id)
    expect(store.getItemByPath(source.id, 'gone.txt')).toBeNull()
    write('new.txt', 'added before the move')
    await indexer.scanSource(source.id) // queues new.txt
    renameSync(join(dir, 'docs'), join(dir, 'docs-moved'))
    indexer.setPaused(false)
    await until(() => store.queue.length === 0)
    expect(store.stats().items).toBe(6)
    expect(store.item(source.id, 'new.txt').state).toBe('pending')
    expect(indexer.status().sources[source.id]).toMatchObject({ state: 'error', lastError: expect.stringContaining('folder not found') })

    renameSync(join(dir, 'docs-moved'), join(dir, 'docs'))
    await until(() => store.getItemByPath(source.id, 'new.txt')?.state === 'indexed')
    expect(indexer.status().sources[source.id]!.lastError).toBeNull()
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

  test('a listing that fails part way drops nothing', async () => {
    const { dir, store, source, indexer, write } = setup({ root: 'docs' })
    // More than one answer holds.
    for (let i = 0; i < 620; i++) write(`n${i}.txt`, `note ${i}`)
    await indexer.scanSource(source.id)
    unlinkSync(join(dir, 'docs', 'n0.txt'))
    // The folder goes after the first answer was stored.
    const tx = store.transaction.bind(store)
    let moved = false
    store.transaction = (fn) => {
      const r = tx(fn)
      if (!moved) renameSync(join(dir, 'docs'), join(dir, 'docs-moved'))
      moved = true
      return r
    }
    const r = await indexer.scanSource(source.id)
    store.transaction = tx
    expect(r).toMatchObject({ skipped: 'missing_root', deleted: 0 })
    expect(store.stats().items).toBe(620)
    expect(store.getItemByPath(source.id, 'n0.txt')).not.toBeNull()

    // Back where it was, and listed whole: what is gone goes.
    renameSync(join(dir, 'docs-moved'), join(dir, 'docs'))
    expect((await indexer.scanSource(source.id)).deleted).toBe(1)
    expect(store.getItemByPath(source.id, 'n0.txt')).toBeNull()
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

describe('pictures not read in time', () => {
  test('one is tried again later; several in a row stop indexing for a while without failing more', async () => {
    let stuck = true
    let inARow = 0
    const extractor: Extractor = {
      pictureExts: new Set(['jpg']),
      extract: async () => {
        if (stuck) throw new TextTimeout('picture not read after 5000 ms', ++inARow)
        return { text: '', picture: new Uint8Array([1]), ocrPages: 0, truncated: false }
      },
      close: async () => {},
    }
    const { store, source, indexer, embedder, write, logs } = setup({ extractor, policy: () => ({ ...indexingInForce(), pictures: true }), picturesRetryMs: 30 })
    embedder.embedPictures = async (images) => images.map(() => new Float32Array(768).fill(1 / Math.sqrt(768)))
    const count = TIMEOUTS_IN_A_ROW + 2
    for (let i = 0; i < count; i++) write(`photo${i}.jpg`, new Uint8Array(20_000))
    await indexer.start()
    await until(() => indexer.status().pauseReason === 'pictures')
    await Bun.sleep(200) // several retries
    expect(indexer.status().sources[source.id]!.state).toBe('paused')
    // Those before it was plain each used an attempt; none after did.
    expect(store.queue.map((q) => q.attempts).sort()).toEqual([...Array(3).fill(0), ...Array(TIMEOUTS_IN_A_ROW - 1).fill(1)])
    expect(logs.some((l) => l.startsWith('pictures and scanned pages are not being read in time'))).toBe(true)

    stuck = false
    indexer.wake()
    await until(() => store.stats().indexed === 3)
    expect(indexer.status().pauseReason).toBeNull()
    expect(logs).toContain('pictures and scanned pages are read again, indexing resumes')
  })
})

describe('embedder outage', () => {
  test('waits without failing files, then resumes; an explicit rescan retries files in error', async () => {
    const { store, source, indexer, write, embedder, logs } = setup({ embedderRetryMs: 30 })
    write('a.txt', 'alpha is the first letter')
    write('b.txt', 'bravo is the second letter')
    embedder.unavailable = 'connect ECONNREFUSED'
    await indexer.start()
    await until(() => indexer.status().pauseReason === 'embedder')
    await Bun.sleep(200) // several retries
    expect(indexer.status()).toMatchObject({ paused: true, embedderError: 'connect ECONNREFUSED' })
    expect(indexer.status().sources[source.id]!.state).toBe('paused')
    for (const q of store.queue) expect(q.attempts).toBe(0)
    expect(store.item(source.id, 'a.txt').state).toBe('pending')
    expect(logs.some((l) => l.startsWith('embedder unavailable'))).toBe(true)

    embedder.unavailable = null
    indexer.wake()
    await indexer.idle()
    expect(store.stats().indexed).toBe(2)
    expect(indexer.status()).toMatchObject({ paused: false, pauseReason: null, embedderError: null })

    // A per-file failure still marks the file; a plain scan leaves it, an explicit rescan retries it.
    write('c.txt', 'POISON makes the embedder throw')
    embedder.failOn = /POISON/
    await indexer.scanSource(source.id)
    await until(() => store.item(source.id, 'c.txt').state === 'error')
    store.queue = []
    embedder.failOn = null
    expect((await indexer.scanSource(source.id)).unchanged).toBe(3)
    expect(store.queue).toEqual([])
    await indexer.rescan(source.id, { retryErrors: true })
    await indexer.idle()
    expect(store.item(source.id, 'c.txt').state).toBe('indexed')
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

  test('a store error in a volume event is logged, not thrown', async () => {
    const { store, indexer, volumes, logs } = setup()
    await run(indexer)
    store.getVolume = () => {
      throw new Error('database is locked')
    }
    expect(() => volumes.emit({ type: 'mount', volume: fakeVolume('VOL-1', '/x') })).not.toThrow()
    expect(logs.some((l) => l.includes('volume event mount failed: database is locked'))).toBe(true)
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

  test('pictures listed by name count among what waits to be read as soon as pictures are turned on', async () => {
    let open = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    const extractor: Extractor = {
      pictureExts: new Set(['jpg']),
      extract: async () => (await gate, { text: '', picture: new Uint8Array([1]), ocrPages: 0, truncated: false }),
      close: async () => {},
    }
    let pictures = false
    const { store, source, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), pictures }) })
    embedder.embedPictures = async (images) => images.map(() => new Float32Array(768).fill(1 / Math.sqrt(768)))
    write('trip/IMG_0042.jpg', new Uint8Array(20_000))
    write('trip/IMG_0043.jpg', new Uint8Array(20_000))
    write('trip/icon.jpg', new Uint8Array(500))
    await run(indexer)
    expect(store.stats()).toMatchObject({ items: 3, metaOnly: 3 })

    pictures = true
    await indexer.rescan(source.id)
    // None is read yet, and both are what the count of files to index is made of.
    expect(store.stats()).toMatchObject({ items: 3, metaOnly: 1, pending: 2, indexed: 0 })
    open()
    await indexer.idle()
    expect(store.stats()).toMatchObject({ metaOnly: 1, pending: 0, indexed: 2 })
  })

  test('the next picture is read while the one before it is embedded, and each is read once', async () => {
    const steps: string[] = []
    const extractor: Extractor = {
      pictureExts: new Set(['jpg']),
      extract: async (abs) => (steps.push(`read ${basename(abs)}`), { text: '', picture: new Uint8Array([1]), ocrPages: 0, truncated: false }),
      close: async () => {},
    }
    let gentle = false
    const { store, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), pictures: true, gentle }) })
    embedder.embedPictures = async (images) => {
      steps.push('embed')
      await Bun.sleep(30)
      steps.push('embedded')
      return images.map(() => new Float32Array(768).fill(1 / Math.sqrt(768)))
    }
    for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) write(name, new Uint8Array(20_000))
    await run(indexer)
    expect(store.stats().indexed).toBe(3)
    expect(steps.filter((x) => x.startsWith('read')).sort()).toEqual(['read a.jpg', 'read b.jpg', 'read c.jpg'])
    // The second is read before the first is embedded, and the third before the second is.
    const reads = steps.flatMap((x, i) => (x.startsWith('read') ? [i] : []))
    const embedded = steps.flatMap((x, i) => (x === 'embedded' ? [i] : []))
    expect(reads[1]).toBeLessThan(embedded[0]!)
    expect(reads[2]).toBeLessThan(embedded[1]!)

    // Asked to go gently, it works on one file at a time.
    gentle = true
    steps.length = 0
    for (const name of ['d.jpg', 'e.jpg']) write(name, new Uint8Array(20_000))
    await indexer.rescan(1)
    await indexer.idle()
    expect(steps.filter((x) => x !== 'embed')).toEqual([expect.stringMatching(/^read [de]\.jpg$/), 'embedded', expect.stringMatching(/^read [de]\.jpg$/), 'embedded'])
  })

  test('a truncated document is indexed and says so', async () => {
    const extractor: Extractor = {
      extract: async () => ({ text: 'start of a very long book', ocrPages: 0, truncated: true }),
      close: async () => {},
    }
    const { store, source, indexer, write, logs } = setup({ extractor })
    write('book.pdf', '%PDF')
    await run(indexer)
    expect(store.item(source.id, 'book.pdf')).toMatchObject({ state: 'indexed', error: expect.stringContaining('truncated') })
    expect(logs.some((l) => l.endsWith('book.pdf: text truncated to its first 25 characters (per-file limit)'))).toBe(true)
  })

  test('a picture is stored as what it shows after the text in it, and is listed by name again when pictures are turned off', async () => {
    const extractor: Extractor = {
      pictureExts: new Set(['jpg']),
      extract: async (_abs, c) => (c.mode === 'picture' ? { text: 'GATE 14 BOARDING', picture: new Uint8Array([1, 2, 3]), ocrPages: 1, taken: 1_718_366_400, truncated: false } : null),
      close: async () => {},
    }
    let pictures = true
    const seen: Uint8Array[] = []
    const { store, source, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), pictures }) })
    embedder.embedPictures = async (images) => images.map((image) => (seen.push(image), new Float32Array(768).fill(1 / Math.sqrt(768))))
    write('trip/IMG_0042.jpg', new Uint8Array(20_000))
    write('trip/icon.jpg', new Uint8Array(500))
    await run(indexer)
    const photo = store.item(source.id, 'trip/IMG_0042.jpg')
    expect(photo).toMatchObject({ state: 'indexed', kind: 'image', error: null })
    expect(store.chunks.get(photo.id)!.map((c) => [c.text, c.media])).toEqual([['GATE 14 BOARDING', undefined], ['', 'picture']])
    expect(seen).toEqual([new Uint8Array([1, 2, 3])])
    // The day it was taken is kept with it, for a search that names a date.
    expect(store.days.get(photo.id)).toEqual([1_718_366_400])
    expect(store.item(source.id, 'trip/icon.jpg').state).toBe('meta_only')

    pictures = false
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(store.item(source.id, 'trip/IMG_0042.jpg').state).toBe('meta_only')
    expect(store.chunks.get(photo.id)).toEqual([])
  })

  test('a picture the model cannot read is an error on that file, and is not tried again', async () => {
    const extractor: Extractor = {
      pictureExts: new Set(['jpg']),
      extract: async () => ({ text: '', picture: new Uint8Array([1]), ocrPages: 0, truncated: false }),
      close: async () => {},
    }
    const { store, source, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), pictures: true }) })
    embedder.embedPictures = async () => {
      throw new Error('llama-server 400: failed to load image')
    }
    write('broken.jpg', new Uint8Array(20_000))
    await run(indexer)
    expect(store.item(source.id, 'broken.jpg')).toMatchObject({ state: 'error', error: expect.stringContaining('could not be read') })
    expect(store.queue).toEqual([])
  })

  test('without a picture encoder in the model, pictures stay listed by name', async () => {
    const extractor: Extractor = { pictureExts: new Set(['jpg']), extract: async () => null, close: async () => {} }
    const { store, source, indexer, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), pictures: true }) })
    write('IMG_0042.jpg', new Uint8Array(20_000))
    await run(indexer)
    expect(store.item(source.id, 'IMG_0042.jpg').state).toBe('meta_only')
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

  test('a recording is stored a window at a time with the second each starts at, and is listed by name again when recordings are turned off', async () => {
    let audio = true
    const { store, source, indexer, embedder, write } = setup({ extractor: recording(3), policy: () => ({ ...indexingInForce(), audio }) })
    const seen: number[] = []
    embedder.embedSounds = async (wavs) => wavs.map((w) => (seen.push(w[0]!), heard()))
    write('memos/call.m4a', new Uint8Array(20_000))
    await run(indexer)
    const call = store.item(source.id, 'memos/call.m4a')
    expect(call).toMatchObject({ state: 'indexed', kind: 'audio', error: null })
    expect(store.chunks.get(call.id)!.map((c) => [c.text, c.media, c.loc.second])).toEqual([['', 'audio', 0], ['', 'audio', 5], ['', 'audio', 10]])
    expect(seen).toEqual([0, 1, 2])

    audio = false
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(store.item(source.id, 'memos/call.m4a').state).toBe('meta_only')
    expect(store.chunks.get(call.id)).toEqual([])
  })

  test('while a recording is read, status says which part of it and how far, and gives no time estimate', async () => {
    const { indexer, embedder, write } = setup({ extractor: recording(20), policy: () => ({ ...indexingInForce(), audio: true }) })
    const seen: Array<ReturnType<typeof indexer.status>> = []
    embedder.embedSounds = async (wavs) => wavs.map(() => (seen.push(indexer.status()), heard()))
    write('lecture.m4a', new Uint8Array(20_000))
    await run(indexer)
    expect(seen[9]).toMatchObject({ currentPath: expect.stringContaining('lecture.m4a'), media: { part: 'audio', second: 45 }, etaSeconds: null })
    expect(indexer.status().media).toBeNull()
  })

  test('a recording and a picture turned off and on again are read again, not left indexed with nothing', async () => {
    const extractor: Extractor = {
      ...recording(3),
      pictureExts: new Set(['jpg']),
      extract: async (abs, c) => (c.mode === 'picture' ? { text: '', picture: new Uint8Array([1]), ocrPages: 0, truncated: false } : recording(3).extract(abs, c)),
    }
    let on = true
    const { store, source, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), audio: on, pictures: on }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    embedder.embedPictures = async (images) => images.map(heard)
    write('call.m4a', new Uint8Array(20_000))
    write('photo.jpg', new Uint8Array(20_000))
    await run(indexer)
    for (const [turn, chunks] of [[false, 0], [true, 1]] as const) {
      on = turn
      await indexer.rescan(source.id)
      await indexer.idle()
      expect(store.item(source.id, 'call.m4a').state).toBe(on ? 'indexed' : 'meta_only')
      expect(store.chunks.get(store.item(source.id, 'call.m4a').id)).toHaveLength(3 * chunks)
      expect(store.chunks.get(store.item(source.id, 'photo.jpg').id)).toHaveLength(chunks)
    }
  })

  test('a recording whose kind is turned off while it is read stops, and is listed by name', async () => {
    let audio = true
    const { store, source, indexer, embedder, write } = setup({ extractor: recording(100), policy: () => ({ ...indexingInForce(), audio }) })
    let windows = 0
    embedder.embedSounds = async (wavs) => wavs.map(() => (++windows === 10 && (audio = false), heard()))
    write('lecture.m4a', new Uint8Array(20_000))
    await run(indexer)
    expect(windows).toBe(10)
    expect(store.item(source.id, 'lecture.m4a').state).toBe('meta_only')
    expect(store.chunks.get(store.item(source.id, 'lecture.m4a').id) ?? []).toEqual([])
  })

  test('a recording left part read goes back to its name when recordings are turned off, without waiting behind everything', async () => {
    let audio = true
    const { store, source, indexer, write } = setup({ extractor: recording(100), policy: () => ({ ...indexingInForce(), audio }) })
    write('lecture.m4a', new Uint8Array(20_000))
    await indexer.scanSource(source.id)
    // As its first pass leaves it: some of it stored, the rest queued to come after all other work.
    const id = store.item(source.id, 'lecture.m4a').id
    store.setItemContent(id, { contentHash: new Uint8Array(0), chunks: [{ text: '', loc: { charStart: 0, charEnd: 0, second: 0 }, vector: heard(), media: 'audio' }] })
    store.setItemState(id, 'pending', 'how it sounds in the first 5 minutes is indexed; the rest follows')
    store.enqueue([{ itemId: id, reason: 'rest' }])
    audio = false
    await indexer.scanSource(source.id)
    expect(store.queue.map((q) => q.reason)).toEqual(['reclassify'])
    await run(indexer)
    expect(store.item(source.id, 'lecture.m4a').state).toBe('meta_only')
  })

  test('a recording that was stopped part way goes on from where it was, and no window is given to the model twice', async () => {
    const asked: number[] = []
    const { store, source, indexer, embedder, write } = setup({ extractor: recording(6, asked), policy: () => ({ ...indexingInForce(), audio: true }), embedderRetryMs: 30 })
    const seen: number[] = []
    embedder.embedSounds = async (wavs) => {
      if (seen.length === 4 && embedder.unavailable) throw new EmbedderUnavailableError(embedder.unavailable)
      return wavs.map((w) => (seen.push(w[0]!), heard()))
    }
    embedder.unavailable = 'connect ECONNREFUSED'
    write('talk.m4a', new Uint8Array(20_000))
    await indexer.start()
    await until(() => indexer.status().pauseReason === 'embedder')
    embedder.unavailable = null
    indexer.wake()
    await indexer.idle()
    expect(asked[0]).toBe(0)
    expect(asked.at(-1)).toBe(20)
    expect(seen).toEqual([0, 1, 2, 3, 4, 5])
    const talk = store.item(source.id, 'talk.m4a')
    expect(talk.state).toBe('indexed')
    expect(store.chunks.get(talk.id)!.map((c) => c.loc.second)).toEqual([0, 5, 10, 15, 20, 25])
  })

  test('a long recording has its first five minutes indexed while other recordings wait, and the rest after them', async () => {
    const asked: number[] = []
    // Text is read before any recording, so what waits behind the long one is older recordings, of one window each.
    const long = recording(100, asked)
    const extractor: Extractor = {
      ...long,
      extract: async (abs, c) =>
        abs.endsWith('talk.m4a')
          ? long.extract(abs, c)
          : {
              text: '',
              ocrPages: 0,
              truncated: false,
              sound: async function* () {
                yield { start: 0, data: new Uint8Array([255]) }
              },
            },
    }
    const { dir, store, source, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), audio: true }) })
    let calls = 0
    const order: string[] = []
    embedder.embedSounds = async (wavs) =>
      wavs.map((w) => {
        if (w[0] === 255) order.push(`short after ${calls}`)
        else if (calls++ === 0) order.push('talk starts')
        return heard()
      })
    for (let i = 0; i < 3; i++) {
      write(`short${i}.m4a`, new Uint8Array(100))
      utimesSync(join(dir, `short${i}.m4a`), 1_600_000_000, 1_600_000_000)
    }
    write('talk.m4a', new Uint8Array(20_000))
    await indexer.scanSource(source.id)
    await run(indexer)
    expect(asked).toEqual([0, 300])
    expect(order).toEqual(['talk starts', 'short after 60', 'short after 60', 'short after 60'])
    expect(calls).toBe(100)
    const talk = store.item(source.id, 'talk.m4a')
    expect(talk).toMatchObject({ state: 'indexed', error: null })
    expect(store.chunks.get(talk.id)).toHaveLength(100)
  })

  test('a file that arrives while a long recording is read waits for five minutes of it, not for all of it', async () => {
    const asked: number[] = []
    const { store, source, indexer, embedder, write } = setup({ extractor: recording(100, asked), policy: () => ({ ...indexingInForce(), audio: true }) })
    let calls = 0
    const order: string[] = []
    embedder.embedSounds = async (wavs) =>
      wavs.map(() => {
        if (++calls === 10) {
          write('small.txt', 'small')
          void indexer.scanSource(source.id)
        }
        return heard()
      })
    const embedDocuments = embedder.embedDocuments.bind(embedder)
    embedder.embedDocuments = (inputs) => (order.push(`small after ${calls}`), embedDocuments(inputs))
    write('talk.m4a', new Uint8Array(20_000))
    await run(indexer)
    expect(order).toEqual(['small after 60'])
    expect(asked).toEqual([0, 300])
    expect(store.item(source.id, 'talk.m4a')).toMatchObject({ state: 'indexed', error: null })
    expect(store.chunks.get(store.item(source.id, 'talk.m4a').id)).toHaveLength(100)
  })

  test('the note on a long recording whose words came first says that only its words are indexed so far', async () => {
    const extractor: Extractor = {
      audioExts: new Set(['m4a']),
      // The older recording that waits behind the long one is a single window.
      extract: async (abs) => {
        const [sounds, said] = abs.endsWith('talk.m4a') ? [120, 20] : [1, 1]
        return {
          text: '',
          ocrPages: 0,
          truncated: false,
          sound: async function* (from) {
            for (let i = from / 5; i < sounds; i++) yield { start: i * 5, data: new Uint8Array([i]) }
          },
          speech: async function* (from) {
            for (let i = from / 30; i < said; i++) yield { start: i * 30, data: new Uint8Array([i]) }
          },
        }
      },
      close: async () => {},
    }
    const transcriber = { transcribe: async (wav: Uint8Array) => `words ${wav[0]}`, stop: async () => {} }
    const { dir, store, source, indexer, embedder, write } = setup({ extractor, transcriber, policy: () => ({ ...indexingInForce(), audio: true, transcripts: true }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    const notes: string[] = []
    const setItemState = store.setItemState.bind(store)
    store.setItemState = (id, state, error) => (error && notes.push(error), setItemState(id, state, error))
    write('short.m4a', new Uint8Array(100))
    utimesSync(join(dir, 'short.m4a'), 1_600_000_000, 1_600_000_000)
    write('talk.m4a', new Uint8Array(20_000))
    await indexer.scanSource(source.id)
    await run(indexer)
    expect(notes).toEqual(['what is said in the first 5 minutes is indexed; the rest follows'])
    const chunks = store.chunks.get(store.item(source.id, 'talk.m4a').id)!
    expect([chunks.filter((c) => !c.media).length, chunks.filter((c) => c.media).length]).toEqual([20, 120])
  })

  test('a recording whose last words were written down as other work came to wait is not read from past its end', async () => {
    const extractor: Extractor = {
      audioExts: new Set(['m4a']),
      extract: async (_abs, c) =>
        c.mode !== 'audio'
          ? { text: 'short', ocrPages: 0, truncated: false }
          : {
              text: '',
              ocrPages: 0,
              truncated: false,
              sound: async function* (from) {
                for (let i = from / 5; i < 57; i++) yield { start: i * 5, data: new Uint8Array([i]), duration: 290 }
              },
              speech: async function* (from) {
                if (from >= 290) throw new Unreadable('the sound could not be read')
                for (let i = from / 30; i < 10; i++) yield { start: i * 30, data: new Uint8Array([i]), duration: 290 }
              },
            },
      close: async () => {},
    }
    const transcriber = { transcribe: async (wav: Uint8Array) => `words ${wav[0]}`, stop: async () => {} }
    const { dir, store, source, indexer, embedder, write } = setup({ extractor, transcriber, policy: () => ({ ...indexingInForce(), audio: true, transcripts: true }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    write('small.txt', 'small')
    utimesSync(join(dir, 'small.txt'), 1_600_000_000, 1_600_000_000)
    write('talk.m4a', new Uint8Array(20_000))
    await indexer.scanSource(source.id)
    await run(indexer)
    expect(store.item(source.id, 'talk.m4a')).toMatchObject({ state: 'indexed', error: null })
    const chunks = store.chunks.get(store.item(source.id, 'talk.m4a').id)!
    expect([chunks.filter((c) => !c.media).length, chunks.filter((c) => c.media).length]).toEqual([10, 57])
  })

  test('the time estimate is for the documents, says how many recordings come after them, and is withheld while one is read', async () => {
    // The clock stands still but for five seconds a document.
    setSystemTime(new Date('2026-01-01T00:00:00Z'))
    cleanups.push(() => void setSystemTime())
    const seen: Array<Pick<ReturnType<Indexer['status']>, 'etaSeconds' | 'etaLater'>> = []
    const look = () => {
      const { etaSeconds, etaLater } = indexer.status()
      seen.push({ etaSeconds, etaLater })
    }
    const extractor: Extractor = {
      audioExts: new Set(['m4a']),
      extract: async (abs, c) => {
        if (c.mode === 'audio') {
          return {
            text: '',
            ocrPages: 0,
            truncated: false,
            sound: async function* () {
              look()
              yield { start: 0, data: new Uint8Array([0]) }
            },
          }
        }
        setSystemTime(new Date(Date.now() + 5000))
        look()
        return { text: `notes on ${basename(abs)}`, ocrPages: 0, truncated: false }
      },
      close: async () => {},
    }
    const { dir, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), audio: true }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    for (let i = 0; i < 10; i++) write(`doc${i}.txt`, `doc ${i}`)
    // Older, so they come after the documents.
    for (let i = 0; i < 3; i++) {
      write(`call${i}.m4a`, new Uint8Array(20_000))
      utimesSync(join(dir, `call${i}.m4a`), 1_600_000_000, 1_600_000_000)
    }
    await run(indexer)
    // Nothing for the first five documents; then the documents left, the one being read among them, at the pace so
    // far (30 s for five: 6 s each), with the three recordings counted apart; nothing while a recording is read.
    const none = { etaSeconds: null, etaLater: 0 }
    expect(seen).toEqual([
      ...Array(5).fill(none),
      ...[30, 23, 17, 11, 6].map((etaSeconds) => ({ etaSeconds, etaLater: 3 })),
      ...Array(3).fill(none),
    ])
  })

  test('a video is stored as its frames and then the windows of its sound, and a stop part way loses neither', async () => {
    const asked: string[] = []
    const pieces = (what: string, n: number, hop: number) =>
      async function* (from: number) {
        asked.push(`${what} from ${from}`)
        for (let i = from / hop; i < n; i++) yield { start: i * hop, data: new Uint8Array([i]) }
      }
    const extractor: Extractor = {
      videoExts: new Set(['mp4']),
      extract: async () => ({ text: '', ocrPages: 0, truncated: false, frames: pieces('frames', 3, 5), sound: pieces('sound', 4, 5) }),
      close: async () => {},
    }
    const { store, source, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), video: true }), embedderRetryMs: 30 })
    let frames = 0
    let windows = 0
    embedder.embedPictures = async (images) => images.map(() => (frames++, heard()))
    embedder.embedSounds = async (wavs) => {
      if (windows === 2 && embedder.unavailable) throw new EmbedderUnavailableError(embedder.unavailable)
      return wavs.map(() => (windows++, heard()))
    }
    embedder.unavailable = 'connect ECONNREFUSED'
    write('trips/beach.mp4', new Uint8Array(20_000))
    await indexer.start()
    await until(() => indexer.status().pauseReason === 'embedder')
    embedder.unavailable = null
    indexer.wake()
    await indexer.idle()
    const beach = store.item(source.id, 'trips/beach.mp4')
    expect(beach).toMatchObject({ state: 'indexed', kind: 'video', error: null })
    expect(store.chunks.get(beach.id)!.map((c) => `${c.media} ${c.loc.second}`)).toEqual(['picture 0', 'picture 5', 'picture 10', 'audio 0', 'audio 5', 'audio 10', 'audio 15'])
    expect([frames, windows]).toEqual([3, 4])
    expect(asked.at(-2)).toBe('frames from 15')
    expect(asked.at(-1)).toBe('sound from 10')
  })

  test('a recording that cannot be decoded is an error on that file, and is not tried again', async () => {
    const extractor: Extractor = {
      audioExts: new Set(['m4a']),
      extract: async () => ({
        text: '',
        ocrPages: 0,
        truncated: false,
        sound: async function* () {
          throw new Unreadable('moov atom not found')
        },
      }),
      close: async () => {},
    }
    const { store, source, indexer, embedder, write } = setup({ extractor, policy: () => ({ ...indexingInForce(), audio: true }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    write('broken.m4a', new Uint8Array(20_000))
    await run(indexer)
    expect(store.item(source.id, 'broken.m4a')).toMatchObject({ state: 'error', error: 'moov atom not found' })
    expect(store.queue).toEqual([])
  })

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

  test('what is said in a recording is written down as passages of text with their moments, before its windows of sound', async () => {
    const { store, source, indexer, embedder, write } = setup({ extractor: spoken, transcriber: transcriber(), policy: () => ({ ...indexingInForce(), audio: true, transcripts: true }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    write('memos/call.m4a', new Uint8Array(20_000))
    await run(indexer)
    const call = store.item(source.id, 'memos/call.m4a')
    expect(call).toMatchObject({ state: 'indexed', error: null })
    const chunks = store.chunks.get(call.id)!
    expect(chunks.slice(0, 2).map((c) => [c.text, c.media, c.loc])).toEqual([
      ['the budget meeting is on friday', undefined, { charStart: 0, charEnd: 31, second: 0 }],
      ['bring the maths books', undefined, { charStart: 31, charEnd: 52, second: 60 }],
    ])
    expect(chunks.slice(2).map((c) => c.media)).toEqual(Array(14).fill('audio'))
  })

  test('with transcripts off nothing is written down, and a recording read so is listened to for its words alone once they are on', async () => {
    let transcripts = false
    const heardAt: number[] = []
    const { store, source, indexer, embedder, write } = setup({ extractor: spoken, transcriber: transcriber(heardAt), policy: () => ({ ...indexingInForce(), audio: true, transcripts }) })
    let sounds = 0
    embedder.embedSounds = async (wavs) => wavs.map((w) => (sounds++, heard()))
    write('memos/call.m4a', new Uint8Array(20_000))
    await run(indexer)
    const call = store.item(source.id, 'memos/call.m4a')
    expect(store.chunks.get(call.id)!.map((c) => c.media)).toEqual(Array(14).fill('audio'))
    expect(heardAt).toEqual([])
    expect(store.untranscribed()).toEqual([call.id])

    transcripts = true
    store.enqueue(store.untranscribed().map((itemId) => ({ itemId, reason: SPEECH_REASON })))
    indexer.wake()
    await indexer.idle()
    expect(heardAt).toEqual([0, 1, 2])
    expect(sounds).toBe(14)
    expect(store.chunks.get(call.id)!.map((c) => c.text || `${c.media} ${c.loc.second}`)).toEqual(['the budget meeting is on friday', 'bring the maths books', ...Array.from({ length: 14 }, (_, i) => `audio ${i * 5}`)])
    expect(store.item(source.id, 'memos/call.m4a').state).toBe('indexed')
    expect(store.untranscribed()).toEqual([])
  })

  test('a recording being read when transcripts are turned on is listened to for its words right after, keeping its vectors', async () => {
    let transcripts = false
    const heardAt: number[] = []
    const { store, source, indexer, embedder, write } = setup({ extractor: spoken, transcriber: transcriber(heardAt), policy: () => ({ ...indexingInForce(), audio: true, transcripts }) })
    let sounds = 0
    embedder.embedSounds = async (wavs) => wavs.map(() => (++sounds === 5 && (transcripts = true), heard()))
    write('memos/call.m4a', new Uint8Array(20_000))
    // What the engine does when they are turned on finds nothing: the recording is not stored yet.
    await run(indexer)
    expect(heardAt).toEqual([0, 1, 2])
    expect(sounds).toBe(14)
    expect(store.chunks.get(store.item(source.id, 'memos/call.m4a').id)!.filter((c) => !c.media).map((c) => c.text)).toEqual(['the budget meeting is on friday', 'bring the maths books'])
    expect(store.untranscribed()).toEqual([])
  })

  test('a recording in which nothing is said is listened to once, not every time transcripts are asked for', async () => {
    const heardAt: number[] = []
    const silent = { transcribe: async (wav: Uint8Array) => (heardAt.push(wav[0]!), ''), stop: async () => {} }
    const { store, source, indexer, embedder, write } = setup({ extractor: spoken, transcriber: silent, policy: () => ({ ...indexingInForce(), audio: true, transcripts: true }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    write('rain.m4a', new Uint8Array(20_000))
    await run(indexer)
    expect(heardAt).toEqual([0, 1, 2])
    expect(store.chunks.get(store.item(source.id, 'rain.m4a').id)!.every((c) => c.media === 'audio')).toBe(true)
    // What the engine queues at every start.
    expect(store.untranscribed()).toEqual([])
  })

  test('a scan read while OCR was off says so, and is read again once it is on', async () => {
    let ocrOn = false
    const extractor: Extractor = {
      extract: async (abs) =>
        abs.endsWith('typed.pdf') || ocrOn ? { text: 'the words on the scanned page', ocrPages: 0, truncated: false } : { text: '', ocrPages: 0, ocrHeld: 2, truncated: false },
      close: async () => {},
    }
    const { store, source, indexer, write } = setup({ extractor })
    write('scan.pdf', '%PDF')
    write('typed.pdf', '%PDF-typed')
    await run(indexer)
    expect(store.item(source.id, 'scan.pdf')).toMatchObject({ state: 'indexed', error: `2 pages without text were ${OCR_OFF_NOTE}` })

    ocrOn = true
    // What the engine does when the setting is turned on.
    const again = store.reopenNoted(OCR_OFF_NOTE)
    expect(again).toEqual([store.item(source.id, 'scan.pdf').id])
    store.enqueue(again.map((itemId) => ({ itemId, reason: 'ocr' })))
    indexer.wake()
    await indexer.idle()
    expect(store.item(source.id, 'scan.pdf')).toMatchObject({ state: 'indexed', error: null })
    expect(store.chunks.get(store.item(source.id, 'scan.pdf').id)!.map((c) => c.text).join(' ')).toContain('scanned page')
  })
})

describe('stopping', () => {
  test('stop aborts in-flight extraction instead of waiting for it', async () => {
    let aborted = false
    let started = false
    const extractor: Extractor = {
      // Like a scanned PDF that takes an hour: only the abort signal ends it.
      extract: (_path, _c, o) =>
        new Promise((_, reject) => {
          started = true
          o?.signal?.addEventListener('abort', () => {
            aborted = true
            reject(new Error('aborted'))
          })
        }),
      close: async () => {},
    }
    const { store, source, indexer, write } = setup({ extractor })
    write('slow.pdf', '%PDF')
    await indexer.start()
    await until(() => started)
    const t0 = performance.now()
    await indexer.stop()
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(aborted).toBe(true)
    // Not the file's fault: still queued, not marked as an error.
    expect(store.item(source.id, 'slow.pdf').state).toBe('pending')
    expect(store.queue[0]!.attempts).toBe(0)
  })
})

describe('folders that look like a dataset', () => {
  /** Pictures are read, by a model that counts what it is given. */
  function pictures(opts: Partial<IndexerOptions> = {}) {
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
    store.updateSource(source.id, { config: { ...source.config, readAnyway: ['data'] } })
    await indexer.rescan(source.id)
    // Not reported once the folder is listed with it.
    expect(indexer.status().sources[source.id]!.leftOut).toEqual({})
    await indexer.idle()
    expect(states(store, 'data/coco/')).toEqual({ indexed: 300 })
    expect(read()).toBe(300)
    expect(await indexer.listSkipped(source.id, 10)).toEqual([])

    store.updateSource(source.id, { config: { ...source.config, readAnyway: [] } })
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
        store.updateSource(source.id, { config: { ...source.config, readAnyway: [] } })
        await indexer.rescan(source.id)
      }
      return images.map(() => new Float32Array(768).fill(1 / Math.sqrt(768)))
    }
    store.updateSource(source.id, { config: { ...source.config, readAnyway: ['data'] } })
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
