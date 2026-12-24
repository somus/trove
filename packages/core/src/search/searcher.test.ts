import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type TroveStore } from '../db/store.ts'
import { parseQuery } from '../query/parse.ts'
import type { Item as SourceItem } from '../source/plugin.ts'
import type { ChunkLoc, ItemKind, SearchFilters, SearchRequest } from '../types.ts'
import { FakeEmbedder, hashEmbed } from '../testing/fake-embedder.ts'
import { provenanceOf } from './provenance.ts'
import { createSearcher, SCORING, type Scoring } from './searcher.ts'

let dir: string
let store: TroveStore
let embedder: FakeEmbedder
const ids: Record<string, number> = {}
let ctxWork: number

const DAY = 86_400
const T0 = 1_700_000_000

function addItem(sourceId: number, path: string, kind: ItemKind, mtime: number, chunks: string[] | null) {
  const name = path.split('/').pop()!
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  const id = store.upsertItem({ sourceId, path, kind, title: name, ext, size: 1000, mtime, birthtime: null, inode: null })
  if (chunks === null) store.setItemState(id, 'meta_only')
  else {
    let pos = 0
    store.setItemContent(id, {
      contentHash: new Uint8Array([id]),
      chunks: chunks.map((text, i) => {
        const loc = { page: i + 1, charStart: pos, charEnd: pos + text.length }
        pos += text.length
        return { text, loc, vector: hashEmbed(text) }
      }),
    })
  }
  return id
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trove-search-'))
  store = openStore(join(dir, 'index.db'))
  embedder = new FakeEmbedder()
  store.upsertVolume({ uuid: 'VOL-1', name: 'Macintosh HD', mountPoint: '/', isExternal: false, isRemovable: false, fsType: 'apfs', online: true })
  store.upsertVolume({ uuid: 'VOL-2', name: 'Backup Disk', mountPoint: null, isExternal: true, isRemovable: true, fsType: 'exfat', online: false })
  const cfg = { includeCode: false, excludeGlobs: [] }
  const a = store.addSource({ kind: 'folder', name: 'Docs', volumeUuid: 'VOL-1', root: 'Users/me/Docs', enabled: true, config: cfg })
  const b = store.addSource({ kind: 'folder', name: 'Backup', volumeUuid: 'VOL-2', root: 'Backup', enabled: true, config: cfg })
  const c = store.addSource({ kind: 'folder', name: 'Other', volumeUuid: 'VOL-1', root: 'Users/me/Other', enabled: true, config: cfg })
  ctxWork = store.saveContext({ name: 'work', sourceIds: [a.id, c.id] }).id

  ids.acme = addItem(a.id, 'finance/invoice-acme.pdf', 'pdf', T0 - 10 * DAY, [
    'Invoice INV-2024-00157 from Acme Corp for consulting services. Total due 4200 EUR.',
  ])
  ids.garden = addItem(a.id, 'notes/garden.md', 'text', T0 - 2 * DAY, [
    'Shopping list: bread, milk, coffee and a new rake.',
    'The tomato plants in the garden need water every morning. Tomato harvest starts in August.',
  ])
  ids.sunset = addItem(a.id, 'photos/sunset beach.jpg', 'image', T0 - 5 * DAY, null)
  ids.tax = addItem(b.id, 'old/tax-return-2019.pdf', 'pdf', T0 - 400 * DAY, ['Tax return 2019 with deductions for the home office.'])
  ids.soup = addItem(c.id, 'recipes/tomato-soup.txt', 'text', T0 - 1 * DAY, ['Tomato soup recipe: roast tomato, garlic and basil.'])
  ids.globex = addItem(a.id, 'finance/invoice-globex.pdf', 'pdf', T0 - 20 * DAY, [
    'Invoice INV-2024-00158 from Globex for hardware. Consulting is not included in this invoice.',
  ])
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const req = (text: string, filters: SearchFilters = {}, extra: Partial<SearchRequest> = {}): SearchRequest => ({ text, filters, limit: 10, ...extra })
const itemIds = (hits: Array<{ itemId: number }>) => hits.map((h) => h.itemId)

describe('hybrid search', () => {
  test('results are per item with the best chunk snippet, loc and provenance', async () => {
    const s = createSearcher({ store, embedder })
    const r = await s.search(req('tomato garden'))
    expect(r.keywordOnly).toBe(false)
    expect(embedder.queries).toBe(1)
    const top = r.hits[0]!
    expect(top.itemId).toBe(ids.garden!)
    expect(top.matched).toEqual(['keyword', 'semantic', 'name'])
    expect(top.snippet).toContain('\u0001garden\u0002')
    expect(top.snippet).toContain('\u0001tomato\u0002')
    expect(top.snippet.length).toBeLessThan(260)
    expect(top.loc).toEqual({ page: 2, charStart: 50, charEnd: 140 })
    expect(top.provenance).toEqual({
      sourceId: 1,
      sourceName: 'Docs',
      volumeUuid: 'VOL-1',
      volumeName: 'Macintosh HD',
      online: true,
      folder: 'notes',
      absolutePath: join('/Users/me/Docs', 'notes', 'garden.md'),
    })
    expect(new Set(itemIds(r.hits)).size).toBe(r.hits.length)
  })

  test('identifier-like tokens rank the exact match first', async () => {
    const s = createSearcher({ store, embedder })
    expect(itemIds((await s.search(req('INV-2024-00157'))).hits)[0]).toBe(ids.acme!)
    const r = await s.search(req('consulting invoice INV-2024-00158'))
    expect(r.hits[0]!.itemId).toBe(ids.globex!)
    expect(r.hits[1]!.itemId).toBe(ids.acme!)
    expect(r.hits[0]!.score).toBeGreaterThan(r.hits[1]!.score)
  })

  test('exact phrase gets a boost', async () => {
    const s = createSearcher({ store, embedder })
    const r = await s.search(req('return 2019'))
    expect(r.hits[0]!.itemId).toBe(ids.tax!)
    expect(r.hits[0]!.score).toBeGreaterThan(0.5)
  })

  test('name-only hits for meta_only items', async () => {
    const s = createSearcher({ store, embedder })
    const r = await s.search(req('sunset'))
    expect(r.hits).toHaveLength(1)
    expect(r.hits[0]).toMatchObject({ itemId: ids.sunset!, kind: 'image', matched: ['name'], snippet: '', loc: null })
    // Folder names are part of the name index too.
    expect(itemIds((await s.search(req('photos beach'))).hits)).toContain(ids.sunset!)
  })

  test('a word still being typed is highlighted through to the end of the word', async () => {
    const r = await createSearcher({ store, embedder }).search({ text: 'toma', filters: {}, limit: 10, mode: 'keyword' })
    expect(r.hits.map((h) => h.itemId)).toContain(ids.soup!)
    expect(r.hits.find((h) => h.itemId === ids.soup)!.snippet).toContain('\u0001Tomato\u0002 soup')
  })

  test('a pasted document is searched by its first words only', async () => {
    const text = `${Array.from({ length: 20_000 }, (_, i) => `w${i}`).join(' ')}`
    const t0 = performance.now()
    await createSearcher({ store, embedder }).search({ text, filters: {}, limit: 10, mode: 'keyword' })
    expect(performance.now() - t0).toBeLessThan(500)
  })

  test('semantic-only hit gets a plain snippet', async () => {
    // Every term counts as common, so a failed AND gets no OR fallback and only the semantic arm can match.
    const s = createSearcher({ store, embedder, commonTermDocs: 0 })
    const r = await s.search(req('garden zebra'))
    expect(r.hits[0]!.itemId).toBe(ids.garden!)
    expect(r.hits[0]!.matched).toEqual(['semantic'])
    expect(r.hits[0]!.snippet).toContain('\u0001garden\u0002')
  })

  test('a file of a word or two is not found by its meaning, only by its words', async () => {
    const source = store.listSources()[0]!.id
    const stub = addItem(source, 'notes/Untitled.md', 'text', T0, ['garden'])
    const s = createSearcher({ store, embedder, commonTermDocs: 0 })
    // Half of the query is all of the stub: nothing is closer to it, and it is not shown.
    const hits = itemIds((await s.search(req('garden zebra'))).hits)
    expect(hits).toContain(ids.garden!)
    expect(hits).not.toContain(stub)
    expect(itemIds((await s.search(req('garden'))).hits)).toContain(stub)
  })

  test('a photo belongs to the period it was taken in, whenever its file was made', async () => {
    const source = store.listSources()[0]!.id
    const taken = T0 - 300 * DAY
    const photo = store.upsertItem({ sourceId: source, path: 'photos/IMG_0042.jpg', kind: 'image', title: 'IMG_0042.jpg', ext: 'jpg', size: 1000, mtime: T0, birthtime: T0, inode: null })
    store.setItemContent(photo, { contentHash: new Uint8Array([9]), chunks: [], days: [taken] })
    const s = createSearcher({ store, embedder })
    const within = (from: number, to: number) => s.search(req('IMG_0042', { modified: { from, to } })).then((r) => itemIds(r.hits))
    expect(await within(taken - DAY, taken + DAY)).toEqual([photo])
    expect(await within(T0 - DAY, T0 + DAY)).toEqual([photo])
    expect(await within(taken + 10 * DAY, taken + 20 * DAY)).toEqual([])
  })

  test('OR fallback when the AND query has too few hits', async () => {
    const s = createSearcher({ store, embedder })
    const r = await s.search(req('garden zebra', {}, { mode: 'keyword' }))
    expect(r.hits[0]!.itemId).toBe(ids.garden!)
    expect(r.hits[0]!.matched).toEqual(['keyword', 'name'])
  })

  test('the OR fallback ignores stopwords', async () => {
    const s = createSearcher({ store, embedder })
    // "for" and "the" occur in several chunks; "zebra" in none.
    const r = await s.search(req('for the zebra', {}, { mode: 'keyword' }))
    expect(r.hits).toEqual([])
  })

  test('common-term-only queries still return keyword hits (capped path)', async () => {
    const s = createSearcher({ store, embedder, commonTermDocs: 0 })
    const r = await s.search(req('tomato', {}, { mode: 'keyword' }))
    expect(new Set(itemIds(r.hits))).toEqual(new Set([ids.garden!, ids.soup!]))
  })

  test("mode 'keyword' does not call the embedder", async () => {
    const s = createSearcher({ store, embedder })
    const r = await s.search(req('tomato', {}, { mode: 'keyword' }))
    expect(embedder.queries).toBe(0)
    expect(r.keywordOnly).toBe(true)
    expect(r.hits.every((h) => !h.matched.includes('semantic'))).toBe(true)
    expect(new Set(itemIds(r.hits))).toEqual(new Set([ids.garden!, ids.soup!]))
  })

  test('embedder failure falls back to keyword, and the log says so once, and when it is over', async () => {
    const logs: string[] = []
    const s = createSearcher({ store, embedder, log: (l) => logs.push(l) })
    embedder.fail = true
    const r = await s.search(req('tomato'))
    await s.search(req('tomato soup'))
    expect(logs).toHaveLength(1)
    expect(logs[0]).toStartWith('searches are answered by words alone, the query model did not answer: ')
    embedder.fail = false
    await s.search(req('tomato'))
    await s.search(req('tomato'))
    expect(logs.slice(1)).toEqual(['searches are answered by meaning again'])
    // What was searched for is not the log's to keep.
    expect(logs.join(' ')).not.toContain('tomato')
    expect(r.keywordOnly).toBe(true)
    expect(new Set(itemIds(r.hits))).toEqual(new Set([ids.garden!, ids.soup!]))
  })

  test('query syntax characters are safe', async () => {
    const s = createSearcher({ store, embedder })
    for (const q of ['C++', 'a-b', '2024/00157', '"unbalanced', 'AND OR NOT', '*', '(x)', 'NEAR(a b)', ':']) {
      await s.search(req(q))
    }
    expect(itemIds((await s.search(req('2024/00157'))).hits)[0]).toBe(ids.acme!)
  })
})

describe('other spellings of a query word', () => {
  const top = async (text: string) => (await createSearcher({ store, embedder }).search(req(text, {}, { mode: 'keyword' }))).hits[0]?.itemId

  test('a plural finds the singular and the other way round, in names and in text', async () => {
    expect(await top('sunsets beaches')).toBe(ids.sunset!)
    expect(await top('tax returns')).toBe(ids.tax!)
    expect(await top('deduction office')).toBe(ids.tax!)
  })

  test('a word no file has is corrected to a name word one typing slip away', async () => {
    expect(await top('sunest')).toBe(ids.sunset!)
    expect(await top('invoice glboex')).toBe(ids.globex!)
    // Two slips are not corrected: the further a guess is from what was typed, the more often it is wrong.
    expect(await top('snuest')).toBeUndefined()
  })

  test('words of other scripts are whole words, found however they were typed', async () => {
    const src = store.listSources()[0]!.id
    const text = (path: string, body: string) => addItem(src, path, 'text', T0, [body])
    // Hindi: "din" (day) and "daan" (donation) differ only in a vowel sign.
    const day = text('hi/a.txt', '\u092A\u0939\u0932\u093E \u0926\u093F\u0928 \u0905\u091A\u094D\u091B\u093E \u0930\u0939\u093E')
    const gift = text('hi/b.txt', '\u0926\u093E\u0928 \u0915\u0940 \u0930\u0938\u0940\u0926 \u092E\u093F\u0932\u0940')
    const kw = async (q: string) => itemIds((await createSearcher({ store, embedder }).search(req(q, {}, { mode: 'keyword' }))).hits)
    expect(await kw('\u0926\u093F\u0928')).toEqual([day])
    expect(await kw('\u0926\u093E\u0928')).toEqual([gift])
    // A word with an ending attached is found by the word: Tamil "veedu" (house) in "veettil" is another stem, but
    // Hindi "rasid" finds "rasidein", and Kannada "mane" finds "maneyalli".
    const receipts = text('hi/c.txt', '\u0938\u092D\u0940 \u0930\u0938\u0940\u0926\u0947\u0902 \u091C\u092E\u093E \u0915\u0930\u0947\u0902')
    const house = text('kn/a.txt', '\u0CA8\u0CBE\u0CA8\u0CC1 \u0CAE\u0CA8\u0CC6\u0CAF\u0CB2\u0CCD\u0CB2\u0CBF \u0C87\u0CA6\u0CCD\u0CA6\u0CC7\u0CA8\u0CC6')
    expect((await kw('\u0930\u0938\u0940\u0926')).sort()).toEqual([gift, receipts].sort())
    expect(await kw('\u0CAE\u0CA8\u0CC6')).toEqual([house])
    // Arabic written with its short vowels is found without them, and the other way round.
    const school = text('ar/a.txt', '\u0647\u0630\u0647 \u0645\u064E\u062F\u0652\u0631\u064E\u0633\u064E\u0629 \u062C\u062F\u064A\u062F\u0629')
    expect(await kw('\u0645\u062F\u0631\u0633\u0629')).toEqual([school])
    expect(await kw('\u0645\u064E\u062F\u0652\u0631\u064E\u0633\u064E\u0629')).toEqual([school])
    // Chinese, Japanese and Thai run their words together: each is found by a word of the sentence.
    const zh = text('zh/a.txt', '\u6211\u4EEC\u660E\u5929\u53BB\u5317\u4EAC\u5F00\u4F1A\u8BA8\u8BBA\u9884\u7B97')
    const ja = text('ja/a.txt', '\u6771\u4EAC\u90FD\u306B\u884C\u304D\u307E\u3057\u305F\u3002\u4F1A\u8B70\u306E\u8B70\u4E8B\u9332\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044')
    const th = text('th/a.txt', '\u0E09\u0E31\u0E19\u0E08\u0E30\u0E44\u0E1B\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21\u0E17\u0E35\u0E48\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19\u0E1E\u0E23\u0E38\u0E48\u0E07\u0E19\u0E35\u0E49')
    expect(await kw('\u9884\u7B97')).toEqual([zh])
    expect(await kw('\u5317\u4EAC \u5F00\u4F1A')).toEqual([zh])
    expect(await kw('\u4F1A\u8B70')).toEqual([ja])
    expect(await kw('\u6771\u4EAC\u90FD')).toEqual([ja])
    expect(await kw('\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19')).toEqual([th])
    // Korean: a noun finds itself with a particle attached.
    const ko = text('ko/a.txt', '\uD559\uAD50\uC5D0\uC11C \uD68C\uC758\uB97C \uD588\uC2B5\uB2C8\uB2E4')
    expect(await kw('\uD559\uAD50 \uD68C\uC758')).toEqual([ko])
    // Hebrew written with its points is found without them.
    const he = text('he/a.txt', '\u05E9\u05C1\u05B8\u05DC\u05D5\u05B9\u05DD \u05E2\u05D5\u05B9\u05DC\u05B8\u05DD')
    expect(await kw('\u05E9\u05DC\u05D5\u05DD')).toEqual([he])
    // A word a PDF broke with a soft hyphen, and one drawn with a ligature.
    const pdf = text('en/a.txt', 'The certi\uFB01cate of regis\u00ADtration is attached.')
    expect(await kw('certificate registration')).toEqual([pdf])
    // The text itself is kept as it was written.
    expect(store.itemVectors(pdf, 0, 1)[0]!.text).toContain('certi\uFB01cate')
  })

  test('joined and split words find each other', async () => {
    const src = store.listSources()[0]!.id
    const form = addItem(src, 'tax/Form 16 FY 2025.pdf', 'pdf', T0, null)
    const deck = addItem(src, 'work/pitchdeck.key', 'other', T0, null)
    expect(await top('form16')).toBe(form)
    expect(await top('pitch deck')).toBe(deck)
    expect(await top('sunsetbeach')).toBe(ids.sunset!)
  })

  test('a name written as one word is found by its words', async () => {
    const src = store.listSources()[0]!.id
    const view = addItem(src, 'app/QuickTerminalScreen.swift', 'code', T0, null)
    addItem(src, 'app/TerminalSettings.swift', 'code', T0, null)
    expect(await top('quick terminal screen')).toBe(view)
    expect(await top('terminal screens')).toBe(view)
  })

  test('a rare word is corrected when a name word one slip away is far more common', async () => {
    const src = store.listSources()[0]!.id
    // The slip is in the index too, once, in the text of some other file.
    addItem(src, 'misc/old note.md', 'text', T0, ['Remember to tidy the utilites folder some day.'])
    for (let i = 0; i < 12; i++) addItem(src, `lib/utilities ${i}.zip`, 'archive', T0, null)
    const r = await createSearcher({ store, embedder }).search(req('utilites', {}, { mode: 'keyword', limit: 20 }))
    expect(r.hits.filter((h) => h.title.startsWith('utilities')).length).toBe(12)
  })

  test('a word still being typed keeps its prefix matches', async () => {
    const r = await createSearcher({ store, embedder }).search(req('suns', {}, { mode: 'keyword' }))
    expect(itemIds(r.hits)).toEqual([ids.sunset!])
  })
})

describe('file names', () => {
  test('a file with no text is found by some of the words in its name', async () => {
    const r = await createSearcher({ store, embedder }).search(req('sunset beach holiday', {}, { mode: 'keyword' }))
    expect(r.hits[0]!.itemId).toBe(ids.sunset!)
  })

  test('a file named with every word of the query comes before files that only mention them', async () => {
    const src = store.listSources()[0]!.id
    const named = addItem(src, 'scans/tomato harvest.jpg', 'image', T0, null)
    const r = await createSearcher({ store, embedder }).search(req('tomato harvest'))
    expect(itemIds(r.hits).slice(0, 2)).toEqual([named, ids.garden!])
  })
})

describe('every word together', () => {
  test('a file with all the words is not ranked below files that are only close in meaning', async () => {
    const src = store.listSources()[0]!.id
    for (let i = 0; i < 200; i++) addItem(src, `filler/f${i}.txt`, 'text', T0, [`alpha${i} beta${i} gamma${i} delta${i} epsilon${i} zeta${i}`])
    // A table row: the words are there, but among many others, so the passage is not close in meaning.
    const sheet = addItem(src, 'fest/schedule.pdf', 'pdf', T0, [
      'Event Category Venue Time Judges Rangoli Senior Hall B 14:00 three Painting Junior Hall A 10:00 two Quiz Open Library 12:00 one Mime Senior Stage 16:00 two Debate Junior Room 4 11:00 three',
    ])
    const about = Array.from({ length: 6 }, (_, i) => addItem(src, `notes/kolam ${i}.md`, 'text', T0, ['rangoli rangoli rangoli']))
    // The fake embedder scores shared words, so the floor and the word weight are lowered for the notes to count
    // as closer in meaning than the sheet.
    const ranked = async (scoring = {}) =>
      itemIds((await createSearcher({ store, embedder, scoring: { semanticFloor: 0.2, wordWeight: 0.5, ...scoring } }).search(req('rangoli senior hall', {}, { limit: 20 }))).hits)
    const before = (order: number[]) => about.filter((id) => order.includes(id) && order.indexOf(id) < order.indexOf(sheet)).length
    // Without the rule the notes, which have one of the three words but are closer in meaning, come first.
    expect(before(await ranked({ wholeMatchOver: 0 }))).toBeGreaterThan(0)
    const order = await ranked()
    expect(order).toContain(sheet)
    expect(before(order)).toBe(0)
  })
})

describe('copies', () => {
  test('files with the same content show once, with a count of the others', async () => {
    const src = store.listSources()[0]!.id
    const text = ['Minutes of the annual kite festival planning meeting.']
    const hash = new Uint8Array([200, 1])
    const add = (path: string) => {
      const id = addItem(src, path, 'text', T0, text)
      store.setItemContent(id, { contentHash: hash, chunks: text.map((t) => ({ text: t, loc: { charStart: 0, charEnd: t.length }, vector: hashEmbed(t) })) })
      return id
    }
    const copies = [add('a/kite minutes.md'), add('b/old/notes.md'), add('c/notes copy.md')]
    const r = await createSearcher({ store, embedder }).search(req('kite festival minutes'))
    const shown = r.hits.filter((h) => copies.includes(h.itemId))
    expect(shown.map((h) => [h.itemId, h.copies])).toEqual([[copies[0]!, 2]])
    // Different content is never folded in, and a file with no text has nothing to compare.
    expect((await createSearcher({ store, embedder }).search(req('invoice'))).hits.every((h) => h.copies === undefined)).toBe(true)
  })
})

describe('files the model finds unrelated', () => {
  test('need most of the words, not half of them', async () => {
    const src = store.listSources()[0]!.id
    // Enough passages for the model's view of the corpus to count.
    for (let i = 0; i < 30; i++) addItem(src, `filler/f${i}.txt`, 'text', T0, [`alpha${i} beta${i} gamma${i} delta${i} epsilon${i} zeta${i}`])
    const policy = addItem(src, 'insurance/policy wording.pdf', 'pdf', T0, [
      'Exclusions under this policy: cosmetic surgery, dental implants, vaccination unless after an animal bite, travel abroad, hazardous sports, see the schedule for limits and waiting periods of each benefit.',
    ])
    const s = createSearcher({ store, embedder })
    expect(itemIds((await s.search(req('cat vaccination schedule', {}, { mode: 'keyword' }))).hits)).toContain(policy)
    expect(itemIds((await s.search(req('cat vaccination schedule'))).hits)).not.toContain(policy)
    // Every word is enough on its own.
    expect(itemIds((await s.search(req('vaccination schedule'))).hits)).toContain(policy)
  })
})

describe('per-item limits', () => {
  // A long document whose chunks all match, added after a short one, so its chunks are also the newest.
  const book = (text: string, chunks: number) => addItem(1, 'books/book.txt', 'text', T0, Array.from({ length: chunks }, () => text))

  test('a long document does not hide other keyword matches', async () => {
    const small = addItem(1, 'memo/small.txt', 'text', T0, ['A short memo. One zebra was seen near the mill.'])
    book('The zebra zebra zebra crossed the river again near the old mill.', 400)
    const r = await createSearcher({ store, embedder }).search(req('zebra', {}, { mode: 'keyword' }))
    expect(itemIds(r.hits)).toContain(small)
    // The capped path for common terms collapses per item too.
    const capped = await createSearcher({ store, embedder, commonTermDocs: 0 }).search(req('zebra', {}, { mode: 'keyword' }))
    expect(itemIds(capped.hits)).toContain(small)
  })

  test('a long document does not hide other semantic matches', async () => {
    const small = addItem(1, 'memo/small.txt', 'text', T0, ['zebra herd at the river crossing'])
    book('zebra herd at the river crossing', 300)
    // Every term counts as common and the words are not in this order elsewhere: only the semantic arm can match.
    const r = await createSearcher({ store, embedder, commonTermDocs: 0 }).search(req('crossing river herd zebra'))
    const hit = r.hits.find((h) => h.itemId === small)
    expect(hit?.matched).toContain('semantic')
  })
})

describe('quoted phrases', () => {
  test('a quoted segment is matched as a phrase, unquoted words as AND', async () => {
    const s = createSearcher({ store, embedder })
    const kw = async (text: string) => itemIds((await s.search(req(text, {}, { mode: 'keyword' }))).hits)
    // The exact phrase first. The soup recipe has only "tomato", the commoner of the two words, which is not enough.
    expect(await kw('"tomato harvest"')).toEqual([ids.garden!])
    expect((await kw('harvest tomato'))[0]).toBe(ids.garden!)
    expect((await kw('"tomato harvest" august'))[0]).toBe(ids.garden!)
    expect((await kw('"roast tomato" garlic'))[0]).toBe(ids.soup!)
    // An unclosed quote runs to the end; FTS5 operators inside a phrase are plain words.
    expect(await kw('"tomato harvest')).toEqual([ids.garden!])
    expect(await kw('"zebra OR NOT"')).toEqual([])
  })

  test('a phrase finds the files that have it and no others', async () => {
    const a = addItem(1, 'cars/a.txt', 'text', T0, ['The red car was parked outside.'])
    const b = addItem(1, 'cars/b.txt', 'text', T0, ['A car painted red, then blue.'])
    const s = createSearcher({ store, embedder })
    const kw = async (text: string) => itemIds((await s.search(req(text, {}, { mode: 'keyword' }))).hits)
    expect(await kw('"red car"')).toEqual([a])
    expect(await kw('"car red"')).toEqual([])
    expect(await kw('"car painted"')).toEqual([b])
    const r = await s.search(req('"Acme Corp"', {}, { mode: 'keyword' }))
    expect(itemIds(r.hits)[0]).toBe(ids.acme!)
    expect(r.hits[0]!.snippet).toContain('\u0001Acme Corp\u0002')
  })
})

describe('robustness', () => {
  test('random Unicode queries never throw, parsed or raw, in both modes', async () => {
    const s = createSearcher({ store, embedder })
    const vocab = { sources: [{ id: 1, name: 'Docs' }], contexts: [{ id: ctxWork, name: 'work' }], now: T0, timeZone: 'UTC' }
    let seed = 1234
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % n
    }
    const pieces = [
      '"', '“', '”', "'", '*', '^', '-', ':', '(', ')', '{', '}', '+', '/', '\\', ' AND ', ' OR ', ' NOT ', 'NEAR(', 'NEAR/2',
      ' ', '  ', '\t', '\n', '\0', '\u0001', '\u0002', '\u001b[31m', '\u007f', '\u0085', '\u009b', '\u00ad', '\u200b', '\u202e', '\ufeff',
      '\ud800', '\udfff', '\ud83d', '\u037a', '\uff9e', '\ufe70', '\u0301', 'ͺ', 'tomato', 'garden', 'INV-2024-00157', 'in work',
      'last week', 'between monday and friday', 'type:pdf', 'path:', 'in:"', 'ext:md,', 'after:2026-02-30', 'newer_than:0d', 'ß', 'İ', '日本語',
      'é', 'x', '1', '2024',
    ]
    const randomString = () => {
      let out = ''
      const n = 1 + rnd(8)
      for (let i = 0; i < n; i++) out += rnd(3) === 0 ? String.fromCharCode(rnd(0x10000)) : pieces[rnd(pieces.length)]!
      return out
    }
    for (let i = 0; i < 2000; i++) {
      const q = randomString()
      const mode = i % 2 === 0 ? 'keyword' : 'hybrid'
      try {
        await s.search(req(q, {}, { mode }))
        const p = parseQuery(q, vocab)
        await s.search(req(p.text, p.filters, { mode: mode === 'keyword' ? 'hybrid' : 'keyword' }))
      } catch (err) {
        throw new Error(`query ${JSON.stringify(q)} threw: ${(err as Error).message}`)
      }
    }
  }, 60_000)

  test('tokens without index terms are dropped instead of failing', async () => {
    const s = createSearcher({ store, embedder })
    for (const q of ['tomato \u037a', 'tomato \uff9e', 'tomato \ufe70', '\u037a tomato', '"\u037a"']) {
      expect(itemIds((await s.search(req(q, {}, { mode: 'keyword' }))).hits).length).toBeGreaterThanOrEqual(q.includes('tomato') ? 2 : 0)
    }
  })
})

