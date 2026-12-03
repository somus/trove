/**
 * A cheap query parser for the fake engine. It recognises a small vocabulary so
 * the chips UI can be exercised without the real parser from @trove/core/query:
 *
 *   dates     today, yesterday, this|last week|month|year, a year like 2025
 *   kinds     pdf(s), doc(s), spreadsheet(s), slides, image(s), photo(s), video(s), ...
 *   ext       .xlsx, ext:md
 *   source    in <source name>
 *   context   @<context name>, in <context name>
 *   path      path:<substring>
 *
 * Text inside double quotes is always literal, which is how removeChip() keeps a
 * removed chip from being extracted again.
 */
import type { Chip, ItemKind, ParsedQuery, SearchFilters } from '@trove/core/types'

type Token = { text: string; start: number; end: number; quoted: boolean }

const DAY = 86_400

const KIND_WORDS: Record<string, { kind: ItemKind; label: string }> = {}
for (const [kind, label, words] of [
  ['pdf', 'PDFs', ['pdf', 'pdfs']],
  ['document', 'Documents', ['doc', 'docs', 'document', 'documents']],
  ['spreadsheet', 'Spreadsheets', ['spreadsheet', 'spreadsheets', 'sheet', 'sheets']],
  ['presentation', 'Presentations', ['slides', 'presentation', 'presentations', 'deck', 'decks']],
  ['image', 'Images', ['image', 'images', 'photo', 'photos', 'picture', 'pictures']],
  ['video', 'Videos', ['video', 'videos']],
  ['audio', 'Audio', ['audio', 'recording', 'recordings']],
  ['archive', 'Archives', ['zip', 'zips', 'archive', 'archives']],
] as const) {
  for (const w of words) KIND_WORDS[w] = { kind, label }
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = []
  const re = /"([^"]*)"?|(\S+)/g
  for (const m of input.matchAll(re)) {
    const start = m.index ?? 0
    const quoted = m[1] !== undefined
    tokens.push({ text: quoted ? m[1]! : m[2]!, start, end: start + m[0].length, quoted })
  }
  return tokens
}

function startOfLocalDay(sec: number): number {
  const d = new Date(sec * 1000)
  d.setHours(0, 0, 0, 0)
  return Math.floor(d.getTime() / 1000)
}

function dateRange(words: string[], now: number): { from: number; to?: number; label: string } | null {
  const today = startOfLocalDay(now)
  const d = new Date(today * 1000)
  const phrase = words.join(' ')
  const monthStart = (offset: number) => new Date(d.getFullYear(), d.getMonth() + offset, 1).getTime() / 1000
  const weekStart = today - ((d.getDay() + 6) % 7) * DAY
  switch (phrase) {
    case 'today': return { from: today, label: 'Today' }
    case 'yesterday': return { from: today - DAY, to: today, label: 'Yesterday' }
    case 'this week': return { from: weekStart, label: 'This week' }
    case 'last week': return { from: weekStart - 7 * DAY, to: weekStart, label: 'Last week' }
    case 'this month': return { from: monthStart(0), label: 'This month' }
    case 'last month': return { from: monthStart(-1), to: monthStart(0), label: 'Last month' }
    case 'this year': return { from: new Date(d.getFullYear(), 0, 1).getTime() / 1000, label: 'This year' }
    case 'last year':
      return {
        from: new Date(d.getFullYear() - 1, 0, 1).getTime() / 1000,
        to: new Date(d.getFullYear(), 0, 1).getTime() / 1000,
        label: 'Last year',
      }
  }
  if (words.length === 1 && /^(19|20)\d\d$/.test(phrase)) {
    const y = Number(phrase)
    return { from: new Date(y, 0, 1).getTime() / 1000, to: new Date(y + 1, 0, 1).getTime() / 1000, label: phrase }
  }
  return null
}

