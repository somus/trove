/**
 * Drives the panel through GPUIX's GPU-backed test renderer with the fake
 * engine. Keys go through GPUI's real keystroke dispatch; file actions are
 * recorded instead of run.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import type { SearchHit } from '@trove/core/types'

import { droppingEngine, FakeEngine } from '../dev/fake-engine'
import { MAC, mailAppLink } from '../platform'
import { GRID_COLUMNS, KIND_TABS } from './SearchView'
import { FIXED_NOW, mount, QUICK_SEARCH, sleep, until } from '../testing/harness'

let close: (() => Promise<void>) | null = null
afterEach(async () => {
  await close?.()
  close = null
})

async function setup(opts: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ searchDelays: QUICK_SEARCH, ...opts })
  close = m.close
  return m
}

const settled = (s: string) => /keyword \+ semantic|keyword only|warming up/.test(s)
const countLabel = (hits: SearchHit[]) => `${hits.length}${hits.length >= 200 ? '+' : ''} results`

async function expected(engine: FakeEngine, query: string, mode: 'keyword' | 'hybrid' = 'hybrid') {
  const res = await engine.search({ query, mode, limit: 200 })
  engine.calls.length = 0
  return res.hits
}

type SearchInput = Parameters<FakeEngine['search']>[0]
/** Keeps back the answers to the searches `held` picks, until the function it returns is called. */
function holdBack(engine: FakeEngine, held: (input: SearchInput) => boolean) {
  const { promise, resolve } = Promise.withResolvers<void>()
  const search = engine.search.bind(engine)
  engine.search = async (input) => {
    const res = await search(input)
    if (held(input)) await promise
    return res
  }
  return resolve
}
const byWords = (input: SearchInput) => input.mode === 'keyword'
const byMeaning = (input: SearchInput) => input.mode === 'hybrid'
/** Asks the connected device too. */
const live = (input: SearchInput) => input.live !== false

describe('small pictures', () => {
  it('a picture on this machine shows itself in place of its icon, and other files keep theirs', async () => {
    const m = await setup()
    const asked: number[] = []
    m.engine.thumbnail = async (input) => {
      asked.push(input.itemId)
      return { path: join(import.meta.dir, '..', '..', '..', '..', 'packages', 'core', 'test-fixtures', 'sample-picture.jpg') }
    }
    const hits = (await expected(m.engine, 'harbour')).slice(0, 6)
    const pictures = hits.flatMap((h, i) => (h.kind === 'image' && h.provenance.online ? [i] : []))
    expect(pictures.length).toBeGreaterThan(0)
    await m.input.fill('harbour')
    await until(() => m.exists(`thumb-${pictures[0]}`), Boolean)
    expect(asked).toContain(hits[pictures[0]!]!.itemId)

    // The count is the new query's: the line still reads as settled for the old results until the new ones land.
    const budget = await expected(m.engine, 'budget')
    await m.input.fill('budget')
    await until(() => m.text('meta'), (s) => s.startsWith(countLabel(budget)) && settled(s))
    expect(await m.exists('thumb-0')).toBe(false)
  })

  it('a file with no picture has the icon of its type where the system gives one, asked once for a type', async () => {
    const asked: string[] = []
    const picture = join(import.meta.dir, '..', '..', '..', '..', 'packages', 'core', 'test-fixtures', 'sample-picture.jpg')
    const m = await setup({ iconOf: async (ext) => (asked.push(ext), ext === 'pdf' ? picture : null) })
    const hits = await expected(m.engine, 'budget')
    const pdf = hits.findIndex((h) => h.ext === 'pdf')
    const other = hits.findIndex((h) => h.ext !== 'pdf' && h.kind !== 'image' && h.kind !== 'video')
    expect(pdf).toBeGreaterThanOrEqual(0)
    expect(Math.max(pdf, other)).toBeLessThan(6)
    await m.input.fill('budget')
    await until(() => m.exists(`icon-${pdf}`), Boolean)
    // A type the system has no icon for keeps the glyph of its kind.
    expect(await m.exists(`icon-${other}`)).toBe(false)
    expect(asked.filter((e) => e === 'pdf')).toHaveLength(1)
  })

  it('a PDF shows the page that was found beside the results, and its icon in the list', async () => {
    const m = await setup()
    const asked: Array<{ itemId: number; page?: number }> = []
    const thumbnail = m.engine.thumbnail
    m.engine.thumbnail = (input) => (asked.push(input), thumbnail(input))
    const hits = await expected(m.engine, 'budget')
    const pdf = hits.findIndex((h) => h.kind === 'pdf' && h.provenance.online && !h.provenance.device)
    expect(pdf).toBeGreaterThanOrEqual(0)
    await m.input.fill('budget')
    await until(() => m.text('meta'), settled)
    for (let i = 0; i < pdf; i++) await m.input.press('down')
    await until(() => m.exists('preview-page'), Boolean)
    const hit = hits[pdf]!
    expect(asked).toEqual([{ itemId: hit.itemId, ...(hit.loc?.page && hit.loc.page > 1 ? { page: hit.loc.page } : {}) }])
  })
})

describe('a kind chosen by its tab', () => {
  it('every tab narrows to its kind, and none puts its word into the field', async () => {
    const m = await setup()
    await m.input.fill('report')
    await until(() => m.text('meta'), settled)
    for (const tab of KIND_TABS) {
      await m.app.getByTestId(`kind-${tab.id}`).click()
      await until(async () => m.engine.calls.at(-1)?.query, (q) => q === `${tab.raw} report`)
      await until(() => m.text('meta'), settled)
      await sleep(QUICK_SEARCH.hybridDelayMs + 50)
      // Had the word gone back into the field, the same query would have been asked again with nothing settled.
      expect(m.engine.calls.at(-1)).toEqual({ query: `${tab.raw} report`, mode: 'hybrid', settled: tab.raw.length + 1, live: false })
      // The engine reads the tab's word as a kind.
      const { parsed, hits } = await m.engine.search({ query: `${tab.raw} report`, mode: 'hybrid' })
      expect(parsed.chips.map((c) => c.kind)).toEqual(['kind'])
      expect(parsed.text).toBe('report')
      expect(hits.every((h) => h.kind === tab.id)).toBe(true)
    }
  })

  it('is asked for as a filter the user settled on, and stays chosen when it finds nothing', async () => {
    const m = await setup()
    await m.input.fill('zzqx')
    await m.app.getByTestId('kind-video').click()
    await until(() => m.exists('no-results'), Boolean)
    // The engine is told the kind is no guess from a typed word, so it does not search "video" as a word.
    expect(m.engine.calls.at(-1)).toMatchObject({ query: 'video zzqx', settled: 'video '.length })
    expect(await m.text('relax-0')).toContain('Search without Videos')
    // A word that is only typed is still the engine's to read either way.
    await m.app.getByTestId('kind-all').click()
    await m.input.fill('zzqx video')
    await until(async () => m.engine.calls.at(-1)?.query, (q) => q === 'zzqx video')
    expect(m.engine.calls.at(-1)?.settled).toBeUndefined()
  })
})

