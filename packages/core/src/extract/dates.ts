// Dates written in a document's text ("12 August 2025", "2024-03-18", "March 2024"), by rules. A query that names a
// period prefers the files dated in it: an invoice from March 2024 says so in its text, whenever the file was saved.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MON = `(${MONTHS.join('|')})[a-z]*\\.?`
const YEAR = '((?:19|20)\\d\\d)'
const DAY = '(0?[1-9]|[12]\\d|3[01])'
// Between the parts of a date with a month name: a space, a line break, a hyphen or a slash, a comma before the year.
const SEP = '(?:[-/]|\\s{1,3})'
const NUMERIC = `(?<![\\d.])(\\d{1,2})[-/.](\\d{1,2})[-/.]${YEAR}(?!\\d)`

type Parts = { y: string; m: string | number; d?: string }
/** '25 is 2025, '85 is 1985. */
const century = (yy: string) => String(Number(yy) < 80 ? 2000 + Number(yy) : 1900 + Number(yy))
// Tried in this order at each position, so a full date is not also read as its month.
const PATTERNS: Array<[RegExp, (m: RegExpExecArray, dayFirst: boolean) => Parts | null]> = [
  // 2024-03-18, 2024/03/18, but not the version 2024.03.18.1
  [new RegExp(`(?<![\\d.])${YEAR}[-/.](0[1-9]|1[0-2])[-/.](0[1-9]|[12]\\d|3[01])(?!\\d|\\.\\d)`, 'g'), (m) => ({ y: m[1]!, m: Number(m[2]), d: m[3]! })],
  // 12 August 2025, 3rd February, 2024, 15-Aug-2026, 8/June/2026
  [new RegExp(`(?<![\\d.])${DAY}(?:st|nd|rd|th)?${SEP}${MON},?${SEP}${YEAR}(?!\\d)`, 'gi'), (m) => ({ y: m[3]!, m: m[2]!, d: m[1]! })],
  // 15-Aug-26, 12 Aug '25: a short year only where a hyphen or an apostrophe marks it as one
  [new RegExp(`(?<![\\d.])${DAY}(?:st|nd|rd|th)?(?:-${MON}-'?|\\s${MON}\\s?')(\\d\\d)(?![\\d:])`, 'gi'), (m) => ({ y: century(m[4]!), m: (m[2] ?? m[3])!, d: m[1]! })],
  // August 12, 2025
  [new RegExp(`(?<![a-z])${MON}\\s{1,3}${DAY}(?:st|nd|rd|th)?,?\\s{1,3}${YEAR}(?!\\d)`, 'gi'), (m) => ({ y: m[3]!, m: m[1]!, d: m[2]! })],
  // 18/03/2024 or 03/18/2024: one number may only be able to be a day; otherwise the document's order decides.
  [
    new RegExp(NUMERIC, 'g'),
    (m, dayFirst) => {
      const [a, b] = [Number(m[1]), Number(m[2])]
      const first = a > 12 ? true : b > 12 ? false : dayFirst
      const [d, mon] = first ? [a, b] : [b, a]
      return mon >= 1 && mon <= 12 && d >= 1 && d <= 31 ? { y: m[3]!, m: mon, d: String(d) } : null
    },
  ],
  // March 2024, Mar '24
  [new RegExp(`(?<![a-z])${MON},?\\s{1,3}${YEAR}(?!\\d)`, 'gi'), (m) => ({ y: m[2]!, m: m[1]! })],
  [new RegExp(`(?<![a-z])${MON}\\s?'(\\d\\d)(?!\\d)`, 'gi'), (m) => ({ y: century(m[2]!), m: m[1]! })],
  // 2024-03, but not the start of 2024-03-18 or a range such as 2023-24
  [new RegExp(`(?<![\\d.-])${YEAR}-(0[1-9]|1[0-2])(?![\\d-])`, 'g'), (m) => ({ y: m[1]!, m: Number(m[2]) })],
]

/**
 * Whether 05/03/2024 is 5 March where the text itself does not say. macOS knows the user's region; the runtime's
 * own locale does not follow it. Month first only for the regions that write dates so.
 */
let systemDayFirst: boolean | null = null
function regionDayFirst(): boolean {
  if (systemDayFirst === null) {
    let region = new Intl.DateTimeFormat().resolvedOptions().locale
    try {
      const out = Bun.spawnSync(['defaults', 'read', '-g', 'AppleLocale']).stdout.toString().trim()
      if (out) region = out
    } catch {}
    systemDayFirst = !/^en[-_](US|PH)\b/.test(region)
  }
  return systemDayFirst
}

export interface TextDate {
  /** Unix seconds at noon UTC of the day, or of the first of the month when only a month is written. */
  day: number
  /** Times the document writes it. */
  n: number
  /** One of the first two dates in the document: a letter's or an invoice's own date is near its top. */
  lead: boolean
}

/** The dates written in `texts`, a document's passages in order. A year alone is not a date: it is a word. */
export function textDates(texts: string[], dayFirst = regionDayFirst()): TextDate[] {
  // A document that writes 18/03/2024 anywhere writes its other dates day first too, and the reverse.
  let dayLed = 0
  let monthLed = 0
  for (const text of texts) {
    for (const m of text.matchAll(new RegExp(NUMERIC, 'g'))) {
      if (Number(m[1]) > 12) dayLed++
      else if (Number(m[2]) > 12) monthLed++
    }
  }
  if (dayLed !== monthLed) dayFirst = dayLed > monthLed
  const found = new Map<number, TextDate>()
  let position = 0
  const order: Array<{ at: number; day: number }> = []
  for (const text of texts) {
    const taken: Array<[number, number]> = []
    for (const [re, parts] of PATTERNS) {
      re.lastIndex = 0
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const [start, end] = [m.index, m.index + m[0].length]
        if (taken.some(([s, e]) => start < e && end > s)) continue
        const p = parts(m, dayFirst)
        // "we may 2024 times": the month is written with a capital, the verb is not. With a day it is a date.
        if (!p || (p.m === 'may' && p.d === undefined)) continue
        const month = typeof p.m === 'number' ? p.m : MONTHS.indexOf(p.m.slice(0, 3).toLowerCase()) + 1
        const t = Date.UTC(Number(p.y), month - 1, Number(p.d ?? 1), 12)
        // 31 February rolls over into March: not a date.
        if (new Date(t).getUTCMonth() !== month - 1) continue
        taken.push([start, end])
        const day = t / 1000
        const seen = found.get(day)
        if (seen) seen.n++
        else found.set(day, { day, n: 1, lead: false })
        order.push({ at: position + start, day })
      }
    }
    position += text.length
  }
  order.sort((a, b) => a.at - b.at)
  for (const day of [...new Set(order.map((o) => o.day))].slice(0, 2)) found.get(day)!.lead = true
  return [...found.values()]
}