describe('filters', () => {
  const run = async (text: string, filters: SearchFilters) => new Set(itemIds((await createSearcher({ store, embedder }).search(req(text, filters))).hits))

  test('sourceIds and contextIds', async () => {
    expect(await run('tomato', { sourceIds: [3] })).toEqual(new Set([ids.soup!]))
    expect(await run('tomato', { contextIds: [ctxWork] })).toEqual(new Set([ids.garden!, ids.soup!]))
    expect(await run('tomato', { contextIds: [999] })).toEqual(new Set())
    expect(await run('tomato', { sourceIds: [1], contextIds: [ctxWork] })).toEqual(new Set([ids.garden!]))
  })

  test('kinds, exts, modified, pathContains', async () => {
    expect(await run('invoice', { kinds: ['pdf'] })).toEqual(new Set([ids.acme!, ids.globex!]))
    expect(await run('tomato', { kinds: ['text'], exts: ['.MD'] })).toEqual(new Set([ids.garden!]))
    expect(await run('invoice', { modified: { from: T0 - 15 * DAY } })).toEqual(new Set([ids.acme!]))
    expect(await run('invoice', { modified: { to: T0 - 10 * DAY } })).toEqual(new Set([ids.globex!]))
    expect(await run('invoice', { modified: { from: T0 - 10 * DAY, to: T0 } })).toEqual(new Set([ids.acme!]))
    expect(await run('invoice', { pathContains: 'ACME' })).toEqual(new Set([ids.acme!]))
    expect(await run('tomato', { pathContains: '%' })).toEqual(new Set())
  })

  test('filters apply to the semantic arm exactly', async () => {
    const s = createSearcher({ store, embedder, commonTermDocs: 0 })
    const r = await s.search(req('garden zebra', { sourceIds: [3] }))
    expect(r.hits).toEqual([])
  })

  test('empty text lists matching items newest first', async () => {
    const s = createSearcher({ store, embedder })
    const r = await s.search(req('', { sourceIds: [1] }))
    expect(itemIds(r.hits)).toEqual([ids.garden!, ids.sunset!, ids.acme!, ids.globex!])
    expect(r.hits[0]).toMatchObject({ snippet: '', loc: null, matched: [] })
    expect(embedder.queries).toBe(0)
    expect(itemIds((await s.search(req('  ', { kinds: ['pdf'] }, { limit: 2 }))).hits)).toEqual([ids.acme!, ids.globex!])
  })
})