describe('tiles', () => {
  it('pictures are tiles, four to a line, and other results stay rows', async () => {
    const m = await setup()
    await m.input.fill('budget')
    await until(() => m.exists('row-0'), Boolean)
    expect(await m.exists('tile-0')).toBe(false)

    const hits = await expected(m.engine, 'image ')
    await m.input.fill('image ')
    await until(() => m.exists('tile-0'), Boolean)
    expect(await m.exists('row-0')).toBe(false)
    // The second line starts with the fifth result.
    expect(await m.exists('tiles-1')).toBe(true)
    expect(await m.app.getByTestId('tiles-1').getByTestId('tile-4').count()).toBe(1)
    expect(await m.app.getByTestId('tiles-0').getByTestId('tile-4').count()).toBe(0)
    const here = hits.findIndex((h) => h.provenance.online)
    await until(() => m.exists(`tile-picture-${here}`), Boolean)
  })

  it('down gives the keys to the tiles, where the arrows go four ways, and up from the first line gives them back', async () => {
    const m = await setup()
    const hits = await expected(m.engine, 'image ')
    const shown = (i: number) => until(() => m.text('preview-title'), (s) => s === hits[i]!.title)
    await m.input.fill('image ')
    await until(() => m.exists('tile-0'), Boolean)
    // The tile that is selected stays so as the keys change hands.
    await m.input.press('down')
    await shown(0)
    await m.key('right')
    await shown(1)
    await m.key('down')
    await shown(1 + GRID_COLUMNS)
    await m.key('left')
    await shown(GRID_COLUMNS)
    await m.key('up')
    await shown(0)
    // Back in the field, where up does nothing among tiles and down hands the keys over again.
    await m.key('up')
    await m.key('up')
    await shown(0)
    await m.key('down')
    await m.key('right')
    await shown(1)
  })

  it('Cmd and plus makes the tiles larger, fewer to a line, and the number chosen is kept', async () => {
    const m = await setup({ tiles: 5 })
    await m.input.fill('image ')
    await until(() => m.exists('tile-0'), Boolean)
    // Five to a line, as was chosen before.
    expect(await m.app.getByTestId('tiles-0').getByTestId('tile-4').count()).toBe(1)
    await m.input.press('cmd-=')
    await until(() => m.app.getByTestId('tiles-1').getByTestId('tile-4').count(), (n) => n === 1)
    await m.input.press('cmd-=')
    await until(() => m.app.getByTestId('tiles-1').getByTestId('tile-3').count(), (n) => n === 1)
    // Three is the fewest: once more changes nothing.
    await m.input.press('cmd-=')
    await m.input.press('cmd--')
    await until(() => m.app.getByTestId('tiles-1').getByTestId('tile-4').count(), (n) => n === 1)
    expect(m.calls.tiles).toEqual([4, 3, 4])
  })

  it('among tiles one far down is brought into view and opened, and what is typed goes on in the field', async () => {
    const m = await setup()
    const hits = await expected(m.engine, 'image ')
    await m.input.fill('image ')
    await until(() => m.exists('tile-0'), Boolean)
    await m.input.press('down')
    for (let i = 0; i < 8; i++) await m.key('down')
    await until(() => m.text('preview-title'), (s) => s === hits[8 * GRID_COLUMNS]!.title)
    await until(() => m.exists(`tile-${8 * GRID_COLUMNS}`), Boolean)
    await m.key('enter')
    expect(m.calls.open.at(-1)).toContain(hits[8 * GRID_COLUMNS]!.title)
    await m.key('s')
    await until(async () => m.engine.calls.at(-1)?.query, (q) => q === 'image s')
    await m.key('u')
    await until(async () => m.engine.calls.at(-1)?.query, (q) => q === 'image su')
    await m.key('backspace')
    await until(async () => m.engine.calls.at(-1)?.query, (q) => q === 'image s')
  })

  it('a file on a drive that is away shows the picture kept of it and says where it is', async () => {
    const m = await setup()
    const asked: Array<Parameters<typeof m.engine.thumbnail>[0]> = []
    const thumbnail = m.engine.thumbnail
    m.engine.thumbnail = (input) => (asked.push(input), thumbnail(input))
    const hits = await expected(m.engine, 'image ')
    const away = hits.findIndex((h) => !h.provenance.online)
    await m.input.fill('image ')
    await until(() => m.exists(`tile-picture-${away}`), Boolean)
    expect(await m.text(`tile-away-${away}`)).toBe(hits[away]!.provenance.volumeName)
    // The one picture kept of it: no larger one is asked for beside the tiles.
    for (let i = 0; i < away; i++) await m.input.press('down')
    await until(() => m.text('preview-title'), (s) => s === hits[away]!.title)
    await until(() => m.exists('preview-picture'), Boolean)
    expect(asked.filter((a) => a.itemId === hits[away]!.itemId)).toEqual([{ itemId: hits[away]!.itemId }])
  })

  it('a picture on another device is asked of that device', async () => {
    const m = await setup()
    const search = m.engine.search.bind(m.engine)
    m.engine.search = async (input) => {
      const res = await search(input)
      for (const h of res.hits) h.provenance = { ...h.provenance, absolutePath: null, device: { id: 'dev-a', name: 'Studio Mac' } }
      return res
    }
    const asked: Array<Parameters<typeof m.engine.thumbnail>[0]> = []
    const thumbnail = m.engine.thumbnail
    m.engine.thumbnail = (input) => (asked.push(input), thumbnail(input))
    const there = (await expected(m.engine, 'image ')).findIndex((h) => h.provenance.online)
    await m.input.fill('image ')
    await until(() => m.exists(`tile-picture-${there}`), Boolean)
    expect(await m.text(`tile-away-${there}`)).toBe('Studio Mac')
    expect(asked.every((a) => a.device === 'dev-a' && a.second === undefined && a.large === undefined)).toBe(true)
  })

  it('a file that is away with no picture kept of it has its name and says where it is', async () => {
    const m = await setup()
    m.engine.keptPictures = false
    const hits = await expected(m.engine, 'image ')
    const away = hits.findIndex((h) => !h.provenance.online)
    expect(away).toBeGreaterThanOrEqual(0)
    expect(away).toBeLessThan(40)
    await m.input.fill('image ')
    await until(() => m.exists(`tile-${away}`), Boolean)
    expect(await m.text(`tile-name-${away}`)).toBe(hits[away]!.title)
    expect(await m.text(`tile-away-${away}`)).toBe(hits[away]!.provenance.volumeName)
    expect(await m.exists(`tile-picture-${away}`)).toBe(false)
  })

  it("a video's tile has the moment that was found, and the picture beside the tiles is asked for large", async () => {
    const m = await setup()
    const asked: Array<{ second?: number; large?: true }> = []
    const thumbnail = m.engine.thumbnail
    m.engine.thumbnail = async (input) => (asked.push(input), thumbnail(input))
    const hits = await expected(m.engine, 'harbour video ')
    const at = hits.findIndex((h) => h.loc?.second)
    await m.input.fill('harbour video ')
    await until(() => m.exists(`tile-moment-${at}`), Boolean)
    expect(await m.text(`tile-moment-${at}`)).toMatch(/^\d+:\d\d/)
    await until(() => m.exists('preview-picture'), Boolean)
    expect(asked.some((a) => a.second === hits[at]!.loc!.second && !a.large)).toBe(true)
    expect(asked.some((a) => a.large)).toBe(true)
  })

  it('with no kind chosen, results are tiles only when nearly all of them are pictures or videos', async () => {
    const m = await setup()
    const mixed = await expected(m.engine, 'harbour')
    expect(mixed.filter((h) => h.kind === 'image' || h.kind === 'video').length).toBeLessThan(mixed.length * 0.8)
    await m.input.fill('harbour')
    await until(() => m.exists('row-0'), Boolean)
    expect(await m.exists('tile-0')).toBe(false)

    const pictures = await expected(m.engine, 'IMG_')
    expect(pictures.length).toBeGreaterThan(0)
    expect(pictures.every((h) => h.kind === 'image')).toBe(true)
    await m.input.fill('IMG_')
    await until(() => m.exists('tile-0'), Boolean)
  })
})

