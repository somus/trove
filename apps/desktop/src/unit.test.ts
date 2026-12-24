import { describe, expect, it } from 'bun:test'
import { msg } from './i18n'
import { mailAppLink, sentenceCase } from './platform'
import type { SearchHit } from '@trove/core/types'

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usualFolders } from './folders'
import { excerptOf, formatSize, givenDetail, givenLine, otherMatches, parseSnippet, shortWhere, splitMoment, statusLine, whereLine } from './format'
import { mergeStable, SearchSession } from './ui/search-session'
import { FakeEngine } from './dev/fake-engine'
import type { Connection } from './ui/use-engine'
import { footerOf } from './ui/use-shell'
import { FIXED_NOW, sleep } from './testing/harness'

const hit = (itemId: number, title = `item ${itemId}`) => ({ itemId, title, provenance: {} }) as SearchHit
const ids = (hits: SearchHit[]) => hits.map((h) => h.itemId)

describe('a label as Windows writes it', () => {
  it('keeps the first capital, names and words in capitals, and lowers the rest', () => {
    expect(sentenceCase('Add Folder…')).toBe('Add folder…')
    expect(sentenceCase('Copy Path')).toBe('Copy path')
    expect(sentenceCase('Show in File Explorer')).toBe('Show in File Explorer')
    expect(sentenceCase('Update to Trove 0.4.0')).toBe('Update to Trove 0.4.0')
    expect(sentenceCase('Join with Copied Invite')).toBe('Join with copied invite')
    expect(sentenceCase('PDFs')).toBe('PDFs')
  })
})

describe("a message's address for the mail app", () => {
  it('is the form the system takes, from either form', () => {
    for (const link of ['mid:a%2Bb%40example.org', 'message://%3Ca%2Bb%40example.org%3E']) {
      expect(mailAppLink(link, 'darwin')).toBe('message://%3Ca%2Bb%40example.org%3E')
      for (const platform of ['win32', 'linux'] as const) expect(mailAppLink(link, platform)).toBe('mid:a%2Bb%40example.org')
    }
  })

  it('leaves any other address as it is', () => {
    expect(mailAppLink('https://mail.example.org/1', 'darwin')).toBe('https://mail.example.org/1')
  })
})

describe('mergeStable', () => {
  it('keeps rows at and above the selection in place', () => {
    const r = mergeStable([hit(1), hit(2), hit(3), hit(4)], [hit(9), hit(3), hit(1), hit(4), hit(2)], 2)
    expect(ids(r.hits)).toEqual([1, 2, 3, 9, 4])
    expect(r.selected).toBe(2)
  })

  it('drops rows above the selection that disappeared and follows the selected item', () => {
    const r = mergeStable([hit(1), hit(2), hit(3)], [hit(3), hit(7), hit(1)], 2)
    expect(ids(r.hits)).toEqual([1, 3, 7])
    expect(r.selected).toBe(1)
  })

  it('replaces the list and resets the selection when the selected item is gone', () => {
    const r = mergeStable([hit(1), hit(2)], [hit(5), hit(6)], 1)
    expect(ids(r.hits)).toEqual([5, 6])
    expect(r.selected).toBe(0)
  })

  it('refreshes kept rows from the new response', () => {
    const r = mergeStable([hit(1, 'old')], [hit(1, 'new')], 0)
    expect(r.hits[0]!.title).toBe('new')
  })
})

