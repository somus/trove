// Deterministic query parser: pulls filters out of a search box string and
// leaves the rest as free text. The grammar is summarised in index.ts.

import type { Chip, ChipKind, ItemKind, ParsedQuery, ParserVocabulary, SearchFilters } from '../types.ts'
import { findDates, parseDateOperator } from './dates.ts'

interface KindSpec {
  label: string
  kinds?: ItemKind[]
  exts?: string[]
}

const KIND_WORDS: Record<string, KindSpec> = {
  pdf: { label: 'PDF', kinds: ['pdf'] },
  spreadsheet: { label: 'Spreadsheet', kinds: ['spreadsheet'] },
  excel: { label: 'Excel', exts: ['xlsx', 'xls', 'xlsm'] },
  doc: { label: 'Document', kinds: ['document'] },
  presentation: { label: 'Presentation', kinds: ['presentation'] },
  slides: { label: 'Presentation', kinds: ['presentation'] },
  powerpoint: { label: 'PowerPoint', exts: ['pptx', 'ppt'] },
  image: { label: 'Image', kinds: ['image'] },
  photo: { label: 'Photo', kinds: ['image'] },
  picture: { label: 'Image', kinds: ['image'] },
  // macOS saves screenshots as PNG.
  screenshot: { label: 'Screenshot', kinds: ['image'], exts: ['png'] },
  video: { label: 'Video', kinds: ['video'] },
  movie: { label: 'Video', kinds: ['video'] },
  clip: { label: 'Video', kinds: ['video'] },
  audio: { label: 'Audio', kinds: ['audio'] },
  recording: { label: 'Recording', kinds: ['audio'] },
  'voice memo': { label: 'Voice memo', kinds: ['audio'] },
  code: { label: 'Code', kinds: ['code'] },
}

/** Read as kinds only where the index holds mail (ParserVocabulary.mail): elsewhere they are words of a file's name. */
const MAIL_WORDS: Record<string, KindSpec> = {
  email: { label: 'Mail', kinds: ['message'] },
  mail: { label: 'Mail', kinds: ['message'] },
}

/** Extra names accepted only after type: or kind:. */
const KIND_OPERATOR_WORDS: Record<string, KindSpec> = {
  document: { label: 'Document', kinds: ['document'] },
  text: { label: 'Text', kinds: ['text'] },
  archive: { label: 'Archive', kinds: ['archive'] },
  message: { label: 'Mail', kinds: ['message'] },
  mail: { label: 'Mail', kinds: ['message'] },
  email: { label: 'Mail', kinds: ['message'] },
  other: { label: 'Other', kinds: ['other'] },
}

// Word boundaries that understand non-ASCII letters.
const B = '(?<![\\p{L}\\p{N}_])'
const E = '(?![\\p{L}\\p{N}_])'

/**
 * Natural kind words, singular or plural, optionally followed by "file(s)".
 * They must not touch file name punctuation: screenshot.png, my-pdf, type:pdf.
 */
const KIND_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_\\-./:#@])(${Object.keys(KIND_WORDS).join('|').replace(' ', '\\s+')}|spreadsheets|docs|presentations|images|photos|pictures|screenshots|videos|movies|clips|recordings|voice\\s+memos|pdfs)(?:\\s+files?)?(?![\\p{L}\\p{N}_\\-/:@]|\\.[\\p{L}\\p{N}])`,
  'giu',
)
/** "code" after these words is not about source files: zip code, promo code, ... */
const CODE_COMPOUNDS = /(?:zip|postal|post|promo|promotion|discount|coupon|voucher|gift|qr|bar|area|country|dial|dress|access|verification|confirmation|security|error|status|tax|morse|otp|pin|swift|ifsc|sort|hs|source|activation|redeem|referral|invite|invitation|booking|reference)\s+$/iu