describe('offline volumes', () => {
  test('offline items are found with null absolutePath, and hidden by includeOffline: false', async () => {
    const s = createSearcher({ store, embedder })
    const r = await s.search(req('tax return'))
    expect(r.hits[0]!.itemId).toBe(ids.tax!)
    expect(r.hits[0]!.provenance).toMatchObject({ online: false, absolutePath: null, volumeName: 'Backup Disk', folder: 'old' })
    expect(itemIds((await s.search(req('tax return', { includeOffline: false }))).hits)).not.toContain(ids.tax!)
    // Name search works for offline items.
    expect(itemIds((await s.search(req('tax-return-2019', {}, { mode: 'keyword' }))).hits)[0]).toBe(ids.tax!)

    store.setVolumeMount('VOL-2', '/Volumes/Backup Disk')
    const online = (await s.search(req('tax return', { includeOffline: false }))).hits[0]!
    expect(online.provenance).toMatchObject({ online: true, absolutePath: join('/Volumes/Backup Disk', 'Backup', 'old', 'tax-return-2019.pdf') })
  })

  test('a path filter finds an item by any of its places, and what came with it too', async () => {
    const mail = store.addSource({ kind: 'account', name: 'me@gmail.com', plugin: 'imap', enabled: true, config: { settings: {}, collections: {} } })
    const item = (id: string, name: string, more: Partial<SourceItem> = {}): SourceItem => ({ id, version: '1', name, trail: ['Clubs', 'Chess'], collection: 'Clubs/Chess', modifiedAt: T0 * 1000, content: 'none', ...more })
    const twice = store.upsertAccountItem(mail.id, item('m1', 'Pangolin fixtures', { also: [['Receipts'], ['Inbox']] }), { kind: 'message', ext: '' })
    const file = store.upsertAccountItem(mail.id, item('m1/1', 'pangolin-table.pdf', { trail: ['Clubs', 'Chess', 'Pangolin fixtures'], also: [['Receipts', 'Pangolin fixtures'], ['Inbox', 'Pangolin fixtures']], parent: 'm1' }), { kind: 'pdf', ext: 'pdf' })
    const once = store.upsertAccountItem(mail.id, item('m2', 'Pangolin rota'), { kind: 'message', ext: '' })
    const s = createSearcher({ store, embedder })
    const found = async (pathContains: string) => new Set(itemIds((await s.search(req('pangolin', { pathContains }, { mode: 'keyword' }))).hits))
    expect(await found('chess')).toEqual(new Set([twice, file, once]))
    expect(await found('Receipts')).toEqual(new Set([twice, file]))
    expect(await found('inbox')).toEqual(new Set([twice, file]))
    expect(await found('junk')).toEqual(new Set())
    // The place it is shown in stays the one of its path.
    expect((await s.search(req('pangolin fixtures', { pathContains: 'receipts' }, { mode: 'keyword' }))).hits[0]!.provenance.folder).toBe('Clubs/Chess')
  })

  test("an account's item is found with no volume and no path, and counts as offline while its sync fails", async () => {
    const mail = store.addSource({ kind: 'account', name: 'me@example.org', plugin: 'imap', enabled: true, config: { settings: {}, collections: {} } })
    const id = store.upsertAccountItem(mail.id, { id: 'm1', version: '1', name: 'Pangolin census', trail: ['Inbox'], collection: 'Inbox', modifiedAt: T0 * 1000, content: 'text' }, { kind: 'text', ext: '' })
    store.setItemContent(id, { contentHash: new Uint8Array([1]), chunks: [{ text: 'The pangolin census counted forty burrows.', loc: { charStart: 0, charEnd: 42 }, vector: hashEmbed('The pangolin census counted forty burrows.') }] })
    const s = createSearcher({ store, embedder })
    const hit = (await s.search(req('pangolin census', { includeOffline: false }))).hits[0]!
    expect(hit).toMatchObject({ itemId: id, title: 'Pangolin census' })
    expect(hit.provenance).toEqual({ sourceId: mail.id, sourceName: 'me@example.org', volumeUuid: '', volumeName: '', online: true, folder: 'Inbox', absolutePath: null, account: true })
    expect(provenanceOf(store, store.getItem(id)!)).toEqual(hit.provenance)

    store.setSyncState(mail.id, { error: 'mail.example.org did not answer' })
    expect((await s.search(req('pangolin census'))).hits[0]!.provenance.online).toBe(false)
    expect(itemIds((await s.search(req('pangolin census', { includeOffline: false }))).hits)).not.toContain(id)
    expect(itemIds((await s.search(req('tomato', { includeOffline: false }))).hits)).toContain(ids.soup!)
  })
})

