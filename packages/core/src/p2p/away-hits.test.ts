import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type TroveStore } from '../db/store.ts'
import { FakeEmbedder } from '../testing/fake-embedder.ts'
import type { SearchFilters } from '../types.ts'
import { createAwayHits } from './away-hits.ts'

let dir: string
let store: TroveStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trove-away-'))
  store = openStore(join(dir, 'trove.db'))
})

afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const device = { id: 'mac', name: 'Studio Mac', connected: false }

/** Files of the away device, by name and the text kept for each. Their names have none of the query's words. */
function keep(texts: Record<string, string>) {
  const names = Object.keys(texts)
  store.setRemoteBucket(
    device.id,
    0,
    names.map((title, i) => ({ itemId: i + 1, sourceId: 1, sourceName: 'Docs', path: title, title, ext: 'txt', kind: 'text', size: 1, mtime: 1, indexedAt: 5, account: 0, authorName: '', authorAddress: '', link: '' })),
  )
  names.forEach((title, i) => store.setRemoteText(device.id, i + 1, 5, texts[title]!))
}

async function search(text: string, filters: SearchFilters = {}) {
  const awayHits = createAwayHits({ store, keepText: () => true, queryModel: () => new FakeEmbedder() })
  const { hits } = await awayHits([device], { text, filters, chips: [] }, 10, true)
  return hits
}

describe('away hits in kept text', () => {
  test('a copy does not say who a message was sent to, and finds nothing for a recipient', async () => {
    keep({ 'kiln.txt': 'Firing schedule for the stoneware kiln.' })
    expect((await search('stoneware kiln')).map((h) => h.title)).toEqual(['kiln.txt'])
    expect(await search('stoneware kiln', { to: ['priya'] })).toEqual([])
  })

  test('a file whose text has most but not all of the words is found', async () => {
    keep({ 'a.txt': 'Firing schedule for the stoneware kiln: cone six, slow cool.', 'b.txt': 'Minutes of the volunteer meeting.' })
    const hits = await search('stoneware kiln firing timetable')
    expect(hits.map((h) => h.title)).toEqual(['a.txt'])
    expect(hits[0]!.matched).toEqual(['keyword'])
    expect(hits[0]!.snippet).toContain('stoneware')
  })

  test('a file with the rare word outranks one with only the common word', async () => {
    const texts: Record<string, string> = { 'rare.txt': 'A pangolin was seen near the river.' }
    for (let i = 0; i < 8; i++) texts[`common${i}.txt`] = `The quarterly report, part ${i}.`
    keep(texts)
    const hits = await search('pangolin report')
    expect(hits[0]!.title).toBe('rare.txt')
    // Every file with only the common word has less than half the weight of the query, as a local file would.
    expect(hits.map((h) => h.title)).toEqual(['rare.txt'])
  })

  test('a file with none of the meaningful words is not found', async () => {
    keep({ 'a.txt': 'The day was long and the road was dusty.' })
    expect(await search('the walrus tusk')).toEqual([])
  })
})