describe('format', () => {
  it('strips match markers and collects the matched terms', () => {
    expect(parseSnippet('the \u0001Budget\u0002 for \u0001budget\u0002s')).toEqual({ text: 'the Budget for budgets', terms: ['budget'] })
    expect(parseSnippet('plain')).toEqual({ text: 'plain', terms: [] })
    expect(parseSnippet('open \u0001end')).toEqual({ text: 'open end', terms: ['end'] })
  })

  it('says where a file is from the device down, its size, and the passage that found it with more of the file', () => {
    const p = { sourceId: 1, sourceName: 'Projects', volumeUuid: 'v', volumeName: 'Work SSD', online: true, folder: 'Acme/Contracts', absolutePath: '/x' }
    expect(whereLine(p)).toBe('Work SSD › Projects › Acme › Contracts')
    expect(whereLine({ ...p, sourceName: 'sam@example.org', volumeUuid: '', volumeName: '', folder: 'Inbox' })).toBe('sam@example.org › Inbox')
    expect(whereLine({ ...p, folder: '', device: { id: 'd', name: 'Studio Mac' } })).toBe('Studio Mac › Work SSD › Projects')
    expect([formatSize(512), formatSize(2_400_000), formatSize(187_000_000)]).toEqual(['512 bytes', '2.4 MB', '187 MB'])

    const text = `${'Opening remarks. '.repeat(10)}The budget was approved in March.\nNext comes the hiring plan.`
    expect(excerptOf(text, '… The budget was approved', 0)).toBe('… The budget was approved in March. Next comes the hiring plan.')
    // A snippet that is not in the text as written falls back to where the engine says the passage starts.
    expect(excerptOf('Opening remarks. The budget was approved.', 'not in the text', 17)).toBe('… The budget was approved.')
    expect(excerptOf('  ', 'anything', 0)).toBe('')
  })

  it('shortens a long place from the middle, and folds a file down to the other places its words stand', () => {
    const p = { sourceId: 1, sourceName: 'Projects', volumeUuid: 'v', volumeName: 'Work SSD', online: true, folder: 'Acme/Contracts', absolutePath: '/x' }
    expect(shortWhere(p)).toBe('Work SSD › Projects › Acme › Contracts')
    const deep = { ...p, folder: 'Clients/Acme Holdings/2026/Legal/Contracts/Signed' }
    expect(shortWhere(deep)).toBe('Work SSD › … › Legal › Contracts › Signed')
    expect(shortWhere(deep).length).toBeLessThanOrEqual(44)
    // What cannot fit keeps where it starts and the folder the file is in.
    expect(shortWhere({ ...p, folder: `a/b/${'x'.repeat(60)}` })).toBe(`Work SSD › … › ${'x'.repeat(60)}`)

    const filler = 'Nothing of note is said in this stretch of the file. '.repeat(12)
    const text = `The budget was approved in March. ${filler}A second budget followed in June. ${filler}The last budget closed the year.`
    const first = excerptOf(text, 'The budget was approved', 0).slice(0, 60)
    const also = otherMatches(text, ['budget'], first)
    expect(also).toHaveLength(2)
    expect(also[0]).toContain('A second budget followed in June.')
    expect(also[1]).toContain('The last budget closed the year.')
    expect(also.every((a) => !a.includes('approved in March'))).toBe(true)
    expect(otherMatches(text, [], first)).toEqual([])
    expect(otherMatches('The budget was approved.', ['budget'], 'The budget was approved.')).toEqual([])
  })
})

describe('what was given out', () => {
  it('is a sentence, with when and from where beneath', () => {
    const read = { at: 1_750_000_000, via: 'device', who: 'Server', act: 'text', what: 'a.txt', place: 'Pottery', n: 1 } as const
    expect(givenLine(read)).toBe('Server read the text of a.txt')
    expect(givenLine({ ...read, n: 2 })).toBe('Server read the text of a.txt and 1 more')
    expect(givenLine({ ...read, via: 'mcp', who: 'an-agent', act: 'search', what: 'kiln', n: 1 })).toBe('an-agent (agent) searched for "kiln" · 1 result')
    // The hour is the reader's own.
    expect(givenDetail(read)).toMatch(/^1[56] Jun 2025, \d\d:\d\d · Pottery$/)
    expect(givenDetail({ ...read, place: null })).toMatch(/^1[56] Jun 2025, \d\d:\d\d$/)
  })
})

describe('SearchSession', () => {
  it('applies only the newest generation', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: (q) => (q === 'a' ? 60 : 0), hybrid: (q) => (q === 'a' ? 60 : 0) } })
    const s = new SearchSession({ keywordDelayMs: 0, hybridDelayMs: 5 })
    s.setEngine(engine)
    s.input('a')
    await sleep(10)
    s.input('acme')
    await sleep(120)
    const want = await engine.search({ query: 'acme', mode: 'hybrid', limit: 200 })
    expect(ids(s.getSnapshot().hits)).toEqual(ids(want.hits))
    expect(s.getSnapshot().query).toBe('acme')
    s.dispose()
    await engine.shutdown()
  })
})

