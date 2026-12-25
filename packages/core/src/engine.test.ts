// End to end through createEngine: real store, crawl, watcher, parser and searcher; fake embedder and volumes.
import { Database } from 'bun:sqlite'
import { afterAll, afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { openStore } from './db/store.ts'
import { createEngine, type EngineOptions } from './engine.ts'
import { FakeEmbedder as ScriptedEmbedder, FakeVolumes, fakeVolume } from './testing/fakes.ts'
import { createExtractor, type Extractor } from './extract/extractor.ts'
import { FakeEmbedder, hashEmbed } from './testing/fake-embedder.ts'
import { ffmpegPath } from './embed/model.ts'
import * as received from './p2p/received.ts'
import { nativeDir } from './paths.ts'
import { readSettings, writeSettings } from './settings.ts'
import { SignInFailed, Unreachable } from './source/plugin.ts'
import { FakeAccount } from './testing/fake-plugin.ts'
import type { Release } from './update.ts'
import { VERSION } from './version.ts'
import type { Engine, EngineEvent, SearchFilters } from './types.ts'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'trove-engine-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const engines: Engine[] = []
/** What engines told the user while nobody was looking. */
const notices: string[] = []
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

async function start(dataDir: string, volumes: FakeVolumes, embedder = new FakeEmbedder(), release?: () => Promise<Release>, more: Partial<EngineOptions> = {}) {
  const engine = await createEngine({ dataDir, embedder, volumes, power: null, timeZone: 'UTC', log: () => {}, notify: (text) => void notices.push(text), joinPollMs: 20, closeWaitMs: 200, watchDebounceMs: 100, ...(release ? { release } : {}), ...more })
  engines.push(engine)
  return engine
}

/** `joiner` asks to join the group of `inviter`, whose user lets it in. */
async function letIn(joiner: Engine, inviter: Engine, invite?: string) {
  const joined = joiner.peerJoin({ invite: invite ?? (await inviter.peerInvite()).invite })
  let failed = false
  joined.catch(() => (failed = true))
  for (let i = 0; i < 1000 && !failed; i++) {
    const ask = (await inviter.p2pStatus()).asking
    if (ask) {
      await inviter.peerAnswer({ id: ask.id, approve: true })
      break
    }
    await Bun.sleep(10)
  }
  return joined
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

describe('engine', () => {
  test('a folder added with exclusions leaves them out from its first scan', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'notes/garden.md'), 'Tomatoes need full sun.')
    w.write(join(w.corpus, 'Archive/old-garden.md'), 'Tomatoes of an earlier year.')
    const engine = await start(w.dataDir, w.volumes)
    const source = await engine.addFolder({ path: w.corpus, exclude: ['Archive/**', ' Archive/** '] })
    expect(source.config.excludeGlobs).toEqual(['Archive/**'])
    await settled(engine)
    expect(await titles(engine, 'tomatoes')).toEqual(['garden.md'])
    expect(engine.addFolder({ path: w.backup, exclude: [''] })).rejects.toThrow('exclude must be a list')
  })

  test('what is in quotes is in every result, whether words, a name or the meaning would find the file', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'garden.md'), 'The tomato harvest was early. Water the beds twice a week in summer.')
    w.write(join(w.corpus, 'harvest.md'), 'A harvest of every kind: tomato, then beans, then invoices for the seeds.')
    w.write(join(w.corpus, 'tomato-harvest-plan.txt'), 'Which beds are sown first, and by whom.')
    const engine = await start(w.dataDir, w.volumes)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)
    for (const mode of ['keyword', 'hybrid'] as const) {
      const found = async (query: string) => (await engine.search({ query, limit: 50, mode })).hits.map((h) => h.title).sort()
      expect(await found('tomato harvest')).toHaveLength(3)
      // In the text or in the name, its words together and in order.
      expect(await found('"tomato harvest"')).toEqual(['garden.md', 'tomato-harvest-plan.txt'])
      expect(await found('“tomato harvest”')).toEqual(['garden.md', 'tomato-harvest-plan.txt'])
      expect(await found('"harvest tomato"')).toEqual([])
      // The words beside it choose among the files that have it, and add none.
      expect(await found('"tomato harvest" summer beds')).toContain('garden.md')
      expect(await found('"tomato harvest" beans seeds')).not.toContain('harvest.md')
      // Every one of several.
      expect(await found('"tomato harvest" "twice a week"')).toEqual(['garden.md'])
      // One word is asked for as it is typed: no plural, no slip, no longer word.
      expect(await found('invoice')).toContain('harvest.md')
      expect(await found('"invoice"')).toEqual([])
      expect(await found('"harvst"')).toEqual([])
      expect(await found('"xqzvv"')).toEqual([])
      expect(await found('"xqzvv" tomato')).toEqual([])
      // Until the quote is closed its last word is still being typed.
      expect(await found('"tomato harv')).toEqual(['garden.md', 'tomato-harvest-plan.txt'])
      expect(await found('"tomato harv"')).toEqual([])
      // A filter that leaves nothing is searched as words, and the quotes still hold.
      const dropped = await engine.search({ query: '“xqzvv” pdf from 1999', limit: 50, mode })
      expect(dropped.parsed.dropped).toBeDefined()
      expect(dropped.hits).toEqual([])
    }
  })

  test('indexes a folder and searches by content, name, date, kind and context', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'notes/garden.md'), '# Garden\n\nTomatoes need full sun and regular watering.', new Date('2026-06-02T10:00:00Z'))
    w.write(join(w.corpus, 'finance/quarterly-budget.txt'), 'The grant budget for the library roof repair.', new Date('2023-03-15T10:00:00Z'))
    w.write(join(w.corpus, 'finance/invoices.csv'), 'invoice,amount\nroof repair,1200\n', new Date('2023-04-01T10:00:00Z'))
    w.write(join(w.corpus, 'photos/holiday.jpg'), 'not really a jpeg')
    w.write(join(w.backup, 'old-budget.txt'), 'An old budget for the school bus.')
    const engine = await start(w.dataDir, w.volumes)

    const source = await engine.addFolder({ path: w.corpus, name: 'Corpus' })
    const backup = await engine.addFolder({ path: w.backup, name: 'Backup' })
    expect(source).toMatchObject({ name: 'Corpus', volumeUuid: 'MAIN', root: 'corpus' })
    const status = await settled(engine)
    expect(status.stats).toMatchObject({ items: 5, indexed: 4, metaOnly: 1, errors: 0 })
    expect(status.sources.find((s) => s.source.id === source.id)).toMatchObject({ items: 4, indexed: 3, pending: 0, errors: 0, state: 'idle' })
    expect(status.embedder).toEqual({ modelId: 'fake-hashed-bow-768', ready: true })
    if (process.platform !== 'win32') expect(statSync(w.dataDir).mode & 0o777).toBe(0o700)

    // Content, with provenance and the query echoed back.
    const res = await engine.search({ query: 'tomatoes sun' })
    expect(res.query).toBe('tomatoes sun')
    expect(res.hits[0]).toMatchObject({ title: 'garden.md', kind: 'text', matched: expect.arrayContaining(['keyword']) })
    expect(res.hits[0]!.snippet).toContain('\u0001Tomatoes\u0002')
    expect(res.hits[0]!.provenance).toMatchObject({ sourceName: 'Corpus', folder: 'notes', online: true, absolutePath: join(w.corpus, 'notes/garden.md') })
    // Name, including a meta_only file.
    expect(await titles(engine, 'holiday')).toEqual(['holiday.jpg'])
    expect(await titles(engine, 'quarterly')).toEqual(['quarterly-budget.txt'])
    // Date phrase: only the 2023 files.
    const dated = await engine.search({ query: 'budget in march 2023' })
    expect(dated.parsed.chips.map((c) => c.label)).toEqual(['March 2023'])
    expect(dated.hits.map((h) => h.title)).toEqual(['quarterly-budget.txt'])
    // Kind word: CSV counts as a spreadsheet.
    const sheets = await engine.search({ query: 'roof spreadsheet' })
    expect(sheets.parsed.filters.kinds).toEqual(['spreadsheet'])
    expect(sheets.hits.map((h) => h.title)).toEqual(['invoices.csv'])
    // Context: "budget" matches both sources; the context narrows to one.
    expect(await titles(engine, 'budget')).toEqual(['old-budget.txt', 'quarterly-budget.txt'])
    const ctx = await engine.saveContext({ name: 'Work', sourceIds: [source.id] })
    expect(await engine.listContexts()).toEqual([ctx])
    expect(await titles(engine, 'budget in Work')).toEqual(['quarterly-budget.txt'])
    expect(await titles(engine, 'budget in Backup')).toEqual(['old-budget.txt'])
    // Caller filters narrow but never widen.
    expect(await titles(engine, 'budget in Backup', { sourceIds: [source.id] })).toEqual([])
    expect(await titles(engine, 'budget', { sourceIds: [backup.id] })).toEqual(['old-budget.txt'])
    // Empty text with a filter lists the filtered items, newest first.
    expect((await engine.search({ query: 'spreadsheet' })).hits.map((h) => h.title)).toEqual(['invoices.csv'])

    const text = await engine.getItemText({ itemId: res.hits[0]!.itemId })
    expect(text.text).toBe('# Garden\n\nTomatoes need full sun and regular watering.')
    expect(text.provenance.sourceName).toBe('Corpus')
    expect((await engine.getItemText({ itemId: res.hits[0]!.itemId, maxChars: 8 })).truncated).toBe(true)
  })

  test.skipIf(process.platform !== 'darwin' || !existsSync(join(nativeDir(), 'ocr-helper')))('a picture and a video have a small picture to show, other files none', async () => {
    const w = workspace()
    const fixtures = join(import.meta.dir, '..', 'test-fixtures')
    copyFileSync(join(fixtures, 'sample-picture.jpg'), join(w.corpus, 'harbour-scan.jpg'))
    copyFileSync(join(fixtures, 'sample-film.mp4'), join(w.corpus, 'harbour-walk.mp4'))
    w.write(join(w.corpus, 'harbour-notes.txt'), 'the harbour at dawn')
    const engine = await start(w.dataDir, w.volumes)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)
    const hits = (await engine.search({ query: 'harbour', limit: 10 })).hits
    const id = (title: string) => hits.find((h) => h.title === title)!.itemId

    const picture = await engine.thumbnail({ itemId: id('harbour-scan.jpg') })
    expect(picture!.path).toStartWith(join(w.dataDir, 'thumbs'))
    expect(statSync(picture!.path).size).toBeLessThan(20_000)
    const frame = await engine.thumbnail({ itemId: id('harbour-walk.mp4'), second: 5 })
    expect(frame!.path).toEndWith('-5.bmp')
    expect(await engine.thumbnail({ itemId: id('harbour-notes.txt') })).toBeNull()
    expect(await engine.thumbnail({ itemId: 99_999 })).toBeNull()
  })

  const isJpeg = (path: string) => readFileSync(path).subarray(0, 2).toString('hex') === 'ffd8'
  const soon = async (what: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 1500 && !(await what()); i++) await Bun.sleep(10)
    expect(await what()).toBe(true)
  }

  test.skipIf(process.platform !== 'darwin' || !existsSync(join(nativeDir(), 'ocr-helper')))('a picture and a video on a drive that is unplugged show the small picture kept of them', async () => {
    const w = workspace()
    const fixtures = join(import.meta.dir, '..', 'test-fixtures')
    copyFileSync(join(fixtures, 'sample-picture.jpg'), join(w.backup, 'harbour-scan.jpg'))
    copyFileSync(join(fixtures, 'sample-film.mp4'), join(w.backup, 'harbour-walk.mp4'))
    w.write(join(w.backup, 'harbour-notes.txt'), 'the harbour at dawn')
    copyFileSync(join(fixtures, 'sample-picture.jpg'), join(w.corpus, 'harbour-inside.jpg'))
    const first = await start(w.dataDir, w.volumes)
    await first.addFolder({ path: w.backup })
    await first.addFolder({ path: w.corpus })
    await settled(first)
    const hits = (await first.search({ query: 'harbour', limit: 10 })).hits
    const id = (title: string) => hits.find((h) => h.title === title)!.itemId
    // Kept a little after the files are indexed, and only of those on the drive that can be unplugged.
    const kept = () => {
      const store = openStore(join(w.dataDir, 'index.db'), { readonly: true })
      try {
        return ['harbour-scan.jpg', 'harbour-walk.mp4', 'harbour-inside.jpg'].map((t) => store.thumb(id(t))?.data.length ?? null)
      } finally {
        store.close()
      }
    }
    await soon(() => kept().slice(0, 2).every((n) => n !== null))
    expect(kept()[0]).toBeGreaterThan(1000)
    expect(kept()[0]).toBeLessThan(40_000)
    expect(kept()[1]).toBeLessThan(40_000)
    expect(kept()[2]).toBeNull()

    w.volumes.emit({ type: 'unmount', mountPoint: w.ext })
    // The directory of small pictures is emptied when the daemon starts; what was kept is in the index.
    for (const again of [false, true]) {
      if (again) await first.shutdown()
      const engine = again ? await start(w.dataDir, w.volumes) : first
      const picture = await engine.thumbnail({ itemId: id('harbour-scan.jpg'), large: true })
      expect(picture!.path).toStartWith(join(w.dataDir, 'thumbs', 'kept-'))
      expect(isJpeg(picture!.path)).toBe(true)
      expect(isJpeg((await engine.thumbnail({ itemId: id('harbour-walk.mp4'), second: 5 }))!.path)).toBe(true)
      expect(await engine.thumbnail({ itemId: id('harbour-notes.txt') })).toBeNull()
    }
  }, 30_000)

  test.skipIf(process.platform !== 'darwin' || !existsSync(join(nativeDir(), 'ocr-helper')))('a picture on another device is sent by it and kept for when it is away', async () => {
    const [a, b] = [workspace(), workspace()]
    const fixtures = join(import.meta.dir, '..', 'test-fixtures')
    a.write(join(a.corpus, 'shared/harbour-notes.txt'), 'the harbour at dawn')
    copyFileSync(join(fixtures, 'sample-picture.jpg'), join(a.corpus, 'shared/harbour-scan.jpg'))
    mkdirSync(join(a.corpus, 'private'))
    copyFileSync(join(fixtures, 'sample-picture.jpg'), join(a.corpus, 'private/harbour-own.jpg'))
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes)]
    const shared = await ea.addFolder({ path: join(a.corpus, 'shared') })
    await ea.addFolder({ path: join(a.corpus, 'private') })
    await settled(ea)
    await letIn(eb, ea)
    await ea.setShared({ sourceIds: [shared.id] })
    await soon(async () => (await eb.p2pStatus()).peers[0]!.files === 2)
    const hits = (await eb.search({ query: 'harbour', limit: 10 })).hits
    const scan = hits.find((h) => h.title === 'harbour-scan.jpg')!
    const device = scan.provenance.device!.id

    // Asked for a first answer, it asks no device: the files are found by name in the copy it keeps, as of a
    // device that is connected, and the answer says one was left out.
    const first = await eb.search({ query: 'harbour', limit: 10, live: false })
    expect(first.hits.map((h) => h.title).sort()).toEqual(hits.map((h) => h.title).sort())
    expect(first.hits.every((h) => h.provenance.online && h.matched.join() === 'name')).toBe(true)
    expect(first.unasked).toBe(true)
    expect((await eb.search({ query: 'harbour', limit: 10, live: false, local: true })).unasked).toBeUndefined()

    const sent = await eb.thumbnail({ itemId: scan.itemId, device })
    expect(sent!.path).toStartWith(join(b.dataDir, 'thumbs'))
    expect(isJpeg(sent!.path)).toBe(true)
    expect(await eb.thumbnail({ itemId: hits.find((h) => h.title === 'harbour-notes.txt')!.itemId, device })).toBeNull()
    // A file the device does not share has no picture for the asking.
    const own = (await ea.search({ query: 'harbour own', limit: 10, local: true })).hits.find((h) => h.title === 'harbour-own.jpg')!
    expect(await eb.thumbnail({ itemId: own.itemId, device })).toBeNull()

    await ea.shutdown()
    await soon(async () => !(await eb.p2pStatus()).peers[0]!.connected)
    rmSync(sent!.path)
    const later = await eb.thumbnail({ itemId: scan.itemId, device })
    expect(isJpeg(later!.path)).toBe(true)
  }, 60_000)

  test('the status says why sharing could not start', async () => {
    const a = workspace()
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: true, relay: false, name: 'Laptop' } }, a.dataDir)
    // What a build that kept the key in the system's store leaves for one that cannot use it.
    writeFileSync(join(a.dataDir, 'p2p.key'), 'keychain')
    const e = await start(a.dataDir, a.volumes, undefined, undefined, { secrets: null })
    await soon(async () => (await e.p2pStatus()).error !== undefined)
    expect(await e.p2pStatus()).toMatchObject({ enabled: true, id: null, error: 'the device key is in the system keychain, which this build does not use' })
  })

  test('a device about to be searched has the others start their query models', async () => {
    const [a, b] = [workspace(), workspace()]
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    let warmed = 0
    const theirs = Object.assign(new FakeEmbedder(), { warm: () => void warmed++ })
    const [ea, eb] = [await start(a.dataDir, a.volumes, theirs), await start(b.dataDir, b.volumes)]
    await letIn(eb, ea)
    await soon(async () => (await eb.p2pStatus()).peers[0]!.connected)
    const before = warmed
    await eb.warm()
    await soon(() => warmed === before + 1)
  }, 30_000)

  test('what another device shares is said to have changed when the number of files moves, not at every change', async () => {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'app.log'), 'one line')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const lines: string[] = []
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes, undefined, undefined, { log: (line) => void lines.push(line) })]
    const shared = await ea.addFolder({ path: a.corpus })
    await settled(ea)
    await letIn(eb, ea)
    await ea.setShared({ sourceIds: [shared.id] })
    await soon(async () => (await eb.p2pStatus()).peers[0]!.files === 1)
    const said = () => lines.filter((l) => l.includes('shares has changed')).map((l) => l.replace(/^.*changed: /, ''))
    // The line is written just after the number is there to read.
    await soon(() => said().length > 0)
    expect(said()).toEqual(['1 files now'])

    // The file is written again: the copy follows, and nothing is said.
    a.write(join(a.corpus, 'app.log'), 'one line\nand another, much longer than the first', new Date('2031-01-01T00:00:00Z'))
    await ea.rescanSource({ id: shared.id })
    await settled(ea)
    await ea.setShared({ sourceIds: [shared.id] })
    await soon(async () => (await eb.search({ query: 'app', limit: 5 })).hits.some((h) => h.title === 'app.log' && h.mtime === Date.parse('2031-01-01T00:00:00Z') / 1000))
    expect(said()).toEqual(['1 files now'])

    a.write(join(a.corpus, 'second.log'), 'another file')
    await ea.rescanSource({ id: shared.id })
    await settled(ea)
    await ea.setShared({ sourceIds: [shared.id] })
    await soon(() => said().length === 2)
    expect(said()).toEqual(['1 files now', '2 files now'])
  }, 60_000)

  test.skipIf(process.platform === 'win32' || existsSync(join(nativeDir(), 'ocr-helper')))('a device with no decoder yet is asked for its picture again once it has one', async () => {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'harbour-scan.jpg'), 'x'.repeat(20_000))
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes)]
    const shared = await ea.addFolder({ path: a.corpus })
    await settled(ea)
    await letIn(eb, ea)
    await ea.setShared({ sourceIds: [shared.id] })
    await soon(async () => (await eb.p2pStatus()).peers[0]!.files === 1)
    const scan = (await eb.search({ query: 'harbour', limit: 10 })).hits.find((h) => h.title === 'harbour-scan.jpg')!
    const device = scan.provenance.device!.id

    expect(await eb.thumbnail({ itemId: scan.itemId, device })).toBeNull()
    // The decoder arrives: one that answers with a JPEG whatever it is given.
    const ffmpeg = ffmpegPath(join(a.dataDir, 'models'))
    mkdirSync(dirname(ffmpeg), { recursive: true })
    writeFileSync(ffmpeg, "#!/bin/sh\nprintf '\\377\\330\\377\\331'\n", { mode: 0o755 })
    expect(isJpeg((await eb.thumbnail({ itemId: scan.itemId, device }))!.path)).toBe(true)
  }, 60_000)

  test('a kind word keeps its chip when pictures show the rest of the query, and is dropped when a document has it', async () => {
    const w = workspace()
    // What each photo shows, which the fake picture model puts at cosine 0.8 to a query of those words. A query of
    // one word would reach only 0.5: vectors are kept as 8-bit integers, which cut a component at 0.5.
    const shows = new Map([
      ['IMG_0001.jpg', 'giraffe eating acacia leaves'],
      ['IMG_0002.jpg', 'beach umbrella'],
    ])
    for (const [name] of shows) w.write(join(w.corpus, 'photos', name), 'x'.repeat(20_000))
    w.write(join(w.corpus, 'giraffe-feeding.txt'), 'the giraffe feeding times at the zoo')
    w.write(join(w.corpus, 'recording consent form.txt'), 'I agree that the interview may be recorded and kept.')
    writeSettings({ mcp: { enabled: false }, indexing: { pictures: true } }, w.dataDir)
    const other = hashEmbed('zzzunrelated')
    const sight = (what: string) => hashEmbed(what).map((x, i) => 0.8 * x + 0.6 * other[i]!)
    const embedder = Object.assign(new FakeEmbedder(), { embedPictures: async (images: Uint8Array[]) => images.map((b) => sight(new TextDecoder().decode(b))) })
    const text = createExtractor()
    const extractor: Extractor = {
      pictureExts: new Set(['jpg']),
      extract: async (abs, c, x) => (c.mode === 'picture' ? { text: '', picture: new TextEncoder().encode(shows.get(basename(abs))!), ocrPages: 0, truncated: false } : text.extract(abs, c, x)),
      close: () => text.close(),
    }
    const engine = await createEngine({ dataDir: w.dataDir, embedder, extractor, volumes: w.volumes, power: null, timeZone: 'UTC', log: () => {} })
    engines.push(engine)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)

    for (const mode of ['hybrid', 'keyword'] as const) {
      const photos = await engine.search({ query: 'giraffe eating acacia leaves photos', mode })
      expect(photos.parsed.chips.map((c) => c.kind)).toEqual(['kind'])
      expect(photos.parsed.dropped).toBeUndefined()
      expect(photos.hits.every((h) => h.kind === 'image')).toBe(true)
      if (mode === 'hybrid') expect(photos.hits[0]).toMatchObject({ title: 'IMG_0001.jpg', matchedIn: 'picture' })

      const form = await engine.search({ query: 'recording consent form', mode })
      expect(form.parsed.chips).toEqual([])
      expect(form.parsed.dropped?.map((c) => c.kind)).toEqual(['kind'])
      expect(form.hits[0]?.title).toBe('recording consent form.txt')
    }
  })

  test('picture, photo or image finds the videos a frame of which shows the rest of the query too, and no other videos', async () => {
    const w = workspace()
    // What each picture or frame shows, put by the fake picture model at cosine 0.8 to a query of those words. The
    // bodies differ, so no two files are one.
    const shows = new Map([
      ['IMG_0001.png', ['a giraffe eating leaves of acacia']],
      ['safari.mp4', ['dusty road at noon', 'a giraffe eating leaves of acacia']],
      ['giraffe eating acacia.mp4', ['empty parking lot', 'empty parking lot']],
    ])
    for (const [name] of shows) w.write(join(w.corpus, name), name.repeat(2_000))
    writeSettings({ mcp: { enabled: false }, indexing: { pictures: true, video: true } }, w.dataDir)
    const other = hashEmbed('zzzunrelated')
    const sight = (what: string) => hashEmbed(what).map((x, i) => 0.8 * x + 0.6 * other[i]!)
    const embedder = Object.assign(new FakeEmbedder(), {
      embedPictures: async (images: Uint8Array[]) => images.map((b) => sight(new TextDecoder().decode(b))),
      embedSounds: async (wavs: Uint8Array[]) => wavs.map(() => other),
    })
    const frames = (seen: string[]) =>
      async function* (from: number) {
        for (let i = from / 5; i < seen.length; i++) yield { start: i * 5, data: new TextEncoder().encode(seen[i]!) }
      }
    const text = createExtractor()
    const extractor: Extractor = {
      pictureExts: new Set(['png']),
      videoExts: new Set(['mp4']),
      extract: async (abs, c, x) => {
        const seen = shows.get(basename(abs))!
        if (c.mode === 'picture') return { text: '', picture: new TextEncoder().encode(seen[0]!), ocrPages: 0, truncated: false }
        if (c.mode === 'video') return { text: '', ocrPages: 0, truncated: false, frames: frames(seen), sound: frames(['hiss']) }
        return text.extract(abs, c, x)
      },
      close: () => text.close(),
    }
    const engine = await createEngine({ dataDir: w.dataDir, embedder, extractor, volumes: w.volumes, power: null, timeZone: 'UTC', log: () => {} })
    engines.push(engine)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)

    // Without the word, the video named for it is found too.
    expect((await engine.search({ query: 'a giraffe eating leaves of acacia', mode: 'hybrid' })).hits.map((h) => h.title).sort()).toEqual(['IMG_0001.png', 'giraffe eating acacia.mp4', 'safari.mp4'])
    const picture = await engine.search({ query: 'a picture of a giraffe eating leaves of acacia', mode: 'hybrid' })
    expect(picture.parsed.frames).toBe(true)
    expect(picture.hits.map((h) => h.title).sort()).toEqual(['IMG_0001.png', 'safari.mp4'])
    expect(picture.hits.find((h) => h.kind === 'video')).toMatchObject({ title: 'safari.mp4', matchedIn: 'picture', loc: { second: 5 } })

    for (const query of ['screenshot a giraffe eating leaves of acacia', 'type:image a giraffe eating leaves of acacia']) {
      expect((await engine.search({ query, mode: 'hybrid' })).hits.map((h) => h.title)).toEqual(['IMG_0001.png'])
    }
    const keyword = await engine.search({ query: 'a picture of a giraffe eating leaves of acacia', mode: 'keyword' })
    expect(keyword.parsed.chips.map((c) => c.kind)).toEqual(['kind'])
    expect(keyword.hits.filter((h) => h.kind === 'video')).toEqual([])
  })

  test('follows modifications, renames and deletions through the live watcher, and removes a source', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'a.txt'), 'the first draft mentions zebras')
    w.write(join(w.corpus, 'b.txt'), 'giraffes are tall')
    const engine = await start(w.dataDir, w.volumes)
    const source = await engine.addFolder({ path: w.corpus })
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
    const source = await engine.addFolder({ path: w.corpus, name: 'Corpus' })
    await engine.addFolder({ path: w.backup, name: 'Backup' })
    await settled(engine)
    expect(await titles(engine, 'pangolins')).toEqual(['kept.md', 'notes.md', 'notes.md'])

    await engine.setSourceIgnore({ id: source.id, patterns: [' Codex/** ', 'Codex/**'] })
    await eventually(engine, 'pangolins', (t) => t.length === 2)
    const hits = (await engine.search({ query: 'pangolins', limit: 10 })).hits
    expect(hits.map((h) => h.provenance.sourceName).sort()).toEqual(['Backup', 'Corpus'])
    expect((await engine.status()).sources.find((s) => s.source.id === source.id)!.source.config).toMatchObject({ excludeGlobs: ['Codex/**'] })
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

  test('the folders of a source read although they look like a dataset are kept with it, as the user names them', async () => {
    const w = workspace()
    const first = await start(w.dataDir, w.volumes)
    const source = await first.addFolder({ path: w.corpus, name: 'Corpus' })
    await first.setSourceReadAnyway({ id: source.id, folders: [' Downloads/coco/ ', './Downloads/coco', 'Data'] })
    await settled(first)
    await first.shutdown()
    engines.splice(engines.indexOf(first), 1)
    const engine = await start(w.dataDir, w.volumes)
    expect((await engine.status()).sources[0]!.source.config).toEqual({ includeCode: false, excludeGlobs: [], readAnyway: ['Downloads/coco', 'Data'] })
    await expect(engine.setSourceReadAnyway({ id: 99, folders: [] })).rejects.toThrow('no source')
    for (const folders of [[''], ['/'], ['./'], ['/Users/me/coco']]) await expect(engine.setSourceReadAnyway({ id: source.id, folders })).rejects.toThrow('relative to its root')
  })

  test('pause and resume persist in settings', async () => {
    const w = workspace()
    const engine = await start(w.dataDir, w.volumes)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)
    await engine.setPaused({ paused: true })
    expect(JSON.parse(readFileSync(join(w.dataDir, 'settings.json'), 'utf8')).paused).toBe(true)
    w.write(join(w.corpus, 'later.txt'), 'pelicans gather at dawn')
    // The watcher still catalogues the file by name, but its content waits.
    await eventually(engine, 'later', (t) => t.join() === 'later.txt')
    await Bun.sleep(300)
    expect(await titles(engine, 'pelicans')).toEqual([])
    const paused = await engine.status()
    expect(paused.indexing.paused).toBe(true)
    expect(paused.sources[0]!.state).toBe('paused')

    await engine.setPaused({ paused: false })
    await eventually(engine, 'pelicans', (t) => t.join() === 'later.txt')
  })

  test('state persists across a restart; a paused engine stays paused', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'kept.txt'), 'walruses sunbathe on the ice')
    const first = await start(w.dataDir, w.volumes)
    const source = await first.addFolder({ path: w.corpus, name: 'Kept' })
    await first.saveContext({ name: 'Arctic', sourceIds: [source.id] })
    await settled(first)
    await first.setPaused({ paused: true })
    await first.shutdown()
    engines.splice(engines.indexOf(first), 1)

    const embedder = new FakeEmbedder()
    const second = await start(w.dataDir, w.volumes, embedder)
    const status = await second.status()
    expect(status.indexing.paused).toBe(true)
    expect(status.sources.map((s) => s.source.name)).toEqual(['Kept'])
    expect(status.stats.indexed).toBe(1)
    expect(await titles(second, 'walruses in Arctic')).toEqual(['kept.txt'])
    await second.setPaused({ paused: false })
    await settled(second)
    // Unchanged files are not embedded again.
    expect((await second.status()).stats.chunks).toBe(1)
  })

  test('a model change re-embeds every item instead of mixing vectors', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'one.txt'), 'herons fish in shallow water')
    w.write(join(w.corpus, 'two.txt'), 'kingfishers dive for fish')
    const first = await start(w.dataDir, w.volumes)
    await first.addFolder({ path: w.corpus })
    await settled(first)
    await first.shutdown()
    engines.splice(engines.indexOf(first), 1)

    class OtherModel extends FakeEmbedder {
      override readonly modelId = 'other-model'
      documents = 0
      override async embedDocuments(inputs: Parameters<FakeEmbedder['embedDocuments']>[0]) {
        this.documents += inputs.length
        return super.embedDocuments(inputs)
      }
    }
    const other = new OtherModel()
    const second = await start(w.dataDir, w.volumes, other)
    const s = await settled(second)
    expect(s.embedder.modelId).toBe('other-model')
    expect(s.stats).toMatchObject({ indexed: 2, pending: 0, chunks: 2 })
    expect(other.documents).toBe(2)
    expect(await titles(second, 'fish')).toEqual(['one.txt', 'two.txt'])
  })

  test('an unmounted volume keeps its items searchable, flagged offline', async () => {
    const w = workspace()
    w.write(join(w.backup, 'tapes.txt'), 'the reel-to-reel tapes of 1974')
    const engine = await start(w.dataDir, w.volumes)
    const events: EngineEvent[] = []
    engine.subscribe((e) => events.push(e))
    await engine.addFolder({ path: w.backup, name: 'Tapes' })
    await settled(engine)

    w.volumes.emit({ type: 'unmount', mountPoint: w.ext })
    const res = await engine.search({ query: 'reel tapes' })
    expect(res.hits.map((h) => h.title)).toEqual(['tapes.txt'])
    expect(res.hits[0]!.provenance).toMatchObject({ online: false, absolutePath: null, volumeName: 'EXT' })
    expect(await titles(engine, 'tapes', { includeOffline: false })).toEqual([])
    const status = await engine.status()
    expect(status.sources[0]).toMatchObject({ state: 'offline', items: 1, indexed: 1 })
    expect(events.some((e) => e.type === 'volume' && e.volume.uuid === 'EXT' && !e.volume.online)).toBe(true)

    w.volumes.emit({ type: 'mount', volume: { ...fakeVolume('EXT', w.ext), isExternal: true, isRemovable: true } })
    expect((await engine.search({ query: 'tapes' })).hits[0]!.provenance.absolutePath).toBe(join(w.backup, 'tapes.txt'))
  })

  test('status events are throttled', async () => {
    const w = workspace()
    for (let i = 0; i < 60; i++) w.write(join(w.corpus, `f${i}.txt`), `file number ${i} about otters`)
    const engine = await start(w.dataDir, w.volumes)
    const at: number[] = []
    engine.subscribe((e) => e.type === 'status' && at.push(Date.now()))
    await engine.addFolder({ path: w.corpus })
    await settled(engine)
    await Bun.sleep(400)
    expect(at.length).toBeGreaterThan(0)
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(250)
  })

  test('search falls back to keyword results when the embedder fails', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'x.txt'), 'quokkas smile')
    const embedder = new FakeEmbedder()
    const engine = await start(w.dataDir, w.volumes, embedder)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)
    embedder.fail = true
    const res = await engine.search({ query: 'quokkas' })
    expect(res.keywordOnly).toBe(true)
    expect(res.hits.map((h) => h.title)).toEqual(['x.txt'])
  })

  test('shutdown leaves a checkpointed database', async () => {
    const w = workspace()
    const engine = await start(w.dataDir, w.volumes)
    await engine.shutdown()
    engines.splice(engines.indexOf(engine), 1)
    expect(existsSync(join(w.dataDir, 'index.db'))).toBe(true)
    const wal = join(w.dataDir, 'index.db-wal')
    expect(existsSync(wal) ? statSync(wal).size : 0).toBe(0)
  })

  // Windows has no file modes: the data folder is under the user's profile, which is the user's own.
  test.skipIf(process.platform === 'win32')('an existing data dir is tightened to 0700 and the files created in it are private', async () => {
    const w = workspace()
    mkdirSync(w.dataDir, { recursive: true, mode: 0o755 })
    chmodSync(w.dataDir, 0o755)
    const engine = await start(w.dataDir, w.volumes)
    if (process.platform !== 'win32') expect(statSync(w.dataDir).mode & 0o777).toBe(0o700)
    expect(statSync(join(w.dataDir, 'index.db')).mode & 0o777).toBe(0o600)
    await engine.shutdown()
    engines.splice(engines.indexOf(engine), 1)
  })

  test('removing a source or context drops it from the MCP allow-list', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'a', 'one.txt'), 'alpha notes')
    w.write(join(w.corpus, 'b', 'two.txt'), 'beta notes')
    const engine = await start(w.dataDir, w.volumes)
    const a = await engine.addFolder({ path: join(w.corpus, 'a'), name: 'Alpha' })
    const b = await engine.addFolder({ path: join(w.corpus, 'b'), name: 'Beta' })
    const ctx = await engine.saveContext({ name: 'Both', sourceIds: [a.id, b.id] })
    writeFileSync(join(w.dataDir, 'settings.json'), JSON.stringify({ mcp: { enabled: true, allowedSourceIds: [a.id, b.id], allowedContextIds: [ctx.id] } }))
    await engine.removeContext({ id: ctx.id })
    await engine.removeSource({ id: a.id })
    const mcp = JSON.parse(readFileSync(join(w.dataDir, 'settings.json'), 'utf8')).mcp
    expect(mcp.allowedSourceIds).toEqual([b.id])
    expect(mcp.allowedContextIds).toEqual([])
    // A folder added afterwards never inherits the removed id.
    const c = await engine.addFolder({ path: join(w.corpus, 'a'), name: 'Again' })
    expect(c.id).not.toBe(a.id)
  })

  test('a scoped search resolves only names inside the caller filters', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'a', 'one.txt'), 'alpha notes')
    w.write(join(w.corpus, 'b', 'two.txt'), 'beta notes')
    const engine = await start(w.dataDir, w.volumes)
    const a = await engine.addFolder({ path: join(w.corpus, 'a'), name: 'Alpha' })
    await engine.addFolder({ path: join(w.corpus, 'b'), name: 'Private' })
    await settled(engine)
    const open = await engine.search({ query: 'notes in private' })
    expect(open.parsed.chips.map((c) => c.kind)).toContain('source')
    const scoped = await engine.search({ query: 'notes in private', filters: { sourceIds: [a.id] }, scopeVocabulary: true })
    expect(scoped.parsed.chips).toEqual([])
    expect(scoped.hits.every((h) => h.provenance.sourceId === a.id)).toBe(true)
    const status = await engine.status()
    expect(status.sources.every((s) => typeof s.metaOnly === 'number')).toBe(true)
  })

  test('a malformed settings.json is logged and indexing runs unpaused', async () => {
    const w = workspace()
    mkdirSync(w.dataDir, { recursive: true })
    writeFileSync(join(w.dataDir, 'settings.json'), '{"paused": tru')
    const logs: string[] = []
    const engine = await createEngine({ dataDir: w.dataDir, embedder: new FakeEmbedder(), volumes: w.volumes, power: null, timeZone: 'UTC', log: (l) => logs.push(l) })
    engines.push(engine)
    expect((await engine.status()).indexing.paused).toBe(false)
    expect(logs.some((l) => l.startsWith('ignoring settings:') && l.includes('settings.json'))).toBe(true)
  })

  test('an embedder outage shows as paused with the embedder not ready, and resume retries at once', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'otters.txt'), 'otters hold hands while they sleep')
    const embedder = new ScriptedEmbedder()
    embedder.unavailable = 'llama-server not healthy after 60000 ms'
    const engine = await start(w.dataDir, w.volumes, embedder as unknown as FakeEmbedder)
    await engine.addFolder({ path: w.corpus })
    const end = Date.now() + 5000
    while (!(await engine.status()).indexing.paused && Date.now() < end) await Bun.sleep(20)
    const down = await engine.status()
    expect(down.indexing.paused).toBe(true)
    expect(down.embedder.ready).toBe(false)
    expect(down.stats).toMatchObject({ pending: 1, errors: 0 })

    embedder.unavailable = null
    await engine.setPaused({ paused: false })
    const up = await settled(engine)
    expect(up.stats).toMatchObject({ indexed: 1, errors: 0 })
    expect(up.embedder.ready).toBe(true)
  })

  test('a long file is indexed in two passes and ends up complete', async () => {
    const w = workspace()
    const para = (i: number) => `Paragraph ${i} of the long field report covers rainfall, soil and harvest figures in detail. `.repeat(8)
    const body = Array.from({ length: 400 }, (_, i) => para(i)).join('\n\n')
    w.write(join(w.corpus, 'field-report.md'), `${body}\n\nThe closing appendix mentions zymurgy.`)
    for (let i = 0; i < 5; i++) w.write(join(w.corpus, `note-${i}.md`), `Short note ${i} about irrigation.`)
    const embedder = new FakeEmbedder()
    let embedded = 0
    const embedDocuments = embedder.embedDocuments.bind(embedder)
    embedder.embedDocuments = (inputs) => {
      embedded += inputs.length
      return embedDocuments(inputs)
    }
    const engine = await start(w.dataDir, w.volumes, embedder)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)
    const hit = (await engine.search({ query: 'zymurgy', limit: 5, mode: 'keyword' })).hits[0]!
    expect(hit.title).toBe('field-report.md')
    const { item } = await engine.getItemText({ itemId: hit.itemId, maxChars: 10 })
    expect(item.state).toBe('indexed')
    expect(item.error ?? null).toBeNull()
    expect(item.contentHash?.length).toBeGreaterThan(0)
    // The second pass takes the vectors of the 64 passages the first one embedded.
    const { stats } = await engine.status()
    expect(embedded).toBe(stats.chunks)
  })

  test('a file opened from a search ranks first for that search, for this user only', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'a/rental agreement draft.md'), 'Rental agreement draft for the flat, with the deposit and the notice period.')
    w.write(join(w.corpus, 'b/rental agreement signed.md'), 'Rental agreement as signed for the flat, with the deposit and the notice period.')
    w.write(join(w.corpus, 'c/rental agreement notes.md'), 'Rental agreement notes for the flat: the deposit and the notice period.')
    const engine = await start(w.dataDir, w.volumes)
    await engine.addFolder({ path: w.corpus })
    await settled(engine)
    const find = async (query: string, personal: boolean) => (await engine.search({ query, limit: 5, local: true, personal })).hits
    const before = await find('rental agreement', true)
    const last = before.at(-1)!
    expect(before).toHaveLength(3)

    await engine.recordOpen({ query: 'rental agreement', itemId: last.itemId, rank: 3 })
    expect((await engine.history({})).opens).toBe(1)
    expect((await find('rental agreement', true))[0]!.itemId).toBe(last.itemId)
    // Also while the same search is still being typed.
    expect((await find('rental agr', true))[0]!.itemId).toBe(last.itemId)
    // Another device or the MCP server does not search as this user: the order is as it was.
    expect((await find('rental agreement', false)).map((h) => h.itemId)).toEqual(before.map((h) => h.itemId))

    // What was opened is listed, each file once, newest first.
    await engine.recordOpen({ query: 'rental', itemId: before[0]!.itemId, rank: 2 })
    await engine.recordOpen({ query: 'rental agreement', itemId: last.itemId, rank: 1 })
    const recent = await engine.recentOpens({})
    expect(recent.map((h) => h.itemId).sort()).toEqual([before[0]!.itemId, last.itemId].sort())
    expect(recent[0]).toMatchObject({ title: expect.any(String), snippet: '', provenance: { online: true } })
    // So are the searches they were opened from, each once whatever its case, as it was last typed.
    await engine.recordOpen({ query: ' Rental ', itemId: before[0]!.itemId, rank: 2 })
    expect(await engine.recentSearches({})).toEqual(['Rental', 'rental agreement'])
    expect(await engine.recentSearches({ limit: 1 })).toEqual(['Rental'])
    await engine.history({ clear: true })
    expect(await engine.recentSearches({})).toEqual([])
    await engine.recordOpen({ query: 'rental agreement', itemId: last.itemId, rank: 3 })

    // Off: nothing is recorded, listed or ranked by it; clear forgets what was.
    expect(await engine.history({ enabled: false })).toEqual({ enabled: false, opens: 1 })
    expect(await engine.recentOpens({})).toEqual([])
    expect(await engine.recentSearches({})).toEqual([])
    await engine.recordOpen({ query: 'rental agreement', itemId: before[0]!.itemId, rank: 1 })
    expect((await find('rental agreement', true)).map((h) => h.itemId)).toEqual(before.map((h) => h.itemId))
    expect(await engine.history({ enabled: true, clear: true })).toEqual({ enabled: true, opens: 0 })
  })

  test('a passage the index already holds is not embedded again', async () => {
    const w = workspace()
    const para = (i: number) => `Section ${i} of the handbook explains the leave policy, the notice period and the travel rules. `.repeat(10)
    const body = (edit = '') => Array.from({ length: 12 }, (_, i) => (i === 7 ? para(i) + edit : para(i))).join('\n\n')
    w.write(join(w.corpus, 'hr/handbook.md'), body())
    const embedder = new FakeEmbedder()
    let embedded = 0
    const embedDocuments = embedder.embedDocuments.bind(embedder)
    embedder.embedDocuments = (inputs) => {
      embedded += inputs.length
      return embedDocuments(inputs)
    }
    const engine = await start(w.dataDir, w.volumes, embedder)
    await engine.addFolder({ path: w.corpus })
    const first = (await settled(engine)).stats.chunks
    expect(embedded).toBe(first)

    // A copy under the same name: nothing to embed, and it is found like the original.
    w.write(join(w.corpus, 'archive/handbook.md'), body())
    for (let i = 0; i < 1000 && (await engine.status()).stats.chunks < 2 * first; i++) await Bun.sleep(10)
    await settled(engine)
    expect(embedded).toBe(first)
    expect((await engine.status()).stats.chunks).toBe(2 * first)
    expect((await engine.search({ query: 'handbook leave policy', limit: 5 })).hits[0]!.copies).toBe(1)

    // An edit to one section: only the passages it touches.
    w.write(join(w.corpus, 'hr/handbook.md'), body('The sabbatical clause is new.'))
    await eventually(engine, 'sabbatical', (t) => t.length === 1)
    await settled(engine)
    expect(embedded - first).toBeGreaterThan(0)
    expect(embedded - first).toBeLessThanOrEqual(2)
  }, 30_000)

  test('a folder that becomes a code project drops its build output from the index on the next scan', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'app/dist/changelog.md'), 'Quartz release notes.')
    w.write(join(w.corpus, 'app/guide.md'), 'Quartz user guide.')
    const engine = await start(w.dataDir, w.volumes)
    const source = await engine.addFolder({ path: w.corpus })
    await settled(engine)
    expect(await titles(engine, 'quartz')).toEqual(['changelog.md', 'guide.md'])
    w.write(join(w.corpus, 'app/package.json'), '{}')
    await engine.rescanSource({ id: source.id })
    await eventually(engine, 'quartz', (t) => t.length === 1)
    expect(await titles(engine, 'quartz')).toEqual(['guide.md'])
  })

  test('devices in a group answer each other\'s searches; a removed device gets nothing and can join again', async () => {
    const [a, b, c] = [workspace(), workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln.')
    b.write(join(b.corpus, 'glaze-recipes.md'), 'Celadon glaze recipe for the stoneware kiln.')
    c.write(join(c.corpus, 'clay-order.md'), 'Order of clay for the stoneware kiln.')
    // relay: false keeps the test off the public relays and discovery servers.
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, c.dataDir)
    const [ea, eb, ec] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes), await start(c.dataDir, c.volumes)]
    for (const [e, w] of [[ea, a], [eb, b], [ec, c]] as const) {
      await e.setShared({ sourceIds: [(await e.addFolder({ path: w.corpus })).id] })
      await settled(e)
    }
    const until = async (what: () => Promise<boolean>) => {
      for (let i = 0; i < 1000 && !(await what()); i++) await Bun.sleep(10)
      expect(await what()).toBe(true)
    }
    const connected = async (e: typeof ea) => (await e.p2pStatus()).peers.filter((p) => p.connected).map((p) => p.name).sort()
    const found = async (e: typeof ea, local = false) => (await e.search({ query: 'stoneware kiln', limit: 10, local })).hits.map((h) => h.title).sort()
    expect((await ea.p2pStatus()).enabled).toBe(false)

    const { invite } = await ea.peerInvite()
    // The laptop asks, and nothing is given to it until the user of the studio Mac lets it in. Both show the same
    // six digits meanwhile.
    const asked = eb.peerJoin({ invite })
    await until(async () => (await ea.p2pStatus()).asking !== null && (await eb.p2pStatus()).joining !== null)
    const [asking, joining] = [(await ea.p2pStatus()).asking!, (await eb.p2pStatus()).joining!]
    expect(asking).toMatchObject({ name: 'Laptop', code: joining.code })
    expect(joining).toMatchObject({ name: 'Studio Mac', code: expect.stringMatching(/^\d{3} \d{3}$/) })
    expect(notices.at(-1)).toBe(`Laptop asks to join your devices. Allow it in Trove's settings if it shows ${asking.code}.`)
    expect((await ea.p2pStatus()).peers).toEqual([])
    expect(await found(eb)).toEqual(['glaze-recipes.md'])
    // A second device with the same invite is told it was used, and is left with sharing off.
    await expect(ec.peerJoin({ invite })).rejects.toThrow(/used by another device/)
    expect((await ec.p2pStatus()).enabled).toBe(false)
    await ea.peerAnswer({ id: asking.id, approve: true })
    expect(await asked).toMatchObject({ name: 'Studio Mac' })
    expect((await ea.p2pStatus()).asking).toBeNull()
    expect((await eb.p2pStatus()).joining).toBeNull()
    // An invite works once.
    await expect(ec.peerJoin({ invite })).rejects.toThrow(/not valid/)
    expect((await ec.p2pStatus()).enabled).toBe(false)
    await expect(letIn(eb, ea)).rejects.toThrow(/already in a group/)

    const fromB = await eb.search({ query: 'stoneware kiln', limit: 10 })
    const remote = fromB.hits.find((h) => h.title === 'kiln-notes.md')!
    expect(remote.provenance.device?.name).toBe('Studio Mac')
    expect(remote.provenance.absolutePath).toBeNull()
    expect(fromB.hits.find((h) => h.title === 'glaze-recipes.md')!.provenance.device).toBeUndefined()
    expect(await found(ea, true)).toEqual(['kiln-notes.md'])

    // Any member can invite: the server joins through the laptop, and the studio Mac, which was not part of
    // that, learns of it and connects.
    expect(await letIn(ec, eb)).toMatchObject({ name: 'Laptop' })
    await until(async () => (await connected(ea)).join() === 'Laptop,Server' && (await connected(ec)).join() === 'Laptop,Studio Mac')
    expect(await found(ea)).toEqual(['clay-order.md', 'glaze-recipes.md', 'kiln-notes.md'])
    expect(await found(ec)).toEqual(['clay-order.md', 'glaze-recipes.md', 'kiln-notes.md'])
    // The studio Mac's user had no part in it, so they are told, and its list says who let the server in.
    expect(notices).toContain('Server joined your devices, allowed by Laptop.')
    expect(notices).not.toContain('Laptop joined your devices, allowed by Studio Mac.')
    expect((await ea.p2pStatus()).peers.map((p) => [p.name, p.added.map((d) => d.name)])).toEqual(expect.arrayContaining([['Laptop', ['Server']], ['Server', []]]))

    // A search can name the devices to ask; with filters of its own it asks none unless it does.
    const server = (await ea.p2pStatus()).peers.find((p) => p.name === 'Server')!.id
    expect((await ea.search({ query: 'stoneware kiln', limit: 10, devices: [{ id: server }] })).hits.map((h) => h.title).sort()).toEqual(['clay-order.md', 'kiln-notes.md'])
    const own = (await ea.status()).sources[0]!.source.id
    expect((await ea.search({ query: 'stoneware kiln', limit: 10, filters: { sourceIds: [own] } })).hits.map((h) => h.title)).toEqual(['kiln-notes.md'])
    expect((await ea.search({ query: 'stoneware kiln', limit: 10, filters: { sourceIds: [] }, devices: [{ id: server }] })).hits.map((h) => h.title)).toEqual(['clay-order.md'])

    // A fixed address moves the server to its port; the others are back in touch with it there.
    const address = `127.0.0.1:${20000 + Math.floor(Math.random() * 20000)}`
    await ec.setPeerAddress({ address })
    expect(await ec.p2pStatus()).toMatchObject({ address, enabled: true })
    await until(async () => (await connected(ea)).join() === 'Laptop,Server' && (await connected(eb)).join() === 'Server,Studio Mac')
    expect(await found(ea)).toEqual(['clay-order.md', 'glaze-recipes.md', 'kiln-notes.md'])
    await expect(ec.setPeerAddress({ address: 'server local' })).rejects.toThrow(/IPv4/)

    // Any member can remove: the server takes the laptop out, and the studio Mac drops it too.
    const laptop = (await ec.p2pStatus()).peers.find((p) => p.name === 'Laptop')!.id
    await ec.removePeer({ id: laptop })
    await until(async () => (await connected(ea)).join() === 'Server' && !(await eb.p2pStatus()).enabled)
    expect(await found(eb)).toEqual(['glaze-recipes.md'])
    expect(await found(ea)).toEqual(['clay-order.md', 'kiln-notes.md'])
    expect(notices.filter((n) => n === 'Laptop was removed from your devices.').length).toBe(1)

    // The laptop joins again, as a new device.
    await letIn(eb, ea)
    await until(async () => (await connected(ec)).join() === 'Laptop,Studio Mac' && (await connected(eb)).join() === 'Server,Studio Mac')
    expect((await ec.p2pStatus()).peers.find((p) => p.name === 'Laptop')!.id).not.toBe(laptop)
    expect(await found(eb)).toEqual(['clay-order.md', 'glaze-recipes.md', 'kiln-notes.md'])

    // A recovery code, made by the device that created the group. After it a member removes nobody: a stolen
    // laptop cannot take the others out, and the code takes it out, typed on any device and in any case.
    expect([(await ea.p2pStatus()).founder, (await eb.p2pStatus()).founder, (await ec.p2pStatus()).founder]).toEqual([true, false, false])
    await expect(eb.peerRecovery()).rejects.toThrow(/created the group/)
    const { code } = await ea.peerRecovery()
    expect(code).toMatch(/^([2-9A-Z]{5}-){4}[2-9A-Z]{5}$/)
    await expect(ea.peerRecovery()).rejects.toThrow(/already has/)
    await until(async () => (await eb.p2pStatus()).recovery && (await ec.p2pStatus()).recovery)
    const [stolen, serverId] = [(await ec.p2pStatus()).peers.find((p) => p.name === 'Laptop')!.id, (await eb.p2pStatus()).peers.find((p) => p.name === 'Server')!.id]
    await expect(eb.removePeer({ id: serverId })).rejects.toThrow(/recovery code/)
    await expect(eb.removePeer({ id: serverId, code: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' })).rejects.toThrow(/not the recovery code/)
    expect((await connected(ea)).join()).toBe('Laptop,Server')
    await ec.removePeer({ id: stolen, code: code.toLowerCase().replaceAll('-', ' ') })
    await until(async () => (await connected(ea)).join() === 'Server' && !(await eb.p2pStatus()).enabled)
    await letIn(eb, ec)
    await until(async () => (await connected(ec)).join() === 'Laptop,Studio Mac' && (await connected(eb)).join() === 'Server,Studio Mac')
    expect((await eb.p2pStatus()).recovery).toBe(true)

    // A device that leaves is gone for the others, and the group goes on without its founder.
    await ea.leaveGroup()
    expect((await ea.p2pStatus()).enabled).toBe(false)
    await until(async () => (await connected(eb)).join() === 'Server' && (await connected(ec)).join() === 'Laptop')
    // They know it has left, and so do not go on listing its files from memory.
    expect((await ec.p2pStatus()).peers.map((p) => p.name)).toEqual(['Laptop'])
    expect((await eb.p2pStatus()).peers.map((p) => p.name)).toEqual(['Server'])
    expect(await found(ea)).toEqual(['kiln-notes.md'])
    expect(await found(ec)).toEqual(['clay-order.md', 'glaze-recipes.md'])
  }, 60_000)

  test('an account is shared only when chosen, read from the device that holds it, and copied nowhere', async () => {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const account = new FakeAccount()
    account.put('m1', { name: 'Kiln repair quote', mime: 'message/rfc822', text: 'The stoneware kiln needs a new element.', quoted: '> Is the thermocouple still good?', author: { name: 'Priya Nair', address: 'priya@example.org' }, recipients: [{ address: 'me@example.org' }], link: 'mid:m1' })
    account.put('m1/a', { name: 'quote.txt', parent: 'm1', trail: ['Inbox', 'Kiln repair quote'], file: { name: 'quote.txt', body: 'Kiln element: four thousand.' }, author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1' })
    const plugin = { ...account.plugin, webLink: (item: { id: string }) => `https://mail.example.org/${item.id}` }
    const held = new Map<string, string>()
    const secrets = { get: async (name: string) => held.get(name) ?? null, set: async (name: string, value: string) => void held.set(name, value), delete: async (name: string) => void held.delete(name) }
    const [ea, eb] = [await start(a.dataDir, a.volumes, undefined, undefined, { plugins: [plugin], secrets }), await start(b.dataDir, b.volumes)]
    const folder = await ea.addFolder({ path: a.corpus })
    const mail = await ea.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(ea)
    await letIn(eb, ea)
    const titles = async (query = 'kiln') => (await eb.search({ query, limit: 10 })).hits.map((h) => h.title).sort()

    // Sharing the folder shares no account.
    await ea.setShared({ sourceIds: [folder.id] })
    expect(await titles()).toEqual(['kiln-notes.md'])
    await ea.setShared({ sourceIds: [folder.id, mail.id] })
    expect(await titles()).toEqual(['Kiln repair quote', 'kiln-notes.md', 'quote.txt'])

    const hit = (await eb.search({ query: 'kiln element', limit: 10 })).hits.find((h) => h.kind === 'message')!
    const device = hit.provenance.device!.id
    expect(hit).toMatchObject({ author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1', webLink: 'https://mail.example.org/m1', provenance: { account: true, absolutePath: null } })
    // A sender is named across devices too.
    expect(await titles('kiln from priya')).toEqual(['Kiln repair quote', 'quote.txt'])

    const read = await eb.getRemoteMessage({ device, itemId: hit.itemId })
    expect(read).toMatchObject({ title: 'Kiln repair quote', text: 'The stoneware kiln needs a new element.', truncated: false, author: { name: 'Priya Nair' }, recipients: [{ address: 'me@example.org' }], link: 'mid:m1', webLink: 'https://mail.example.org/m1', device: { id: device, name: 'Studio Mac' } })
    expect(read.attachments.map((f) => f.title)).toEqual(['quote.txt'])
    // What it quotes is sent when asked for, and found by no search on either device.
    expect(read.quoted).toBeUndefined()
    expect((await eb.getRemoteMessage({ device, itemId: hit.itemId, quoted: true })).quoted).toBe('> Is the thermocouple still good?')
    expect(await titles('thermocouple')).toEqual([])
    expect((await ea.search({ query: 'thermocouple', limit: 10 })).hits).toEqual([])
    const into = join(b.corpus, 'fetched')
    const got = await eb.getRemoteFile({ device, itemId: read.attachments[0]!.itemId, dir: into })
    expect(got).toMatchObject({ queued: false, path: join(into, 'quote.txt') })
    expect(readFileSync(join(into, 'quote.txt'), 'utf8')).toBe('Kiln element: four thousand.')
    // A message has no file to copy.
    await expect(eb.getRemoteFile({ device, itemId: hit.itemId, dir: into })).rejects.toThrow()

    // Nothing of the account is in the copy the laptop keeps: its names are the folder's alone.
    await soon(async () => (await eb.p2pStatus()).peers[0]!.files === 1)
    expect((await eb.p2pStatus()).peers[0]!.sources.map((s) => s.name)).toEqual([folder.name])
    // The account is known by name alone.
    expect((await eb.p2pStatus()).peers[0]!.accounts.map((a) => a.name)).toEqual([mail.name])
    // An agent on the laptop is kept to folders, in a search and by an id it was not given.
    expect((await eb.search({ query: 'kiln', limit: 10, devices: [{ id: device, folders: true }] })).hits.map((h) => h.title)).toEqual(['kiln-notes.md'])
    await expect(eb.getRemoteText({ device, itemId: hit.itemId, folders: true })).rejects.toThrow(/no such file/)
    await expect(eb.getRemoteFile({ device, itemId: read.attachments[0]!.itemId, dir: into, folders: true })).rejects.toThrow(/no such file/)

    // No longer shared: not found, and not read by its id.
    await ea.setShared({ sourceIds: [folder.id] })
    expect(await titles()).toEqual(['kiln-notes.md'])
    await expect(eb.getRemoteMessage({ device, itemId: hit.itemId })).rejects.toThrow()
  }, 60_000)

  test('an account chosen for it is listed on the other devices by subject and sender, and found there while its device is away', async () => {
    const [a, b] = [workspace(), workspace()]
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop', keepText: true } }, b.dataDir)
    const account = new FakeAccount()
    account.put('m1', { name: 'Kiln repair quote', mime: 'message/rfc822', text: 'The stoneware element costs four thousand.', author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1' })
    const held = new Map<string, string>()
    const secrets = { get: async (name: string) => held.get(name) ?? null, set: async (name: string, value: string) => void held.set(name, value), delete: async (name: string) => void held.delete(name) }
    const [ea, eb] = [await start(a.dataDir, a.volumes, undefined, undefined, { plugins: [account.plugin], secrets }), await start(b.dataDir, b.volumes)]
    const mail = await ea.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(ea)
    await letIn(eb, ea)
    const listed = async () => (await eb.p2pStatus()).peers[0]!.accounts.map((x) => x.files)

    // Shared alone, nothing of it is kept on the laptop. Only an account that is shared can be listed.
    await ea.setShared({ sourceIds: [mail.id] })
    await soon(async () => (await listed()).join() === '0')
    await expect(ea.setShared({ sourceIds: [], catalogAccountIds: [mail.id] })).rejects.toThrow(/not a shared account/)

    await ea.setShared({ sourceIds: [mail.id], catalogAccountIds: [mail.id] })
    expect((await ea.p2pStatus()).catalogAccountIds).toEqual([mail.id])
    await soon(async () => (await listed()).join() === '1')
    // Taken off the list, the copy goes; an account that stops being shared leaves the list too.
    await ea.setShared({ sourceIds: [mail.id], catalogAccountIds: [] })
    await soon(async () => (await listed()).join() === '0')
    await ea.setShared({ sourceIds: [mail.id], catalogAccountIds: [mail.id] })
    await ea.setShared({ sourceIds: [] })
    expect((await ea.p2pStatus()).catalogAccountIds).toEqual([])
    await ea.setShared({ sourceIds: [mail.id], catalogAccountIds: [mail.id] })
    await soon(async () => (await listed()).join() === '1')
    const device = (await eb.p2pStatus()).peers[0]!.id

    await ea.shutdown()
    await soon(async () => !(await eb.p2pStatus()).peers[0]!.connected)
    const away = async (query: string, more = {}) => (await eb.search({ query, limit: 10, ...more })).hits
    // Found by subject and by sender, marked offline, with the address a mail application opens.
    const [hit] = await away('kiln quote')
    expect(hit).toMatchObject({ title: 'Kiln repair quote', kind: 'message', author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1', provenance: { account: true, online: false } })
    expect((await away('priya quote')).map((h) => h.title)).toEqual(['Kiln repair quote'])
    // Its text was never copied, though the laptop keeps the text of what is shared, so its words find nothing.
    expect(await away('stoneware element')).toEqual([])
    // The account stays known by name, and an agent on the laptop does not see it.
    expect((await eb.p2pStatus()).peers[0]!.accounts).toEqual([{ id: mail.id, name: mail.name, files: 1 }])
    expect(await away('kiln quote', { devices: [{ id: device, folders: true }] })).toEqual([])
    await expect(eb.getRemoteText({ device, itemId: hit!.itemId, folders: true })).rejects.toThrow(/no such file/)
  }, 60_000)

  /** Two devices in one group: a Mac with two folders and a mail account, and a laptop that keeps the text of what is shared. */
  async function macAndLaptop(laptop: Partial<EngineOptions> = {}) {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln.')
    a.write(join(a.backup, 'glaze-costs.md'), 'What the celadon glaze cost.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop', keepText: true } }, b.dataDir)
    const account = new FakeAccount()
    account.put('m1', { name: 'Quote', mime: 'message/rfc822', text: 'Four thousand.', author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1' })
    const held = new Map<string, string>()
    const secrets = { get: async (name: string) => held.get(name) ?? null, set: async (name: string, value: string) => void held.set(name, value), delete: async (name: string) => void held.delete(name) }
    const mac = () => start(a.dataDir, a.volumes, undefined, undefined, { plugins: [account.plugin], secrets })
    const [ea, eb] = [await mac(), await start(b.dataDir, b.volumes, undefined, undefined, laptop)]
    const kiln = await ea.addFolder({ path: a.corpus })
    const glaze = await ea.addFolder({ path: a.backup })
    const mail = await ea.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(ea)
    await letIn(eb, ea)
    /** What the Mac knows the laptop still to hold. */
    const copies = async (e: Engine) => (await e.p2pStatus()).peers[0]!.copies
    /** The rows of each table the laptop keeps about the Mac's sources. */
    const kept = () => {
      const db = new Database(join(b.dataDir, 'index.db'), { readonly: true })
      const count = (table: string) => (db.query(`select count(*) n from ${table}`).get() as { n: number }).n
      const rows = { items: count('remote_items'), names: count('remote_fts_docsize'), texts: count('remote_text_docsize'), vectors: count('remote_vec'), pictures: count('remote_thumbs') }
      db.close()
      return rows
    }
    return { a, b, ea, eb, mac, startLaptop: () => start(b.dataDir, b.volumes, undefined, undefined, laptop), kiln, glaze, mail, copies, kept }
  }

  test('a connected device drops its copy at once when a folder or an account is no longer shared or listed', async () => {
    const { b, ea, eb, kiln, glaze, mail, copies, kept } = await macAndLaptop()
    await ea.setShared({ sourceIds: [kiln.id, glaze.id, mail.id], catalogAccountIds: [mail.id] })
    await soon(() => JSON.stringify(kept()) === JSON.stringify({ items: 3, names: 3, texts: 2, vectors: 2, pictures: 0 }))
    const device = (await eb.p2pStatus()).peers[0]!.id
    // A small picture of each file, as one shown in the panel leaves it: a row, and the file the panel draws.
    const hits = (await eb.search({ query: 'kiln notes', limit: 5 })).hits.concat((await eb.search({ query: 'glaze costs', limit: 5 })).hits)
    const db = new Database(join(b.dataDir, 'index.db'))
    db.run("insert into remote_thumbs(remote_id, mtime, data) select id, mtime, x'ffd8ffd9' from remote_items where account = 0")
    db.close()
    for (const title of ['kiln-notes.md', 'glaze-costs.md']) expect(await eb.thumbnail({ itemId: hits.find((h) => h.title === title)!.itemId, device })).not.toBeNull()
    const files = () => readdirSync(join(b.dataDir, 'thumbs')).length
    expect(files()).toBe(2)

    // One folder of the two: the other's row is in the same part of the list, and stays.
    await ea.setShared({ sourceIds: [kiln.id, mail.id], catalogAccountIds: [mail.id] })
    await soon(() => JSON.stringify(kept()) === JSON.stringify({ items: 2, names: 2, texts: 1, vectors: 1, pictures: 1 }))
    await soon(() => files() === 1)
    await soon(async () => (await copies(ea)) === undefined)

    // The account is shared still, and no longer listed: its name is all that is known of it.
    await ea.setShared({ sourceIds: [kiln.id, mail.id], catalogAccountIds: [] })
    await soon(async () => kept().items === 1 && kept().names === 1 && (await copies(ea)) === undefined)
    expect((await eb.p2pStatus()).peers[0]!.accounts).toEqual([{ id: mail.id, name: mail.name, files: 0 }])
    await ea.setShared({ sourceIds: [kiln.id, mail.id], catalogAccountIds: [mail.id] })
    await soon(() => kept().items === 2)

    // Nothing is shared at all, which ends the rounds a change is looked for in.
    await ea.setShared({ sourceIds: [] })
    await soon(() => JSON.stringify(kept()) === JSON.stringify({ items: 0, names: 0, texts: 0, vectors: 0, pictures: 0 }))
    await soon(async () => files() === 0 && (await copies(ea)) === undefined)
    expect((await eb.p2pStatus()).peers[0]).toMatchObject({ accounts: [], sources: [], files: 0 })
  }, 60_000)

  test('a device in the middle of fetching text drops what is no longer shared before it goes on', async () => {
    const { a, ea, kiln, glaze, kept } = await macAndLaptop()
    for (let i = 0; i < 5; i++) a.write(join(a.corpus, `firing-${i}.md`), `Firing number ${i}.`)
    await ea.rescanSource({ id: kiln.id })
    await settled(ea)
    let asked = 0
    let dropped!: () => void
    const drop = new Promise<void>((go) => (dropped = go))
    let release!: () => void
    const first = new Promise<void>((go) => (release = go))
    const read = ea.getItemText.bind(ea)
    ea.getItemText = async (input) => (await (++asked === 1 ? first : drop), read(input))
    await ea.setShared({ sourceIds: [kiln.id, glaze.id] })
    await soon(() => asked === 1)
    expect(kept().items).toBe(7)
    await ea.setShared({ sourceIds: [kiln.id] })
    // The laptop has the news before the text it waits for.
    await Bun.sleep(200)
    release()
    const at = Date.now()
    await soon(() => kept().items === 6)
    // Not once the next text it asks for has timed out.
    expect(Date.now() - at).toBeLessThan(5000)
    dropped()
    await soon(() => kept().texts === 6)
  }, 60_000)

  test('a device with a full disk still drops what is no longer shared, and takes nothing new', async () => {
    const { a, ea, eb, kiln, glaze, kept } = await macAndLaptop()
    await ea.setShared({ sourceIds: [kiln.id, glaze.id] })
    await soon(() => kept().items === 2)
    const disk = spyOn(received, 'sizeLimit').mockReturnValue(0)
    try {
      a.write(join(a.corpus, 'second-kiln.md'), 'Another kiln.')
      await ea.rescanSource({ id: kiln.id })
      await settled(ea)
      await ea.setShared({ sourceIds: [kiln.id] })
      await soon(() => kept().items === 1)
      expect((await eb.p2pStatus()).peers[0]!.sources.map((s) => s.id)).toEqual([kiln.id])
    } finally {
      disk.mockRestore()
    }
    await ea.setShared({ sourceIds: [kiln.id] })
    await soon(() => kept().items === 2)
  }, 60_000)

  test('a device that is away is known to hold its copy until it has been back, over a restart too', async () => {
    const { ea, eb, mac, startLaptop, kiln, glaze, mail, copies, kept } = await macAndLaptop()
    await ea.setShared({ sourceIds: [kiln.id, glaze.id, mail.id], catalogAccountIds: [mail.id] })
    await soon(() => kept().texts === 2)
    await eb.shutdown()
    await soon(async () => !(await ea.p2pStatus()).peers[0]!.connected)
    expect(await copies(ea)).toBeUndefined()
    await ea.setShared({ sourceIds: [kiln.id, mail.id], catalogAccountIds: [] })
    const held = [{ id: glaze.id, sure: true }, { id: mail.id, sure: true }]
    expect(await copies(ea)).toEqual(held)
    // Shared again, there is nothing to say of it.
    await ea.setShared({ sourceIds: [kiln.id, glaze.id, mail.id] })
    expect(await copies(ea)).toEqual([held[1]!])
    await ea.setShared({ sourceIds: [kiln.id, mail.id] })

    expect(kept().items).toBe(3)

    const back = await startLaptop()
    await soon(async () => (await copies(ea)) === undefined)
    expect(kept()).toMatchObject({ items: 1, names: 1, texts: 1, vectors: 1 })

    // What it holds is remembered over a restart of this device.
    await ea.setShared({ sourceIds: [kiln.id, glaze.id] })
    await soon(() => kept().texts === 2)
    await back.shutdown()
    await ea.setShared({ sourceIds: [kiln.id] })
    await ea.shutdown()
    const again = await mac()
    await soon(async () => (await again.p2pStatus()).id !== null)
    expect(await copies(again)).toEqual([held[0]!])
  }, 60_000)

  test('a device that never says what it holds may hold a copy of what it was sent', async () => {
    // It tells no version and nothing of what it can take, as an older release does.
    const { ea, kiln, glaze, copies, kept } = await macAndLaptop({ peerVersion: null })
    await ea.setShared({ sourceIds: [kiln.id, glaze.id] })
    await soon(() => kept().items === 2)
    await ea.setShared({ sourceIds: [kiln.id] })
    await soon(() => kept().items === 1)
    expect(await copies(ea)).toEqual([{ id: glaze.id, sure: false }])
  }, 60_000)

  test('a device that does not say it knows accounts is given folders alone', async () => {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const account = new FakeAccount()
    account.put('m1', { name: 'Kiln repair quote', mime: 'message/rfc822', text: 'The stoneware kiln needs a new element.', author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1' })
    const held = new Map<string, string>()
    const secrets = { get: async (name: string) => held.get(name) ?? null, set: async (name: string, value: string) => void held.set(name, value), delete: async (name: string) => void held.delete(name) }
    // The laptop tells no version and nothing of what it can take, as a release from before accounts does.
    const [ea, eb] = [await start(a.dataDir, a.volumes, undefined, undefined, { plugins: [account.plugin], secrets }), await start(b.dataDir, b.volumes, undefined, undefined, { peerVersion: null })]
    const folder = await ea.addFolder({ path: a.corpus })
    const mail = await ea.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(ea)
    await letIn(eb, ea)
    await ea.setShared({ sourceIds: [folder.id, mail.id], catalogAccountIds: [mail.id] })
    await soon(async () => (await eb.p2pStatus()).peers[0]!.files === 1)

    expect((await eb.search({ query: 'kiln', limit: 10 })).hits.map((h) => h.title)).toEqual(['kiln-notes.md'])
    expect((await eb.p2pStatus()).peers[0]!.accounts).toEqual([])
    const own = (await ea.search({ query: 'kiln repair', limit: 10, local: true })).hits.find((h) => h.kind === 'message')!
    await expect(eb.getRemoteMessage({ device: (await eb.p2pStatus()).peers[0]!.id, itemId: own.itemId })).rejects.toThrow()
  }, 60_000)

  test('a device fetches text and files from another, from the folders that one shares and no others', async () => {
    const [a, b] = [workspace(), workspace()]
    const body = `Firing schedule for the stoneware kiln.\n${'Cone six, slow cool. '.repeat(40_000)}`
    a.write(join(a.corpus, 'shared/kiln-notes.md'), body)
    a.write(join(a.corpus, 'private/kiln-costs.md'), 'What the stoneware kiln cost to build.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes)]
    const shared = await ea.addFolder({ path: join(a.corpus, 'shared') })
    const kept = await ea.addFolder({ path: join(a.corpus, 'private') })
    await settled(ea)
    await letIn(eb, ea)
    const search = async () => (await eb.search({ query: 'stoneware kiln', limit: 10 })).hits

    // Nothing is shared until the device says so.
    expect(await search()).toEqual([])
    await expect(ea.setShared({ sourceIds: [999] })).rejects.toThrow(/no source/)
    await ea.setShared({ sourceIds: [shared.id] })
    expect((await ea.p2pStatus()).sharedSourceIds).toEqual([shared.id])
    const hits = await search()
    expect(hits.map((h) => h.title)).toEqual(['kiln-notes.md'])
    const device = hits[0]!.provenance.device!.id
    // A query cannot reach into the other folder by naming it.
    expect((await eb.search({ query: 'kiln in private', limit: 10 })).hits.map((h) => h.title)).not.toContain('kiln-costs.md')

    const text = await eb.getRemoteText({ device, itemId: hits[0]!.itemId, maxChars: 60 })
    expect(text).toMatchObject({ title: 'kiln-notes.md', truncated: true })
    expect(text.text).toBe(body.slice(0, 60))

    const into = join(b.corpus, 'fetched')
    const got = await eb.getRemoteFile({ device, itemId: hits[0]!.itemId, dir: into })
    expect(got).toEqual({ queued: false, path: join(into, 'kiln-notes.md'), size: body.length })
    expect(readFileSync(join(into, 'kiln-notes.md'), 'utf8')).toBe(body)
    // A second copy does not replace the first.
    expect(await eb.getRemoteFile({ device, itemId: hits[0]!.itemId, dir: into })).toMatchObject({ path: join(into, 'kiln-notes (1).md') })

    // The other folder's file is not there for the asking, by any id.
    const hidden = (await ea.search({ query: 'kiln cost', limit: 10, local: true })).hits.find((h) => h.provenance.sourceId === kept.id)!
    await expect(eb.getRemoteText({ device, itemId: hidden.itemId })).rejects.toThrow(/no such file/)
    await expect(eb.getRemoteFile({ device, itemId: hidden.itemId, dir: into })).rejects.toThrow(/no such file/)
    await expect(eb.getRemoteFile({ device, itemId: 987654, dir: into })).rejects.toThrow(/no such file/)
    await expect(eb.getRemoteFile({ device: 'nobody', itemId: 1, dir: into })).rejects.toThrow(/no device in the group/)
    expect((await eb.p2pStatus()).waiting).toEqual([])

    // The laptop knows the names of what the studio Mac shares, and only those, so it finds them while the Mac is off.
    const until = async (what: () => Promise<boolean> | boolean) => {
      for (let i = 0; i < 1500 && !(await what()); i++) await Bun.sleep(10)
      expect(await what()).toBe(true)
    }
    await until(async () => (await eb.p2pStatus()).peers[0]!.files === 1)
    await ea.shutdown()
    await until(async () => !(await eb.p2pStatus()).peers[0]!.connected)
    const away = (await eb.search({ query: 'kiln notes', limit: 10 })).hits
    expect(away).toMatchObject([{ title: 'kiln-notes.md', matched: ['name'], provenance: { online: false, folder: '', device: { name: 'Studio Mac' } } }])
    // A name with half the words still counts, lower down. Words that are only in the text find nothing: that
    // stayed on the Mac.
    expect(await search()).toMatchObject([{ title: 'kiln-notes.md', matched: ['name'] }])
    expect((await search())[0]!.score).toBeLessThan(away[0]!.score)
    expect((await eb.search({ query: 'firing schedule', limit: 10 })).hits).toEqual([])

    // A file asked for now is copied when the Mac is back.
    expect(await eb.getRemoteFile({ device, itemId: away[0]!.itemId, dir: into })).toEqual({ queued: true })
    expect((await eb.p2pStatus()).waiting).toMatchObject([{ name: 'kiln-notes.md', dir: into }])
    await start(a.dataDir, a.volumes)
    await until(() => existsSync(join(into, 'kiln-notes (2).md')))
    expect(readFileSync(join(into, 'kiln-notes (2).md'), 'utf8')).toBe(body)
    await until(async () => (await eb.p2pStatus()).waiting.length === 0)
    // The user is told, since it was asked for a while ago.
    await until(() => notices.some((n) => n === `kiln-notes (2).md was copied from Studio Mac to ${into}`))
  }, 60_000)

  test('a device that asks to join is turned away, or stops waiting', async () => {
    const [a, b] = [workspace(), workspace()]
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Lap\u202etop\n' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes)]
    const asking = async () => {
      for (let i = 0; i < 200 && !(await ea.p2pStatus()).asking; i++) await Bun.sleep(25)
      return (await ea.p2pStatus()).asking!
    }
    const turnedAway = eb.peerJoin({ invite: (await ea.peerInvite()).invite })
    turnedAway.catch(() => {})
    // The name is the other device's word: what would turn the text around or break the line is taken out.
    expect((await asking()).name).toBe('Laptop')
    await ea.peerAnswer({ id: (await asking()).id, approve: false })
    await expect(turnedAway).rejects.toThrow(/did not allow this one/)
    expect(await eb.p2pStatus()).toMatchObject({ enabled: false, joining: null })
    expect(await ea.p2pStatus()).toMatchObject({ asking: null, peers: [] })
    await expect(ea.peerAnswer({ id: 'nobody', approve: true })).rejects.toThrow(/no device is asking/)

    const waiting = eb.peerJoin({ invite: (await ea.peerInvite()).invite })
    waiting.catch(() => {})
    await asking()
    await eb.peerJoinCancel()
    await expect(waiting).rejects.toThrow(/stopped waiting/)
    expect(await eb.p2pStatus()).toMatchObject({ enabled: false, joining: null })
    expect((await ea.p2pStatus()).peers).toEqual([])
  }, 30_000)

  test('a device from before the question is told to update first, and nothing asks about it', async () => {
    const [a, b] = [workspace(), workspace()]
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes, undefined, undefined, { peerAsks: false })]
    await expect(eb.peerJoin({ invite: (await ea.peerInvite()).invite })).rejects.toThrow(`that device has an older Trove (${VERSION}). Update Trove on it, then paste the invite again`)
    expect(await ea.p2pStatus()).toMatchObject({ asking: null, peers: [] })
    expect(await eb.p2pStatus()).toMatchObject({ enabled: false, joining: null })
  }, 30_000)

  test('a device on a tailnet tells the group its address there, and follows it when it changes', async () => {
    const [a, b] = [workspace(), workspace()]
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    let tailnet: string | null = '127.0.0.1'
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes, undefined, undefined, { tailnet: async () => tailnet })]
    await letIn(eb, ea)
    // What the other device holds of it: the addresses in its signed record of the group.
    const id = (await eb.p2pStatus()).id
    const seen = async () => readSettings(a.dataDir).p2p?.group?.infos.find((i) => i.id === id)?.addrs.join()
    const own = async () => (await eb.p2pStatus()).address
    await soon(async () => (await own()) !== null && (await seen()) === (await own()))
    expect(await own()).toMatch(/^127\.0\.0\.1:\d+$/)
    expect(await eb.p2pStatus()).toMatchObject({ addressFound: true })
    // The device that was not told how to look has none.
    expect(await ea.p2pStatus()).toMatchObject({ address: null, addressFound: false })

    // The address changes on the tailnet: the next look tells the group. `auto` looks at once.
    tailnet = '127.0.0.2'
    await eb.setPeerAddress({ address: 'auto' })
    await soon(async () => /^127\.0\.0\.2:/.test((await seen()) ?? ''))
    // Off, none is announced, and it stays off when the device starts again.
    await eb.setPeerAddress({ address: null })
    await soon(async () => (await seen()) === '')
    expect(await eb.p2pStatus()).toMatchObject({ address: null, addressFound: false })
    expect(readSettings(b.dataDir).p2p?.tailscale).toBe(false)
    // A typed address wins over one that is found. The two changes fall in one millisecond here: the group
    // takes the newer record of a device, so the second must still count as newer.
    setSystemTime(new Date())
    await eb.setPeerAddress({ address: 'auto' })
    const typed = `127.0.0.1:${(await own())!.split(':')[1]}`
    await eb.setPeerAddress({ address: typed })
    setSystemTime()
    expect(await eb.p2pStatus()).toMatchObject({ address: typed, addressFound: false })
    await soon(async () => (await seen()) === typed)
  }, 60_000)

  test('devices in a group tell each other their version, and one that tells none counts as older', async () => {
    const [a, b, c] = [workspace(), workspace(), workspace()]
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, c.dataDir)
    // The server sends no version, as releases up to 0.3.10 do.
    const [ea, eb, ec] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes), await start(c.dataDir, c.volumes, undefined, undefined, { peerVersion: null })]
    const seen = async (e: Engine, name: string) => {
      const p = (await e.p2pStatus()).peers.find((x) => x.name === name)
      return p && { version: p.version, older: p.older }
    }
    await letIn(eb, ea)
    await soon(async () => (await seen(ea, 'Laptop'))?.version === VERSION && (await seen(eb, 'Studio Mac'))?.version === VERSION)
    expect(await seen(ea, 'Laptop')).toEqual({ version: VERSION, older: false })
    expect(await seen(eb, 'Studio Mac')).toEqual({ version: VERSION, older: false })

    await letIn(ec, ea)
    await soon(async () => (await seen(ea, 'Server'))?.older === true && (await seen(eb, 'Server'))?.older === true)
    expect(await seen(ea, 'Server')).toEqual({ version: null, older: true })
    // The server itself still learns the others' versions.
    await soon(async () => (await seen(ec, 'Laptop'))?.version === VERSION)
    expect(await seen(ec, 'Studio Mac')).toEqual({ version: VERSION, older: false })
  }, 60_000)

  test('a fixed address can be a name, and an invite made with the relays off carries it', async () => {
    const [a, b] = [workspace(), workspace()]
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const logs: string[] = []
    const [ea, eb] = [await start(a.dataDir, a.volumes, undefined, undefined, { log: (l) => logs.push(l) }), await start(b.dataDir, b.volumes)]
    await expect(ea.setPeerAddress({ address: 'not a name' })).rejects.toThrow(/IPv4 address or a name/)
    // Below the ports a system hands out by itself (from 32,768 on Linux): another endpoint of this run may hold one.
    const port = 20_000 + Math.floor(Math.random() * 12_000)
    await ea.setPeerAddress({ address: `LocalHost:${port}` })
    const { invite } = await ea.peerInvite()
    expect(await ea.p2pStatus()).toMatchObject({ address: `localhost:${port}`, addressFound: false, addressOff: false })
    // The endpoint does not list the loopback address among its own: it is in the invite because it is the fixed one.
    const { EndpointTicket } = await import('@number0/iroh')
    const { t } = JSON.parse(Buffer.from(invite.slice(invite.indexOf('.') + 1), 'base64url').toString('utf8')) as { t: string }
    expect(EndpointTicket.fromString(t).endpointAddr().directAddresses()).toContain(`127.0.0.1:${port}`)

    await letIn(eb, ea, invite)
    await soon(async () => (await ea.p2pStatus()).peers[0]?.connected === true)
    // The status says where the connection goes: an address of the other device, with relays off.
    await soon(async () => /:\d+$/.test((await ea.p2pStatus()).peers[0]?.at ?? ''))
    expect((await ea.p2pStatus()).peers[0]).toMatchObject({ path: 'direct' })
    // The log tells the story of the group: the address, the invite, who joined, who connected and by which way.
    await soon(() => logs.some((l) => /^p2p: Laptop is reached directly at \S+:\d+$/.test(l)))
    expect(logs).toContain(`p2p: the address of this device was set to localhost:${port}`)
    expect(logs).toContain('p2p: an invite was made, good for 10 minutes')
    expect(logs).toContain('p2p: Laptop asks to join, showing ' + (logs.find((l) => l.includes('showing'))?.slice(-7) ?? ''))
    expect(logs).toContain('p2p: Laptop was allowed to join')
    expect(logs).toContain('p2p: Laptop joined the group, allowed by Studio Mac')
    expect(logs).toContain('p2p: Laptop connected')
    // The group is told the name, and each device looks it up when it dials.
    const id = (await ea.p2pStatus()).id
    expect(readSettings(b.dataDir).p2p?.group?.infos.find((i) => i.id === id)?.addrs).toEqual([`localhost:${port}`])
    await ea.setPeerAddress({ address: null })
    expect(await ea.p2pStatus()).toMatchObject({ address: null, addressOff: true })
  }, 60_000)

  test('a device keeps a record of the text and the files it gave the others, and of what an agent was given', async () => {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes)]
    const shared = await ea.addFolder({ path: a.corpus })
    await ea.setShared({ sourceIds: [shared.id] })
    await settled(ea)
    await letIn(eb, ea)
    await soon(async () => (await eb.p2pStatus()).peers[0]!.files === 1)
    const hit = (await eb.search({ query: 'kiln notes', limit: 5 })).hits[0]!
    const device = hit.provenance.device!.id
    // Its catalog and its vectors were taken, and a search was made: none of that is in the record.
    expect(await ea.given({})).toEqual([])

    // Read twice, it is still one file.
    await eb.getRemoteText({ device, itemId: hit.itemId })
    await eb.getRemoteText({ device, itemId: hit.itemId })
    await eb.getRemoteFile({ device, itemId: hit.itemId, dir: join(b.corpus, 'fetched') })
    // A file it does not give is not in the record.
    await expect(eb.getRemoteFile({ device, itemId: 99_999 })).rejects.toThrow()
    await ea.recordGiven({ agent: 'an-agent', act: 'search', what: 'kiln', n: 1 })
    const place = shared.name
    expect((await ea.given({})).map(({ at: _, ...g }) => g)).toEqual([
      { via: 'mcp', who: 'an-agent', act: 'search', what: 'kiln', place: null, n: 1 },
      { via: 'device', who: 'Laptop', act: 'file', what: 'kiln-notes.md', place, n: 1 },
      { via: 'device', who: 'Laptop', act: 'text', what: 'kiln-notes.md', place, n: 1 },
    ])
    // The device that asked gave nothing.
    expect(await eb.given({})).toEqual([])
    expect(await ea.given({ clear: true })).toEqual([])
  }, 60_000)

  test('a copy that is waiting can be cancelled', async () => {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes)]
    await ea.setShared({ sourceIds: [(await ea.addFolder({ path: a.corpus })).id] })
    await settled(ea)
    await letIn(eb, ea)
    const until = async (what: () => Promise<boolean> | boolean) => {
      for (let i = 0; i < 1500 && !(await what()); i++) await Bun.sleep(10)
      expect(await what()).toBe(true)
    }
    await until(async () => (await eb.p2pStatus()).peers[0]!.files === 1)
    const hit = (await eb.search({ query: 'kiln notes', limit: 5 })).hits[0]!
    const device = hit.provenance.device!.id
    // Limited to a source the file is not in, it is not there to ask for.
    await expect(eb.getRemoteFile({ device, itemId: hit.itemId, sourceIds: [999] })).rejects.toThrow(/no such file/)
    await expect(eb.getRemoteText({ device, itemId: hit.itemId, sourceIds: [999] })).rejects.toThrow(/no such file/)
    expect((await eb.search({ query: 'stoneware kiln', limit: 5, devices: [{ id: device, sourceIds: [999] }] })).hits).toEqual([])
    expect((await eb.search({ query: 'stoneware kiln', limit: 5, devices: [{ id: device, sourceIds: [hit.provenance.sourceId] }] })).hits).toHaveLength(1)

    await ea.shutdown()
    await until(async () => !(await eb.p2pStatus()).peers[0]!.connected)
    expect(await eb.getRemoteFile({ device, itemId: hit.itemId, dir: join(b.corpus, 'fetched') })).toEqual({ queued: true })
    expect((await eb.p2pStatus()).waiting).toHaveLength(1)
    await eb.cancelRemoteFile({ device, itemId: hit.itemId })
    expect((await eb.p2pStatus()).waiting).toEqual([])
  }, 60_000)

  test('a device that keeps the text of the others finds their files by content while they are away, and answers the rest of the group for them', async () => {
    const [a, b, c] = [workspace(), workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln: cone six, slow cool.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, b.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, c.dataDir)
    const [ea, eb, ec] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes), await start(c.dataDir, c.volumes)]
    await ea.setShared({ sourceIds: [(await ea.addFolder({ path: a.corpus })).id] })
    await settled(ea)
    await letIn(eb, ea)
    await letIn(ec, ea)
    const until = async (what: () => Promise<boolean> | boolean) => {
      for (let i = 0; i < 1500 && !(await what()); i++) await Bun.sleep(10)
      expect(await what()).toBe(true)
    }
    const mac = async (e: typeof ea) => (await e.p2pStatus()).peers.find((p) => p.name === 'Studio Mac')!
    await eb.setKeepText({ enabled: true })
    expect((await eb.p2pStatus()).keepText).toBe(true)
    await until(async () => (await mac(eb)).sources[0]?.kept === 1 && (await mac(ec)).files === 1 && (await ec.p2pStatus()).peers.every((p) => p.connected))
    expect((await mac(ec)).sources[0]!.kept).toBe(0)

    await ea.shutdown()
    await until(async () => !(await mac(eb)).connected && !(await mac(ec)).connected)
    // On the server itself, by words that are only in the text.
    const kept = (await eb.search({ query: 'slow cool', limit: 5 })).hits
    expect(kept).toMatchObject([{ title: 'kiln-notes.md', matched: ['keyword', 'semantic'], provenance: { online: false, device: { name: 'Studio Mac' } } }])
    // By meaning, from the Mac's own vectors: one word in three is in the text, too few for the words alone.
    expect((await eb.search({ query: 'kiln cooling timetable', limit: 5, mode: 'keyword' })).hits).toEqual([])
    const near = (await eb.search({ query: 'kiln cooling timetable', limit: 5 })).hits
    expect(near).toMatchObject([{ title: 'kiln-notes.md', matched: ['keyword', 'semantic'], snippet: 'Firing schedule for the stoneware \u0001kiln\u0002: cone six, slow cool.', provenance: { online: false, device: { name: 'Studio Mac' } } }])
    expect((await ec.search({ query: 'kiln cooling timetable', limit: 5 })).hits).toMatchObject([{ title: 'kiln-notes.md', matched: ['keyword', 'semantic'] }])
    // Scored as a file on this device would be, so they sort among its results: words that are only in the text
    // count for what they do locally, and a file named by the whole query for much more.
    expect((await eb.search({ query: 'slow cool', limit: 5, mode: 'keyword' })).hits).toMatchObject([{ matched: ['keyword'], score: 2 }])
    expect((await eb.search({ query: 'the kiln notes', limit: 5, mode: 'keyword' })).hits).toMatchObject([{ matched: ['keyword'], score: 13 }])
    expect(kept[0]!.snippet).toContain('slow cool')
    expect((await eb.getRemoteText({ device: kept[0]!.provenance.device!.id, itemId: kept[0]!.itemId, maxChars: 6 })).text).toBe('Firing')
    // What is in quotes has to be in the text kept of the file or in its name, for the server and for whom it answers.
    for (const mode of ['keyword', 'hybrid'] as const) {
      for (const e of [eb, ec]) {
        const found = async (query: string) => (await e.search({ query, limit: 5, mode })).hits.map((h) => h.title)
        expect(await found('"slow cool"')).toEqual(['kiln-notes.md'])
        expect(await found('"cool slow"')).toEqual([])
        expect(await found('kiln notes "stoneware kilns"')).toEqual([])
        expect(await found('"kiln notes"')).toEqual(['kiln-notes.md'])
        expect(await found('"timetable" kiln notes')).toEqual([])
      }
    }
    // On the laptop, which keeps nothing: the server answers for the Mac.
    const relayed = (await ec.search({ query: 'slow cool', limit: 5 })).hits
    expect(relayed).toMatchObject([{ title: 'kiln-notes.md', provenance: { online: false, device: { name: 'Studio Mac' } } }])
    const device = relayed[0]!.provenance.device!.id
    expect((await ec.getRemoteText({ device, itemId: relayed[0]!.itemId })).text).toBe('Firing schedule for the stoneware kiln: cone six, slow cool.')
    // The file itself is only on the Mac.
    expect(await ec.getRemoteFile({ device, itemId: relayed[0]!.itemId, dir: join(c.corpus, 'fetched') })).toEqual({ queued: true })

    // Turning it off discards the text.
    await eb.setKeepText({ enabled: false })
    expect((await eb.search({ query: 'slow cool', limit: 5 })).hits).toEqual([])
    expect((await ec.search({ query: 'slow cool', limit: 5 })).hits).toEqual([])
  }, 60_000)

  test('a search for the latest files puts the files of every device in date order', async () => {
    const [a, b] = [workspace(), workspace()]
    const day = (n: number) => new Date(Date.UTC(2026, 5, n))
    a.write(join(a.corpus, 'firing-one.md'), 'Kiln firing log for the first glaze batch.', day(1))
    a.write(join(a.corpus, 'firing-three.md'), 'Kiln firing log for the third glaze batch.', day(20))
    b.write(join(b.corpus, 'firing-two.md'), 'Kiln firing log for the second glaze batch.', day(10))
    b.write(join(b.corpus, 'firing-four.md'), 'Kiln firing log for the fourth glaze batch.', day(28))
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Laptop' } }, b.dataDir)
    const [ea, eb] = [await start(a.dataDir, a.volumes), await start(b.dataDir, b.volumes)]
    await ea.setShared({ sourceIds: [(await ea.addFolder({ path: a.corpus })).id] })
    await eb.setShared({ sourceIds: [(await eb.addFolder({ path: b.corpus })).id] })
    await Promise.all([settled(ea), settled(eb)])
    await letIn(eb, ea)
    const order = async (query: string) => (await ea.search({ query, limit: 10 })).hits.filter((h) => !h.weak).map((h) => h.title)
    // Both devices' files, newest first whichever device holds them, and the other way round when asked.
    expect(await order('latest kiln firing log')).toEqual(['firing-four.md', 'firing-three.md', 'firing-two.md', 'firing-one.md'])
    expect(await order('oldest kiln firing log')).toEqual(['firing-one.md', 'firing-two.md', 'firing-three.md', 'firing-four.md'])
    // Without the word, by how well they match: not that order.
    expect(await order('kiln firing log third batch')).not.toEqual(['firing-four.md', 'firing-three.md', 'firing-two.md', 'firing-one.md'])
  }, 30_000)

  test('a device that keeps text holds no vectors from a device on another model, and still finds its files by their words', async () => {
    const [a, b] = [workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln: cone six, slow cool.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, b.dataDir)
    // The Mac runs a newer model than the server.
    const newer = Object.assign(new FakeEmbedder(), { modelId: 'fake-hashed-bow-768-v2' })
    const [ea, eb] = [await start(a.dataDir, a.volumes, newer), await start(b.dataDir, b.volumes)]
    await ea.setShared({ sourceIds: [(await ea.addFolder({ path: a.corpus })).id] })
    await settled(ea)
    await letIn(eb, ea)
    await eb.setKeepText({ enabled: true })
    const mac = async () => (await eb.p2pStatus()).peers.find((p) => p.name === 'Studio Mac')!
    for (let i = 0; i < 1500 && (await mac()).sources[0]?.kept !== 1; i++) await Bun.sleep(10)
    expect((await mac()).sources[0]!.kept).toBe(1)
    await ea.shutdown()
    for (let i = 0; i < 1500 && (await mac()).connected; i++) await Bun.sleep(10)
    // Vectors of two models cannot be compared: by meaning the file is not found, by its words it is.
    expect((await eb.search({ query: 'kiln cooling timetable', limit: 5 })).hits).toEqual([])
    expect((await eb.search({ query: 'slow cool', limit: 5 })).hits).toMatchObject([{ title: 'kiln-notes.md', matched: ['keyword'] }])
  }, 60_000)

  test('a device that indexes nothing searches the others in its group and fetches from them', async () => {
    const [a, c] = [workspace(), workspace()]
    a.write(join(a.corpus, 'kiln-notes.md'), 'Firing schedule for the stoneware kiln.')
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Studio Mac' } }, a.dataDir)
    writeSettings({ mcp: { enabled: false }, p2p: { enabled: false, relay: false, name: 'Server' } }, c.dataDir)
    const ea = await start(a.dataDir, a.volumes)
    await ea.setShared({ sourceIds: [(await ea.addFolder({ path: a.corpus })).id] })
    await settled(ea)
    // No model, extractor, volume helper or power check: what the engine starts off macOS.
    const ec = await createEngine({ dataDir: c.dataDir, client: true, log: () => {}, notify: () => {}, joinPollMs: 20, closeWaitMs: 200 })
    engines.push(ec)
    await expect(ec.addFolder({ path: c.corpus })).rejects.toThrow(/does not index/)
    expect((await ec.status()).sources).toEqual([])
    expect((await ec.search({ query: 'stoneware kiln', limit: 10 })).hits).toEqual([])

    await letIn(ec, ea)
    const hits = (await ec.search({ query: 'stoneware kiln', limit: 10 })).hits
    expect(hits).toMatchObject([{ title: 'kiln-notes.md', provenance: { device: { name: 'Studio Mac' } } }])
    const device = hits[0]!.provenance.device!.id
    expect((await ec.getRemoteText({ device, itemId: hits[0]!.itemId })).text).toBe('Firing schedule for the stoneware kiln.')
    const got = await ec.getRemoteFile({ device, itemId: hits[0]!.itemId, dir: join(c.corpus, 'fetched') })
    expect(got).toMatchObject({ queued: false, path: join(c.corpus, 'fetched', 'kiln-notes.md') })
  }, 60_000)
})

