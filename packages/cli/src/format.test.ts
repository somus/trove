import { expect, test } from 'bun:test'
import type { EngineStatus, ParsedQuery, SearchResponse } from '@trove/core/types'
import { clean, formatSearch, formatSources, formatStatus, renderSnippet, safeJson } from './format.ts'

test('snippet match markers become ANSI bold on a TTY and vanish otherwise', () => {
  const s = 'the  \u0001budget\u0002\nfor \u0001NGO\u0002 grants'
  expect(renderSnippet(s, true)).toBe('the \x1b[1mbudget\x1b[22m for \x1b[1mNGO\x1b[22m grants')
  expect(renderSnippet(s, false)).toBe('the budget for NGO grants')
})

const EVIL = 'a\x1b]0;pwned\x07\x1b[2J\u009b31m\u202eb\nc\td'
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/

test('clean replaces controls and keeps only the whitespace asked for', () => {
  expect(clean(EVIL)).toBe('a\ufffd]0;pwned\ufffd\ufffd[2J\ufffd31m\ufffdb c d')
  expect(clean('x\ny\tz\r', '\n\t')).toBe('x\ny\tz ')
  expect(clean('plain › text é 日本')).toBe('plain › text é 日本')
})

test('search and source output never carries control characters from files', () => {
  const provenance = { sourceId: 1, sourceName: EVIL, volumeUuid: 'V', volumeName: EVIL, online: true, folder: EVIL, absolutePath: '/x' }
  const res = {
    hits: [{ itemId: 1, kind: 'text', title: EVIL, ext: 'txt', size: 1, mtime: 0, score: 1, snippet: `\u0001hit\u0002 ${EVIL}`, loc: null, matched: ['keyword'], provenance }],
    tookMs: 1,
    keywordOnly: false,
    parsed: { text: 'x', filters: {}, chips: [{ kind: 'source', label: `In: ${EVIL}`, raw: 'in x', start: 0, end: 4 }] },
  } as SearchResponse & { parsed: ParsedQuery }
  for (const color of [false, true]) {
    const out = formatSearch(res, color).replaceAll(/\x1b\[(?:1|2|22)m/g, '')
    expect(out).not.toMatch(UNSAFE)
  }
  expect(safeJson(res)).not.toMatch(/[\u007f-\u009f\u202a-\u202e]/)
  expect(JSON.parse(safeJson(res))).toEqual(JSON.parse(JSON.stringify(res)))

  const status = {
    sources: [{
      source: { id: 1, plugin: 'folder', name: EVIL, volumeUuid: 'V', root: EVIL, enabled: true, config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} }, createdAt: 0 },
      volume: { uuid: 'V', name: EVIL, mountPoint: '/', isExternal: false, isRemovable: false, fsType: 'apfs', online: true, lastSeenAt: 0 },
      items: 357, indexed: 329, metaOnly: 28, pending: 0, errors: 0, state: 'idle', lastError: EVIL,
    }],
  } as unknown as EngineStatus
  const sources = formatSources(status)
  expect(sources.split('\n')).toHaveLength(3)
  expect(sources).not.toMatch(UNSAFE)
  expect(sources).toContain('[idle]  329 indexed, 28 name-only\n')
})

test('source counts show name-only items and what is still to do', () => {
  const line = (counts: Record<string, number | undefined>) =>
    formatSources({
      sources: [{
        source: { id: 1, name: 'S', root: 'r', config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} } },
        volume: { name: 'V', mountPoint: '/' },
        state: 'indexing',
        lastError: null,
        ...counts,
      }],
    } as unknown as EngineStatus).split('\n')[0]
  expect(line({ items: 357, indexed: 329, metaOnly: 28, pending: 0, errors: 0 })).toBe('   1  S  [indexing]  329 indexed, 28 name-only')
  expect(line({ items: 400, indexed: 300, metaOnly: 28, pending: 70, errors: 2 })).toBe('   1  S  [indexing]  300 indexed, 28 name-only of 400, 70 pending, 2 could not be read (trove failed 1)')
  // An engine without the field.
  expect(line({ items: 10, indexed: 4, pending: 6, errors: 0 })).toBe('   1  S  [indexing]  4/10 indexed, 6 pending')
})

test('a source says what it leaves out, a folder that looks like a dataset apart, and the folders it reads anyway', () => {
  const out = formatSources({
    sources: [{
      source: { id: 3, name: 'S', root: 'r', config: { settings: { exclude: [], includeCode: false, readAnyway: ['Data/frames'] }, collections: {} } },
      volume: { name: 'V', mountPoint: '/' },
      items: 10, indexed: 10, metaOnly: 0, pending: 0, errors: 0, state: 'idle', lastError: null,
      leftOut: { hidden: { folders: 0, files: 12 }, dataset: { folders: 1, files: 55_000 } },
    }],
  } as unknown as EngineStatus)
  expect(out.split('\n').slice(2)).toEqual([
    '      excluded: 12 hidden  (trove excluded 3)',
    '      1 folder looks like a dataset: 55,000 files listed by name  (trove excluded 3)',
    '      read anyway: Data/frames  (trove read 3)',
  ])
})

