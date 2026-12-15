// The token field (committed chip raws + draft) against the real @trove/core parser and removeChip.
import { describe, expect, it } from 'bun:test'
import { parseQuery } from '@trove/core/query'
import type { Engine, ParsedQuery } from '@trove/core/types'

import { SearchSession, SENTINEL } from './search-session'
import { FIXED_NOW, sleep } from '../testing/harness'

const vocab = { sources: [{ id: 3, name: 'Old Laptop' }], contexts: [{ id: 1, name: 'NGO' }], now: FIXED_NOW, timeZone: 'UTC' }

/** An Engine whose search only parses, recording what the core would search for. */
function parsingEngine() {
  const seen: ParsedQuery[] = []
  const engine = {
    async search(input: { query: string }) {
      const parsed = parseQuery(input.query, vocab)
      seen.push(parsed)
      return { hits: [], tookMs: 0, keywordOnly: false, query: input.query, parsed }
    },
    async recentOpens() {
      return []
    },
    async recentSearches() {
      return []
    },
  } as unknown as Engine
  return { engine, last: () => seen.at(-1)! }
}

async function settle() {
  await sleep(40)
}

describe('token field with the real parser', () => {
  it('lifts finished filters and keeps the engine query equivalent', async () => {
    const { engine, last } = parsingEngine()
    const s = new SearchSession({ keywordDelayMs: 0, hybridDelayMs: 5 })
    s.setEngine(engine)
    s.input('budget pdf last week in Old Laptop ')
    await settle()
    const snap = s.getSnapshot()
    expect(snap.committed.map((c) => c.chip.label)).toEqual(['PDF', 'Last week', 'In: Old Laptop'])
    expect(snap.draft).toBe('budget ')
    expect(snap.query).toBe('pdf last week in Old Laptop budget ')
    expect(last().text).toBe('budget')
    expect(last().filters.kinds).toEqual(['pdf'])
    expect(last().filters.sourceIds).toEqual([3])
    expect(last().filters.modified?.from).toBeNumber()
    s.dispose()
  })

  it('removing a chip turns it into an exact phrase that is not parsed again', async () => {
    const { engine, last } = parsingEngine()
    const s = new SearchSession({ keywordDelayMs: 0, hybridDelayMs: 5 })
    s.setEngine(engine)
    s.input('pdf in NGO ')
    await settle()
    expect(s.getSnapshot().committed.map((c) => c.chip.kind)).toEqual(['kind', 'context'])
    s.removeChipAt(1)
    await settle()
    expect(s.getSnapshot().draft).toBe('"in NGO"')
    expect(s.getSnapshot().query).toBe('pdf "in NGO"')
    expect(last().filters).toEqual({ kinds: ['pdf'] })
    expect(last().text).toBe('"in NGO"')
    expect(last().chips.map((c) => c.label)).toEqual(['PDF'])
    s.dispose()
  })

  it('a chip still being typed is removed in place, and Backspace on the empty field removes the last chip', async () => {
    const { engine, last } = parsingEngine()
    const s = new SearchSession({ keywordDelayMs: 0, hybridDelayMs: 5 })
    s.setEngine(engine)
    s.input('report 2024')
    await settle()
    expect(s.getSnapshot().draftChips.map((c) => c.raw)).toEqual(['2024'])
    s.removeChipAt(0)
    await settle()
    expect(s.getSnapshot().draft).toBe('report "2024"')
    expect(last().filters).toEqual({})

    s.clear()
    s.input('slides ')
    await settle()
    expect(s.getSnapshot().inputValue).toBe(SENTINEL)
    s.input('')
    await settle()
    expect(s.getSnapshot().draft).toBe('"slides"')
    expect(last().filters).toEqual({})
    s.dispose()
  })

  it('a committed chip the parser no longer extracts goes back to the text', async () => {
    const { engine, last } = parsingEngine()
    const s = new SearchSession({ keywordDelayMs: 0, hybridDelayMs: 5 })
    s.setEngine(engine)
    s.input('code ')
    await settle()
    expect(s.getSnapshot().committed.map((c) => c.raw)).toEqual(['code'])
    s.input('of conduct')
    await settle()
    expect(s.getSnapshot().committed).toEqual([])
    expect(s.getSnapshot().draft).toBe('code of conduct')
    expect(last().text).toBe('code of conduct')
    expect(last().filters).toEqual({})
    s.dispose()
  })

  it('operator values with quotes survive lifting and removal', async () => {
    const { engine, last } = parsingEngine()
    const s = new SearchSession({ keywordDelayMs: 0, hybridDelayMs: 5 })
    s.setEngine(engine)
    s.input('in:"Old Laptop" tax ')
    await settle()
    expect(s.getSnapshot().committed.map((c) => c.raw)).toEqual(['in:"Old Laptop"'])
    expect(last().filters.sourceIds).toEqual([3])
    s.removeChipAt(0)
    await settle()
    expect(s.getSnapshot().query).toBe('"in:Old Laptop" tax ')
    expect(last().filters).toEqual({})
    s.dispose()
  })
})