describe('releases', () => {
  const release = (version: string): Release => ({ version, url: `https://example.test/v${version}`, assets: [] })

  test('a newer release is told to whoever asks and to whoever watches the status', async () => {
    const ws = workspace()
    let latest = release('99.0.0')
    const engine = await start(ws.dataDir, ws.volumes, new FakeEmbedder(), async () => latest)
    expect(await engine.updates({})).toEqual({ check: true, auto: true, current: VERSION })
    expect((await engine.status()).update).toBeUndefined()
    const told = await engine.updates({ now: true })
    expect(told.latest).toEqual({ version: '99.0.0', url: 'https://example.test/v99.0.0' })
    expect(typeof told.checkedAt).toBe('number')
    expect((await engine.status()).update).toEqual({ version: '99.0.0', url: 'https://example.test/v99.0.0' })
    // The release this build is, or an older one, is not an update.
    latest = release(VERSION)
    expect((await engine.updates({ now: true })).latest).toBeUndefined()
    expect((await engine.status()).update).toBeUndefined()
  })

  test('a check that fails says why and keeps what was known', async () => {
    const ws = workspace()
    let fail = false
    const engine = await start(ws.dataDir, ws.volumes, new FakeEmbedder(), async () => {
      if (fail) throw new Error('GitHub answered 403 for the latest release')
      return release('99.0.0')
    })
    await engine.updates({ now: true })
    fail = true
    const told = await engine.updates({ now: true })
    expect(told.error).toBe('GitHub answered 403 for the latest release')
    expect(told.latest?.version).toBe('99.0.0')
  })

  test('the daily check is turned off in settings.json and stays off', async () => {
    const ws = workspace()
    const engine = await start(ws.dataDir, ws.volumes)
    expect((await engine.updates({ check: false })).check).toBe(false)
    expect(readSettings(ws.dataDir).checkUpdates).toBe(false)
    await engine.shutdown()
    engines.length = 0
    expect((await (await start(ws.dataDir, ws.volumes)).updates({})).check).toBe(false)
  })

  test('a release that is found is installed by itself, once, and is left to the user when that fails or is turned off', async () => {
    const ws = workspace()
    const logs: string[] = []
    let installs = 0
    let outcome = Promise.withResolvers<void>()
    const engine = await start(ws.dataDir, ws.volumes, new FakeEmbedder(), async () => release('99.0.0'), { log: (l) => logs.push(l), installUpdate: () => (installs++, outcome.promise) })
    await engine.updates({ now: true })
    expect(installs).toBe(1)
    expect((await engine.status()).update).toEqual({ version: '99.0.0', url: 'https://example.test/v99.0.0', auto: true })
    // Asked again while that one is under way, it is not started a second time.
    await engine.updates({ now: true })
    expect(installs).toBe(1)
    // It could not be installed: the status no longer says it installs itself, so the panel offers it.
    outcome.reject(new Error('the download was cut short'))
    await Bun.sleep(10)
    const told = await engine.updates({})
    expect(told.autoError).toBe('the download was cut short')
    expect((await engine.status()).update).toEqual({ version: '99.0.0', url: 'https://example.test/v99.0.0' })
    expect(logs.filter((l) => l.startsWith('trove 99.0.0'))).toEqual(['trove 99.0.0 is out: it is downloaded, and installed once the panel is not in use', 'trove 99.0.0 was not installed by itself: the download was cut short'])
    await engine.updates({ now: true })
    expect(installs).toBe(1)

    // Turned off, it stays off, and nothing is installed; put off, its notice is not shown again.
    expect((await engine.updates({ auto: false, later: '99.0.0' })).auto).toBe(false)
    expect(readSettings(ws.dataDir)).toMatchObject({ autoUpdate: false, updateLater: '99.0.0' })
    await engine.shutdown()
    engines.length = 0
    outcome = Promise.withResolvers<void>()
    const off = await start(ws.dataDir, ws.volumes, new FakeEmbedder(), async () => release('99.0.0'), { installUpdate: () => (installs++, outcome.promise) })
    await off.updates({ now: true })
    expect(installs).toBe(1)
    expect((await off.status()).update).toEqual({ version: '99.0.0', url: 'https://example.test/v99.0.0', later: true })
    // Turned on, what was found is installed.
    await off.updates({ auto: true })
    expect(installs).toBe(2)
  })

  test('the panel says when it is on screen, and that this build was installed by itself is said until the panel has shown it', async () => {
    const ws = workspace()
    mkdirSync(ws.dataDir, { recursive: true })
    writeFileSync(join(ws.dataDir, 'updated.json'), JSON.stringify({ version: VERSION, url: 'https://example.test/this' }))
    const engine = await start(ws.dataDir, ws.volumes)
    expect((await engine.updates({})).panelShown).toBeUndefined()
    expect((await engine.updates({ panel: true })).panelShown).toBe(true)
    expect((await engine.updates({ panel: false })).panelShown).toBeUndefined()
    // Settings and the panel each say it of themselves: the panel hiding leaves Settings on screen.
    await engine.updates({ panel: true, window: 'settings' })
    expect((await engine.updates({ panel: false, window: 'panel' })).panelShown).toBe(true)
    expect((await engine.updates({ panel: false, window: 'settings' })).panelShown).toBeUndefined()
    expect((await engine.status()).updated).toEqual({ version: VERSION, url: 'https://example.test/this' })
    await engine.updates({ seen: true })
    expect((await engine.status()).updated).toBeUndefined()
    expect(existsSync(join(ws.dataDir, 'updated.json'))).toBe(false)
    // A note of another build than this one is of an update that did not take.
    await engine.shutdown()
    engines.length = 0
    writeFileSync(join(ws.dataDir, 'updated.json'), JSON.stringify({ version: '0.0.0', url: 'https://example.test/old' }))
    expect((await (await start(ws.dataDir, ws.volumes)).status()).updated).toBeUndefined()
    expect(existsSync(join(ws.dataDir, 'updated.json'))).toBe(false)
  })
})

