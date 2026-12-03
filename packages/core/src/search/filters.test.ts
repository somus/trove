import { expect, test } from 'bun:test'
import { parseQuery } from '../query/parse.ts'
import { scopedVocabulary } from './filters.ts'

const sources = [
  { id: 1, name: 'Documents' },
  { id: 2, name: 'NGO Drive' },
  { id: 3, name: 'Secret Plans' },
]
const contexts = [
  { id: 10, name: 'NGO', sourceIds: [2] },
  { id: 11, name: 'Everything', sourceIds: [1, 2, 3] },
  { id: 12, name: 'Empty', sourceIds: [] },
]

test('scopedVocabulary keeps only places inside the caller scope', () => {
  expect(scopedVocabulary({ sourceIds: [1, 2] }, sources, contexts)).toEqual({
    sources: sources.slice(0, 2),
    contexts: [{ id: 10, name: 'NGO' }],
  })
  expect(scopedVocabulary({ contextIds: [10] }, sources, contexts)).toEqual({ sources: sources.slice(1, 2), contexts: [{ id: 10, name: 'NGO' }] })
  expect(scopedVocabulary({ sourceIds: [] }, sources, contexts)).toEqual({ sources: [], contexts: [] })
  // No source restriction: every name.
  expect(scopedVocabulary({ kinds: ['pdf'] }, sources, contexts).sources).toHaveLength(3)
  expect(scopedVocabulary(undefined, sources, contexts).contexts).toHaveLength(3)
})

test('a name outside the scope stays plain text', () => {
  const vocab = { ...scopedVocabulary({ sourceIds: [2] }, sources, contexts), now: 1_795_000_000, timeZone: 'UTC' }
  expect(parseQuery('plans in secret plans', vocab)).toEqual({ text: 'plans in secret plans', filters: {}, chips: [] })
  expect(parseQuery('plans in everything', vocab).chips).toEqual([])
  expect(parseQuery('plans in ngo', vocab).filters).toEqual({ contextIds: [10] })
})
