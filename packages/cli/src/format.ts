import { join } from 'node:path'
import { formatEtaLater, formatReading } from '@trove/core/eta'
import { formatChipDate } from '@trove/core/query/index'
import { PACKAGE_UPDATE_COMMAND } from '@trove/core/update'
import { type EngineStatus, folderRules, type Given, type ParsedQuery, type Provenance, type SearchResponse, type SkipReason } from '@trove/core/types'

const BOLD = '\x1b[1m'
const UNBOLD = '\x1b[22m'
const DIM = '\x1b[2m'

// C0 and C1 controls, DEL, and the bidi embedding, override and isolate characters. File names, folder names and
// file text can contain any of them; printed raw, ESC and CSI sequences drive the terminal and bidi controls
// reorder what it shows.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g

/**
 * Text derived from files, made safe to print: tab, newline and carriage return become a space unless listed in
 * `keep`, other controls become U+FFFD.
 */
export function clean(text: string, keep = ''): string {
  return text.replace(CONTROL, (c) => (keep.includes(c) ? c : c === '\t' || c === '\n' || c === '\r' ? ' ' : '\ufffd'))
}

/** JSON whose strings cannot drive a terminal: JSON.stringify escapes C0 controls, this escapes the rest of CONTROL. */
export function safeJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** What was given out, a line each: when, to whom, and what. */
export function formatGiven(given: Given[]): string {
  if (!given.length) return 'Nothing was given to another device or an agent.'
  const pad = (n: number) => String(n).padStart(2, '0')
  const who = (g: Given) => (g.via === 'mcp' ? `${clean(g.who)} (MCP)` : clean(g.who))
  const width = Math.max(...given.map((g) => who(g).length))
  return given
    .map((g) => {
      const d = new Date(g.at * 1000)
      const at = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
      const place = g.place ? `  (${clean(g.place)})` : ''
      const what =
        g.act === 'search'
          ? `searched for "${clean(g.what)}": ${g.n} ${g.n === 1 ? 'result' : 'results'}`
          : `${g.act === 'file' ? 'copied' : 'read the text of'} ${clean(g.what)}${g.n > 1 ? ` and ${g.n - 1} more` : ''}${place}`
      return `${at}  ${who(g).padEnd(width)}  ${what}`
    })
    .join('\n')
}

/** "14 Mar 2026" in the local time zone. */
function formatDay(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000)
  return formatChipDate({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() })
}

/** "Volume › Source › folder" */
export function location(p: Provenance): string {
  return clean([p.device?.name, p.volumeName, p.sourceName, p.folder].filter(Boolean).join(' › '))
}

/** Snippet with \u0001...\u0002 match markers turned into bold (or removed) and whitespace collapsed. */
export function renderSnippet(snippet: string, color: boolean): string {
  return clean(snippet, '\u0001\u0002')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\u0001([^\u0002]*)\u0002/g, (_m, term: string) => (color ? `${BOLD}${term}${UNBOLD}` : term))
    .replace(/[\u0001\u0002]/g, '')
}

