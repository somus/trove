import { basename, join } from 'node:path'
import { formatEtaLater } from '@trove/core/eta'
import type { EngineStatus, Given, Provenance, SearchHit, SourceStatus } from '@trove/core/types'
import { clock } from './moments'
import { MACHINE } from './platform'

const MATCH_START = '\u0001'
const MATCH_END = '\u0002'

/** Strips the contract's match markers and returns the matched runs for highlighting. */
export function parseSnippet(snippet: string): { text: string; terms: string[] } {
  const terms = new Set<string>()
  let text = ''
  let i = 0
  while (i < snippet.length) {
    const open = snippet.indexOf(MATCH_START, i)
    if (open < 0) {
      text += snippet.slice(i)
      break
    }
    text += snippet.slice(i, open)
    const close = snippet.indexOf(MATCH_END, open + 1)
    const run = snippet.slice(open + 1, close < 0 ? undefined : close)
    text += run
    if (run.trim()) terms.add(run.toLowerCase())
    i = close < 0 ? snippet.length : close + 1
  }
  return { text: text.replaceAll(MATCH_END, '').replace(/\s+/g, ' ').trim(), terms: [...terms] }
}

/** The engine's snippet for a moment of a recording or a video: "at 41:05" alone, or "at 0:30: the words". */
const MOMENT = /^at (\d+(?::\d{2}){1,2})(?:: ([\s\S]*))?$/

/**
 * The moment of a hit, for its badge, and the words of its snippet without it. The moment comes from `loc.second`,
 * or from the snippet of a recording or a video when that is missing. Any other snippet is left as it is.
 */
export function splitMoment(hit: Pick<SearchHit, 'kind' | 'loc'>, text: string): { moment: string | null; words: string } {
  const second = hit.loc?.second
  const m = second !== undefined || hit.kind === 'audio' || hit.kind === 'video' ? MOMENT.exec(text) : null
  if (!m) return { moment: second === undefined ? null : clock(second), words: text }
  return { moment: second === undefined ? m[1]! : clock(second), words: (m[2] ?? '').trim() }
}

/** How a picture, recording or video with no words to show was found, for the line where its words would be. */
export function matchedBy(hit: Pick<SearchHit, 'matchedIn'>): string | null {
  if (hit.matchedIn === 'picture') return 'Found by what it shows'
  if (hit.matchedIn === 'sound') return 'Found by how it sounds'
  return null
}

export const formatCount = (n: number) => n.toLocaleString('en-US')

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** Identity of a hit across devices: item ids are only unique per device. */
export const hitKey = (h: SearchHit) => `${h.provenance.device?.id ?? ''}:${h.itemId}`

/** "14 Mar 2026" in the local time zone. */
export function formatDate(unixSeconds: number): string {
  return dateFormat.format(new Date(unixSeconds * 1000))
}

/** "Volume › Source › folder": where a file is, from the device down. */
export function whereLine(p: Provenance): string {
  const parts = [...(p.device ? [p.device.name] : []), p.volumeName, p.sourceName]
  if (p.folder) parts.push(...p.folder.split('/'))
  return parts.join(' › ')
}

/**
 * The same, kept to about `max` characters by leaving out the middle: where it starts and the folder the file is in
 * are what tell two places apart, and the folders between them are what can go.
 */
export function shortWhere(p: Provenance, max = 44): string {
  const parts = whereLine(p).split(' › ')
  if (parts.join(' › ').length <= max || parts.length < 4) return parts.join(' › ')
  for (let keep = parts.length - 2; keep >= 1; keep--) {
    const short = [parts[0]!, '…', ...parts.slice(parts.length - keep)].join(' › ')
    if (short.length <= max || keep === 1) return short
  }
  return parts.join(' › ')
}

/** "2.4 MB". */
export function formatSize(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  let n = bytes
  let u = 0
  while (n >= 1000 && u < units.length - 1) {
    n /= 1000
    u++
  }
  return `${u === 0 || n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[u]}`
}

const EXCERPT_CHARS = 900

/**
 * The passage that found a file with more of the file after it, cut from the file's `text`: from where the snippet
 * starts in it, or from `charStart` when the snippet is not there as written. Empty when there is no text.
 */
export function excerptOf(text: string, snippet: string, charStart: number): string {
  if (!text.trim()) return ''
  const probe = snippet.replace(/^[…\s]+/, '').slice(0, 32)
  const found = probe ? text.indexOf(probe) : -1
  let from = found >= 0 ? found : Math.max(0, Math.min(charStart, text.length - 1))
  // Not from the middle of a word.
  while (from > 0 && from < text.length && /\S/.test(text[from - 1]!) && found < 0) from++
  const cut = text.slice(from, from + EXCERPT_CHARS).replace(/\s+/g, ' ').trim()
  return `${from > 0 ? '… ' : ''}${cut}${from + EXCERPT_CHARS < text.length ? ' …' : ''}`
}

const ALSO_CHARS = 200
/**
 * The other places in a file's `text` where the words of the query stand, as short passages: the file folded down
 * to its matches. `first` is the passage already shown, which these do not repeat. At most `max`, in the order of
 * the file.
 */
