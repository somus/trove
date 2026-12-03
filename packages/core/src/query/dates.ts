// Natural-language and operator date filters on modified time.

import type { DateRange } from '../types.ts'
import {
  type Civil,
  MONTH_LONG,
  MONTH_SHORT,
  WEEKDAY_SHORT,
  addDays,
  addMonths,
  civil,
  formatChipDate,
  startOfDay,
  todayIn,
  weekdayOf,
} from './calendar.ts'
import { SEASON_WORDS, seasonIn } from './seasons.ts'

export interface DateClock {
  now: number
  timeZone: string
}

export interface DateMatch {
  start: number
  end: number
  label: string
  range: DateRange
  /**
   * The phrase names a period without asking for it ("taxes 2023", no "in" or "from"): the words stay in the
   * search and files of that period are preferred.
   */
  soft?: boolean
}

/** A resolved period [from, to) plus its label. */
interface Anchor {
  from: number
  to: number
  label: string
}

const MONTH_NAMES: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sept: 9, sep: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
}
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
}

// Regex fragments, all non-capturing so patterns can place captures explicitly.
// B and E are word boundaries that understand non-ASCII letters.
const B = '(?<![\\p{L}\\p{N}_])'
const E = '(?![\\p{L}\\p{N}_])'
// A year must not touch identifier punctuation: INV-2023, 2023-24, #2023, $2023, v2023.1, 2023/x.
const YEAR = '(?<![\\p{L}\\p{N}_\\-/.#:$€£@])\\d{4}(?![\\p{L}\\p{N}_\\-/:@%]|[.,]\\d)'
const MONTH = `(?:${Object.keys(MONTH_NAMES).sort((a, b) => b.length - a.length).join('|')})`
const WEEKDAY = `(?:${WEEKDAYS.join('|')})`
const ISO = '\\d{4}[-/]\\d{1,2}(?:[-/]\\d{1,2})?'
const REL = '(?:today|yesterday|(?:this|last)\\s+(?:week|month|year))'
const COUNT = `(?:\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})`
const SEASON = `(?:${SEASON_WORDS.join('|').replace(/ /g, '\\s+')})`
/** Anything that can follow before/after/since/between; re-parsed by parseAnchor. */
const ANCHOR = `(?:${REL}|${ISO}${E}|${MONTH}(?:\\s+${YEAR})?|${YEAR}|${WEEKDAY})`

function re(source: string): RegExp {
  return new RegExp(source, 'giu')
}

const PATTERNS = {
  between: re(`${B}(?:between|from)\\s+(${ANCHOR})\\s+(?:and|to|until|through)\\s+(${ANCHOR})${E}`),
  relative: re(`${B}(before|after|since)\\s+(${ANCHOR})${E}`),
  named: re(`${B}(?:(?:in|from|during)\\s+)?(${REL})${E}`),
  rolling: re(`${B}(?:(?:in|over|during|from|within)\\s+)?(?:the\\s+)?(last|past|previous)\\s+(?:(${COUNT})\\s+)?(days?|weeks?|months?|years?)${E}`),
  // "from september": a source or context named like the month wins (it has a higher priority in parse.ts).
  monthIn: re(`${B}(?:in|during|from)\\s+(${MONTH}(?:\\s+${YEAR})?)${E}`),
  monthYear: re(`${B}(${MONTH}\\s+${YEAR})${E}`),
  year: re(`${B}((?:in|during|from)\\s+)?(${YEAR})${E}`),
  quarter: re(`${B}((?:in|during|from)\\s+)?q([1-4])\\s+(${YEAR})${E}`),
  // "last summer", "this winter", "monsoon 2024", "the summer of 2023". A season's name alone is a word ("summer dress").
  season: re(`${B}((?:in|during|from)\\s+)?(?:the\\s+)?(?:(this|last)\\s+(${SEASON})|(${SEASON})(?:\\s+of)?\\s+(${YEAR}))${E}`),
  // "2023-24", "FY 2023-24": a financial or academic year. Which months it covers depends on the country, so it
  // spans both calendar years.
  span: re(`${B}((?:in|during|from)\\s+)?(?:fy\\s*)?(\\d{4})-(\\d{2})${E}`),
}