describe('accounts', () => {
  /** A secret store held in memory, as the system's is to the engine. */
  function keychain() {
    const held = new Map<string, string>()
    return { held, store: { get: async (name: string) => held.get(name) ?? null, set: async (name: string, value: string) => void held.set(name, value), delete: async (name: string) => void held.delete(name) } }
  }

  test('an account is added, searched, changed and removed', async () => {
    const w = workspace()
    const account = new FakeAccount()
    account.put('m1', { name: 'Offsite budget', mime: 'message/rfc822', text: 'The venue costs four thousand rupees.', author: { name: 'Priya' } })
    account.put('j1', { name: 'You won', mime: 'message/rfc822', collection: 'junk', text: 'Claim your prize of four thousand.' })
    const keys = keychain()
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], secrets: keys.store })
    expect((await engine.accountKinds()).map((k) => k.id)).toEqual(['fake'])

    // A wrong field, a refused sign-in and an unknown plugin store nothing.
    await expect(engine.addAccount({ plugin: 'fake', fields: { host: 'example.org' } })).rejects.toThrow('password is missing')
    await expect(engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw', colour: 'red' } })).rejects.toThrow('no setting named colour')
    await expect(engine.addAccount({ plugin: 'nope', fields: {} })).rejects.toThrow('no plugin named nope')
    account.failOpen = new SignInFailed('the password is wrong')
    await expect(engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'bad' } })).rejects.toThrow('the password is wrong')
    account.failOpen = null
    expect((await engine.status()).sources).toEqual([])
    expect(keys.held.size).toBe(0)

    const source = await engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', port: '143', password: 'pw' } })
    expect(source).toMatchObject({ kind: 'account', plugin: 'fake', name: 'pw@example.org', config: { settings: { host: 'example.org', port: 143 }, collections: {} } })
    // The password is in the keychain and nowhere in the index or the settings.
    expect([...keys.held.values()]).toEqual(['{"password":"pw"}'])
    expect(JSON.stringify(source)).not.toContain('"pw"')
    await expect(engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', port: 143, password: 'pw' } })).rejects.toThrow('is already added')
    await settled(engine)
    expect(await titles(engine, 'venue four thousand')).toEqual(['Offsite budget'])
    const [status] = (await engine.status()).sources
    expect(status).toMatchObject({ volume: null, items: 1, indexed: 1, state: 'idle' })
    expect(await engine.getAccount({ id: source.id })).toMatchObject({
      collections: [{ id: 'inbox', name: 'Inbox', read: true }, { id: 'junk', name: 'Junk', offByDefault: true, read: false }],
      signedOut: false, complete: true, error: null,
    })
    const hit = (await engine.search({ query: 'venue' })).hits[0]!
    expect((await engine.getItemText({ itemId: hit.itemId })).text).toBe('The venue costs four thousand rupees.')

    // Junk is ticked and the inbox unticked: one comes, the other goes.
    await engine.updateAccount({ id: source.id, collections: { junk: true, inbox: false } })
    await settled(engine)
    expect(await titles(engine, 'four thousand')).toEqual(['You won'])
    expect((await engine.getAccount({ id: source.id })).collections.map((c) => c.read)).toEqual([false, true])

    // A new password is tried before it is kept.
    account.failOpen = new SignInFailed('the password is wrong')
    await expect(engine.updateAccount({ id: source.id, fields: { password: 'worse' } })).rejects.toThrow('the password is wrong')
    expect([...keys.held.values()]).toEqual(['{"password":"pw"}'])
    account.failOpen = null
    await engine.updateAccount({ id: source.id, fields: { password: 'better' } })
    expect([...keys.held.values()]).toEqual(['{"password":"better"}'])
    await settled(engine)

    await expect(engine.setSourceIgnore({ id: source.id, patterns: ['x'] })).rejects.toThrow('is an account, not a folder')
    // What agents may reach goes through the engine, which refuses an id in the list for the other kind.
    await expect(engine.setMcp({ allowedSourceIds: [source.id] })).rejects.toThrow('is an account: allow it with `trove mcp allow-account')
    await engine.setMcp({ enabled: true, allowedAccountIds: [source.id] })
    const { settings, command, env } = await engine.getMcp()
    expect(settings).toEqual({ enabled: true, allowedAccountIds: [source.id] })
    expect(settings).toEqual(readSettings(w.dataDir).mcp)
    expect([command[0], command.at(-1)]).toEqual([process.execPath, 'mcp'])
    expect(env).toEqual({ TROVE_DATA_DIR: w.dataDir })
    await engine.removeSource({ id: source.id })
    expect(keys.held.size).toBe(0)
    expect(readSettings(w.dataDir).mcp).toEqual({ enabled: true, allowedAccountIds: [] })
    expect(await titles(engine, 'four thousand')).toEqual([])
  })

  test('mail is found by who sent it, and says who that was', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'invoice notes.md'), 'How we file an invoice from a contractor.')
    const account = new FakeAccount()
    const mail = { mime: 'message/rfc822', recipients: [{ address: 'me@example.org' }] }
    account.put('m1', { ...mail, name: 'Invoice for the borewell', text: 'Please pay the invoice by Friday.', author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1' })
    account.put('m1/a', { name: 'invoice.txt', parent: 'm1', trail: ['Inbox', 'Invoice for the borewell'], file: { name: 'invoice.txt', body: 'Invoice total: forty thousand.' }, author: { name: 'Priya Nair', address: 'priya@example.org' } })
    account.put('m2', { ...mail, name: 'Your invoice is ready', text: 'The invoice for November is attached.', author: { address: 'billing@acme.example' } })
    account.put('m3', { ...mail, name: 'Lunch', text: 'Shall we eat at one?', author: { name: 'Arjun Rao', address: 'arjun@example.org' } })
    account.put('m4', { ...mail, name: 'Rendez-vous', text: 'Le train part vers midi.', author: { name: 'Élodie Dupont', address: 'elodie@example.org' } })
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], secrets: null })
    await engine.addFolder({ path: w.corpus })
    const source = await engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(engine)

    expect(await titles(engine, 'invoice')).toEqual(['Invoice for the borewell', 'Your invoice is ready', 'invoice notes.md', 'invoice.txt'])
    // A sender by a word of the name, by the address, and by its domain. An attachment is from whoever sent it.
    const from = await engine.search({ query: 'invoice from priya' })
    expect(from.parsed).toMatchObject({ text: 'invoice', filters: { from: ['priya'] } })
    expect(from.parsed.chips.map((c) => c.label)).toEqual(['From: Priya Nair'])
    expect(from.hits.map((h) => h.title).sort()).toEqual(['Invoice for the borewell', 'invoice.txt'])
    expect(await titles(engine, 'invoice from nair')).toEqual(['Invoice for the borewell', 'invoice.txt'])
    expect(await titles(engine, 'invoice from:acme.example')).toEqual(['Your invoice is ready'])
    expect(await titles(engine, 'invoice from acme')).toEqual(['Your invoice is ready'])
    // The start of a name names nobody.
    expect((await engine.search({ query: 'invoice from pri' })).parsed.chips).toEqual([])
    expect(await titles(engine, 'from:billing@acme.example')).toEqual(['Your invoice is ready'])
    // Nobody by that name: the words are searched, and the file about contractors is found.
    expect((await engine.search({ query: 'invoice from a contractor' })).parsed.chips).toEqual([])
    expect(await titles(engine, 'invoice from a contractor')).toContain('invoice notes.md')
    // Mail as a kind, in words.
    expect(await titles(engine, 'email invoice')).toEqual(['Invoice for the borewell', 'Your invoice is ready'])
    expect(await titles(engine, 'email from arjun')).toEqual(['Lunch'])
    // A name with a capital outside ASCII, however it is typed.
    expect(await titles(engine, 'train from élodie')).toEqual(['Rendez-vous'])
    expect(await titles(engine, 'from:ÉLODIE')).toEqual(['Rendez-vous'])

    const hit = from.hits.find((h) => h.kind === 'message')!
    expect(hit).toMatchObject({ author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1', provenance: { sourceName: source.name, folder: 'Inbox', absolutePath: null, online: true } })
    const file = (await engine.search({ query: 'invoice notes' })).hits.find((h) => h.title === 'invoice notes.md')!
    expect(file.author).toBeUndefined()
    expect(file.link).toBeUndefined()

    // A caller kept to the folder learns of no sender: "from priya" stays words, and no chip says she exists.
    const folder = (await engine.status()).sources.find((s) => s.source.kind === 'folder')!.source.id
    const scoped = await engine.search({ query: 'invoice from priya', filters: { sourceIds: [folder] }, scopeVocabulary: true })
    expect(scoped.parsed.chips).toEqual([])
    expect(scoped.hits.map((h) => h.title)).toEqual(['invoice notes.md'])
    // Nor do the operators filter for it: with no account in reach they are words, as they were before accounts.
    for (const query of ['invoice from:priya', 'invoice type:email']) {
      expect((await engine.search({ query, filters: { sourceIds: [folder] }, scopeVocabulary: true })).parsed.filters).toEqual({})
    }
  })

  test('mail is found by who it was sent to, and so is what came with it', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'letter.md'), 'A letter to Tom Mathew about the invoice.')
    const account = new FakeAccount()
    const me = { address: 'me@example.org' }
    const tom = { name: 'Tom Mathew', address: 'tom@acme.example' }
    const priya = { name: 'Priya Nair', address: 'priya@example.org' }
    account.put('m1', { mime: 'message/rfc822', name: 'Invoice for the borewell', text: 'Please pay the invoice by Friday.', author: priya, recipients: [me, tom] })
    account.put('m1/a', { name: 'invoice.txt', parent: 'm1', trail: ['Inbox', 'Invoice for the borewell'], file: { name: 'invoice.txt', body: 'Invoice total: forty thousand.' }, author: priya, recipients: [me, tom] })
    account.put('m2', { mime: 'message/rfc822', name: 'Your invoice is ready', text: 'The invoice for November is attached.', author: { address: 'billing@acme.example' }, recipients: [me] })
    account.put('m3', { mime: 'message/rfc822', name: 'Lunch', text: 'Shall we eat at one?', author: tom, recipients: [priya] })
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], secrets: null })
    await engine.addFolder({ path: w.corpus })
    await engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(engine)
    const sorted = async (query: string, filters?: SearchFilters) => (await titles(engine, query, filters)).sort()

    // By a word of the name, the address and its domain. Who sent it is not who it was sent to.
    const to = await engine.search({ query: 'invoice to:tom' })
    expect(to.parsed).toMatchObject({ text: 'invoice', filters: { to: ['tom'] } })
    expect(to.parsed.chips.map((c) => c.label)).toEqual(['To: Tom Mathew'])
    expect(to.hits.map((h) => h.title).sort()).toEqual(['Invoice for the borewell', 'invoice.txt'])
    expect(await sorted('to:tom@acme.example')).toEqual(['Invoice for the borewell', 'invoice.txt'])
    expect(await sorted('invoice to:acme.example')).toEqual(['Invoice for the borewell', 'invoice.txt'])
    expect(await sorted('to:priya')).toEqual(['Lunch'])
    expect(await sorted('invoice to:me@example.org from:priya')).toEqual(['Invoice for the borewell', 'invoice.txt'])
    expect(await sorted('invoice', { to: ['tom'] })).toEqual(['Invoice for the borewell', 'invoice.txt'])
    // Asked for outright it filters, also when nothing was sent to them.
    expect(await sorted('invoice to:arjun')).toEqual([])
    // In words, a whole name is a recipient, and gives way when nothing sent to them matches. One word is a word.
    expect(await sorted('invoice to tom mathew')).toEqual(['Invoice for the borewell', 'invoice.txt'])
    const none = await engine.search({ query: 'letter to tom mathew' })
    expect({ titles: none.hits.map((h) => h.title), dropped: none.parsed.dropped?.map((c) => c.label) }).toEqual({ titles: ['letter.md'], dropped: ['To: Tom Mathew'] })
    expect((await engine.search({ query: 'letter to tom' })).parsed.chips).toEqual([])
    expect(await sorted('letter to tom')).toContain('letter.md')

    // A caller kept to the folder learns of no recipient, and the operator is words for it.
    const folder = (await engine.status()).sources.find((s) => s.source.kind === 'folder')!.source.id
    for (const query of ['invoice to tom mathew', 'invoice to:tom']) {
      expect((await engine.search({ query, filters: { sourceIds: [folder] }, scopeVocabulary: true })).parsed).toMatchObject({ filters: {}, chips: [] })
    }
  })

  test('mail asked for in words gives way when nothing matches, and asked for outright does not', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'hampi.md'), 'The sleeper bus leaves Pune at nine for Hosapete.')
    w.write(join(w.corpus, 'broadband.md'), 'Complaint about the broadband line.')
    const account = new FakeAccount()
    const mail = { mime: 'message/rfc822' }
    account.put('m1', { ...mail, name: 'Mosquito control', text: 'A drive in your ward.', author: { name: 'Pune Municipal Corporation', address: 'noreply@pmc.example' } })
    account.put('m2', { ...mail, name: 'Your roster branch', text: 'My review is done, two small changes.', author: { name: 'Farhan Shaikh', address: 'farhan@example.org' } })
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], secrets: null })
    await engine.addFolder({ path: w.corpus })
    await engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(engine)

    for (const mode of ['hybrid', 'keyword'] as const) {
      const ask = async (query: string, settled?: number) => {
        const r = await engine.search({ query, mode, ...(settled ? { settled } : {}) })
        return { titles: r.hits.map((h) => h.title), chips: r.parsed.chips.map((c) => c.label), dropped: r.parsed.dropped?.map((c) => c.label) }
      }
      const corporation = 'From: Pune Municipal Corporation'
      // Nothing of theirs is about a bus: Pune was the place. Not when the sender was asked for outright, or settled on.
      expect(await ask('sleeper bus from pune')).toEqual({ titles: ['hampi.md'], chips: [], dropped: [corporation] })
      expect(await ask('sleeper bus from:pune')).toEqual({ titles: [], chips: [corporation], dropped: undefined })
      expect(await ask('from pune sleeper bus', 'from pune '.length)).toEqual({ titles: [], chips: [corporation], dropped: undefined })
      // No message is a code file: the sender was meant.
      expect(await ask('code review from farhan')).toEqual({ titles: ['Your roster branch'], chips: ['From: Farhan Shaikh'], dropped: ['Code'] })
      expect(await ask('email broadband')).toEqual({ titles: ['broadband.md'], chips: [], dropped: ['Mail'] })
      for (const query of ['type:message broadband', 'kind:email broadband']) expect(await ask(query)).toEqual({ titles: [], chips: ['Mail'], dropped: undefined })
    }
  })

  test('a context holds an account beside a folder, and loses it when the account is removed', async () => {
    const w = workspace()
    w.write(join(w.corpus, 'budget notes.md'), 'The budget for the offsite is four thousand.')
    w.write(join(w.backup, 'old budget.md'), 'Last year the budget was three thousand.')
    const account = new FakeAccount()
    account.put('m1', { name: 'Budget approved', mime: 'message/rfc822', text: 'The budget is approved.', author: { name: 'Priya Nair' } })
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], secrets: keychain().store })
    const folder = await engine.addFolder({ path: w.corpus })
    await engine.addFolder({ path: w.backup })
    const mail = await engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(engine)

    const work = await engine.saveContext({ name: 'Work', sourceIds: [folder.id, mail.id] })
    const letters = await engine.saveContext({ name: 'Letters', sourceIds: [mail.id] })
    expect((await titles(engine, 'budget')).sort()).toEqual(['Budget approved', 'budget notes.md', 'old budget.md'])
    expect((await titles(engine, 'budget in Work')).sort()).toEqual(['Budget approved', 'budget notes.md'])
    expect(await titles(engine, 'budget in Letters')).toEqual(['Budget approved'])
    expect(await titles(engine, 'budget', { contextIds: [letters.id] })).toEqual(['Budget approved'])
    // A sender is named within a context that holds the account.
    expect(await titles(engine, 'budget from priya in Work')).toEqual(['Budget approved'])

    await engine.removeSource({ id: mail.id })
    expect((await engine.listContexts()).map((c) => [c.id, c.sourceIds])).toEqual([[letters.id, []], [work.id, [folder.id]]])
    expect(await titles(engine, 'budget in Work')).toEqual(['budget notes.md'])
    expect(await titles(engine, 'budget in Letters')).toEqual([])
  })

  test('a message is read whole, with who it went to and what came with it, and has the page its account names now', async () => {
    const w = workspace()
    const account = new FakeAccount()
    account.put('m1', { name: 'Invoice for the borewell', mime: 'message/rfc822', text: 'Please pay the invoice by Friday.', quoted: 'On Monday Tom wrote:\n> Is the pump from Halvorsen?', author: { name: 'Priya Nair', address: 'priya@example.org' }, recipients: [{ name: 'Me', address: 'me@example.org' }, { address: 'tom@example.org' }], link: 'mid:m1' })
    account.put('m1/a', { name: 'invoice.txt', parent: 'm1', trail: ['Inbox', 'Invoice for the borewell'], file: { name: 'invoice.txt', body: 'Invoice total: forty thousand.' }, link: 'mid:m1' })
    // The page is made from the settings as they are when it is asked for, and only a web page is passed on.
    const plugin = { ...account.plugin, webLink: (item: { id: string }, config: Record<string, unknown>) => (config.host === 'example.org' ? `https://mail.example.org/${item.id}` : 'file:///etc/passwd') }
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [plugin], secrets: keychain().store })
    w.write(join(w.corpus, 'invoice notes.md'), 'How we file an invoice.')
    const folder = await engine.addFolder({ path: w.corpus })
    const source = await engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(engine)

    const hits = (await engine.search({ query: 'invoice' })).hits
    const message = hits.find((h) => h.kind === 'message')!
    const file = hits.find((h) => h.title === 'invoice.txt')!
    expect(message).toMatchObject({ link: 'mid:m1', webLink: 'https://mail.example.org/m1' })
    expect(file.webLink).toBe('https://mail.example.org/m1/a')
    expect(hits.find((h) => h.title === 'invoice notes.md')!.webLink).toBeUndefined()

    const read = await engine.getMessage({ itemId: message.itemId })
    expect(read).toMatchObject({ text: 'Please pay the invoice by Friday.', truncated: false, recipients: [{ name: 'Me', address: 'me@example.org' }, { address: 'tom@example.org' }], webLink: 'https://mail.example.org/m1' })
    expect(read.item).toMatchObject({ title: 'Invoice for the borewell', author: { name: 'Priya Nair', address: 'priya@example.org' } })
    expect(read.attachments.map((a) => [a.id, a.title])).toEqual([[file.itemId, 'invoice.txt']])
    // What it quotes is read from the account when asked for, and is not in the index: no search finds its words.
    expect(read.quoted).toBeUndefined()
    expect((await engine.getMessage({ itemId: message.itemId, quoted: true })).quoted).toBe('On Monday Tom wrote:\n> Is the pump from Halvorsen?')
    expect((await engine.search({ query: 'Halvorsen' })).hits).toEqual([])
    // The message is read all the same while the account does not answer.
    account.failCall = new Error('the server closed the connection')
    const unasked = await engine.getMessage({ itemId: message.itemId, quoted: true })
    expect([unasked.text, unasked.quoted]).toEqual(['Please pay the invoice by Friday.', undefined])
    account.failCall = null
    // Asked by the file that came with it, the message is what is read.
    expect((await engine.getMessage({ itemId: file.itemId })).item.id).toBe(message.itemId)
    await expect(engine.getMessage({ itemId: message.itemId, sourceIds: [folder.id] })).rejects.toThrow('no message')
    await expect(engine.getMessage({ itemId: hits.find((h) => h.title === 'invoice notes.md')!.itemId })).rejects.toThrow('no message')

    await engine.updateAccount({ id: source.id, fields: { host: 'example.net' } })
    await settled(engine)
    expect((await engine.search({ query: 'invoice' })).hits.find((h) => h.kind === 'message')!.webLink).toBeUndefined()
  })

  test('a file that came with a message is fetched once to be opened, and goes with its account', async () => {
    const w = workspace()
    const account = new FakeAccount()
    account.put('m1', { name: 'Invoice for the borewell', mime: 'message/rfc822', text: 'Please pay the invoice by Friday.', link: 'mid:m1' })
    account.put('m1/a', { name: '../invoice.txt', parent: 'm1', trail: ['Inbox', 'Invoice for the borewell'], file: { name: 'invoice.txt', body: 'Invoice total: forty thousand.' }, link: 'mid:m1' })
    // A link that would open a file or run something is not kept.
    account.put('m2', { name: 'Invoice overdue', mime: 'message/rfc822', text: 'Your invoice is overdue.', link: 'file:///Applications/Calculator.app' })
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], localPlugins: ['fake'], secrets: keychain().store })
    const source = await engine.addAccount({ plugin: 'fake', fields: { host: 'example.org', password: 'pw' } })
    await settled(engine)
    const hits = (await engine.search({ query: 'invoice' })).hits
    const file = hits.find((h) => h.kind !== 'message')!
    const message = hits.find((h) => h.kind === 'message')!
    expect(file.provenance).toMatchObject({ account: true, absolutePath: null })
    expect(file.link).toBe('mid:m1')
    expect(hits.find((h) => h.title === 'Invoice overdue')!.link).toBeUndefined()

    const got = await engine.getAccountFile({ itemId: file.itemId })
    // Kept under the data folder by a name that cannot leave it.
    expect(got.path.startsWith(join(w.dataDir, 'opened', String(source.id)) + sep)).toBe(true)
    expect(basename(got.path)).toBe('invoice.txt')
    expect(readFileSync(got.path, 'utf8')).toBe('Invoice total: forty thousand.')
    expect(got.size).toBe(30)
    // The second time it is not asked of the account, which cannot be reached now.
    account.failCall = new Unreachable('the server is away')
    writeFileSync(join(w.dataDir, 'opened', '.DS_Store'), 'x')
    writeFileSync(join(dirname(dirname(got.path)), '.DS_Store'), 'x')
    expect(await engine.getAccountFile({ itemId: file.itemId })).toEqual(got)

    await expect(engine.getAccountFile({ itemId: message.itemId })).rejects.toThrow('is a message, not a file')
    await expect(engine.getAccountFile({ itemId: file.itemId, sourceIds: [] })).rejects.toThrow('no file of an account')

    // A file that is on this machine already is opened where it lives, and stays there.
    account.failCall = null
    const ledger = join(w.dataDir, 'ledger.txt')
    writeFileSync(ledger, 'Ledger of the borewell.')
    account.put('m3', { name: 'ledger.txt', path: ledger })
    account.notify()
    await settled(engine)
    const local = (await engine.search({ query: 'ledger' })).hits[0]!
    expect(await engine.getAccountFile({ itemId: local.itemId })).toEqual({ path: ledger, size: 23 })
    expect(readFileSync(ledger, 'utf8')).toBe('Ledger of the borewell.')
    await engine.removeSource({ id: source.id })
    expect(existsSync(got.path)).toBe(false)
  })

  test('without a keychain the secrets are in a file only this user reads, and an account is read again after a restart', async () => {
    const w = workspace()
    const account = new FakeAccount()
    account.put('m1', { name: 'Minutes', mime: 'message/rfc822', text: 'We agreed to move the launch.' })
    const engine = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], secrets: null })
    const source = await engine.addAccount({ plugin: 'fake', name: 'Work mail', fields: { host: 'example.org', password: 'pw' } })
    expect(source.name).toBe('Work mail')
    await settled(engine)
    const file = join(w.dataDir, 'account-secrets.json')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ [source.id]: { password: 'pw' } })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    await engine.shutdown()
    engines.length = 0

    account.put('m2', { name: 'Follow up', mime: 'message/rfc822', text: 'The launch is now in March.' })
    const again = await start(w.dataDir, w.volumes, undefined, undefined, { plugins: [account.plugin], secrets: null })
    await eventually(again, 'launch', (t) => t.length === 2)
    // A build with no plugin for it keeps the account and what is indexed, and says why it is not read.
    await again.shutdown()
    engines.length = 0
    const bare = await start(w.dataDir, w.volumes)
    expect(await titles(bare, 'launch')).toEqual(['Follow up', 'Minutes'])
    await expect(bare.updateAccount({ id: source.id, fields: { password: 'x' } })).rejects.toThrow('no plugin named fake')
  })
})
