// Turning user text into safe FTS5 queries, and plain-text highlighting.

/** `quoted`: the file must have it as typed. `open`: its quote is not closed yet, so its last word may still be typed. */
export type QueryToken = { text: string; quoted: boolean; open: boolean }

/**
 * User tokens: whitespace-separated words, and double-quoted segments kept whole (an unclosed quote runs to the
 * end), which quote() turns into FTS5 phrases. Tokens that produce no index terms (punctuation, a lone
 * combining mark such as U+037A) are dropped.
 */
export function readQuery(text: string): QueryToken[] {
  const out: QueryToken[] = []
  for (const m of searchText(text).replace(/[“”]/g, '"').matchAll(/"([^"]*)("?)|[^\s"]+/g)) {
    const token = (m[1] ?? m[0]).trim().replace(/\s+/g, ' ')
    if (ftsTerms(token).length > 0) out.push({ text: token, quoted: m[1] !== undefined, open: m[2] === '' })
  }
  return out
}

export const queryTokens = (text: string): string[] => readQuery(text).map((t) => t.text)

/**
 * A quoted token as an FTS5 phrase: its words together and in order, with no other spelling. The last one matches the
 * start of a word while the quote is open, and in a script without spaces, where the text may be cut into words later
 * than the query was.
 */
export const phraseMatch = (t: QueryToken): string => quote(t.text) + (t.open || new RegExp(UNSPACED.source, 'u').test(ftsTerms(t.text).at(-1)!) ? '*' : '')

/** The tokenizer of every keyword index. Marks (M*) count as letters: the vowel signs of Hindi, Bengali, Tamil and
 * the other Indic scripts are marks, and SQLite's default splits a word at each one ("दिन" and "दान" both became
 * "द", "न"). The setting is DigUp's (github.com/arahim3/digup, MIT). */
export const FTS_TOKENIZER = `unicode61 remove_diacritics 2 categories 'L* N* Co M*'`

const COMPAT = /[ﬀ-ﬆﭐ-﷿ﹰ-ﻼ！-ￜ]+/g
// Soft hyphen, joiners and direction marks; Arabic tatweel and short vowels; Hebrew points and cantillation.
const UNSEEN = /[­؜‌-‏‪-‮⁠-⁤⁦-⁩﻿ـً-ٰٟ֑-ׇֽֿׁׂׅׄ]/g
const ALEFS = /[آأإٱ]/g
// Letters Persian, Urdu and many PDF fonts use where Arabic typing has another: yeh, heh, kaf.
const TWINS: Record<string, string> = { 'ی': 'ي', 'ى': 'ي', 'ھ': 'ه', 'ک': 'ك' }
const TWIN = /[یىھک]/g
// Scripts written without spaces between words.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu
const NEEDS = new RegExp(`${COMPAT.source}|${UNSEEN.source}|${ALEFS.source}|${TWIN.source}|${UNSPACED.source}|\\u200B`, 'u')
const WORD = /[\p{L}\p{N}\p{M}]/u
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

/**
 * Text as the keyword index keeps it and as a query is matched against it, so a word is found however it was typed
 * or extracted (the first four rules are DigUp's SearchText.normalized, narrowed to what changes a match):
 *  - soft hyphens, zero-width joiners and direction marks are dropped: they sit inside words (hyphenated PDF text,
 *    Bengali and Persian joiners) and would split them; a zero-width space is a word break (Thai, Khmer)
 *  - Arabic as people type it: no tatweel, no short-vowel marks, one alef, and one yeh, heh and kaf (a PDF
 *    often carries the Persian ones, whatever the language); Hebrew without its points
 *  - ligatures, Arabic presentation forms, full-width letters and half-width kana become the plain letters
 *  - Indic text is composed (Bengali writes one vowel sign two ways)
 *  - Chinese, Japanese, Thai, Lao, Khmer and Burmese, which run their words together, get a space between them,
 *    where the runtime's dictionary (ICU) puts the word breaks: the index would otherwise hold a sentence as one word
 * Most text comes back unchanged, and is then the same string. Text that was through here comes back unchanged too.
 */
