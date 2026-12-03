// Zone-aware civil date arithmetic on top of Intl. No date library: the only
// zone operation needed is "unix seconds of local midnight", which Intl answers.

/** A calendar date. Month is 1-12. Out-of-range fields are normalised by `civil`. */
export interface Civil {
  y: number
  m: number
  d: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
    formatters.set(timeZone, f)
  }
  return f
}

/** Local wall-clock fields of a unix time in a zone. */
function wallClock(t: number, timeZone: string) {
  const out = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 }
  for (const p of formatter(timeZone).formatToParts(new Date(t * 1000))) {
    if (p.type in out) out[p.type as keyof typeof out] = Number(p.value)
  }
  return out
}

/** Seconds to add to UTC to get local wall time at instant t. */
function offsetAt(t: number, timeZone: string): number {
  const w = wallClock(t, timeZone)
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) / 1000 - Math.floor(t)
}

/** Normalises overflowing fields, e.g. {2026, 13, 0} -> {2026, 12, 31}. */
export function civil(y: number, m: number, d: number): Civil {
  const dt = new Date(Date.UTC(y, m - 1, d))
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() }
}

export function todayIn(now: number, timeZone: string): Civil {
  const w = wallClock(now, timeZone)
  return { y: w.year, m: w.month, d: w.day }
}

/**
 * Unix seconds of local midnight starting the given day. Two passes settle the
 * offset across DST changes. When midnight occurs twice the earlier one wins;
 * when a DST jump skips midnight the result is the first instant of that day.
 */
export function startOfDay(c: Civil, timeZone: string): number {
  const n = civil(c.y, c.m, c.d)
  const local = Date.UTC(n.y, n.m - 1, n.d) / 1000
  const t1 = local - offsetAt(local, timeZone)
  const t2 = local - offsetAt(t1, timeZone)
  if (t1 === t2) return t1
  const valid = (t: number) => local - offsetAt(t, timeZone) === t
  if (valid(t1) && valid(t2)) return Math.min(t1, t2)
  if (valid(t1)) return t1
  if (valid(t2)) return t2
  return Math.max(t1, t2)
}

export function addDays(c: Civil, n: number): Civil {
  return civil(c.y, c.m, c.d + n)
}

/** Shifts by whole months, clamping the day to the target month's length. */
export function addMonths(c: Civil, n: number): Civil {
  const first = civil(c.y, c.m + n, 1)
  const last = civil(first.y, first.m + 1, 0).d
  return { y: first.y, m: first.m, d: Math.min(c.d, last) }
}

/** 0 = Monday ... 6 = Sunday. */
export function weekdayOf(c: Civil): number {
  return (new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay() + 6) % 7
}

export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const MONTH_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** "14 Mar 2026", for chip labels. */
export function formatChipDate(c: Civil): string {
  return `${c.d} ${MONTH_SHORT[c.m - 1]} ${c.y}`
}