/** "email" and "mail", singular or plural, with the same care for file name punctuation as KIND_RE. */
const MAIL_RE = /(?<![\p{L}\p{N}_\-./:#@])(e-?mails?|mails?)(?![\p{L}\p{N}_\-/:@]|\.[\p{L}\p{N}])/giu
/** `word` and up to three words after it, which may name a person. */
const namedAfter = (word: string) => new RegExp(`${B}${word}\\s+([\\p{L}\\p{N}][\\p{L}\\p{N}.@_'+-]*(?:\\s+[\\p{L}\\p{N}][\\p{L}\\p{N}.@_'+-]*){0,2})`, 'giu')
const FROM_RE = namedAfter('from')
const TO_RE = namedAfter('to')

/** Words that follow "from" without naming anyone, unless a sender's whole name starts with them ("Scratch Educators"). */
const NOT_A_NAME = new Set(['a', 'an', 'the', 'my', 'our', 'your', 'his', 'her', 'their', 'its', 'this', 'that', 'these', 'those', 'last', 'next', 'all', 'any', 'some', 'each', 'every', 'here', 'there', 'now', 'then', 'me', 'us', 'it', 'home', 'work', 'scratch'])

const OPERATORS = ['type', 'kind', 'ext', 'path', 'in', 'source', 'context', 'from', 'to', 'after', 'before', 'newer_than', 'older_than'] as const
type Operator = (typeof OPERATORS)[number]
const OPERATOR_RE = new RegExp(`(${OPERATORS.join('|')}):(?:["“]([^"”]*)["”]?|([^\\s"“”]+))`, 'iy')
const QUOTE_OPEN = new Set(['"', '“'])
const QUOTE_CLOSE = new Set(['"', '”'])

type Segment =
  | { type: 'plain'; start: number; end: number }
  | { type: 'quoted'; start: number; end: number; inner: string; open: boolean }
  | { type: 'operator'; start: number; end: number; op: Operator; value: string }

/** A candidate filter with its range. Higher priority wins between equally long overlapping candidates. */
interface Candidate {
  start: number
  end: number
  priority: number
  chip: Omit<Chip, 'raw' | 'start' | 'end'>
  /** The chip's words stay in the free text. */
  keep?: boolean
  apply: (f: SearchFilters, parsed: Pick<ParsedQuery, 'prefer' | 'sort' | 'frames'>) => void
}

const PRIORITY: Record<ChipKind, number> = { context: 5, source: 4, path: 3, date: 2, from: 1.5, to: 1.5, kind: 1, ext: 1, sort: 1 }

/** Splits the input into quoted phrases, operator tokens and plain text runs. */
function segment(input: string): Segment[] {
  const out: Segment[] = []
  let plainStart = 0
  let i = 0
  const flushPlain = (end: number) => {
    if (end > plainStart) out.push({ type: 'plain', start: plainStart, end })
  }
  while (i < input.length) {
    const ch = input[i]!
    if (QUOTE_OPEN.has(ch)) {
      flushPlain(i)
      let j = i + 1
      while (j < input.length && !QUOTE_CLOSE.has(input[j]!)) j++
      const end = Math.min(j + 1, input.length)
      out.push({ type: 'quoted', start: i, end, inner: input.slice(i + 1, j), open: j >= input.length })
      i = plainStart = end
      continue
    }
    if (i === 0 || /\s/.test(input[i - 1]!)) {
      OPERATOR_RE.lastIndex = i
      const m = OPERATOR_RE.exec(input)
      if (m && (m.index + m[0].length === input.length || /\s/.test(input[m.index + m[0].length]!))) {
        flushPlain(i)
        const value = (m[2] ?? m[3] ?? '').trim()
        out.push({ type: 'operator', start: i, end: i + m[0].length, op: m[1]!.toLowerCase() as Operator, value })
        i = plainStart = i + m[0].length
        continue
      }
    }
    i++
  }
  flushPlain(input.length)
  return out
}

function kindSpec(word: string): KindSpec | undefined {
  const w = word.toLowerCase().replace(/^\./, '').replace(/\s+/g, ' ')
  if (w === 'docs') return KIND_WORDS.doc
  return KIND_WORDS[w] ?? KIND_WORDS[w.replace(/s$/, '')] ?? KIND_OPERATOR_WORDS[w]
}

function kindCandidate(start: number, end: number, spec: KindSpec): Candidate {
  return {
    start,
    end,
    priority: PRIORITY.kind,
    chip: { kind: spec.kinds ? 'kind' : 'ext', label: spec.label },
    apply: (f) => {
      if (spec.kinds) f.kinds = union(f.kinds, spec.kinds)
      if (spec.exts) f.exts = union(f.exts, spec.exts)
    },
  }
}

function union<T>(a: T[] | undefined, b: T[]): T[] {
  return [...new Set([...(a ?? []), ...b])]
}

function normName(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase()
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface NamedTarget {
  kind: 'source' | 'context'
  id: number
  name: string
}

function namedCandidate(start: number, end: number, t: NamedTarget): Candidate {
  return {
    start,
    end,
    priority: PRIORITY[t.kind],
    chip: { kind: t.kind, label: `In: ${t.name}` },
    apply: (f) => {
      if (t.kind === 'source') f.sourceIds = union(f.sourceIds, [t.id])
      else f.contextIds = union(f.contextIds, [t.id])
    },
  }
}

function operatorCandidate(s: Extract<Segment, { type: 'operator' }>, vocab: ParserVocabulary, targets: NamedTarget[]): Candidate | null {
  const { op, value, start, end } = s
  if (!value) return null
  if (op === 'type' || op === 'kind') {
    const spec = kindSpec(value)
    // With no account in scope there is no mail to ask for: the words stay text, as they were before accounts.
    if (spec?.kinds?.includes('message') && !vocab.mail) return null
    if (spec) return kindCandidate(start, end, spec)
    if (/^\.?[a-z0-9]{1,10}$/i.test(value)) return extCandidate(start, end, [value.replace(/^\./, '').toLowerCase()])
    return null
  }
  if (op === 'ext') {
    const exts = value.split(',').map((e) => e.trim().replace(/^\./, '').toLowerCase())
    return exts.every((e) => /^[a-z0-9]{1,10}$/.test(e)) ? extCandidate(start, end, exts) : null
  }
  if (op === 'path') {
    return { start, end, priority: PRIORITY.path, chip: { kind: 'path', label: `Path: ${value}` }, apply: (f) => { f.pathContains ??= value } }
  }
  // Asked for outright, the filter stands even when nothing is from that sender. Not where there is no sender at all.
  if (op === 'from') return vocab.sender ? fromCandidate(start, end, value, vocab.sender(value) ?? value) : null
  if (op === 'to') return vocab.recipient ? toCandidate(start, end, value, vocab.recipient(value) ?? value) : null
  if (op === 'in' || op === 'source' || op === 'context') {
    const wanted = normName(value)
    // A context wins over a source with the same name for in:.
    const target = targets.find((t) => (op === 'in' || t.kind === op) && normName(t.name) === wanted)
    return target ? namedCandidate(start, end, target) : null
  }
  const date = parseDateOperator(op, value, vocab)
  return date ? dateCandidate(start, end, date.label, date.range) : null
}

function fromCandidate(start: number, end: number, words: string, label: string): Candidate {
  return { start, end, priority: PRIORITY.from, chip: { kind: 'from', label: `From: ${label}` }, apply: (f) => { f.from = union(f.from, [words.trim().toLowerCase()]) } }
}

function toCandidate(start: number, end: number, words: string, label: string): Candidate {
  return { start, end, priority: PRIORITY.to, chip: { kind: 'to', label: `To: ${label}` }, apply: (f) => { f.to = union(f.to, [words.trim().toLowerCase()]) } }
}

function extCandidate(start: number, end: number, exts: string[]): Candidate {
  return kindCandidate(start, end, { label: exts.map((e) => `.${e}`).join(', '), exts })
}

function dateCandidate(start: number, end: number, label: string, range: { from?: number; to?: number }): Candidate {
  return {
    start,
    end,
    priority: PRIORITY.date,
    chip: { kind: 'date', label },
    apply: (f) => {
      const cur = f.modified ?? {}
      const from = range.from === undefined ? cur.from : Math.max(range.from, cur.from ?? -Infinity)
      const to = range.to === undefined ? cur.to : Math.min(range.to, cur.to ?? Infinity)
      f.modified = {}
      if (from !== undefined) f.modified.from = from
      if (to !== undefined) f.modified.to = to
    },
  }
}

/** A period that prefers and does not filter: its words stay in the search text. */
function preferCandidate(start: number, end: number, label: string, range: { from?: number; to?: number }): Candidate {
  return { start, end, priority: PRIORITY.date, chip: { kind: 'date', label, soft: true }, keep: true, apply: (_f, p) => { p.prefer ??= range } }
}

// Only at the start of the query: "latest invoice" asks for an order, "bill latest" may be a file name.
const SORT_RE = /^\s*(?:(?:the|my)\s+)?(latest|newest|most\s+recent|oldest|earliest)(?=\s+\S)/iu

function sortCandidate(start: number, end: number, sort: 'newest' | 'oldest'): Candidate {
  return { start, end, priority: PRIORITY.sort, chip: { kind: 'sort', label: sort === 'newest' ? 'Newest first' : 'Oldest first' }, apply: (_f, p) => { p.sort = sort } }
}

/** Candidates inside one plain-text run. */
function plainCandidates(input: string, start: number, end: number, vocab: ParserVocabulary, targets: NamedTarget[], asksForMail: boolean): Candidate[] {
  const text = input.slice(start, end)
  const out: Candidate[] = []

  for (const d of findDates(text, start, vocab)) out.push(d.soft ? preferCandidate(d.start, d.end, d.label, d.range) : dateCandidate(d.start, d.end, d.label, d.range))
  const sort = SORT_RE.exec(text)
  if (sort && !input.slice(0, start).trim()) out.push(sortCandidate(start + sort.index + sort[0].length - sort[1]!.length, start + sort.index + sort[0].length, /^(old|earl)/i.test(sort[1]!) ? 'oldest' : 'newest'))

  for (const m of text.matchAll(KIND_RE)) {
    const word = m[1]!.toLowerCase()
    if (word === 'code' && CODE_COMPOUNDS.test(text.slice(0, m.index))) continue
    if (word === 'code' && /^\s+of\s+conduct/i.test(text.slice(m.index + m[0].length))) continue
    const spec = kindSpec(word)!
    const candidate = kindCandidate(start + m.index, start + m.index + m[0].length, spec)
    // "a picture of a man in a tie" is as well a frame of a video; "screenshot" and type:image are not.
    const still = !spec.exts && spec.kinds?.length === 1 && spec.kinds[0] === 'image'
    out.push(still ? { ...candidate, apply: (f, p) => (candidate.apply(f, p), void (p.frames = true)) } : candidate)
  }

  if (vocab.mail) {
    for (const m of text.matchAll(MAIL_RE)) out.push(kindCandidate(start + m.index, start + m.index + m[0].length, MAIL_WORDS.mail!))
  }
  const recipients: Candidate[] = []
  if (vocab.recipient) {
    // Every "to", also one among the words after another: "how to write to priya nair".
    for (let m = TO_RE.exec(text); m; TO_RE.lastIndex = m.index + 1, m = TO_RE.exec(text)) {
      const words = [...m[1]!.matchAll(/\S+/g)]
      for (let n = words.length; n > 0; n--) {
        const last = words[n - 1]!
        const named = m[1]!.slice(0, last.index + last[0].length)
        // "to" is seldom about mail ("how to pay", "pune to dehradun"): only an address or a recipient's whole name of several words.
        if (n === 1 && !named.includes('@')) continue
        const label = vocab.recipient(named.replace(/\s+/g, ' '))
        if (label === null || (!named.includes('@') && normName(named) !== normName(label))) continue
        recipients.push(toCandidate(start + m.index, start + m.index + m[0].length - (m[1]!.length - named.length), named.replace(/\s+/g, ' '), label))
        break
      }
    }
  }
  out.push(...recipients)
  if (vocab.sender) {
    for (const m of text.matchAll(FROM_RE)) {
      // The start of a journey, not a sender: "from pune to dehradun". Mail goes from someone to someone too.
      const route = !asksForMail && !recipients.length && /^\S+(?:\s+\S+){0,2}?\s+to\s+\S/i.test(text.slice(m.index).replace(/^from\s+/i, ''))
      // The most words that name a sender: "from priya nair last week" is Priya Nair, and "last" is left alone.
      const words = [...m[1]!.matchAll(/\S+/g)]
      if (/^\d+$/.test(words[0]![0])) continue
      const doubtful = route || NOT_A_NAME.has(words[0]![0].toLowerCase())
      for (let n = words.length; n > 0; n--) {
        const last = words[n - 1]!
        const named = m[1]!.slice(0, last.index + last[0].length)
        const label = vocab.sender(named.replace(/\s+/g, ' '))
        if (label === null) continue
        // In doubt, only an address or a whole name of several words: a sender may well be called just "Scratch" or "Pune".
        if (doubtful && !named.includes('@') && !(n > 1 && normName(named) === normName(label))) continue
        out.push(fromCandidate(start + m.index, start + m.index + m[0].length - (m[1]!.length - named.length), named.replace(/\s+/g, ' '), label))
        break
      }
    }
  }

  for (const t of targets) {
    const name = t.name.trim().split(/\s+/).map(escapeRe).join('\\s+')
    if (!name) continue
    const re = new RegExp(`${B}(?:in|from|on|within)\\s+(?:the\\s+)?${name}(?:\\s+(?:folder|drive|disk|source|context))?${E}`, 'giu')
    for (const m of text.matchAll(re)) out.push(namedCandidate(start + m.index, start + m.index + m[0].length, t))
  }
  return out
}

/**
 * Parses a search box string into free text, filters and chips.
 *
 * Quoted phrases ("..." or smart quotes) are never parsed and stay in the
 * text with straight quotes. Overlapping candidates resolve longest first,
 * then by kind (context, source, path, date, kind), then leftmost.
 * Several dates intersect; kinds, extensions, sources and contexts union;
 * the first path: wins.
 *
 * `asWords`: chips of an earlier reading whose words are to be searched instead.
 */
export function parseQuery(input: string, vocab: ParserVocabulary, asWords: Chip[] = []): ParsedQuery {
  const targets: NamedTarget[] = [
    ...vocab.contexts.map((c) => ({ kind: 'context' as const, id: c.id, name: c.name })),
    ...vocab.sources.map((s) => ({ kind: 'source' as const, id: s.id, name: s.name })),
  ]
  const segments = segment(input)
  const asksForMail = segments.some((s) => (s.type === 'plain' ? input.slice(s.start, s.end).search(MAIL_RE) >= 0 : s.type === 'operator' && /^(type|kind)$/.test(s.op) && kindSpec(s.value)?.kinds?.includes('message')))
  const candidates: Candidate[] = []
  for (const s of segments) {
    if (s.type === 'operator') {
      const c = operatorCandidate(s, vocab, targets)
      if (c) candidates.push(c)
    } else if (s.type === 'plain') {
      candidates.push(...plainCandidates(input, s.start, s.end, vocab, targets, asksForMail))
    }
  }

  candidates.sort((a, b) => b.end - b.start - (a.end - a.start) || b.priority - a.priority || a.start - b.start)
  const accepted: Candidate[] = []
  for (const c of candidates) {
    if (asWords.some((w) => c.start < w.end && c.end > w.start)) continue
    if (accepted.every((a) => c.end <= a.start || c.start >= a.end)) accepted.push(c)
  }
  accepted.sort((a, b) => a.start - b.start)

  const filters: SearchFilters = {}
  const extra: Pick<ParsedQuery, 'prefer' | 'sort' | 'frames'> = {}
  const chips: Chip[] = []
  for (const c of accepted) {
    c.apply(filters, extra)
    chips.push({ ...c.chip, raw: input.slice(c.start, c.end), start: c.start, end: c.end })
  }

  // Free text: everything outside chips, quoted phrases normalised to straight quotes. One that is not closed stays so: it is still being typed.
  const parts: string[] = []
  let cursor = 0
  const emit = (from: number, to: number) => {
    for (const s of segments) {
      const a = Math.max(from, s.start)
      const b = Math.min(to, s.end)
      if (a >= b) continue
      if (s.type === 'quoted') {
        if (s.inner.trim()) parts.push(` "${s.inner.trim()}${s.open ? '' : '" '}`)
      } else parts.push(input.slice(a, b))
    }
  }
  // `whole`: with the words of a preferred period, which stay in the search text.
  const free = (whole: boolean) => {
    parts.length = cursor = 0
    for (const c of accepted) {
      if (c.keep && whole) continue
      let from = c.start
      let to = c.end
      if (c.chip.kind === 'kind') {
        // "a photo of a sailboat" asks for a sailboat: the article before the kind's word and the "of" after it go
        // with it. Left in ("a of a sailboat"), they put a picture further from what it shows: with 1,153 captions of
        // 600 photos for queries, the right photo came first for 875 after "a picture of" and 876 after "photo of",
        // and for 902 of each with them gone (895 for the caption alone).
        from -= /(?<![\p{L}\p{N}])(?:an?|the)\s+$/iu.exec(input.slice(cursor, from))?.[0].length ?? 0
        to += /^\s+of(?=\s)/i.exec(input.slice(to))?.[0].length ?? 0
      }
      emit(cursor, from)
      parts.push(' ')
      cursor = to
    }
    emit(cursor, input.length)
    return parts.join('').replace(/\s+/g, ' ').trim()
  }
  const text = free(true)
  const shown = extra.prefer ? free(false) : text

  return { text, filters, chips, ...extra, ...(shown && shown !== text ? { shown } : {}) }
}

/**
 * Returns the input without one chip's text. Kept in quotes, the text would be required of every result: a search
 * without the filter has to find more, not less. Throws if the chip does not belong to this input.
 */
export function removeChip(input: string, chip: Chip): string {
  if (input.slice(chip.start, chip.end) !== chip.raw) throw new Error('chip does not match the input')
  const before = input.slice(0, chip.start)
  return before + (/^$|\s$/.test(before) ? input.slice(chip.end).trimStart() : input.slice(chip.end))
}