export function searchText(text: string): string {
  const out = /[ऀ-෿]/.test(text) ? text.normalize('NFC') : text
  if (!NEEDS.test(out)) return out
  return out
    .replace(COMPAT, (m) => m.normalize('NFKC'))
    .replaceAll('​', ' ')
    .replace(UNSEEN, '')
    .replace(ALEFS, 'ا')
    .replace(TWIN, (c) => TWINS[c]!)
    .replace(UNSPACED, (run, at: number, all: string) => {
      const words = [...segmenter.segment(run)].map((w) => w.segment)
      // Set apart from a word of another script written against it, as from each other.
      const [before, after] = [at > 0 && WORD.test(all[at - 1]!), at + run.length < all.length && WORD.test(all[at + run.length]!)]
      return (before ? ' ' : '') + words.join(' ') + (after ? ' ' : '')
    })
}

/**
 * True for a word that is also matched as the start of a longer one: in the scripts that attach endings to words
 * (the Indic scripts, Arabic, Korean), and in those written without spaces, where the dictionary may have cut a
 * compound shorter in the query than in the text. Two characters are a word in Korean and Chinese; in the others
 * a start that short matches too much.
 */
export function inflects(word: string): boolean {
  if (/[가-힯]/.test(word) || new RegExp(UNSPACED.source, 'u').test(word)) return word.length >= 2
  return word.length >= 3 && /[؀-ۿऀ-෿]/.test(word)
}

/**
 * The index terms FTS5 produces for a token under FTS_TOKENIZER, approximately: as searchText leaves it,
 * case-folded, accents stripped, split at anything that is not a letter, a mark or a digit.
 */
export function ftsTerms(token: string): string[] {
  return searchText(token)
    .normalize('NFD')
    .replace(/[\u0300-\u036F]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}\p{M}\p{Co}]+/u)
    .filter(Boolean)
}

/**
 * The words inside a file name that is written as one: "QuickTerminalScreen" gives "Quick Terminal Screen",
 * "Form16" gives "Form 16". Empty when the name has nothing to take apart. Indexed next to the name, so the words
 * are found the way they are typed.
 */