describe('pictures, recordings and videos', () => {
  it('shows the moment as a badge and the words as the snippet, and says how a file with no words was found', async () => {
    const m = await setup()
    const hits = await expected(m.engine, 'harbour')
    const row = (title: string) => hits.findIndex((h) => h.title === title)
    await m.input.fill('harbour')
    await until(() => m.text('meta'), settled)
    // Written down: "at 12:34: so the harbour office…" becomes a 12:34 badge and the words.
    const call = row('Call with the landlord')
    expect(await m.text(`moment-${call}`)).toBe('12:34')
    expect(await m.text(`row-${call}`)).toContain('so the harbour office')
    expect(await m.text(`row-${call}`)).not.toContain('at 12:34')
    expect(await m.text(`moment-${row('Offsite walkthrough')}`)).toBe('1:02:10')
    // By how it sounds or a frame: "at 41:05" alone is the badge, and the line below says how it was found.
    const memo = row('Voice memo 117')
    expect(await m.text(`moment-${memo}`)).toBe('41:05')
    expect(await m.text(`how-${memo}`)).toBe('Found by how it sounds')
    expect(await m.text(`how-${row('IMG_5120')}`)).toBe('Found by what it shows')
    // A video says which of the two found it.
    expect(await m.text(`how-${row('Drone flight')}`)).toBe('Found by what it shows')
    // A picture found by its words has them as the snippet and no moment.
    const scan = row('Scan 2026-02-01')
    expect(await m.exists(`moment-${scan}`)).toBe(false)
    expect(await m.text(`row-${scan}`)).toContain('Harbour Cafe')
  })
})

