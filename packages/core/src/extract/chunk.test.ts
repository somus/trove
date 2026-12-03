import { describe, expect, test } from 'bun:test'
import { chunkText, estimateTokens, joinPages } from './chunk.ts'

const sentence = (i: number) => `Sentence number ${i} talks about indexing local files for search. `
const paragraph = (from: number, n: number) => Array.from({ length: n }, (_, i) => sentence(from + i)).join('').trim()

function assertInvariants(text: string, chunks: ReturnType<typeof chunkText>, max = 512) {
  for (const c of chunks) {
    expect(c.text).toBe(text.slice(c.charStart, c.charEnd))
    expect(estimateTokens(c.text)).toBeLessThanOrEqual(max)
    expect(c.text).toBe(c.text.trim())
  }
  // Every non-whitespace character is covered by some chunk, in order.
  const covered = new Uint8Array(text.length)
  for (const c of chunks) covered.fill(1, c.charStart, c.charEnd)
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i]!)) expect(covered[i]).toBe(1)
  for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.charStart).toBeGreaterThan(chunks[i - 1]!.charStart)
}

describe('estimateTokens', () => {
  test('ASCII is ~4 chars per token', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100)
  })
  test('Devanagari and CJK cost more per char', () => {
    expect(estimateTokens('भारत')).toBe(2)
    expect(estimateTokens('日本語')).toBe(3)
  })
})

describe('chunkText', () => {
  test('empty and whitespace input give no chunks', () => {
    expect(chunkText('')).toEqual([])
    expect(chunkText('  \n\n  ')).toEqual([])
  })

  test('short text is one chunk', () => {
    const text = 'Hello world. This is short.'
    expect(chunkText(text)).toEqual([{ text, charStart: 0, charEnd: text.length }])
  })

  test('long text: sizes near target, ~15% overlap, exact substrings', () => {
    const text = Array.from({ length: 40 }, (_, i) => paragraph(i * 6, 6)).join('\n\n')
    const chunks = chunkText(text)
    assertInvariants(text, chunks)
    expect(chunks.length).toBeGreaterThan(5)
    for (const c of chunks.slice(0, -1)) expect(estimateTokens(c.text)).toBeGreaterThan(300)
    for (let i = 1; i < chunks.length; i++) {
      const overlap = chunks[i - 1]!.charEnd - chunks[i]!.charStart
      expect(overlap).toBeGreaterThan(0)
      const ratio = estimateTokens(text.slice(chunks[i]!.charStart, chunks[i - 1]!.charEnd)) / 480
      expect(ratio).toBeGreaterThan(0.05)
      expect(ratio).toBeLessThanOrEqual(0.16)
    }
  })

  test('prefers paragraph boundaries', () => {
    const text = Array.from({ length: 12 }, (_, i) => paragraph(i * 10, 10)).join('\n\n')
    const chunks = chunkText(text, { overlapRatio: 0 })
    assertInvariants(text, chunks)
    for (const c of chunks.slice(1)) expect(text.slice(c.charStart - 2, c.charStart)).toBe('\n\n')
  })

  test('headings start new chunks, carry headingPath, and get no overlap', () => {
    const text = [
      '# Guide',
      paragraph(0, 30),
      '## Install',
      paragraph(100, 30),
      '### macOS',
      paragraph(200, 5),
      '## Usage',
      paragraph(300, 30),
    ].join('\n\n')
    const chunks = chunkText(text)
    assertInvariants(text, chunks)
    const install = chunks.find((c) => c.text.startsWith('## Install'))!
    expect(install.headingPath).toEqual(['Guide', 'Install'])
    // Small whole sections may share a chunk ('### macOS' + '## Usage'), but a chunk containing a
    // heading mid-way must itself have started at a heading: section tails never merge forward.
    for (const c of chunks) if (/\n#{1,6} /.test(c.text)) expect(c.text.startsWith('#')).toBe(true)
    const usage = chunks.find((c) => c.text.includes('## Usage'))!
    expect(usage.text.startsWith('#')).toBe(true)
    expect(chunks.at(-1)!.headingPath).toEqual(['Guide', 'Usage'])
  })

  test('heading line directly above body text is split out', () => {
    const text = `# Title\nBody line one. Body line two.`
    const [c] = chunkText(text)
    expect(c!.headingPath).toEqual(['Title'])
    expect(c!.text).toBe(text)
  })

  test('page numbers from joinPages', () => {
    const pages = Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: paragraph(i * 20, 20) }))
    const { text, pages: spans } = joinPages(pages)
    const chunks = chunkText(text, { pages: spans })
    assertInvariants(text, chunks)
    expect(chunks[0]!.page).toBe(1)
    for (const c of chunks) {
      const expected = spans.filter((s) => s.charStart <= c.charStart).at(-1)!.page
      expect(c.page).toBe(expected)
    }
    expect(new Set(chunks.map((c) => c.page)).size).toBeGreaterThanOrEqual(5)
  })

  test('unbroken runs are hard-split under the cap', () => {
    const blob = 'x'.repeat(10_000)
    const text = `Intro sentence.\n\n${blob}\n\nOutro.`
    const chunks = chunkText(text)
    assertInvariants(text, chunks)
    expect(chunks.length).toBeGreaterThanOrEqual(5)
  })

  test('long sentence without punctuation splits at spaces', () => {
    const text = Array.from({ length: 2000 }, (_, i) => `word${i}`).join(' ')
    const chunks = chunkText(text)
    assertInvariants(text, chunks)
    for (const c of chunks) expect(/^word\d+$/.test(c.text.split(' ')[0]!)).toBe(true)
  })

  test('Hindi text splits on danda', () => {
    const s = 'भारत एक विशाल देश है। यहाँ अनेक भाषाएँ बोली जाती हैं। '
    const text = s.repeat(80).trim()
    const chunks = chunkText(text)
    assertInvariants(text, chunks)
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks) expect(c.text.endsWith('।')).toBe(true)
  })
})
