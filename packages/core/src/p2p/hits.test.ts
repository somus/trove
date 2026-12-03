import { expect, test } from 'bun:test'
import type { Peer } from '../types.ts'
import { cleanPeerHits } from './hits.ts'

const peer: Peer = { id: 'abc', name: 'Laptop', ticket: 't', addrs: [] }

test('answers that are not a hit list give no hits', () => {
  for (const bad of [null, undefined, 'x', 7, {}, { hits: null }, { hits: 'x' }, { hits: [null, 3, {}, { itemId: 'a', title: 't' }] }]) {
    expect(cleanPeerHits(bad, peer, 10)).toEqual([])
  }
})

test('a hit is rebuilt: the peer cannot set a path, its device, a huge score or oversized fields', () => {
  const [hit] = cleanPeerHits(
    {
      hits: [
        {
          itemId: 4,
          title: 'x'.repeat(5000),
          kind: 'weird',
          score: 1e300,
          snippet: 12,
          matched: ['keyword', 'evil'],
          extra: 'dropped',
          provenance: { absolutePath: '/etc/passwd', device: { id: 'other', name: 'This Mac' }, sourceName: 'Docs', online: 'yes' },
        },
      ],
    },
    peer,
    10,
  )
  expect(hit).toMatchObject({ itemId: 4, kind: 'other', score: 25, snippet: '', matched: ['keyword'] })
  expect(hit!.title).toHaveLength(500)
  expect(hit!.provenance).toMatchObject({ absolutePath: null, device: { id: 'abc', name: 'Laptop' }, sourceName: 'Docs', online: false })
  expect('extra' in hit!).toBe(false)
})

test('only the first `max` hits are kept', () => {
  const hits = Array.from({ length: 50 }, (_, i) => ({ itemId: i, title: `f${i}` }))
  expect(cleanPeerHits({ hits }, peer, 5)).toHaveLength(5)
})