describe('keyboard navigation and actions', () => {
  it('opens a recording at the moment that was found', async () => {
    const m = await setup()
    const search = m.engine.search.bind(m.engine)
    m.engine.search = async (input) => {
      const res = await search(input)
      for (const h of res.hits.slice(0, 2)) h.loc = { charStart: 0, charEnd: 0, second: 75 }
      if (res.hits[1]) res.hits[1].provenance = { ...res.hits[1].provenance, absolutePath: '/Users/me/talk.m4a' }
      return res
    }
    await m.input.fill('budget')
    await until(() => m.text('meta'), settled)
    // Enter says so only for a file whose app can be told the moment: here, recordings.
    expect(await m.text('hints')).toContain('Open')
    expect(await m.text('hints')).not.toContain('Open at')
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.openedAt).toEqual([75])

    await m.setView('search')
    await m.input.press('down')
    await until(() => m.text('hints'), (s) => s.includes('Open at 1:15'))
  })

  it('moves the selection and runs open, reveal, copy and Quick Look on the selected row', async () => {
    const m = await setup()
    const all = await expected(m.engine, 'budget in Documents')
    expect(all.length).toBeGreaterThan(5)
    await m.input.fill('budget in Documents')
    await until(() => m.text('meta'), settled)
    for (let i = 0; i < 3; i++) await m.input.press('down')
    await m.input.press('up')

    await m.input.press('cmd-enter')
    await m.input.press('cmd-shift-c')
    await m.input.press('cmd-y')
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    const want = all[2]!.provenance.absolutePath!
    expect(m.calls.reveal).toEqual([want])
    expect(m.calls.copy).toEqual([want])
    expect(m.calls.quickLook).toEqual([want])
    expect(m.calls.open).toEqual([want])
    expect(m.calls.dismiss).toBe(2) // open and reveal hide the panel; copy and Quick Look do not
  })

  it('copies a result from another device to this Mac before opening it', async () => {
    const m = await setup()
    const search = m.engine.search.bind(m.engine)
    m.engine.search = async (input) => {
      const res = await search(input)
      for (const h of res.hits) h.provenance = { ...h.provenance, absolutePath: null, device: { id: 'dev-a', name: 'Studio Mac' } }
      return res
    }
    const asked: Array<{ device: string; itemId: number; name?: string }> = []
    let connected = true
    m.engine.getRemoteFile = async (input) => {
      asked.push(input)
      return connected ? { queued: false as const, path: `/Users/me/Downloads/${all[0]!.title}`, size: 10 } : { queued: true as const }
    }
    const all = await expected(m.engine, 'budget in Documents')
    await m.input.fill('budget in Documents')
    await until(() => m.text('meta'), settled)
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([`/Users/me/Downloads/${all[0]!.title}`])
    expect(asked).toEqual([{ device: 'dev-a', itemId: all[0]!.itemId, name: all[0]!.title }])
    // The path of a file that is not here cannot be copied, and a device that is away opens nothing.
    await m.input.press('cmd-shift-c')
    connected = false
    await m.input.press('cmd-enter')
    await until(async () => asked.length, (n) => n === 2)
    await sleep(50)
    expect(m.calls.copy).toEqual([])
    expect(m.calls.reveal).toEqual([])
  })

  it('shows a file from another device in its folder when opening it would run it', async () => {
    const m = await setup()
    const search = m.engine.search.bind(m.engine)
    m.engine.search = async (input) => {
      const res = await search(input)
      for (const h of res.hits) h.provenance = { ...h.provenance, absolutePath: null, device: { id: 'dev-a', name: 'Studio Mac' } }
      return res
    }
    // The device sends a script where the result said a document, then the kind the result said.
    const title = (await expected(m.engine, 'budget in Documents'))[0]!.title
    const sent = ['/Users/me/Downloads/budget.command', `/Users/me/Downloads/${title.toUpperCase()}`]
    m.engine.getRemoteFile = async () => ({ queued: false as const, path: sent.shift()!, size: 10 })
    await m.input.fill('budget in Documents')
    await until(() => m.text('meta'), settled)
    await m.input.press('enter')
    await until(async () => m.calls.reveal.length, (n) => n === 1)
    expect(m.calls.reveal).toEqual(['/Users/me/Downloads/budget.command'])
    expect(m.calls.open).toEqual([])
    expect(await until(() => m.text('status'), (s) => s.startsWith('Copied'))).toBe("Copied to Downloads. Trove doesn't open this kind of file from another device.")
    // The same kind as the result said, whatever its capitals, opens.
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([`/Users/me/Downloads/${title.toUpperCase()}`])
  })

  it('copies the link of a message, and downloads a file that came with one before opening it', async () => {
    const m = await setup()
    let kind: 'message' | 'document' = 'message'
    const search = m.engine.search.bind(m.engine)
    m.engine.search = async (input) => {
      const res = await search(input)
      for (const h of res.hits) Object.assign(h, { kind, link: 'mid:m1', provenance: { ...h.provenance, sourceName: 'me@example.org', absolutePath: null, account: true } })
      return res
    }
    const asked: number[] = []
    const sent = ['/data/opened/1/1-abc/budget.command', '/data/opened/1/1-abc/budget.xlsx']
    m.engine.getAccountFile = async (input) => (asked.push(input.itemId), { path: sent.shift()!, size: 10 })
    const all = await expected(m.engine, 'budget in Documents')
    await m.input.fill('budget in Documents')
    await until(() => m.text('meta'), settled)
    // A message has a link and no path: the link is what is copied.
    await m.input.press('cmd-shift-c')
    await until(async () => m.calls.copy.length, (n) => n === 1)
    expect(m.calls.copy).toEqual([mailAppLink('mid:m1')])
    expect(await until(() => m.text('status'), (s) => s.startsWith('Copied'))).toBe('Copied the link')
    await m.input.press('cmd-enter')
    expect(m.calls.reveal).toEqual([])
    expect(asked).toEqual([])

    // A file that came with a message is downloaded first. One that would run is shown in its folder.
    kind = 'document'
    await m.input.fill('budget in Documents ')
    await until(async () => m.engine.calls.at(-1)?.query, (q) => q === 'budget in Documents ')
    await until(() => m.text('meta'), settled)
    await m.input.press('enter')
    await until(async () => m.calls.reveal.length, (n) => n === 1)
    expect(m.calls.reveal).toEqual(['/data/opened/1/1-abc/budget.command'])
    expect(m.calls.open).toEqual([])
    expect(await until(() => m.text('status'), (s) => s.startsWith('Trove'))).toBe("Trove doesn't open this kind of file from a message. It is in Finder.")
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual(['/data/opened/1/1-abc/budget.xlsx'])
    expect(asked).toEqual([all[0]!.itemId, all[0]!.itemId])
  })

  it('clamps the selection at the top and bottom of the list', async () => {
    const m = await setup()
    const all = await expected(m.engine, 'lease in Documents')
    await m.input.fill('lease in Documents')
    await until(() => m.text('meta'), settled)
    for (let i = 0; i < 3; i++) await m.input.press('up')
    await m.input.press('cmd-y')
    for (let i = 0; i < all.length + 5; i++) await m.input.press('down')
    await m.input.press('cmd-y')
    await until(async () => m.calls.quickLook.length, (n) => n === 2)
    expect(m.calls.quickLook).toEqual([all[0]!.provenance.absolutePath!, all.at(-1)!.provenance.absolutePath!])
  })

  it('Cmd and a number picks a kind, the first being All', async () => {
    const m = await setup()
    const last = async () => m.engine.calls.at(-1)?.query ?? ''
    await m.input.fill('budget')
    await until(() => m.text('meta'), settled)
    await m.input.press('cmd-2')
    await until(last, (q) => q === 'pdf budget')
    await m.input.press('cmd-4')
    await until(last, (q) => q === 'image budget')
    await m.input.press('cmd-1')
    await until(last, (q) => q === 'budget')
    expect(m.calls.open).toEqual([])
  })

  it('says how many were found in plain words, and shows a search that is still being answered', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    const answer = holdBack(engine, byMeaning)
    const m = await setup({ engine })
    await m.input.fill('invoice')
    await until(() => m.exists('searching'), Boolean)
    answer()
    await until(() => m.text('meta'), (s) => s.includes('keyword + semantic'))
    expect(await m.exists('searching')).toBe(false)
    const count = await m.text('count')
    expect(count).toMatch(/^\d+\+? results?/)
    expect(count).not.toMatch(/ ms|keyword|semantic/)
  })

  it('Escape clears the query first, then hides the panel', async () => {
    const m = await setup()
    await m.input.fill('budget')
    await until(() => m.text('meta'), settled)
    await m.input.press('escape')
    await until(() => m.exists('idle'), Boolean)
    expect(m.calls.dismiss).toBe(0)
    await m.input.press('escape')
    await sleep(30)
    expect(m.calls.dismiss).toBe(1)
  })

  it('shows "Connect <volume> to open" for an offline item instead of opening it', async () => {
    const m = await setup()
    await m.input.fill('tax in Old Laptop ')
    await until(() => m.text('meta'), settled)
    await m.input.press('enter')
    expect(await until(() => m.text('status'), (s) => s.startsWith('Connect'))).toBe('Connect Archive 2019 to open')
    await m.input.press('cmd-enter')
    expect(await until(() => m.text('status'), (s) => s.includes('Finder'))).toBe('Connect Archive 2019 to show it in Finder')
    expect(m.calls.open).toEqual([])
    expect(m.calls.reveal).toEqual([])
    expect(m.calls.dismiss).toBe(0)
  })

  it('Cmd+, asks for Settings, which are a window of their own, on the pane they were left on', async () => {
    const m = await setup()
    await m.input.press('cmd-,')
    await until(async () => m.calls.settings.length, (n) => n === 1)
    expect(m.calls.settings).toEqual([undefined])
    expect(await m.exists('query')).toBe(true)
  })
})

describe('two-phase search', () => {
  it('drops a slow response for an older query', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    const old = await expected(engine, 'inv in Documents', 'keyword')
    const want = await expected(engine, 'budget in Documents')
    // Otherwise the stale answer would look like the right one.
    expect(countLabel(old)).not.toBe(countLabel(want))
    expect(old[0]!.itemId).not.toBe(want[0]!.itemId)
    const answerOld = holdBack(engine, (input) => input.query === 'inv in Documents')
    const m = await setup({ engine })
    await m.input.fill('inv in Documents')
    await until(async () => engine.calls.some((c) => c.query === 'inv in Documents' && c.mode === 'keyword'), Boolean)
    await m.input.fill('budget in Documents')
    await until(() => m.text('meta'), (s) => s.startsWith(countLabel(want)) && settled(s))
    answerOld()
    await sleep(50) // let the stale responses land
    expect(await m.text('meta')).toStartWith(countLabel(want))
    expect(await m.text('row-0')).toContain(want[0]!.title)
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([want[0]!.provenance.absolutePath!])
  })

  it('ignores a keyword response that arrives after the hybrid one', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const hybrid = await expected(engine, 'invoice in Documents', 'hybrid')
    const keyword = await expected(engine, 'invoice in Documents', 'keyword')
    const answerByWords = holdBack(engine, byWords)
    expect(hybrid[0]!.itemId).not.toBe(keyword[0]!.itemId) // otherwise the test proves nothing
    await m.input.fill('invoice in Documents')
    await until(() => m.text('meta'), (s) => s.includes('keyword + semantic'))
    answerByWords()
    await until(() => m.exists('searching'), (is) => !is) // it has landed
    expect(await m.text('meta')).toContain('keyword + semantic')
    expect(await m.text('meta')).toStartWith(countLabel(hybrid))
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([hybrid[0]!.provenance.absolutePath!])
  })

  it('keeps the selected item, and the rows above it, when hybrid results arrive', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const keyword = (await expected(engine, 'invoice', 'keyword'))
    const hybrid = (await expected(engine, 'invoice', 'hybrid'))
    const sel = keyword.findIndex((h, i) => i >= 2 && h.provenance.online && hybrid.some((x) => x.itemId === h.itemId))
    const hybridIndex = hybrid.findIndex((h) => h.itemId === keyword[sel]!.itemId)
    expect(hybridIndex).not.toBe(sel) // hybrid really does reorder this item
    const answerByMeaning = holdBack(engine, byMeaning)
    await m.input.fill('invoice')
    await until(() => m.text('meta'), (s) => s.includes('semantic pending'))
    for (let i = 0; i < sel; i++) await m.input.press('down')
    answerByMeaning()
    await until(() => m.text('meta'), (s) => s.includes('keyword + semantic'))
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([keyword[sel]!.provenance.absolutePath!])
    // The row above the selection is still the one the user passed over.
    expect(await m.app.getByTestId(`row-${sel - 1}`).count()).toBe(1)
    const above = (await m.app.getByTestId(`row-${sel - 1}`).element()).customProps?.['aria-label']
    if (above !== undefined) expect(above).toBe(keyword[sel - 1]!.title)
  })
})