describe('senders', () => {
  test('a name, address or domain alone finds what the sender sent, above the fold', async () => {
    const mail = store.addSource({ kind: 'account', name: 'me@example.org', plugin: 'imap', enabled: true, config: { settings: {}, collections: {} } })
    let n = 0
    const put = (name: string, author: { name?: string; address?: string }) => {
      const id = `m${++n}`
      return store.upsertAccountItem(mail.id, { id, version: '1', name, trail: ['Inbox'], collection: 'Inbox', modifiedAt: (T0 + n * DAY) * 1000, content: 'text', author }, { kind: 'message', ext: '' })
    }
    const s = createSearcher({ store, embedder })
    const laptops = put('Collecting the laptops', { name: 'Tanvi Kapoor', address: 'tanvi@nimbus.example' })
    const club = put('Saturday club', { name: 'Tanvi Kapoor', address: 'tanvi@nimbus.example' })
    for (const mode of ['hybrid', 'keyword'] as const) {
      for (const query of ['tanvi kapoor', 'Kapoor', 'tanvi@nimbus.example', 'nimbus.example']) {
        const { hits } = await s.search(req(query, {}, { mode }))
        expect(itemIds(hits).slice(0, 2)).toEqual([club, laptops])
        expect(hits.slice(0, 2).some((h) => h.weak)).toBe(false)
      }
      // The start of a name, a part of an address and a sender beside other words are not a sender's name.
      for (const query of ['tan', 'nimbus', 'tanvi kapoor zebra']) expect(itemIds((await s.search(req(query, {}, { mode }))).hits)).not.toContain(club)
    }
    expect(itemIds((await s.search(req('tanvi kapoor', { sourceIds: [1] }))).hits)).not.toContain(club)
    // A sender who writes for the first time after a search.
    const boards = put('Your boards', { address: 'orders@fabnest.example' })
    expect(itemIds((await s.search(req('fabnest.example'))).hits)[0]).toBe(boards)
  })
})

