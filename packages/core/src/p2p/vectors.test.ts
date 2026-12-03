import { describe, expect, test } from 'bun:test'
import { hashEmbed } from '../testing/fake-embedder.ts'
import { toInt8 } from '../search/quantize.ts'
import { cleanPassages, keptVectors } from './vectors.ts'

const bytes = (text: string) => new Uint8Array(toInt8(hashEmbed(text)).buffer)

describe('kept vectors', () => {
  test('finds the passage that stands out for the query, once per file, and nothing for an unrelated query', () => {
    const texts = Array.from({ length: 30 }, (_, i) => `ledger entry number${i} for supplier${i} and invoice${i}`)
    texts.push('firing schedule for the stoneware kiln', 'glaze recipe for the stoneware kiln')
    // The last two passages belong to one file.
    const rows = texts.map((t, i) => ({ id: i + 1, remoteId: Math.min(i, 30), v: bytes(t) }))
    let stamp = 1
    const kept = keptVectors({ remoteVectors: () => ({ stamp, rows: rows[Symbol.iterator]() }), remoteVectorStamp: () => stamp })
    expect(kept.search(hashEmbed('stoneware kiln firing schedule'), 10).map((n) => n.id)).toEqual([31])
    expect(kept.search(hashEmbed('holiday rota for volunteers'), 10)).toEqual([])
    // A change to what is kept is seen at the next search.
    rows.length = 30
    stamp = 2
    expect(kept.search(hashEmbed('stoneware kiln firing schedule'), 10)).toEqual([])
  })

  test('a reply from another device keeps only whole vectors', () => {
    const v = Buffer.from(bytes('kiln')).toString('base64')
    const page = { passages: [{ v, snippet: 'x'.repeat(500) }, { v: v.slice(0, 100), snippet: 'short' }, { v: 7 }, null, { v }] }
    expect(cleanPassages(page, 10).map((p) => [p.v.length, p.snippet.length, p.kind])).toEqual([[768, 240, 0], [768, 0, 0]])
    expect(cleanPassages(page, 1)).toHaveLength(1)
    expect(cleanPassages('nonsense', 10)).toEqual([])
  })

  test('what a picture shows and a recording says comes with its kind, and its moment for words', () => {
    const v = Buffer.from(bytes('kiln')).toString('base64')
    const page = { passages: [{ v, snippet: '', kind: 1 }, { v, snippet: 'ignored', kind: 2, second: 75 }, { v, snippet: 'text', kind: 9, second: 'x' }] }
    expect(cleanPassages(page, 10).map((p) => [p.kind, p.snippet])).toEqual([[1, ''], [2, 'at 1:15'], [0, 'text']])
  })

  test('a picture counts by how far it clears its floor, whatever the passages around it', () => {
    const texts = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, remoteId: i, v: bytes(`ledger entry number${i} for supplier${i}`), kind: 0 }))
    // The fake model puts a text beside itself: a picture "of" the query's words is as close as a picture gets.
    const rows = [...texts, { id: 40, remoteId: 40, v: bytes('a brown bear in the grass'), kind: 1 }, { id: 41, remoteId: 41, v: bytes('minutes of the committee'), kind: 1 }]
    const kept = keptVectors({ remoteVectors: () => ({ stamp: 1, rows: rows[Symbol.iterator]() }), remoteVectorStamp: () => 1 })
    expect(kept.search(hashEmbed('a brown bear in the grass'), 10).map((n) => n.id)).toEqual([40])
  })
})