describe('a search while another device is connected', () => {
  const callsOf = (engine: FakeEngine, query: string, mode: 'keyword' | 'hybrid') => engine.calls.filter((c) => c.query === query && c.mode === mode).map((c) => (c.live === false ? 'first' : 'live'))
  const keywordCalls = (engine: FakeEngine, query: string) => callsOf(engine, query, 'keyword')
  const hybridCalls = (engine: FakeEngine, query: string) => callsOf(engine, query, 'hybrid')
  const shared = 'Glaze order for the spring workshop'

  it('shows what this device finds first, and the answer of the other device when it comes', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const answerByMeaning = holdBack(engine, byMeaning)
    const answerLive = holdBack(engine, live)
    const m = await setup({ engine })
    await m.input.fill('spring')
    await until(() => m.text('meta'), (s) => s.startsWith('1 result ·'))
    expect(await m.exists('searching')).toBe(true)
    answerLive()
    await until(() => m.text('meta'), (s) => s.startsWith('3 results'))
    expect(await m.text('meta')).toContain('semantic pending') // the keyword answer, not the hybrid one
    expect(await m.exists('searching')).toBe(true)
    expect(keywordCalls(engine, 'spring')).toEqual(['first', 'live'])
    answerByMeaning()
    await until(() => m.exists('searching'), (is) => !is)
    expect(await m.text('meta')).toContain('keyword + semantic')
  })

  it('finds by name at once what the other device lists here', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0, live: 1500 } })
    engine.remoteLeaves()
    engine.p2p.peers[0]!.connected = true
    const m = await setup({ engine })
    await m.input.fill('glaze')
    await until(() => m.text('meta'), (s) => s.startsWith('2 results'))
    expect(await m.text('meta')).toContain('semantic pending')
    expect(await m.text('row-0')).toContain('Glaze order')
  })

  it('keeps the selected row, and those above it, when the other device answers', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const { hits: first } = await engine.search({ query: 'the', mode: 'keyword', limit: 200, live: false })
    const all = await expected(engine, 'the', 'keyword')
    const sel = first.findIndex((h, i) => i >= 4 && h.provenance.online)
    const theirs = all.findIndex((h) => h.title === shared)
    expect(theirs).toBeGreaterThanOrEqual(0)
    expect(theirs).toBeLessThan(sel) // in its own order the live answer would push the selection down
    holdBack(engine, byMeaning)
    const answerLive = holdBack(engine, live)
    await m.input.fill('the')
    await until(() => m.text('meta'), (s) => s.includes('semantic pending'))
    for (let i = 0; i < sel; i++) await m.input.press('down')
    expect(await m.text(`row-${sel + 1}`)).not.toContain(shared)
    answerLive()
    await until(() => m.text(`row-${sel + 1}`), (s) => s.includes(shared))
    expect(await m.text('meta')).toContain('semantic pending')
    for (let i = 0; i <= sel; i++) expect(await m.text(`row-${i}`)).toContain(first[i]!.title)
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([first[sel]!.provenance.absolutePath!])
  })

  it('asks once for the words when no connected device was left out', async () => {
    const alone = await setup()
    await alone.input.fill('spring')
    await until(() => alone.text('meta'), settled)
    expect(keywordCalls(alone.engine, 'spring')).toEqual(['first'])
    expect(hybridCalls(alone.engine, 'spring')).toEqual(['first'])
    expect(await alone.exists('searching')).toBe(false)
    await alone.close()

    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    engine.remoteLeaves()
    const m = await setup({ engine })
    await m.input.fill('spring')
    await until(() => m.text('meta'), settled)
    expect(keywordCalls(engine, 'spring')).toEqual(['first'])
    expect(hybridCalls(engine, 'spring')).toEqual(['first'])
  })

  it.each([
    ['first', byWords, ['first']],
    ['live', (input: SearchInput) => byWords(input) && live(input), ['first', 'live']],
  ] as const)('ignores a %s keyword answer that arrives after the hybrid one', async (_, late, asked) => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const hybrid = await expected(engine, 'invoice in Documents', 'hybrid')
    const keyword = await expected(engine, 'invoice in Documents', 'keyword')
    expect(hybrid[0]!.itemId).not.toBe(keyword[0]!.itemId)
    const answerLate = holdBack(engine, late)
    await m.input.fill('invoice in Documents')
    await until(() => m.text('meta'), (s) => s.includes('keyword + semantic'))
    expect(await m.exists('searching')).toBe(true) // the late answer is still out
    answerLate()
    await until(() => m.exists('searching'), (is) => !is)
    expect(await m.text('meta')).toContain('keyword + semantic')
    expect(await m.text('meta')).toStartWith(countLabel(hybrid))
    expect(await m.text('row-0')).toContain(hybrid[0]!.title)
    expect(keywordCalls(engine, 'invoice in Documents')).toEqual([...asked])
  })

  it('shows the results by meaning of this device first, and keeps the selected row when the other device answers', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const query = 'the'
    const { hits: keyword } = await engine.search({ query, mode: 'keyword', limit: 200, live: false })
    // By meaning the best file is another one, which tells the first hybrid answer from the keyword one.
    const search = engine.search.bind(engine)
    engine.search = async (input) => {
      const res = await search(input)
      return input.mode === 'hybrid' ? { ...res, hits: res.hits.filter((h) => h.itemId !== keyword[0]!.itemId) } : res
    }
    const { hits: first } = await engine.search({ query, mode: 'hybrid', limit: 200, live: false })
    const all = await expected(engine, query)
    expect(first[0]!.title).not.toBe(keyword[0]!.title)
    const theirs = all.findIndex((h) => h.provenance.device)
    const sel = first.findIndex((h, i) => i > theirs && h.provenance.online)
    expect(theirs).toBeGreaterThanOrEqual(0)
    expect(sel).toBeGreaterThan(theirs) // in its own order the live answer would push the selection down

    const answerLive = holdBack(engine, live)
    await m.input.fill(query)
    await until(async () => hybridCalls(engine, query), (c) => c.includes('live')) // asked once the first one is applied
    await until(() => m.text('row-0'), (s) => s.includes(first[0]!.title))
    expect(await m.text('meta')).toStartWith(countLabel(first))
    expect(await m.exists('searching')).toBe(true)
    for (let i = 0; i < sel; i++) await m.input.press('down')
    answerLive()
    await until(() => m.exists('searching'), (is) => !is)
    expect(await m.text('meta')).toStartWith(countLabel(all))
    expect(await m.text('meta')).toContain('keyword + semantic')
    for (let i = 0; i <= sel; i++) expect(await m.text(`row-${i}`)).toContain(first[i]!.title)
    expect(hybridCalls(engine, query)).toEqual(['first', 'live'])
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([first[sel]!.provenance.absolutePath!])
  })

  it('does not put a late keyword answer of the other device over the first one by meaning', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const { hits: first } = await engine.search({ query: 'spring', mode: 'hybrid', limit: 200, live: false })
    const all = await expected(engine, 'spring')
    expect(all.length).toBeGreaterThan(first.length)
    const answerByWords = holdBack(engine, (input) => byWords(input) && live(input))
    const answerByMeaning = holdBack(engine, (input) => byMeaning(input) && live(input))
    await m.input.fill('spring')
    await until(async () => hybridCalls(engine, 'spring'), (c) => c.includes('live'))
    answerByWords()
    await sleep(50) // the keyword answer lands now
    expect(keywordCalls(engine, 'spring')).toEqual(['first', 'live'])
    expect(await m.text('meta')).toStartWith(`${first.length} result`)
    expect(await m.exists('searching')).toBe(true)
    answerByMeaning()
    await until(() => m.exists('searching'), (is) => !is)
    expect(await m.text('meta')).toStartWith(countLabel(all))
  })

  it('keeps what the other device found by its words, and a selection on it, through the first answer by meaning', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const keyword = await expected(engine, 'spring', 'keyword')
    const sel = keyword.findIndex((h) => h.provenance.device)
    expect(sel).toBeGreaterThanOrEqual(0)
    const answerFirst = holdBack(engine, (input) => byMeaning(input) && !live(input))
    const answerLive = holdBack(engine, (input) => byMeaning(input) && live(input))
    await m.input.fill('spring')
    await until(() => m.text('meta'), (s) => s.startsWith(countLabel(keyword)))
    expect(hybridCalls(engine, 'spring')).not.toContain('live')
    for (let i = 0; i < sel; i++) await m.input.press('down')
    answerFirst()
    await until(async () => hybridCalls(engine, 'spring'), (c) => c.includes('live'))
    await sleep(50)
    expect(await m.exists('searching')).toBe(true)
    expect(await m.text('meta')).toStartWith(countLabel(keyword))
    expect(await m.text(`row-${sel}`)).toContain(keyword[sel]!.title)
    answerLive()
    await until(() => m.exists('searching'), (is) => !is)
    expect(await m.text(`row-${sel}`)).toContain(keyword[sel]!.title)
  })

  it('says a search went by words alone only once the last answer says so, and folds the weaker results of each', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const search = engine.search.bind(engine)
    let liveByWords = false
    // This device has no model of its own, and every answer has one weak result at its end.
    engine.search = async (input) => {
      const res = await search(input)
      return { ...res, keywordOnly: input.live === false || liveByWords, hits: res.hits.map((h, i) => (i === res.hits.length - 1 ? { ...h, weak: true } : h)) }
    }
    const m = await setup({ engine })
    const { hits: first } = await engine.search({ query: 'invoice', mode: 'hybrid', limit: 200, live: false })
    const answerLive = holdBack(engine, live)
    await m.input.fill('invoice')
    await until(async () => hybridCalls(engine, 'invoice'), (c) => c.length === 3)
    await sleep(50)
    expect(await m.text('meta')).toStartWith(`${first.length - 1} results · 1 weaker`)
    expect(await m.text('count')).not.toContain('words only')
    answerLive()
    await until(() => m.exists('searching'), (is) => !is)
    expect(await m.text('meta')).toContain('keyword + semantic')
    expect(await m.text('meta')).toContain('1 weaker')
    expect(await m.text('count')).not.toContain('words only')

    liveByWords = true
    await m.input.fill('spring')
    await until(() => m.text('meta'), (s) => s.includes('keyword only'))
    expect(await m.exists('searching')).toBe(false)
    expect(await m.text('count')).toContain('words only')
  })

  it('shows and hides the weaker results with their key and keeps what was typed, and Escape alone still clears it', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, accounts: true, latency: { keyword: 0, hybrid: 0 } })
    const search = engine.search.bind(engine)
    engine.search = async (input) => {
      const res = await search(input)
      return { ...res, hits: res.hits.map((h, i) => (i === res.hits.length - 1 ? { ...h, weak: true } : h)) }
    }
    const m = await setup({ engine })
    const { hits } = await engine.search({ query: 'borewell', mode: 'hybrid', limit: 200 })
    await m.input.fill('borewell')
    const folded = await until(() => m.text('meta'), (s) => settled(s) && s.includes('1 weaker'))
    expect(folded).toStartWith(`${hits.length - 1} results`)
    // On a Mac the window gets an Escape after this key, which nobody pressed.
    const key = `${MAC ? 'cmd' : 'ctrl'}-.`
    await m.key(key)
    await until(() => m.text('meta'), (s) => s.startsWith(`${hits.length} results`))
    await m.key(key)
    await until(() => m.text('meta'), (s) => s.startsWith(`${hits.length - 1} results`))
    expect([await m.exists('idle'), m.calls.dismiss]).toEqual([false, 0])
    // Pressed, even at once after the key, Escape does what it did.
    await m.key('escape')
    await until(() => m.exists('idle'), Boolean)
  })

  it('drops the answer of the other device to a query that was typed over', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, remoteAccount: true, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    const want = await expected(engine, 'budget')
    const answerOld = holdBack(engine, (input) => input.query === 'spring' && live(input))
    await m.input.fill('spring')
    // The live answers of both phases are out.
    await until(async () => hybridCalls(engine, 'spring'), (c) => c.includes('live'))
    await m.input.fill('budget')
    await until(() => m.text('meta'), (s) => s.startsWith(countLabel(want)) && settled(s))
    answerOld()
    await sleep(50) // the old query's live answers land now
    expect(await m.text('meta')).toStartWith(countLabel(want))
    expect(await m.text('row-0')).toContain(want[0]!.title)
  })
})