test('the download pictures, recordings and videos share is said once, and the speech model after it', () => {
  const status = (media: Partial<EngineStatus>) =>
    formatStatus({
      version: '1', sources: [], stats: { items: 0, indexed: 0, metaOnly: 0, pending: 0, errors: 0, chunks: 0, queued: 0, dbBytes: 0 },
      indexing: { paused: false, active: false, currentPath: null, chunksPerSecond: 0, etaSeconds: null }, embedder: { modelId: 'm', ready: true }, ...media,
    }).split('\n').slice(2, -2)
  const shared = { state: 'downloading', received: 200e6, total: 555e6 } as const
  expect(status({ pictures: shared, audio: shared, video: { state: 'off' }, transcripts: { state: 'downloading', received: 0, total: 1e9 } })).toEqual([
    'Downloading what reads pictures and recordings: 36%. Until it is here, pictures and recordings are found by name.',
    'The model that writes down what is said is downloaded after it.',
  ])
  expect(status({ audio: { state: 'ready' }, transcripts: { state: 'downloading', received: 5e8, total: 1e9 } })).toEqual(['Downloading the model that writes down what is said: 50%.'])
})

test('a recording or video being read says where the reading has got, with no rate or estimate', () => {
  const now = (indexing: Partial<EngineStatus['indexing']>) =>
    formatStatus({
      version: '1', sources: [], stats: { items: 0, indexed: 0, metaOnly: 0, pending: 0, errors: 0, chunks: 0, queued: 0, dbBytes: 0 },
      indexing: { paused: false, active: true, currentPath: '/m/lecture.m4a', chunksPerSecond: 0.2, etaSeconds: null, ...indexing }, embedder: { modelId: 'm', ready: true },
    }).split('\n')[2]
  expect(now({ media: { part: 'speech', second: 750 } })).toBe('now: /m/lecture.m4a (writing down what is said, at 12:30)')
  expect(now({ media: { part: 'speech', second: 750, duration: 2890.4 } })).toBe('now: /m/lecture.m4a (writing down what is said, at 12:30 of 48:10)')
  const plain = { version: '1', sources: [], stats: { items: 0, indexed: 0, metaOnly: 0, pending: 0, errors: 0, chunks: 0, queued: 0, dbBytes: 0 }, indexing: { paused: false, active: false, currentPath: null, chunksPerSecond: 0, etaSeconds: null }, embedder: { modelId: 'm', ready: true } }
  // A disk that is not encrypted is said; one that is, or that the system says nothing of, is not.
  expect(formatStatus({ ...plain, diskEncrypted: false }).split('\n')[2]).toBe('This disk is not encrypted: whoever has it can read the index, which holds the names and text of your files.')
  expect(formatStatus({ ...plain, diskEncrypted: true })).not.toContain('encrypted')
  // So is a Linux machine with no bubblewrap to use; a system Trove has no sandbox for can do nothing about it.
  expect(formatStatus({ ...plain, sandbox: 'install' }).split('\n')[2]).toBe('Files are read without a sandbox. Install bubblewrap and restart Trove, so that a damaged file cannot reach the network or change your files.')
  expect(formatStatus({ ...plain, sandbox: 'none' })).not.toContain('sandbox')
  expect(formatStatus({ ...plain, sandbox: 'on' })).not.toContain('sandbox')
  expect(formatStatus(plain)).not.toContain('encrypted')
  expect(formatStatus({ version: '1', sources: [], stats: { items: 0, indexed: 0, metaOnly: 0, pending: 0, errors: 0, chunks: 0, queued: 0, dbBytes: 0 }, indexing: { paused: false, active: true, slowed: true, currentPath: null, chunksPerSecond: 0, etaSeconds: null }, embedder: { modelId: 'm', ready: true } }).split('\n')[0]).toBe('trove 1  indexing: indexing slowly while the machine is warm  embedder: m (ready)')
  expect(now({ currentPath: '/d/a.pdf', chunksPerSecond: 40, etaSeconds: 700 })).toBe('now: /d/a.pdf (40.0 chunks/s, about 12 min left)')
  expect(now({ currentPath: '/d/a.pdf', chunksPerSecond: 40, etaSeconds: 700, etaLater: 3 })).toBe('now: /d/a.pdf (40.0 chunks/s, about 12 min left, then 3 recordings and videos)')
})

test('a moment alone says how it was found, and a moment with words reads alike', () => {
  const provenance = { sourceId: 1, sourceName: 'S', volumeUuid: 'V', volumeName: 'V', online: true, folder: '', absolutePath: '/x' }
  const hit = (kind: string, snippet: string, matchedIn: string) => ({ itemId: 1, kind, title: 'memo.m4a', ext: 'm4a', size: 1, mtime: 0, score: 1, snippet, loc: snippet ? { charStart: 0, charEnd: 0, second: 20 } : null, matched: ['semantic'], matchedIn, provenance })
  const hits = [hit('audio', 'at 0:20', 'sound'), hit('video', 'at 0:25', 'picture'), hit('audio', 'at 0:30: the \u0001lease\u0002 runs out', 'text'), hit('image', '', 'picture')]
  const out = formatSearch({ hits, tookMs: 1, keywordOnly: false, parsed: { text: 'x', filters: {}, chips: [] } } as unknown as SearchResponse & { parsed: ParsedQuery }, false)
  expect(out.split('\n').filter((l) => /^ {3}(at|found)/.test(l))).toEqual([
    '   at 0:20 · found by how it sounds',
    '   at 0:25 · found by what it shows',
    '   at 0:30: the lease runs out',
    '   found by what it shows',
  ])
})
