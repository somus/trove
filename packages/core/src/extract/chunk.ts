// Splits extracted text into embedding-sized chunks.
//
// Chunks are exact substrings of the input (`text === input.slice(charStart, charEnd)`), so a
// search hit can be highlighted in the source text. Targets 480 estimated tokens (hard cap 512;
// paragraph-aligned cuts land at ~400-480) with ~15% overlap between consecutive chunks of the
// same section. Breaks prefer, in order: heading boundaries, paragraph boundaries, sentence boundaries, whitespace, and finally a raw
// character cut for unbroken runs (base64, minified code).
//
// Token estimate (see estimateTokens): the embedder gives the model the first 1,024 tokens of an input and
// cuts the rest without a word (embed/embedder.ts), so a chunk may run to twice its estimate and still be
// embedded whole. The estimate has to stay inside that for every kind of text, tables of numbers included;
// it never needs a real tokenizer.

export interface Chunk {
  text: string
  /** 1-based page on which the chunk starts (only when page spans were given). */
  page?: number
  charStart: number
  charEnd: number
  /** Markdown heading titles in effect at the chunk start, outermost first. */
  headingPath?: string[]
}

export interface PageSpan {
  page: number
  charStart: number
  charEnd: number
}

export interface ChunkOptions {
  targetTokens?: number
  maxTokens?: number
  overlapRatio?: number
  /** Page spans into `text`, e.g. from joinPages. */
  pages?: PageSpan[]
}

/**
 * Cheap token estimate for multilingual BPE/SentencePiece tokenizers:
 * ASCII ~4 chars/token, CJK/Hangul/kana ~1 char/token, other scripts (Devanagari, Cyrillic,
 * Arabic, accented Latin...) ~2 chars/token. Deliberately errs high for non-Latin scripts. A digit is a token
 * of its own to the Gemma tokenizer, so a passage of figures holds four times the tokens its length suggests and
 * lost its second half from its vector. Counted at three quarters of a token: measured against the tokenizer, a
 * table of figures then comes to 1.6 times its estimate, inside the two the embedder allows, and notes with a few
 * numbers in them are not cut into smaller passages (a full token each lost one answer on the evals).
 */
export function estimateTokens(s: string, start = 0, end = s.length): number {
  let ascii = 0
  let digits = 0
  let cjk = 0
  let other = 0
  for (let i = start; i < end; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0x30 && c <= 0x39) digits++
    else if (c < 0x80) ascii++
    else if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)) cjk++
    else if (c >= 0xdc00 && c <= 0xdfff) continue // low surrogate: count the pair once
    else other++
  }
  return Math.ceil(ascii / 4 + other / 2 + cjk + digits * 0.75)
}

/** Joins per-page text with blank lines so page breaks are also paragraph breaks. */
export function joinPages(pages: { page: number; text: string }[]): { text: string; pages: PageSpan[] } {
  let text = ''
  const spans: PageSpan[] = []
  for (const p of pages) {
    if (text) text += '\n\n'
    spans.push({ page: p.page, charStart: text.length, charEnd: text.length + p.text.length })
    text += p.text
  }
  return { text, pages: spans }
}