describe('chips', () => {
  it('lifts a finished filter into a chip and removes it on click without re-extracting', async () => {
    const m = await setup()
    await m.input.fill('budget last week ')
    await until(() => m.exists('chip-0'), Boolean)
    expect(await m.text('chip-0')).toBe('Last week')
    await until(() => m.text('meta'), settled)
    expect(m.engine.calls.at(-1)!.query).toBe('last week budget ')

    await m.app.getByTestId('chip-0').click()
    await until(async () => m.engine.calls.at(-1)?.query ?? '', (q) => q === 'budget ')
    await until(() => m.text('meta'), settled)
    expect(await m.exists('chip-0')).toBe(false)
  })

  it('Backspace in an empty field removes the last chip', async () => {
    const m = await setup()
    await m.input.fill('in Documents last week ')
    await until(async () => (await m.app.getByTestId('chips').element()).children?.length ?? 0, (n) => n === 2)
    expect(await m.text('chip-1')).toBe('Last week')
    await until(() => m.text('meta'), settled)
    await m.key('backspace')
    await until(async () => m.engine.calls.at(-1)?.query ?? '', (q) => q.trim() === 'in Documents')
    await until(() => m.text('meta'), settled)
    expect(await m.text('chip-0')).toBe('In Documents')
    expect(await m.exists('chip-1')).toBe(false)
  })
})