describe('splitMoment', () => {
  const audio = { kind: 'audio' as const, loc: null }
  it('takes the moment out of a recording\'s snippet and keeps the words', () => {
    expect(splitMoment(audio, 'at 0:30: the lease runs out')).toEqual({ moment: '0:30', words: 'the lease runs out' })
    expect(splitMoment(audio, 'at 41:05')).toEqual({ moment: '41:05', words: '' })
    expect(splitMoment({ kind: 'video', loc: null }, 'at 1:02:10: and this room')).toEqual({ moment: '1:02:10', words: 'and this room' })
  })
  it('prefers loc.second, and leaves any other snippet alone', () => {
    expect(splitMoment({ kind: 'audio', loc: { charStart: 0, charEnd: 0, second: 75 } }, 'at 1:15: words')).toEqual({ moment: '1:15', words: 'words' })
    expect(splitMoment({ kind: 'audio', loc: { charStart: 0, charEnd: 0, second: 75 } }, 'words without a moment')).toEqual({ moment: '1:15', words: 'words without a moment' })
    expect(splitMoment({ kind: 'text', loc: null }, 'at 12:30: lunch with the team')).toEqual({ moment: null, words: 'at 12:30: lunch with the team' })
    expect(splitMoment(audio, 'at the harbour')).toEqual({ moment: null, words: 'at the harbour' })
  })
})

describe('the folders setup offers', () => {
  it('are the usual ones that are here', () => {
    const home = mkdtempSync(join(tmpdir(), 'trove-home-'))
    try {
      for (const name of ['Documents', 'Downloads', 'Music']) mkdirSync(join(home, name))
      expect(usualFolders(home)).toEqual([
        { name: 'Documents', path: join(home, 'Documents') },
        { name: 'Downloads', path: join(home, 'Downloads') },
      ])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('the footer while a model is on its way', () => {
  it('says the model is downloading and how far, where indexing waits for it', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW })
    const status = await engine.status()
    await engine.shutdown()
    const waiting = { ...status, indexing: { ...status.indexing, paused: true, why: 'embedder' as const }, stats: { ...status.stats, items: 500, metaOnly: 100, indexed: 150 } }
    expect(statusLine({ ...waiting, embedder: { modelId: 'm', ready: false, download: { received: 124_000_000, total: 327_000_000 } } })).toBe('Downloading the search model · 124 MB of 327 MB · 250 files waiting')
    expect(statusLine({ ...waiting, embedder: { modelId: 'm', ready: false } })).toBe('Starting the search model · 250 files waiting')
    expect(statusLine({ ...waiting, embedder: { modelId: 'm', ready: false, error: 'offline' } })).toStartWith("Can't download the search model")
    // Paused by the user is still said as that.
    expect(statusLine({ ...waiting, indexing: { ...waiting.indexing, why: 'user' } })).toStartWith('Indexing paused')
  })

  it('says so when what reads pictures is downloading and nothing else is going on', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW })
    const status = await engine.status()
    await engine.shutdown()
    const idle = { ...status, sources: status.sources.map((x) => ({ ...x, state: 'idle' as const })) }
    expect(statusLine({ ...idle, pictures: { state: 'downloading', received: 100_000_000, total: 555_000_000 } })).toBe('Downloading the search model for pictures, recordings and videos · 100 MB of 555 MB')
  })

  it('says so in a window left open across an update, which talks to a newer Trove', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW })
    const status = await engine.status()
    await engine.shutdown()
    const conn = (version: string) => ({ engine, status: { ...status, version }, error: null }) as unknown as Connection
    expect(footerOf(conn('99.0.0'), null)).toEqual({ text: 'Trove was updated to 99.0.0. Quit Trove and open it again.', tone: 'warn', busy: false })
    expect(footerOf(conn(status.version), null).tone).toBe('status')
    expect(footerOf(conn('0.0.1'), null).tone).toBe('status')
  })

  it('says so when indexing is slowed because the machine is warm', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW })
    const status = await engine.status()
    await engine.shutdown()
    const busy = { ...status, sources: status.sources.map((x, i) => ({ ...x, state: i === 0 ? ('indexing' as const) : ('idle' as const) })), stats: { ...status.stats, items: 500, metaOnly: 100, indexed: 150 } }
    const line = (slowed: boolean) => statusLine({ ...busy, indexing: { paused: false, active: true, currentPath: null, chunksPerSecond: 1, etaSeconds: null, ...(slowed ? { slowed: true as const } : {}) } })
    expect(line(false)).toStartWith('Indexing · 150 of 400 files indexed')
    expect(line(true)).toStartWith(`Indexing slowly while the ${msg('system.machine')} is warm · 150 of 400 files indexed`)
  })
})