export function formatSearch(full: SearchResponse & { parsed: ParsedQuery }, color: boolean, all = false): string {
  // Results well below the best one are folded unless asked for.
  const res = all ? full : { ...full, hits: full.hits.filter((h) => !h.weak) }
  const weaker = full.hits.length - res.hits.length
  const lines: string[] = []
  const chips = res.parsed.chips.map((c) => `[${clean(c.label)}]`).join(' ')
  const count = `${res.hits.length} result${res.hits.length === 1 ? '' : 's'} in ${Math.round(res.tookMs)} ms${res.keywordOnly ? ' (keyword only)' : ''}`
  lines.push(chips ? `${chips}  ${count}` : count)
  if (res.parsed.dropped?.length) lines.push(`Nothing for ${res.parsed.dropped.map((c) => clean(c.label)).join(', ')}, searched as words instead`)
  const width = String(res.hits.length).length
  res.hits.forEach((hit, i) => {
    const pad = ' '.repeat(width + 2)
    lines.push('')
    const title = clean(hit.title)
    lines.push(`${String(i + 1).padStart(width)}. ${color ? `${BOLD}${title}${UNBOLD}` : title}`)
    const copies = hit.copies ? ` · +${hit.copies} ${hit.copies === 1 ? 'copy' : 'copies'}` : ''
    // A file on another device is fetched by this reference: trove get <ref>.
    const ref = hit.provenance.device ? ` · ${clean(hit.provenance.device.id.slice(0, 10))}:${hit.itemId}` : ''
    // A message, or a file that came with one, says who sent it and when.
    const from = hit.author ? ` · from ${clean(hit.author.name ?? hit.author.address ?? '')}` : ''
    const prov = `${location(hit.provenance)}${from} · ${hit.author ? 'sent' : 'modified'} ${formatDay(hit.mtime)}${hit.provenance.online ? '' : ' · offline'}${copies}${ref}`
    lines.push(`${pad}${color ? `${DIM}${prov}${UNBOLD}` : prov}`)
    // A picture, recording or video found by what it shows or how it sounds has no words: say which found it.
    const how = hit.matchedIn === 'picture' ? 'found by what it shows' : hit.matchedIn === 'sound' ? 'found by how it sounds' : ''
    const snippet = [renderSnippet(hit.snippet, color), how].filter(Boolean).join(' · ')
    if (snippet) lines.push(`${pad}${snippet}`)
  })
  if (weaker) lines.push('', `${weaker} weaker match${weaker === 1 ? '' : 'es'} hidden (--all shows them)`)
  return lines.join('\n')
}

function bytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`
}

function sourcePath(s: EngineStatus['sources'][number]): string {
  if (!s.volume) return clean(`${s.source.plugin} account${s.signedOut ? `, signed out: sign in again with \`trove account signin ${s.source.id}\`` : `  (trove account show ${s.source.id})`}`)
  const mount = s.volume.mountPoint
  if (mount === null) return clean(`${s.volume.name} (offline):/${s.source.root}`)
  return clean(s.source.root ? join(mount, s.source.root) : mount)
}

/** Why a path is left out, in the words the settings use for it. */
export const SKIP_REASONS: Record<SkipReason, string> = {
  hidden: 'hidden',
  folder: 'dependency or system folder',
  project: 'build folder in a code project',
  package: 'app or bundle',
  optout: 'marked not to be indexed',
  library: 'the Library folder',
  pattern: 'matches one of your exclusions',
  dataset: 'looks like a dataset',
}

/** "55,000 files listed by name": the pictures, recordings and videos of folders that look like a dataset. */
export const listedByName = (files: number) => `${files.toLocaleString('en-US')} ${files === 1 ? 'file' : 'files'} listed by name`

/** "12 hidden, 3 build folders in a code project": what a scan left out, most first. Datasets are said apart: their files are listed. */
function leftOut(counts: EngineStatus['sources'][number]['leftOut']): string {
  return Object.entries(counts ?? {})
    .filter(([why]) => why !== 'dataset')
    .map(([why, n]) => ({ why: why as SkipReason, n: n.folders + n.files }))
    .filter((x) => x.n)
    .sort((a, b) => b.n - a.n)
    .map((x) => `${x.n} ${SKIP_REASONS[x.why]}`)
    .join(', ')
}

export function formatSources(status: EngineStatus): string {
  if (status.sources.length === 0) return 'No sources. Add one with: trove add <folder>, or trove account add <kind>'
  return status.sources
    .map((s) => {
      // Name-only items are done too: they have no text to index.
      const counts = s.metaOnly === undefined
        ? `${s.indexed}/${s.items} indexed`
        : `${s.indexed} indexed${s.metaOnly ? `, ${s.metaOnly} name-only` : ''}${s.indexed + s.metaOnly < s.items ? ` of ${s.items}` : ''}`
      const rest = `${s.pending ? `, ${s.pending} pending` : ''}${s.errors ? `, ${s.errors} could not be read (trove failed ${s.source.id})` : ''}`
      const err = s.lastError ? `\n      last error: ${clean(s.lastError)}` : ''
      const out = leftOut(s.leftOut)
      const ds = s.leftOut?.dataset
      const datasets = ds ? `\n      ${ds.folders} ${ds.folders === 1 ? 'folder looks' : 'folders look'} like a dataset: ${listedByName(ds.files)}  (trove excluded ${s.source.id})` : ''
      const rules = s.volume ? folderRules(s.source) : null
      const read = rules?.readAnyway.length ? `\n      read anyway: ${clean(rules.readAnyway.join(', '))}  (trove read ${s.source.id})` : ''
      return `${String(s.source.id).padStart(4)}  ${clean(s.source.name)}  [${s.state}]  ${counts}${rest}\n      ${sourcePath(s)}${err}${out ? `\n      excluded: ${out}  (trove excluded ${s.source.id})` : ''}${datasets}${rules?.exclude.length ? `\n      its own exclusions: ${clean(rules.exclude.join(', '))}` : ''}${read}`
    })
    .join('\n')
}

export function formatStatus(status: EngineStatus): string {
  const ix = status.indexing
  const waits = { user: 'paused', battery: 'waiting for mains power', heat: 'waiting for the machine to cool', hours: 'waiting for the hours set', embedder: 'waiting for the model', pictures: 'waiting for the system to read text in pictures and scans' }
  const state = ix.paused ? (ix.why ? waits[ix.why] : 'paused') : ix.active ? (ix.slowed ? 'indexing slowly while the machine is warm' : 'indexing') : 'idle'
  const st = status.stats
  const lines = [
    `trove ${clean(status.version)}  indexing: ${state}  embedder: ${clean(status.embedder.modelId)} (${status.embedder.ready ? 'ready' : status.embedder.download ? `downloading, ${Math.floor((100 * status.embedder.download.received) / (status.embedder.download.total || 1))}%` : 'not ready'})`,
    `items ${st.items}  indexed ${st.indexed}  name-only ${st.metaOnly}  pending ${st.pending}  errors ${st.errors}  chunks ${st.chunks}  queued ${st.queued}  database ${bytes(st.dbBytes)}`,
  ]
  if (status.diskEncrypted === false) lines.push('This disk is not encrypted: whoever has it can read the index, which holds the names and text of your files.')
  if (status.sandbox === 'install') lines.push('Files are read without a sandbox. Install bubblewrap and restart Trove, so that a damaged file cannot reach the network or change your files.')
  if (status.update) lines.push(`trove ${clean(status.update.version)} is out. ${status.update.packaged ? `To install it: ${PACKAGE_UPDATE_COMMAND}` : status.update.auto ? 'It is installed by itself while the panel is not in use, or now with: trove update' : 'To install it: trove update'}`)
  // Pictures, recordings and videos share one download: said once, for the kinds that wait for it.
  const waiting = ([['pictures', status.pictures], ['recordings', status.audio], ['videos', status.video]] as const).filter(([, m]) => m?.state === 'downloading')
  const shared = waiting[0]?.[1]
  const what = waiting.map(([w]) => w).join(', ').replace(/, ([^,]*)$/, ' and $1')
  if (shared) {
    lines.push(
      shared.error
        ? `What reads ${what} cannot be downloaded (${clean(shared.error)}); trying again every minute. Until it is here, ${what} are found by name.`
        : `Downloading what reads ${what}: ${Math.round((100 * (shared.received ?? 0)) / (shared.total || 1))}%. Until it is here, ${what} are found by name.`,
    )
  }
  const speech = status.transcripts
  if (speech?.state === 'downloading') {
    lines.push(
      shared
        ? 'The model that writes down what is said is downloaded after it.'
        : speech.error
          ? `The model that writes down what is said cannot be downloaded (${clean(speech.error)}); trying again every minute.`
          : `Downloading the model that writes down what is said: ${Math.round((100 * (speech.received ?? 0)) / (speech.total || 1))}%.`,
    )
  }
  if (status.embedder.error) lines.push(`The embedding model cannot be downloaded (${clean(status.embedder.error)}); trying again every minute. Until it is here, no file is read: search goes by the words of files read before, and by names. See "Behind a firewall" in the README.`)
  // A recording or video is read a stretch at a time, minutes for each: where it has got says more than a rate.
  if (ix.active && ix.currentPath) lines.push(`now: ${clean(ix.currentPath)} (${ix.media ? formatReading(ix.media) : `${ix.chunksPerSecond.toFixed(1)} chunks/s`}${ix.etaSeconds === null ? '' : `, ${formatEtaLater(ix.etaSeconds, ix.etaLater)}`})`)
  lines.push('', formatSources(status))
  return lines.join('\n')
}