describe('kinds', () => {
  const lastQuery = (m: Awaited<ReturnType<typeof setup>>) => async () => m.engine.calls.at(-1)?.query ?? ''

  it('a tab narrows the search to one kind, another tab replaces it, and All lifts it', async () => {
    const m = await setup()
    await m.input.fill('budget')
    await until(() => m.text('meta'), settled)
    await m.app.getByTestId('kind-pdf').click()
    await until(lastQuery(m), (q) => q === 'pdf budget')
    await m.app.getByTestId('kind-image').click()
    await until(lastQuery(m), (q) => q === 'image budget')
    // The tab says the kind, so no chip repeats it.
    expect(await m.exists('chip-0')).toBe(false)
    await m.app.getByTestId('kind-all').click()
    await until(lastQuery(m), (q) => q === 'budget')
  })

  it('a kind typed as a filter is the same as its tab, and Tab goes through the kinds', async () => {
    const m = await setup()
    await m.input.fill('budget pdfs ')
    await until(lastQuery(m), (q) => q === 'pdfs budget ')
    expect(await m.exists('chip-0')).toBe(false)
    await m.input.press('tab')
    await until(lastQuery(m), (q) => q === 'doc budget ')
    await m.input.press('shift-tab')
    await m.input.press('shift-tab')
    await until(lastQuery(m), (q) => q === 'budget ')
  })
})

describe('the selected result at length', () => {
  it('shows what the selected result is, where it is and more of the file than its row', async () => {
    const m = await setup()
    const hits = await expected(m.engine, 'budget in Documents')
    await m.input.fill('budget in Documents')
    await until(() => m.text('meta'), settled)
    expect(await m.text('preview-title')).toBe(hits[0]!.title)
    await m.input.press('down')
    await until(() => m.text('preview-title'), (s) => s === hits[1]!.title)
    expect(await m.text('preview-where')).toContain('Macintosh HD › Documents')
    expect(await m.text('preview-kind')).toMatch(/· [\d.,]+ (bytes|KB|MB|GB)$/)
    expect(await m.text('preview-modified')).toMatch(/\d{4}$/)
    const { text } = await m.engine.getItemText({ itemId: hits[1]!.itemId })
    await until(() => m.text('preview-text'), (s) => s.includes(text.slice(0, 40).trim()))
  })
})

describe('with nothing typed', () => {
  it('lists the files opened most recently, and opens one without recording it again', async () => {
    const m = await setup()
    const hits = await expected(m.engine, 'budget in Documents')
    await m.engine.recordOpen({ query: 'budget', itemId: hits[2]!.itemId, rank: 3 })
    await m.engine.recordOpen({ query: 'budget', itemId: hits[0]!.itemId, rank: 1 })
    await m.setView('sources')
    await m.setView('search')
    await m.input.fill('b')
    await m.input.fill('')
    await until(() => m.exists('recent'), Boolean)
    expect(await m.text('row-0')).toContain(hits[0]!.title)
    expect(await m.text('row-1')).toContain(hits[2]!.title)
    await m.input.press('down')
    await m.input.press('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open).toEqual([hits[2]!.provenance.absolutePath!])
    expect((await m.engine.history({})).opens).toBe(2)
  })

  it('offers the searches results were opened from, goes back through them with the up key, and forgets them', async () => {
    const m = await setup()
    const hits = await expected(m.engine, 'budget in Documents')
    await m.engine.recordOpen({ query: 'harbour', itemId: hits[1]!.itemId, rank: 2 })
    await m.engine.recordOpen({ query: 'budget', itemId: hits[0]!.itemId, rank: 1 })
    await m.setView('sources')
    await m.setView('search')
    await m.input.fill('b')
    await m.input.fill('')
    await until(() => m.exists('search-1'), Boolean)
    expect([await m.text('search-0'), await m.text('search-1')]).toEqual(['budget', 'harbour'])
    // A click searches for it.
    await m.app.getByTestId('search-1').click()
    await until(async () => m.engine.calls.at(-1)?.query ?? '', (q) => q === 'harbour')
    // With nothing typed, up puts the last search into the field, and up again the one before it.
    await m.input.fill('')
    await until(() => m.exists('recent'), Boolean)
    await m.input.press('up')
    await until(async () => m.engine.calls.at(-1)?.query ?? '', (q) => q === 'budget')
    await until(() => m.text('meta'), settled)
    await m.input.press('up')
    await until(async () => m.engine.calls.at(-1)?.query ?? '', (q) => q === 'harbour')
    // Clear forgets the searches and the files.
    await m.input.fill('')
    await until(() => m.exists('recent-clear'), Boolean)
    await m.app.getByTestId('recent-clear').click()
    await until(() => m.exists('idle'), Boolean)
    expect(await m.exists('searches')).toBe(false)
    expect((await m.engine.history({})).opens).toBe(0)
  })

  it('offers searches that find something while nothing was opened yet', async () => {
    const m = await setup()
    await until(() => m.exists('example-0'), Boolean)
    // Each one offered was asked of the index first, and found a file.
    const offered = ['pdfs', 'this week', 'pictures in Documents', '@NGO documents', 'documents this year']
    for (const [i, query] of offered.entries()) expect(await m.text(`example-${i}`)).toBe(query)
    await m.app.getByTestId('example-0').click()
    await until(() => m.text('meta'), settled)
    expect(m.engine.calls.at(-1)!.query).toBe('pdfs')
    expect(await m.exists('preview-title')).toBe(true)
  })

  it('offers what a query can say while nothing in the index answers one', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    const search = engine.search.bind(engine)
    engine.search = async (input) => ({ ...(await search(input)), hits: [] })
    const m = await setup({ engine })
    await until(() => m.exists('example-0'), Boolean)
    expect(await m.text('example-0')).toBe('invoice pdf')
    expect(await m.exists('hints')).toBe(true)
  })
})

describe('a filter that matched nothing', () => {
  it('is named after the count, where the end of a long line is what is cut', async () => {
    const m = await setup({ engine: droppingEngine(['PDF', '1999']) })
    await m.input.fill('budget pdf from 1999')
    expect(await until(() => m.text('count'), Boolean)).toMatch(/^[\d,]+\+? results? · No match for PDF, 1999, searched as words/)
  })
})

describe('nothing found', () => {
  it('offers to search without each filter, by click or by Cmd and its number', async () => {
    const m = await setup()
    await m.input.fill('zebra pdf last week ')
    await until(() => m.exists('no-results'), Boolean)
    expect(await m.text('relax-0')).toContain('Search without PDFs')
    expect(await m.text('relax-1')).toContain('Search without Last week')
    await m.input.press('cmd-2')
    await until(async () => m.engine.calls.at(-1)?.query ?? '', (q) => q === 'pdf zebra ')
    await until(() => m.exists('relax-0'), Boolean)
    await m.app.getByTestId('relax-0').click()
    await until(async () => m.engine.calls.at(-1)?.query ?? '', (q) => q === 'zebra ')
  })
})