describe('filter allow-set cache', () => {
  test('filtered semantic results follow writes on this connection and from another one', async () => {
    const s = createSearcher({ store, embedder, commonTermDocs: 0 })
    const semantic = async (text: string, filters: SearchFilters) =>
      (await s.search(req(text, filters))).hits.filter((h) => h.matched.includes('semantic')).map((h) => h.itemId)
    const filters = { sourceIds: [3], kinds: ['text' as const] }
    expect(await semantic('volcano lava ash', filters)).not.toContain(ids.garden!)
    // Same connection: a new matching item, then a moved one.
    const lava = addItem(3, 'geo/lava.txt', 'text', T0, ['volcano lava ash'])
    expect(await semantic('volcano lava ash', filters)).toContain(lava)
    store.db.run('update items set kind = ? where id = ?', ['pdf', lava])
    expect(await semantic('volcano lava ash', filters)).not.toContain(lava)
    // Another connection (a second process in production) writes; this one sees it through data_version.
    const other = openStore(join(dir, 'index.db'))
    try {
      other.db.run('update items set kind = ? where id = ?', ['text', lava])
    } finally {
      other.close()
    }
    expect(await semantic('volcano lava ash', filters)).toContain(lava)
  })
})

describe('pictures', () => {
  /** A unit vector at cosine `cos` to the query's. */
  function near(query: string, cos: number): Float32Array {
    const q = hashEmbed(query)
    const other = hashEmbed('zzzunrelated')
    return q.map((x, i) => cos * x + Math.sqrt(1 - cos * cos) * other[i]!)
  }
  function addPicture(path: string, vector: Float32Array, text?: string) {
    const id = store.upsertItem({ sourceId: 1, path, kind: 'image', title: path.split('/').pop()!, ext: 'jpg', size: 50_000, mtime: T0, birthtime: null, inode: null })
    const words = text ? [{ text, loc: { charStart: 0, charEnd: text.length }, vector: hashEmbed(text) }] : []
    store.setItemContent(id, { contentHash: new Uint8Array([id]), chunks: [...words, { text: '', loc: { charStart: 0, charEnd: 0 }, vector, media: 'picture' }] })
    return id
  }

  test('a picture is found by what it shows, when it is close enough to the query', async () => {
    const bear = addPicture('photos/IMG_0042.jpg', near('grizzly bear sitting on grass', 0.75))
    const blur = addPicture('photos/IMG_0043.jpg', near('grizzly bear sitting on grass', 0.6))
    const s = createSearcher({ store, embedder })
    const { hits } = await s.search(req('grizzly bear sitting on grass'))
    expect(hits[0]).toMatchObject({ itemId: bear, matched: ['semantic'], matchedIn: 'picture', snippet: '' })
    expect(itemIds(hits)).not.toContain(blur)
  })

  test('a picture is found by the text in it, and shows that text', async () => {
    const pass = addPicture('photos/IMG_0044.jpg', near('something else', 0.1), 'Boarding pass gate 14 to Lisbon')
    const { hits } = await createSearcher({ store, embedder }).search(req('boarding pass lisbon'))
    expect(hits[0]).toMatchObject({ itemId: pass, matchedIn: 'text', snippet: expect.stringContaining('Lisbon') })
  })

  test('a few broken words read in a photo are not found by their meaning, a picture of real text is', async () => {
    const add = (path: string, text: string, vector: Float32Array) => {
      const id = store.upsertItem({ sourceId: 1, path, kind: 'image', title: path.split('/').pop()!, ext: 'jpg', size: 50_000, mtime: T0, birthtime: null, inode: null })
      const chunks = [
        { text, loc: { charStart: 0, charEnd: text.length }, vector },
        { text: '', loc: { charStart: 0, charEnd: 0 }, vector: hashEmbed(`qqq${path}`), media: 'picture' as const },
      ]
      store.setItemContent(id, { contentHash: new Uint8Array([id]), chunks })
      return id
    }
    const junk = add('photos/IMG_0050.jpg', 'B CFF FFS\nS.L.T.B.', near('zzzledger figures', 0.9))
    const slide = add('photos/IMG_0051.jpg', 'Quarterly results slide with revenue numbers and growth', near('zzzledger figures', 0.9))
    const { hits } = await createSearcher({ store, embedder }).search(req('zzzledger figures'))
    expect(hits[0]).toMatchObject({ itemId: slide, matchedIn: 'text' })
    expect(itemIds(hits)).not.toContain(junk)
  })

  // The fake embedder gives a one-word query a single component, which int8 vectors cap at 0.5: these tests lower
  // the picture floor to 0.3 and keep the step.
  const lowFloor = { pictureFloor: 0.3 }

  test('pictures that show the word well are not folded under a file named with it; a picture that barely does is', async () => {
    addItem(1, 'forms/kitchen-registration.txt', 'text', T0, ['Kitchen registration form for the community kitchen.'])
    const good = addPicture('photos/IMG_0060.jpg', near('kitchen', 0.45))
    const close = addPicture('photos/IMG_0061.jpg', near('kitchen', 0.42))
    const faint = addPicture('photos/IMG_0062.jpg', near('kitchen', 0.33))
    const { hits } = await createSearcher({ store, embedder, scoring: lowFloor }).search(req('kitchen'))
    const weak = (id: number) => hits.find((h) => h.itemId === id)?.weak ?? false
    expect(hits[0]!.title).toBe('kitchen-registration.txt')
    expect(itemIds(hits)).toContain(faint)
    expect([weak(good), weak(close), weak(faint)]).toEqual([false, false, true])
  })

  test('a file named with most of the query that lacks the word that says which is a weaker match', async () => {
    const go = addItem(1, 'books/100 Go Mistakes.txt', 'text', T0, ['One hundred mistakes developers make, and how to avoid each of them.'])
    const notes = addItem(1, 'notes/ownership.txt', 'text', T0, ['Mistakes I made learning rust: fighting the borrow checker.'])
    const s = createSearcher({ store, embedder })
    const weak = async (query: string, id: number, extra: Partial<SearchRequest> = {}) => (await s.search(req(query, {}, extra))).hits.find((h) => h.itemId === id)?.weak
    // It has "100" and "mistakes" in its name and "rust" nowhere: shown, under the fold.
    expect(await weak('100 rust mistakes', go)).toBe(true)
    expect(await weak('100 go mistakes', go)).toBeUndefined()
    // A file found by its text, with few of the words in its name, is judged as before.
    expect(await weak('rust mistakes', notes)).toBeUndefined()
    // A word no file has says nothing about which file: it may be another word for what this one says.
    expect(await weak('100 blunders mistakes', go)).toBeUndefined()

    // The file of the month asked for lacks the word "july" and is the right one.
    const july = 1_783_500_000
    const bill = addItem(1, 'bills/electricity-bill-2026-07.txt', 'text', july, ['Units consumed and the amount due.'])
    addItem(1, 'diary.txt', 'text', T0, ['In july the rains came late.'])
    expect(await weak('electricity bill july 2026', bill, { prefer: { from: july - 10 * DAY, to: july + 10 * DAY } })).toBeUndefined()
    expect(await weak('electricity bill july 2026', bill)).toBe(true)
  })

  test('a word no text has is what the pictures show, not the start of a longer word or a slip, when they show it well', async () => {
    const claim = addItem(1, 'health/cataract-claim.md', 'text', T0, ['Claim for the surgery of the left eye.'])
    const sweep = addItem(1, 'sounds/sweep.m4a', 'audio', T0, null)
    const s = createSearcher({ store, embedder, scoring: lowFloor })
    expect(itemIds((await s.search(req('cat'))).hits)).toContain(claim)
    expect(itemIds((await s.search(req('sheep'))).hits)).toContain(sweep)
    const cat = addPicture('photos/IMG_0070.jpg', near('cat', 0.45))
    const sheep = addPicture('photos/IMG_0071.jpg', near('sheep', 0.45))
    for (const [word, picture, other] of [['cat', cat, claim], ['sheep', sheep, sweep]] as const) {
      const { hits } = await s.search(req(word))
      expect(hits[0]).toMatchObject({ itemId: picture, matchedIn: 'picture' })
      expect(itemIds(hits)).not.toContain(other)
    }
  })

  test('for a short query, a picture that shows the thing well stands above a recording where the word is said', async () => {
    const walk = addItem(1, 'memos/walk.m4a', 'audio', T0, ['We saw a zzzheron by the lake this morning.'])
    const named = addItem(1, 'memos/zzzheron.m4a', 'audio', T0, ['Notes from the lake.'])
    const notes = addItem(1, 'notes/lake.txt', 'text', T0, ['The zzzheron count for the lake this year.'])
    const good = addPicture('photos/IMG_0080.jpg', near('zzzheron', 0.36))
    const faint = addPicture('photos/IMG_0081.jpg', near('zzzheron', 0.33))
    const order = async (scoring: Partial<Scoring>) => itemIds((await createSearcher({ store, embedder, scoring: { ...lowFloor, ...scoring } }).search(req('zzzheron'))).hits)
    const off = await order({ sightOverSaid: 0 })
    const on = await order({})
    expect(off.indexOf(walk)).toBeLessThan(off.indexOf(good))
    expect(on.indexOf(good)).toBeLessThan(on.indexOf(walk))
    // The picture takes the recording's place and no more: the document and the recording named with the word stay put.
    expect(on.indexOf(good)).toBe(off.indexOf(walk))
    for (const id of [named, notes]) expect(on.indexOf(id)).toBe(off.indexOf(id))
    expect(on.indexOf(walk)).toBeLessThan(on.indexOf(faint))
  })

  test('pictures take no part in how text is judged, and their vectors go only to a device that asks for them', async () => {
    const pass = addPicture('photos/IMG_0044.jpg', near('something else', 0.1), 'Boarding pass gate 14 to Lisbon')
    const before = await createSearcher({ store, embedder }).search(req('tomato garden water'))
    for (let k = 0; k < 30; k++) addPicture(`photos/P${k}.jpg`, near(`picture number ${k}`, 0.9))
    const after = await createSearcher({ store, embedder }).search(req('tomato garden water'))
    expect(after.hits.map((h) => [h.itemId, h.score])).toEqual(before.hits.map((h) => [h.itemId, h.score]))
    expect(store.itemVectors(pass, 0, 10).map((p) => p.text)).toEqual(['Boarding pass gate 14 to Lisbon'])
    expect(store.itemVectors(pass, 0, 10, true).map((p) => [p.text, p.kind])).toEqual([['Boarding pass gate 14 to Lisbon', 0], ['', 1]])
  })
})