interface Unit {
  start: number
  end: number
  tokens: number
  /** First unit of a paragraph: a preferred cut point. */
  paraStart: boolean
  heading: boolean
  path: string[]
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/
const SENTENCE_END = /[.!?。！？।॥]+["'”’)\]]*\s+/g

export function chunkText(text: string, opts: ChunkOptions = {}): Chunk[] {
  const target = opts.targetTokens ?? 480
  const max = Math.max(opts.maxTokens ?? 512, target)
  const overlapBudget = Math.round(target * (opts.overlapRatio ?? 0.15))
  const minTokens = Math.round(target / 3)
  const units = toUnits(text, target)

  const chunks: Chunk[] = []
  let cur: Unit[] = []
  let curTokens = 0
  let overlapCount = 0  // leading units of `cur` copied from the previous chunk

  const emit = (us: Unit[]) => {
    const first = us[0]
    const last = us[us.length - 1]
    if (!first || !last) return
    const c: Chunk = { text: text.slice(first.start, last.end), charStart: first.start, charEnd: last.end }
    if (opts.pages) c.page = pageAt(opts.pages, first.start)
    if (first.path.length) c.headingPath = first.path
    chunks.push(c)
  }
  const reset = (next: Unit[], overlap: number) => {
    cur = next
    overlapCount = overlap
    curTokens = next.reduce((n, u) => n + u.tokens, 0)
  }

  for (const unit of units) {
    if (unit.heading) {
      // New section: close the open chunk without overlap. Small whole sections (chunk began at a
      // heading) may share a chunk; the tail of a split section never merges into the next one.
      const body = cur.slice(overlapCount).some((u) => !u.heading)
      if (body && (curTokens >= minTokens || !cur[0]!.heading)) {
        emit(cur)
        reset([], 0)
      } else if (!body) {
        reset(cur.slice(overlapCount), 0)  // drop overlap carried over from the previous section
      }
    }
    // Over target -> cut; a small chunk may grow up to the hard cap rather than emit a fragment.
    while (cur.length > overlapCount && curTokens + unit.tokens > target && (curTokens >= minTokens || curTokens + unit.tokens > max)) {
      const cut = chooseCut(cur, overlapCount, minTokens)
      const done = cur.slice(0, cut)
      emit(done)
      // Overlap never repeats the emitted chunk's first new unit, so each chunk adds new text.
      const overlap = unit.heading ? [] : takeOverlap(text, done.slice(overlapCount + 1), overlapBudget)
      reset([...overlap, ...cur.slice(cut)], overlap.length)
      // Overlap must never push a chunk past the hard cap.
      while (cur.length && curTokens + unit.tokens > max && overlapCount > 0) {
        curTokens -= cur.shift()!.tokens
        overlapCount--
      }
    }
    cur.push(unit)
    curTokens += unit.tokens
  }
  if (cur.length > overlapCount) emit(cur)
  return chunks
}

/** Index to cut `cur` at: the last paragraph start leaving >= minTokens, else everything. */
function chooseCut(cur: Unit[], overlapCount: number, minTokens: number): number {
  let tokens = 0
  let best = cur.length
  let bestFound = false
  for (let i = 0; i < cur.length; i++) {
    const u = cur[i]!
    if (i > overlapCount && u.paraStart && tokens >= minTokens) {
      best = i
      bestFound = true
    }
    tokens += u.tokens
  }
  return bestFound ? best : cur.length
}

/** Trailing units (or a word-aligned tail of the last one) worth about `budget` tokens. */
function takeOverlap(text: string, done: Unit[], budget: number): Unit[] {
  const out: Unit[] = []
  let tokens = 0
  for (let i = done.length - 1; i >= 0; i--) {
    const u = done[i]!
    if (u.heading || tokens + u.tokens > budget) break
    out.unshift(u)
    tokens += u.tokens
  }
  if (out.length || !done.length) return out
  const last = done[done.length - 1]!
  if (last.heading) return out
  // Last sentence is bigger than the budget: overlap its tail from a word boundary.
  let start = last.end
  while (start > last.start && estimateTokens(text, start, last.end) < budget) {
    const ws = text.lastIndexOf(' ', start - 2)
    if (ws < last.start) break
    start = ws + 1
  }
  if (start <= last.start || start >= last.end) return out
  return [{ ...last, start, tokens: estimateTokens(text, start, last.end), paraStart: false }]
}

function pageAt(pages: PageSpan[], pos: number): number | undefined {
  let lo = 0
  let hi = pages.length - 1
  let ans: number | undefined
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const p = pages[mid]!
    if (p.charStart <= pos) {
      ans = p.page
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

/** Paragraphs -> heading lines / sentences -> word groups, each no larger than `limit` tokens. */
function toUnits(text: string, limit: number): Unit[] {
  const units: Unit[] = []
  const stack: { level: number; title: string }[] = []
  let path: string[] = []

  const paragraphBreak = /\n[ \t\r]*\n\s*/g
  let pos = 0
  const paragraphs: [number, number][] = []
  for (const m of text.matchAll(paragraphBreak)) {
    paragraphs.push([pos, m.index])
    pos = m.index + m[0].length
  }
  paragraphs.push([pos, text.length])

  for (const [pStart, pEnd] of paragraphs) {
    let segStart = pStart
    let paraStart = true
    // Split out ATX heading lines, which may sit directly above body text.
    let lineStart = pStart
    while (lineStart <= pEnd) {
      let lineEnd = text.indexOf('\n', lineStart)
      if (lineEnd === -1 || lineEnd > pEnd) lineEnd = pEnd
      const m = HEADING.exec(text.slice(lineStart, lineEnd).trim())
      if (m) {
        addSentences(text, segStart, lineStart, limit, paraStart, path, units)
        const level = m[1]!.length
        while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop()
        stack.push({ level, title: m[2]! })
        path = stack.map((h) => h.title)
        const [s, e] = trim(text, lineStart, lineEnd)
        if (e > s) units.push({ start: s, end: e, tokens: estimateTokens(text, s, e), paraStart: true, heading: true, path })
        segStart = lineEnd + 1
        paraStart = true
      }
      lineStart = lineEnd + 1
    }
    addSentences(text, segStart, pEnd, limit, paraStart, path, units)
  }
  // Count the whitespace gap after each unit too, so summed unit tokens bound the chunk estimate.
  for (let i = 0; i < units.length - 1; i++) units[i]!.tokens = estimateTokens(text, units[i]!.start, units[i + 1]!.start)
  return units
}

/** Adds sentence units for text[from, to). */
function addSentences(text: string, from: number, to: number, limit: number, paraStart: boolean, path: string[], units: Unit[]): void {
  const [s0, e0] = trim(text, from, to)
  if (e0 <= s0) return
  const seg = text.slice(s0, e0)
  let start = 0
  const cuts: [number, number][] = []
  for (const m of seg.matchAll(SENTENCE_END)) {
    cuts.push([start, m.index + m[0].trimEnd().length])
    start = m.index + m[0].length
  }
  if (start < seg.length) cuts.push([start, seg.length])
  let first = paraStart
  for (const [a, b] of cuts) {
    for (const [s, e] of splitLong(text, s0 + a, s0 + b, limit)) {
      units.push({ start: s, end: e, tokens: estimateTokens(text, s, e), paraStart: first, heading: false, path })
      first = false
    }
  }
}

/** Splits [s, e) into pieces of at most `limit` tokens, at whitespace when possible. */
function splitLong(text: string, s: number, e: number, limit: number): [number, number][] {
  if (estimateTokens(text, s, e) <= limit) return [[s, e]]
  const out: [number, number][] = []
  let start = s
  while (start < e) {
    // Grow in rough steps, then back off to whitespace.
    let end = start
    while (end < e && estimateTokens(text, start, end) < limit) end = Math.min(e, end + 64)
    if (end < e) {
      while (end > start && estimateTokens(text, start, end) > limit) end--
      const ws = text.lastIndexOf(' ', end)
      if (ws > start + (end - start) / 2) end = ws
      if (end <= start) end = Math.min(e, start + 1)
    }
    const [a, b] = trim(text, start, end)
    if (b > a) out.push([a, b])
    start = end
  }
  return out
}

function trim(text: string, s: number, e: number): [number, number] {
  while (s < e && /\s/.test(text[s]!)) s++
  while (e > s && /\s/.test(text[e - 1]!)) e--
  return [s, e]
}