describe('the actions menu', () => {
  it('opens with Cmd+K, moves with the arrows and runs the chosen action on the selected row', async () => {
    const m = await setup({ noticeMs: { info: 500, problem: 500 } })
    const hits = await expected(m.engine, 'budget in Documents')
    await m.input.fill('budget in Documents')
    await until(() => m.text('meta'), settled)
    expect(await m.exists('action-copy')).toBe(false)
    await m.input.press('cmd-k')
    await until(() => m.exists('action-copy'), Boolean)
    await m.input.press('down')
    await m.input.press('down')
    await m.input.press('enter')
    await until(async () => m.calls.copy.length, (n) => n === 1)
    expect(m.calls.copy).toEqual([hits[0]!.provenance.absolutePath!])
    expect(m.calls.open).toEqual([])
    expect(await m.exists('action-copy')).toBe(false)
    // The footer says so with a mark, and then gives the status its place back.
    expect(await until(() => m.text('status'), (t) => t === 'Copied the path')).toBe('Copied the path')
    expect(await m.exists('notice-info')).toBe(true)
    await until(() => m.text('status'), (t) => t !== 'Copied the path')
    expect(await m.exists('notice-info')).toBe(false)

    // By click too, and Escape closes it before it clears the query.
    await m.app.getByTestId('actions').click()
    await until(() => m.exists('action-reveal'), Boolean)
    await m.input.press('escape')
    await until(() => m.exists('action-reveal'), (shown) => !shown)
    expect(await m.text('meta')).toContain('results')
    await m.app.getByTestId('actions').click()
    await m.app.getByTestId('action-sources').click()
    await until(async () => m.calls.settings.length, (n) => n === 1)
  })
})

describe('a newer release', () => {
  it('is offered in a row above the results where it is left to the user, with what changed and an install', async () => {
    const m = await setup({ engineOptions: { update: '0.2.0', autoUpdate: false } })
    await until(() => m.exists('update-banner'), Boolean)
    expect(await m.text('update-banner-text')).toBe('Trove 0.2.0 is available')
    expect(await m.exists('update-available')).toBe(false)
    await m.app.getByTestId('update-banner-notes').click()
    await until(async () => m.calls.browse.length, (n) => n === 1)
    expect(m.calls.browse).toEqual(['https://github.com/somus/trove/releases/tag/v0.2.0'])
    await m.app.getByTestId('update-banner-install').click()
    await until(async () => m.calls.update, (n) => n === 1)
    expect(await m.text('status')).toBe("Downloading the update. Trove reopens when it's installed.")
  })

  it('of a Trove that came as a package is offered with the command that installs it, which is copied', async () => {
    const m = await setup({ engineOptions: { update: '0.2.0', packaged: true } })
    await until(() => m.exists('update-banner'), Boolean)
    await m.app.getByTestId('update-banner-install').click()
    await until(async () => m.calls.copy.length, (n) => n === 1)
    expect(m.calls.copy).toEqual(['sudo apt update && sudo apt install trove'])
    expect(m.calls.update).toBe(0)
    await until(() => m.text('status'), (s) => s === 'Copied the command. Run it in a terminal to install the update.')
  })

  it('put off, is said in the footer only, and a click there opens Settings on it', async () => {
    const m = await setup({ engineOptions: { update: '0.2.0', autoUpdate: false } })
    await until(() => m.exists('update-banner'), Boolean)
    await m.app.getByTestId('update-banner-later').click()
    await until(() => m.exists('update-available'), Boolean)
    expect(await m.exists('update-banner')).toBe(false)
    expect(await m.text('update-available')).toBe('Update to 0.2.0')
    await m.app.getByTestId('update-available').click()
    await until(async () => m.calls.settings.length, (n) => n === 1)
    expect(m.calls.settings).toEqual(['general'])
  })

  it('is not said where it installs by itself', async () => {
    const m = await setup({ engineOptions: { update: '0.2.0' } })
    await until(() => m.text('status'), (s) => s.length > 0)
    expect((await m.engine.status()).update).toMatchObject({ version: '0.2.0', auto: true })
    expect([await m.exists('update-banner'), await m.exists('update-available')]).toEqual([false, false])
  })

  it('that was installed by itself is said in the footer for one showing of the panel', async () => {
    const m = await setup({ engineOptions: { updated: '0.2.0' } })
    await until(() => m.exists('updated'), Boolean)
    expect(await m.text('updated')).toBe("Updated to 0.2.0 · What's New")
    // The daemon is told it was shown, and does not say it to the next panel.
    await until(async () => (await m.engine.status()).updated, (u) => u === undefined)
    await m.app.getByTestId('updated').click()
    await until(async () => m.calls.browse.length, (n) => n === 1)
    expect(m.calls.browse).toEqual(['https://github.com/somus/trove/releases/tag/v0.2.0'])
    m.summon()
    await until(() => m.exists('updated'), (there) => !there)
  })

  it('is installed only while the panel is off the screen, so the panel says when it is on and when it goes', async () => {
    const m = await setup()
    await until(async () => (m.engine as FakeEngine).panel.length, (n) => n >= 1)
    m.hide()
    await until(async () => (m.engine as FakeEngine).panel.at(-1), (on) => on === false)
    m.summon()
    await until(async () => (m.engine as FakeEngine).panel.at(-1), (on) => on === true)
    expect((m.engine as FakeEngine).panel.slice(0, 3)).toEqual([true, false, true])
  })

  it('is not said when there is none', async () => {
    const m = await setup()
    await until(() => m.text('status'), (s) => s.length > 0)
    expect(await m.exists('update-available')).toBe(false)
  })
})

describe('connection', () => {
  it('shows a notice while the engine is unreachable and recovers', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    let attempts = 0
    const m = await setup({
      engine,
      connect: async () => {
        if (++attempts < 3) throw new Error('connect ECONNREFUSED')
        return engine
      },
    })
    await until(() => m.text('status'), (s) => s.startsWith("Trove isn't responding"))
    expect(await m.exists('unreachable')).toBe(true)
    await until(() => m.text('status'), (s) => s.startsWith('Indexing'))
    expect(attempts).toBe(3)
    await m.input.fill('budget')
    await until(() => m.text('meta'), settled)
  })

  it('notes that semantic results are warming up while the embedder loads', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, embedderReadyAfterMs: Infinity, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine })
    await m.input.fill('invoice')
    expect(await until(() => m.text('meta'), settled)).toContain('semantic results warming up')
    await sleep(QUICK_SEARCH.hybridDelayMs + 50)
    expect(await m.text('meta')).toContain('semantic results warming up')
  })

  it('says when the global shortcut could not be registered', async () => {
    const m = await setup({ hotkeyRegistered: false })
    await until(() => m.text('status'), (s) => s.includes('used by another app'))
    expect(await m.text('status')).toBe('\u2325 Space is used by another app. Choose another shortcut in Settings.')
  })
})