describe('recordings', () => {
  test('a recording whose words were written down is found by them, and the result shows the words and the moment', async () => {
    const id = store.upsertItem({ sourceId: 1, path: 'memos/budget.m4a', kind: 'audio', title: 'budget.m4a', ext: 'm4a', size: 50_000, mtime: T0, birthtime: null, inode: null })
    const said = ['welcome everyone to the call', 'the zzzbudget meeting moves to friday']
    store.setItemContent(id, { contentHash: new Uint8Array([id]), chunks: said.map((text, i) => ({ text, loc: { charStart: 0, charEnd: text.length, second: i * 30 }, vector: hashEmbed(text) })) })
    const { hits } = await createSearcher({ store, embedder }).search(req('zzzbudget'))
    expect(hits[0]).toMatchObject({ itemId: id, loc: { second: 30 } })
    expect(hits[0]!.snippet.replace(/[\u0001\u0002]/g, '')).toBe('at 0:30: the zzzbudget meeting moves to friday')
  })

  test('a recording is found by what is said in it, and the result says where', async () => {
    const q = hashEmbed('grizzly bear sitting on grass')
    const other = hashEmbed('zzzunrelated')
    const near = (cos: number) => q.map((x, i) => cos * x + Math.sqrt(1 - cos * cos) * other[i]!)
    const add = (path: string, windows: Float32Array[], frames: Float32Array[] = []) => {
      const id = store.upsertItem({ sourceId: 1, path, kind: 'audio', title: path.split('/').pop()!, ext: 'm4a', size: 50_000, mtime: T0, birthtime: null, inode: null })
      const pieces = (media: 'picture' | 'audio', vectors: Float32Array[]) => vectors.map((vector, i) => ({ text: '', loc: { charStart: 0, charEnd: 0, second: 3720 + i * 5 }, vector, media }))
      store.setItemContent(id, { contentHash: new Uint8Array([id]), chunks: [...pieces('picture', frames), ...pieces('audio', windows)] })
      return id
    }
    const call = add('memos/call.m4a', [hashEmbed('qqqfirst'), hashEmbed('qqqsecond'), near(0.76)])
    const song = add('memos/song.m4a', [hashEmbed('qqqthird'), near(0.6)])
    const { hits } = await createSearcher({ store, embedder }).search(req('grizzly bear sitting on grass'))
    expect(hits[0]).toMatchObject({ itemId: call, matched: ['semantic'], snippet: 'at 1:02:10', loc: { second: 3730 } })
    expect(itemIds(hits)).not.toContain(song)
    // A video whose frames show something else is found by what is said in it all the same, at that moment.
    const film = add('clips/talk.mp4', [hashEmbed('qqqfourth'), near(0.8)], [near(0.5), hashEmbed('qqqfifth')])
    const again = await createSearcher({ store, embedder }).search(req('grizzly bear sitting on grass'))
    expect(again.hits[0]).toMatchObject({ itemId: film, snippet: 'at 1:02:05', matchedIn: 'sound' })
  })

  /** A video or recording with passages said every 30 seconds and a frame or window of sound every 5. */
  function addFilm(path: string, said: string[], media: 'picture' | 'audio', vectors: Float32Array[]) {
    const id = store.upsertItem({ sourceId: 1, path, kind: 'video', title: path.split('/').pop()!, ext: 'mp4', size: 50_000, mtime: T0, birthtime: null, inode: null })
    const words = said.map((text, i) => ({ text, loc: { charStart: 0, charEnd: text.length, second: i * 30 }, vector: hashEmbed(text) }))
    const pieces = vectors.map((vector, i) => ({ text: '', loc: { charStart: 0, charEnd: 0, second: i * 5 }, vector, media }))
    store.setItemContent(id, { contentHash: new Uint8Array([id]), chunks: [...words, ...pieces] })
    return id
  }
  const toward = (query: string, cos: number) => hashEmbed(query).map((x, i) => cos * x + Math.sqrt(1 - cos * cos) * hashEmbed('zzzunrelated')[i]!)

  test('a video found by what a frame shows shows that frame, not a passage said that mentions a word of the query', async () => {
    const frames = Array.from({ length: 12 }, (_, i) => (i === 4 ? toward('grizzly bear sitting on grass', 0.8) : hashEmbed(`qqqframe${i}`)))
    const film = addFilm('clips/park.mp4', ['we talked about the bear on the drive home', 'then lunch and the long walk back'], 'picture', frames)
    const { hits } = await createSearcher({ store, embedder }).search(req('grizzly bear sitting on grass'))
    expect(hits[0]).toMatchObject({ itemId: film, matchedIn: 'picture', snippet: 'at 0:20', loc: { second: 20 } })
  })

  test('what a recording says, close in meaning only, counts for less than a document as close', async () => {
    const add = (path: string, kind: 'text' | 'audio', loc: ChunkLoc) => {
      const id = store.upsertItem({ sourceId: 1, path, kind, title: path.split('/').pop()!, ext: path.split('.').pop()!, size: 50_000, mtime: T0, birthtime: null, inode: null })
      store.setItemContent(id, { contentHash: new Uint8Array([id]), chunks: [{ text: 'qqqnone of the words', loc, vector: toward('lighthouse keeper rowing ashore', 0.9) }] })
      return id
    }
    // Enough other passages for the query to be judged against the corpus.
    for (let k = 0; k < 30; k++) addItem(1, `notes/other-${k}.txt`, 'text', T0, [`qqqother passage number ${k}`])
    const doc = add('notes/coast.txt', 'text', { charStart: 0, charEnd: 20 })
    const book = add('books/chapter.m4a', 'audio', { charStart: 0, charEnd: 20, second: 30 })
    const { hits } = await createSearcher({ store, embedder }).search(req('lighthouse keeper rowing ashore'))
    expect(itemIds(hits).slice(0, 2)).toEqual([doc, book])
    expect(hits[0]!.score - hits[1]!.score).toBeCloseTo(SCORING.saidMargin)
  })

  test('a passage found by its words shows its words at the moment in it that sounds closest to the query', async () => {
    const windows = Array.from({ length: 12 }, (_, i) => (i === 8 ? toward('zzzbudget meeting', 0.75) : hashEmbed(`qqqwindow${i}`)))
    const call = addFilm('clips/call.mp4', ['welcome everyone to the call', 'the zzzbudget meeting moves to friday'], 'audio', windows)
    const { hits } = await createSearcher({ store, embedder }).search(req('zzzbudget meeting'))
    expect(hits[0]).toMatchObject({ itemId: call, matchedIn: 'text', loc: { second: 40 } })
    expect(hits[0]!.snippet.replace(/[\u0001\u0002]/g, '')).toBe('at 0:40: the zzzbudget meeting moves to friday')
  })
})