/** Next year counts: plans and schedules are written for it. */
function plausibleYear(y: number, today: Civil): boolean {
  return y >= 1970 && y <= today.y + 1
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function monthAnchor(y: number, m: number, tz: string): Anchor {
  const first = { y, m, d: 1 }
  return { from: startOfDay(first, tz), to: startOfDay(addMonths(first, 1), tz), label: `${MONTH_LONG[m - 1]} ${y}` }
}

function yearAnchor(y: number, tz: string, label = String(y)): Anchor {
  return { from: startOfDay({ y, m: 1, d: 1 }, tz), to: startOfDay({ y: y + 1, m: 1, d: 1 }, tz), label }
}

function dayAnchor(c: Civil, tz: string, label: string): Anchor {
  return { from: startOfDay(c, tz), to: startOfDay(addDays(c, 1), tz), label }
}

/** today, yesterday, this/last week|month|year. Weeks start on Monday. */
function namedPeriod(phrase: string, clock: DateClock): Anchor {
  const tz = clock.timeZone
  const today = todayIn(clock.now, tz)
  const words = phrase.toLowerCase().split(/\s+/)
  const label = capitalize(words.join(' '))
  if (words[0] === 'today') return dayAnchor(today, tz, label)
  if (words[0] === 'yesterday') return dayAnchor(addDays(today, -1), tz, label)
  const back = words[0] === 'last' ? 1 : 0
  if (words[1] === 'week') {
    const monday = addDays(today, -weekdayOf(today) - 7 * back)
    return { from: startOfDay(monday, tz), to: startOfDay(addDays(monday, 7), tz), label }
  }
  if (words[1] === 'month') {
    const first = addMonths({ y: today.y, m: today.m, d: 1 }, -back)
    return { from: startOfDay(first, tz), to: startOfDay(addMonths(first, 1), tz), label }
  }
  return yearAnchor(today.y - back, tz, label)
}

/**
 * A season where the clock is (see seasons.ts), of a year or as "this" or "last". One that runs over the new year is
 * of the year it ends in: winter 2024 in Berlin is December 2023 to February 2024. "last" is the latest one that has
 * ended; "this" is the one going on, or else the one that starts this year.
 */
function seasonAnchor(word: string, which: number | string, clock: DateClock): Anchor | null {
  const tz = clock.timeZone
  const today = todayIn(clock.now, tz)
  const season = seasonIn(word, tz)
  if (!season) return null
  const of = (y: number) => {
    const first = { y: season.first + season.count - 1 > 12 ? y - 1 : y, m: season.first, d: 1 }
    return { year: y, first, from: startOfDay(first, tz), to: startOfDay(addMonths(first, season.count), tz) }
  }
  let found: ReturnType<typeof of> | undefined
  if (typeof which === 'number') {
    if (!plausibleYear(which, today)) return null
    found = of(which)
  } else {
    const near = [today.y - 1, today.y, today.y + 1].map(of)
    const now = startOfDay(today, tz)
    found = which === 'last' ? near.reverse().find((s) => s.to <= now) : (near.find((s) => s.from <= now && now < s.to) ?? near.find((s) => s.first.y === today.y))
  }
  return found ? { from: found.from, to: found.to, label: `${capitalize(season.name)} ${found.year}` } : null
}

/**
 * Parses one anchor phrase. A month or weekday without a year is its most
 * recent occurrence at or before `notAfter` (default: today), so "between nov
 * and feb" in March puts November in the previous year, and "between monday
 * and friday" ends on the most recent Friday. Returns null for implausible
 * values, which then stay in the text.
 */
function parseAnchor(phrase: string, clock: DateClock, notAfter?: Civil): Anchor | null {
  const tz = clock.timeZone
  const today = todayIn(clock.now, tz)
  const p = phrase.trim().toLowerCase().replace(/\s+/g, ' ')
  if (new RegExp(`^${REL}$`, 'u').test(p)) return namedPeriod(p, clock)

  const iso = /^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?$/.exec(p)
  if (iso) {
    const y = Number(iso[1])
    const m = Number(iso[2])
    if (!plausibleYear(y, today) || m < 1 || m > 12) return null
    if (iso[3] === undefined) return monthAnchor(y, m, tz)
    const c = civil(y, m, Number(iso[3]))
    if (c.m !== m || c.d !== Number(iso[3])) return null
    return dayAnchor(c, tz, formatChipDate(c))
  }

  if (/^\d{4}$/.test(p)) {
    const y = Number(p)
    return plausibleYear(y, today) ? yearAnchor(y, tz) : null
  }

  const bound = notAfter ?? today
  const weekday = WEEKDAYS.indexOf(p)
  if (weekday >= 0) {
    const c = addDays(bound, -((weekdayOf(bound) - weekday + 7) % 7))
    return dayAnchor(c, tz, `${WEEKDAY_SHORT[weekday]} ${c.d} ${MONTH_SHORT[c.m - 1]}`)
  }

  const [name = '', yearText] = p.split(' ')
  const month = MONTH_NAMES[name]
  if (month === undefined) return null
  if (yearText !== undefined) {
    const y = Number(yearText)
    return plausibleYear(y, today) ? monthAnchor(y, month, tz) : null
  }
  return monthAnchor(month <= bound.m ? bound.y : bound.y - 1, month, tz)
}

/** "last 7 days", "past 3 months", "past week": from local midnight N units ago, open-ended. */
function rolling(word: string, countText: string | undefined, unitText: string, clock: DateClock): { label: string; from: number } | null {
  const lower = word.toLowerCase()
  const unit = unitText.toLowerCase().replace(/s$/, '')
  // Without a count only "past week" is rolling: "last week" is the calendar
  // period (matched by `named`) and "last day of term" is not a filter.
  if (countText === undefined && lower !== 'past') return null
  const n = countText === undefined ? 1 : (NUMBER_WORDS[countText.toLowerCase()] ?? Number(countText))
  if (!Number.isInteger(n) || n < 1) return null
  const today = todayIn(clock.now, clock.timeZone)
  const from =
    unit === 'day' ? addDays(today, -n)
    : unit === 'week' ? addDays(today, -7 * n)
    : unit === 'month' ? addMonths(today, -n)
    : addMonths(today, -12 * n)
  const label = countText === undefined ? `${capitalize(lower)} ${unit}` : `${capitalize(lower)} ${n} ${n === 1 ? unit : `${unit}s`}`
  return { label, from: startOfDay(from, clock.timeZone) }
}

/** Finds every candidate date phrase in a plain-text segment. Overlaps are resolved by the caller. */
export function findDates(text: string, offset: number, clock: DateClock): DateMatch[] {
  const out: DateMatch[] = []
  const push = (m: RegExpExecArray, label: string, range: DateRange) =>
    out.push({ start: offset + m.index, end: offset + m.index + m[0].length, label, range })

  for (const m of text.matchAll(PATTERNS.between)) {
    const second = parseAnchor(m[2]!, clock)
    const first = second && parseAnchor(m[1]!, clock, todayIn(second.from, clock.timeZone))
    // Explicit anchors can still come in reverse order ("between 2025 and 2023", "from this week to last
    // week"): the span covers both periods rather than matching nothing.
    if (first && second) push(m, `${first.label} to ${second.label}`, { from: Math.min(first.from, second.from), to: Math.max(first.to, second.to) })
  }
  for (const m of text.matchAll(PATTERNS.relative)) {
    const a = parseAnchor(m[2]!, clock)
    if (!a) continue
    const op = m[1]!.toLowerCase()
    if (op === 'before') push(m, `Before ${a.label}`, { to: a.from })
    else if (op === 'after') push(m, `After ${a.label}`, { from: a.to })
    else push(m, `Since ${a.label}`, { from: a.from })
  }
  for (const m of text.matchAll(PATTERNS.named)) {
    const a = namedPeriod(m[1]!, clock)
    push(m, a.label, { from: a.from, to: a.to })
  }
  for (const m of text.matchAll(PATTERNS.rolling)) {
    const r = rolling(m[1]!, m[2], m[3]!, clock)
    if (r) push(m, r.label, { from: r.from })
  }
  for (const m of text.matchAll(PATTERNS.monthIn)) {
    const a = parseAnchor(m[1]!, clock)
    if (a) push(m, a.label, { from: a.from, to: a.to })
  }
  // Without "in", "from" or "during" a period is often part of what the file is about ("taxes 2023" edited in
  // 2024), so it prefers and does not filter.
  const prefer = (m: RegExpExecArray, a: Anchor, hard: boolean) => {
    push(m, hard ? a.label : `Prefer ${a.label}`, { from: a.from, to: a.to })
    if (!hard) out.at(-1)!.soft = true
  }
  for (const m of text.matchAll(PATTERNS.monthYear)) {
    const a = parseAnchor(m[1]!, clock)
    if (a) prefer(m, a, false)
  }
  for (const m of text.matchAll(PATTERNS.year)) {
    const a = parseAnchor(m[2]!, clock)
    if (a) prefer(m, a, m[1] !== undefined)
  }
  const today = todayIn(clock.now, clock.timeZone)
  for (const m of text.matchAll(PATTERNS.quarter)) {
    const y = Number(m[3])
    if (!plausibleYear(y, today)) continue
    const first = { y, m: (Number(m[2]) - 1) * 3 + 1, d: 1 }
    prefer(m, { from: startOfDay(first, clock.timeZone), to: startOfDay(addMonths(first, 3), clock.timeZone), label: `Q${m[2]} ${y}` }, m[1] !== undefined)
  }
  for (const m of text.matchAll(PATTERNS.season)) {
    const a = seasonAnchor(m[3] ?? m[4]!, m[2]?.toLowerCase() ?? Number(m[5]), clock)
    if (a) prefer(m, a, m[1] !== undefined)
  }
  for (const m of text.matchAll(PATTERNS.span)) {
    const y = Number(m[2])
    if (!plausibleYear(y, today) || Number(m[3]) !== (y + 1) % 100) continue
    prefer(m, { from: startOfDay({ y, m: 1, d: 1 }, clock.timeZone), to: startOfDay({ y: y + 2, m: 1, d: 1 }, clock.timeZone), label: `${y}-${m[3]}` }, m[1] !== undefined)
  }
  return out
}

/**
 * Operator forms. after:/before: take a date (2026-01-01, 2026/01, 2026, a
 * month or weekday name) and use its start, like Gmail: after:2026-01-01
 * includes 1 Jan, before:2026-03-01 excludes 1 Mar. newer_than:/older_than:
 * take N plus d, w, m or y and are rolling from now.
 */
export function parseDateOperator(op: string, value: string, clock: DateClock): { label: string; range: DateRange } | null {
  if (op === 'after' || op === 'before') {
    const a = parseAnchor(value, clock)
    if (!a) return null
    return op === 'after'
      ? { label: `After ${a.label}`, range: { from: a.from } }
      : { label: `Before ${a.label}`, range: { to: a.from } }
  }
  const m = /^(\d{1,4})([dwmy])$/i.exec(value)
  if (!m) return null
  const n = Number(m[1])
  const unit = m[2]!.toLowerCase()
  const t = shiftBack(clock, n, unit)
  const unitName = { d: 'day', w: 'week', m: 'month', y: 'year' }[unit]!
  const span = `${n} ${n === 1 ? unitName : `${unitName}s`}`
  return op === 'newer_than'
    ? { label: `Newer than ${span}`, range: { from: t } }
    : { label: `Older than ${span}`, range: { to: t } }
}

/** now minus n units, keeping the local time of day for months and years. */
function shiftBack(clock: DateClock, n: number, unit: string): number {
  if (unit === 'd') return clock.now - n * 86400
  if (unit === 'w') return clock.now - n * 7 * 86400
  const tz = clock.timeZone
  const today = todayIn(clock.now, tz)
  const sinceMidnight = clock.now - startOfDay(today, tz)
  return startOfDay(addMonths(today, -(unit === 'm' ? n : 12 * n)), tz) + sinceMidnight
}