export function otherMatches(text: string, terms: string[], first: string, max = 2): string[] {
  const words = terms.map((w) => w.toLowerCase()).filter((w) => w.length > 1)
  if (!words.length || !text.trim()) return []
  const low = text.toLowerCase()
  const shown = first.replace(/^[…\s]+|[…\s]+$/g, '')
  const at = shown ? text.replace(/\s+/g, ' ').indexOf(shown.slice(0, 32)) : -1
  // Where the first passage lies, as near as a text with its spaces folded can say: matches inside it are skipped.
  const taken: Array<[number, number]> = at >= 0 ? [[at - ALSO_CHARS, at + first.length + ALSO_CHARS]] : []
  const out: string[] = []
  for (let from = 0; out.length < max; ) {
    let next = -1
    for (const w of words) {
      const i = low.indexOf(w, from)
      if (i >= 0 && (next < 0 || i < next)) next = i
    }
    if (next < 0) break
    from = next + 1
    if (taken.some(([a, b]) => next >= a && next < b)) continue
    let start = Math.max(0, next - 60)
    let end = Math.min(text.length, next + ALSO_CHARS - 60)
    // Not from the middle of a word, at either end.
    while (start > 0 && /\S/.test(text[start - 1]!)) start++
    while (end < text.length && end > next && /\S/.test(text[end]!)) end--
    out.push(`${start > 0 ? '… ' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? ' …' : ''}`)
    taken.push([next - ALSO_CHARS, next + ALSO_CHARS])
    from = next + ALSO_CHARS
  }
  return out
}

/** One line for the status strip, from the latest status event. */
export function statusLine(status: EngineStatus): string {
  const s = status.stats
  if (!status.sources.length) return 'No folders yet'
  // Nothing is read before the model is here: how far it has got says more than "paused".
  if (status.indexing.paused && status.indexing.why === 'embedder') {
    const { download, error } = status.embedder
    const waits = `${formatCount(s.items - s.metaOnly - s.indexed)} files waiting`
    if (error) return `Can't download the search model. Trove keeps trying · ${waits}`
    return download ? `Downloading the search model · ${formatSize(download.received)} of ${formatSize(download.total)} · ${waits}` : `Starting the search model · ${waits}`
  }
  if (status.indexing.paused) return `Indexing paused · ${formatCount(s.indexed)} of ${formatCount(s.items - s.metaOnly)} files indexed`
  const busy = status.sources.find((x) => x.state === 'scanning' || x.state === 'indexing')
  if (busy?.state === 'scanning') return `Finding files in ${busy.source.name} · ${formatCount(busy.items)} so far`
  if (busy) {
    const { etaSeconds: eta, etaLater, media, currentPath } = status.indexing
    // A recording or video takes minutes: where its reading has got, and of how long, shows it is moving. The name
    // comes last, where a long one is cut short.
    const now = media && currentPath ? `${clock(media.second)}${media.duration ? ` of ${clock(media.duration)} in` : ' into'} ${basename(currentPath)}` : eta === null ? busy.source.name : formatEtaLater(eta, etaLater)
    // "Indexing 14,657 of 73,536 files" read as if those 14,657 were being indexed now.
    return `${status.indexing.slowed ? `Indexing slowly while the ${MACHINE} is warm` : 'Indexing'} · ${formatCount(s.indexed)} of ${formatCount(s.items - s.metaOnly)} files indexed · ${now}`
  }
  // What reads pictures, recordings and videos, or writes down what is said, is on its way: such files wait for it.
  const fetching = [status.pictures, status.audio, status.video, status.transcripts].find((m) => m?.state === 'downloading')
  if (fetching) return fetching.error ? `A download failed. Trove keeps trying · ${formatCount(s.items)} files` : `Downloading the search model for pictures, recordings and videos · ${formatSize(fetching.received ?? 0)} of ${formatSize(fetching.total ?? 0)}`
  return `Up to date · ${formatCount(s.items)} files`
}

export const SOURCE_STATE_LABEL: Record<SourceStatus['state'], string> = {
  idle: 'Up to date',
  scanning: 'Finding files',
  indexing: 'Indexing',
  offline: 'Offline',
  paused: 'Paused',
  error: 'Not indexed',
}

/** "~/Documents"-style display of a source root on its volume. */
export function sourceLocation(s: SourceStatus): string {
  const mount = s.volume.mountPoint
  if (!mount) return `${s.volume.name}/${s.source.root}`
  return join(mount, s.source.root)
}

const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })

/** One entry of what was given out, as a sentence: "Server read the text of a.txt and 211 more". */
export function givenLine(g: Given): string {
  const who = g.via === 'mcp' ? `${g.who} (agent)` : g.who
  if (g.act === 'search') return `${who} searched for "${g.what}" · ${formatCount(g.n)} ${g.n === 1 ? 'result' : 'results'}`
  return `${who} ${g.act === 'file' ? 'copied' : 'read the text of'} ${g.what}${g.n > 1 ? ` and ${formatCount(g.n - 1)} more` : ''}`
}

/** When it was given and from where: "14 Mar 2026, 18:32 · Pottery". */
export function givenDetail(g: Given): string {
  return `${formatDate(g.at)}, ${timeFormat.format(new Date(g.at * 1000))}${g.place ? ` · ${g.place}` : ''}`
}