/** Longest run of tokens starting at `i` whose words equal one of `names`. */
function matchName(tokens: Token[], i: number, names: Array<{ id: number; name: string }>) {
  let best: { id: number; name: string; count: number } | null = null
  for (const n of names) {
    const words = n.name.toLowerCase().split(/\s+/)
    if (i + words.length > tokens.length) continue
    const ok = words.every((w, k) => !tokens[i + k]!.quoted && tokens[i + k]!.text.toLowerCase() === w)
    if (ok && (!best || words.length > best.count)) best = { ...n, count: words.length }
  }
  return best
}

export type Vocabulary = {
  sources: Array<{ id: number; name: string }>
  contexts: Array<{ id: number; name: string }>
  now: number
}

export function parseQuery(input: string, vocab: Vocabulary): ParsedQuery {
  const tokens = tokenize(input)
  const filters: SearchFilters = {}
  const chips: Chip[] = []
  const text: string[] = []

  const add = (chip: Omit<Chip, 'raw' | 'start' | 'end'>, from: number, count: number) => {
    const start = tokens[from]!.start
    const end = tokens[from + count - 1]!.end
    chips.push({ ...chip, raw: input.slice(start, end), start, end })
  }

  for (let i = 0; i < tokens.length; ) {
    const tok = tokens[i]!
    if (tok.quoted) {
      if (tok.text) text.push(tok.text)
      i++
      continue
    }
    const lower = tok.text.toLowerCase()
    const next = tokens[i + 1]
    const nextLower = next && !next.quoted ? next.text.toLowerCase() : null

    // Dates: two-word phrases first.
    const two = nextLower ? dateRange([lower, nextLower], vocab.now) : null
    const one = two ? null : dateRange([lower], vocab.now)
    const date = two ?? one
    if (date) {
      filters.modified = { from: date.from, ...(date.to !== undefined ? { to: date.to } : {}) }
      add({ kind: 'date', label: date.label }, i, two ? 2 : 1)
      i += two ? 2 : 1
      continue
    }

    const kind = KIND_WORDS[lower]
    if (kind) {
      filters.kinds = [...(filters.kinds ?? []), kind.kind]
      add({ kind: 'kind', label: kind.label }, i, 1)
      i++
      continue
    }

    const ext = /^(?:\.|ext:)([a-z0-9]{1,8})$/i.exec(tok.text)
    if (ext) {
      filters.exts = [...(filters.exts ?? []), ext[1]!.toLowerCase()]
      add({ kind: 'ext', label: `.${ext[1]!.toLowerCase()}` }, i, 1)
      i++
      continue
    }

    const path = /^path:(.+)$/i.exec(tok.text)
    if (path) {
      filters.pathContains = path[1]!
      add({ kind: 'path', label: `Path contains ${path[1]}` }, i, 1)
      i++
      continue
    }

    if (lower.startsWith('@') && lower.length > 1) {
      const ctx = vocab.contexts.find((c) => c.name.toLowerCase() === lower.slice(1))
      if (ctx) {
        filters.contextIds = [...(filters.contextIds ?? []), ctx.id]
        add({ kind: 'context', label: ctx.name }, i, 1)
        i++
        continue
      }
    }

    if (lower === 'in' && next) {
      const ctx = matchName(tokens, i + 1, vocab.contexts)
      if (ctx) {
        filters.contextIds = [...(filters.contextIds ?? []), ctx.id]
        add({ kind: 'context', label: ctx.name }, i, 1 + ctx.count)
        i += 1 + ctx.count
        continue
      }
      const src = matchName(tokens, i + 1, vocab.sources)
      if (src) {
        filters.sourceIds = [...(filters.sourceIds ?? []), src.id]
        add({ kind: 'source', label: `In ${src.name}` }, i, 1 + src.count)
        i += 1 + src.count
        continue
      }
    }

    text.push(tok.text)
    i++
  }

  return { text: text.join(' '), filters, chips }
}