export function nameWords(name: string): string {
  const out: string[] = []
  // A name that search would read differently from how it is written is indexed that way too.
  const plain = searchText(name)
  if (plain !== name) out.push(plain)
  for (const token of name.split(/[^\p{L}\p{N}\p{M}]+/u)) {
    const apart = token.replace(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ')
    // Pieces of one character are what a random id or "mp3" falls into, not words.
    if (apart !== token && apart.split(' ').every((piece) => piece.length > 1)) out.push(apart)
  }
  return out.join(' ')
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MON = `(${MONTHS.join('|')})[a-z]*`
const YEAR = '((?:19[9]|20\\d)\\d)'
const DAY = '(0?[1-9]|[12]\\d|3[01])'
const NAME_DATES: Array<[RegExp, (m: RegExpExecArray) => [string, string | number, string]]> = [
  // 2024-03-15, 20240315
  [new RegExp(`(?<!\\d)${YEAR}[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\\d|3[01])(?!\\d)`), (m) => [m[1]!, Number(m[2]), m[3]!]],
  // 15 Aug 2026, 15Aug2026
  [new RegExp(`(?<!\\d)${DAY}[-_. ]?${MON}[-_., ]*${YEAR}(?!\\d)`, 'i'), (m) => [m[3]!, m[2]!, m[1]!]],
  // Jun 10, 2026
  [new RegExp(`(?<![a-z])${MON}[-_. ]*${DAY},?[-_ ]+${YEAR}(?!\\d)`, 'i'), (m) => [m[3]!, m[1]!, m[2]!]],
  // March 2024, 2024-03
  [new RegExp(`(?<![a-z])${MON}[-_. ]*${YEAR}(?!\\d)`, 'i'), (m) => [m[2]!, m[1]!, '1']],
  [new RegExp(`(?<!\\d)${YEAR}[-_.](0[1-9]|1[0-2])(?!\\d)`), (m) => [m[1]!, Number(m[2]), '1']],
  // A year alone, but not the 1920 of 1920x1080.
  [new RegExp(`(?<![\\d.])${YEAR}(?![\\d]|x\\d)`), (m) => [m[1]!, 1, '1']],
]

/**
 * The date a file name carries ("2024-03-15 bill.pdf", "Receipt_15Aug2026", "minutes March 2024"), as unix seconds
 * at noon UTC of that day, or of the first day when the name gives only a month or a year. Null when it has none.
 * Scans and exports are often named for the day they are about and touched much later.
 */
export function nameDate(name: string): number | null {
  for (const [re, parts] of NAME_DATES) {
    const m = re.exec(name)
    if (!m) continue
    const [y, mon, d] = parts(m)
    const month = typeof mon === 'number' ? mon : MONTHS.indexOf(mon.toLowerCase()) + 1
    const t = Date.UTC(Number(y), month - 1, Number(d), 12)
    // 31 Feb rolls over into March: not a date.
    if (new Date(t).getUTCMonth() === month - 1) return t / 1000
  }
  return null
}

/** A quoted FTS5 string: user text never reaches query syntax ('2024/00157', 'C++', 'a-b' become phrases). */
export function quote(token: string): string {
  return `"${token.replaceAll('"', '""')}"`
}

/**
 * Identifier-like tokens (invoice numbers, versions, codes) get an exact-match boost.
 * A token qualifies when it has a digit and also a letter or separator, or is a long number.
 */
export function isIdentifier(token: string): boolean {
  if (!/\p{N}/u.test(token)) return false
  return /\p{L}/u.test(token) || /[-_./#:]/.test(token) || token.length >= 5
}

/**
 * English function words. They are kept in AND queries and phrases, but never drive the OR fallback: in an index
 * smaller than the common-term threshold they count as selective, and "an" or "she" matching would outrank the
 * semantic hits of a paraphrased question.
 */
export const STOPWORDS = new Set(
  (
    'a an the and or but if so as at by for from in into of on onto to with without about above after before over under ' +
    'is am are was were be been being do does did have has had can could will would shall should may might must ' +
    'i me my we our you your he him his she her it its they them their this that these those there here ' +
    'what which who whom whose when where why how not no nor than then too very just also only own same such ' +
    'all any both each few more most other some up down out off again further once through during'
  ).split(' '),
)

/**
 * The singular or plural of an English word, by spelling rules alone: some results are not words, and the caller
 * keeps only those the index has.
 */
export function inflections(word: string): string[] {
  if (!/^[a-z]{3,}$/.test(word) || STOPWORDS.has(word)) return []
  if (word.endsWith('ies') && word.length > 4) return [`${word.slice(0, -3)}y`]
  if (word.endsWith('ss')) return [`${word}es`]
  if (word.endsWith('es') && word.length > 4) return [word.slice(0, -2), word.slice(0, -1)]
  if (word.endsWith('s') && word.length > 3) return [word.slice(0, -1)]
  return [`${word}s`, `${word}es`, ...(word.endsWith('y') ? [`${word.slice(0, -1)}ies`] : [])]
}

/** True when two different words are one typing slip apart: a letter added, dropped or changed, or two neighbours swapped. */
export function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false
  if (a.length < b.length) [a, b] = [b, a]
  let i = 0
  while (i < b.length && a[i] === b[i]) i++
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i)
  return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * About `width` characters of `text` around the first occurrence of any term, with terms wrapped in
 * \u0001 ... \u0002. Used for semantic-only hits, which FTS5 snippet() cannot produce.
 */
export function plainSnippet(text: string, terms: string[], width = 200, prefixLast = false): string {
  const kept = terms.filter((t) => t.length > 1)
  // With prefixLast the last term is a word being typed: it matches the start of a word, through to the word's end.
  const words = kept.map((t, i) => escapeRe(t) + ((prefixLast && i === kept.length - 1 && t === terms.at(-1)) || inflects(t) ? '[\\p{L}\\p{N}\\p{M}]*' : ''))
  const re = words.length ? new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(?:${words.join('|')})(?![\\p{L}\\p{N}\\p{M}])`, 'giu') : null
  const first = re ? text.search(re) : -1
  let start = first > 60 ? first - 60 : 0
  if (start > 0) {
    const space = text.indexOf(' ', start)
    if (space >= 0 && space < first) start = space + 1
  }
  let end = Math.min(text.length, start + width)
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end)
    if (space > start + width / 2) end = space
  }
  let out = text.slice(start, end).replace(/\s+/g, ' ').trim()
  if (re) out = out.replace(re, (m) => `\u0001${m}\u0002`)
  return (start > 0 ? '…' : '') + out + (end < text.length ? '…' : '')
}