describe('index refresh', () => {
  test('new, replaced and deleted content is visible to the next search', async () => {
    const s = createSearcher({ store, embedder, commonTermDocs: 0 })
    expect((await s.search(req('volcano'))).hits).toEqual([])

    const id = addItem(1, 'geo/volcano.txt', 'text', T0, ['A volcano erupts lava and ash.'])
    const r1 = await s.search(req('lava'))
    expect(r1.hits[0]).toMatchObject({ itemId: id, matched: ['keyword', 'semantic'], snippet: 'A volcano erupts \u0001lava\u0002 and ash.' })
    expect((await s.search(req('erupts zebra'))).hits[0]).toMatchObject({ itemId: id, matched: ['semantic'] })

    store.setItemContent(id, { contentHash: new Uint8Array([9]), chunks: [{ text: 'Glaciers move slowly.', loc: { charStart: 0, charEnd: 21 }, vector: hashEmbed('Glaciers move slowly.') }] })
    expect(itemIds((await s.search(req('lava'))).hits)).not.toContain(id)
    expect(itemIds((await s.search(req('glaciers'))).hits)[0]).toBe(id)

    store.deleteItem(id)
    expect(itemIds((await s.search(req('glaciers'))).hits)).not.toContain(id)
    store.deleteItem(ids.garden!)
    expect(itemIds((await s.search(req('garden water morning'))).hits)).not.toContain(ids.garden!)
  })
})
