/**
 * A full-featured in-memory Engine for development, screenshots and tests
 * (selected with TROVE_FAKE=1). Deterministic corpus of a few thousand items
 * across five sources on three volumes (one offline), two contexts, a cheap
 * chip parser, keyword and "semantic" search with configurable latency, an
 * embedder that warms up, and status events that simulate indexing progress.
 */
import { SOURCE_API, type Collection, type Manifest } from '@trove/core/source/plugin'
import { readFields } from '@trove/core/source/fields'
import { folderRules } from '@trove/core/types'
import type {
  AccountDetails,
  AccountStatus,
  Context,
  Engine,
  EngineEvent,
  EngineStatus,
  Given,
  Item,
  ItemKind,
  Message,
  MediaProgress,
  MediaStatus,
  P2pStatus,
  ParsedQuery,
  Provenance,
  SearchHit,
  SkipReason,
  FolderSource,
  FolderStatus,
  Source,
  SourceStatus,
  Volume,
} from '@trove/core/types'
import { existsSync } from 'node:fs'
import { parseQuery } from './fake-parser'
import { clock } from '../moments'
import { type IndexingSettings, indexingInForce, type McpChange, type McpSettings, checkMcpChange, withMcpChange } from '@trove/core/settings'
import type { UpdateStatus } from '@trove/core/update'
import { DEFAULT_SOURCES, ENCODER_BYTES, FAKE_DATASET, type FakeMail, type FakeMedia, KIND_WEIGHTS, MAIL_MESSAGES, MEDIA, NOUNS, PAGE, PHOTO, PICTURE, RELATED, REMOTE_MESSAGES, SENTENCES, SPEECH_BYTES, SUBJECTS, VOLUMES, mulberry32 } from './fake-corpus.ts'

export type FakeEngineOptions = {
  /** Corpus seed. */
  seed?: number
  /** Approximate number of items across the default sources. */
  itemCount?: number
  /** Start with two made-up mail accounts: a few messages in the first, the second signed out. */
  accounts?: boolean
  /** More messages for the first of them. */
  mail?: FakeMail[]
  /** Start in a group with a Studio Mac that shares a mail account. */
  remoteAccount?: boolean
  /** Start with no sources (first run). */
  empty?: boolean
  /** Unix seconds used for dates and relative date chips. */
  now?: number
  /** Simulated latency per mode, in ms. A function lets tests make one call slow. */
  latency?: {
    keyword?: number | ((query: string) => number)
    hybrid?: number | ((query: string) => number)
    /** Added to a search that asks a connected device: how long that device takes to answer. */
    live?: number | ((query: string, mode: 'hybrid' | 'keyword') => number)
  }
  /** ms until the embedder reports ready. 0 means ready at once, Infinity never. */
  embedderReadyAfterMs?: number
  /** Run the indexing simulation on a timer. Tests drive it with tick() instead. */
  simulate?: boolean
  /** Items indexed per simulation tick (250 ms). */
  indexRate?: number
  /** The model is on its way, this far, while the embedder is not ready. */
  modelDownload?: { received: number; total: number }
  /** The version of a release newer than this one, found by the first check. */
  update?: string
  /** False: a release that is found is left to the user. Default: it installs by itself, as in a build. */
  autoUpdate?: boolean
  /** This Trove came as the system's package, which installs its updates. */
  packaged?: boolean
  /** The version this build was installed as by itself, which the panel has yet to say. */
  updated?: string
}

/** What an item has only when a plugin gave it. */
const NOT_FROM_AN_ACCOUNT = { externalId: null, version: null, parentId: null, author: null, link: null }

type FakeItem = Item & { body: string; pages: number | null; media?: FakeMedia['found']; recipients?: Message['recipients']; alsoIn?: string[]; webLink?: string; quoted?: string }

/** An item as the engine gives it, without what only the fake keeps with it. */
const plain = ({ body: _body, pages: _pages, media: _media, recipients: _recipients, alsoIn: _alsoIn, webLink: _webLink, quoted: _quoted, ...item }: FakeItem): Item => item

type SourceRuntime = {
  source: FolderSource
  /** Items with index < indexedCount are indexed; the rest are pending. */
  indexedCount: number
  scanning: number
  errors: number
}

type AccountRuntime = { source: AccountStatus['source']; items: number; signedOut: boolean }

/** The one password the made-up mail server refuses. */
export const REFUSED_PASSWORD = 'wrong-password'

/** The mail kind, with the fields and presets of packages/source-imap. */
const MAIL: Manifest = {
  id: 'imap',
  name: 'Mail (IMAP)',
  api: SOURCE_API,
  fields: [
    { key: 'host', type: 'text', label: 'Server', placeholder: 'imap.example.org' },
    { key: 'port', type: 'number', label: 'Port', default: 993 },
    { key: 'user', type: 'text', label: 'User name', placeholder: 'you@example.org' },
    { key: 'password', type: 'secret', label: 'Password or app password' },
    { key: 'link', type: 'text', label: 'Webmail link to a message', placeholder: 'https://mail.example.org/?_mbox={mailbox}&_uid={uid}', optional: true },
  ],
  presets: [
    { id: 'fastmail', name: 'Fastmail', values: { host: 'imap.fastmail.com', port: 993 } },
    { id: 'gmail', name: 'Gmail', values: { host: 'imap.gmail.com', port: 993, link: 'https://mail.google.com/mail/u/?authuser={user}#search/rfc822msgid%3A{messageId}' } },
    { id: 'icloud', name: 'iCloud', values: { host: 'imap.mail.me.com', port: 993 } },
    { id: 'mailbox', name: 'mailbox.org', values: { host: 'imap.mailbox.org', port: 993 } },
    { id: 'proton', name: 'Proton Bridge', values: { host: '127.0.0.1', port: 1143 } },
    { id: 'purelymail', name: 'Purelymail', values: { host: 'imap.purelymail.com', port: 993, link: 'https://inbox.purelymail.com/?_task=mail&_mbox={mailbox}&_uid={uid}&_action=show' } },
    { id: 'roundcube', name: 'Roundcube', values: { port: 993, link: 'https://webmail.example.org/?_task=mail&_mbox={mailbox}&_uid={uid}&_action=show' } },
    { id: 'yahoo', name: 'Yahoo', values: { host: 'imap.mail.yahoo.com', port: 993 } },
  ],
  watches: true,
}
const REFUSAL = 'the server refused the user name or password (Invalid credentials)'
const MAILBOXES: Collection[] = [
  { id: 'INBOX', name: 'INBOX' },
  { id: 'Archive', name: 'Archive' },
  { id: 'Newsletters', name: 'Newsletters' },
  { id: 'Sent', name: 'Sent' },
  { id: 'Junk', name: 'Junk', offByDefault: true },
  { id: 'Trash', name: 'Trash', offByDefault: true },
]

const DAY = 86_400
const VERSION = '0.1.0-fake'
const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())
const titleCase = (s: string) => s[0]!.toUpperCase() + s.slice(1)

export class FakeEngine implements Engine {
  private readonly rand: () => number
  private readonly now: number
  private readonly opts: FakeEngineOptions
  private readonly volumes = new Map<string, Volume>()
  private readonly sources = new Map<number, SourceRuntime>()
  private readonly items = new Map<number, FakeItem[]>()
  private readonly accounts = new Map<number, AccountRuntime>()
  /** The account another device shares. Its items are that device's: only a search and the calls that name the device find them. */
  private remoteAccount: { id: number; name: string; device: { id: string; name: string } } | null = null
  private contexts: Context[] = []
  private paused = false
  private embedderReady: boolean
  private nextSourceId = 1
  private nextItemId = 1
  private nextContextId = 1
  private readonly listeners = new Set<(e: EngineEvent) => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private closed = false
  /** Call counts per mode, for tests. */
  readonly calls: Array<{ query: string; mode: 'hybrid' | 'keyword'; settled?: number; live?: false }> = []

  constructor(opts: FakeEngineOptions = {}) {
    this.opts = opts
    this.rand = mulberry32(opts.seed ?? 7)
    this.now = opts.now ?? Math.floor(Date.now() / 1000)
    for (const v of VOLUMES) this.volumes.set(v.uuid, { ...v, lastSeenAt: this.now - (v.online ? 0 : 40 * DAY) })
    const readyAfter = opts.embedderReadyAfterMs ?? 0
    this.embedderReady = readyAfter === 0
    if (readyAfter > 0 && Number.isFinite(readyAfter)) {
      const t = setTimeout(() => {
        this.embedderReady = true
        this.emitStatus()
      }, readyAfter)
      t.unref?.()
    }
    if (!opts.empty) this.seedDefaults(opts.itemCount ?? 3200)
    if (opts.accounts) {
      this.addMail(this.createAccount('sam@example.org', { host: 'imap.example.org', port: 993, user: 'sam@example.org' }, 12_480).source, [...MAIL_MESSAGES, ...(opts.mail ?? [])])
      this.createAccount('office@example.com', { host: 'mail.example.com', port: 993, user: 'office@example.com' }, 3_206).signedOut = true
    }
    if (opts.remoteAccount) {
      this.remoteAccount = { id: this.nextSourceId++, name: 'mira@example.org', device: { id: 'dev-a', name: 'Studio Mac' } }
      this.addMail(this.remoteAccount, REMOTE_MESSAGES)
      Object.assign(this.p2p, { enabled: true, id: 'self', peers: [{ ...this.remoteAccount.device, connected: true, path: 'direct', version: VERSION, added: [], older: false, newer: false, accounts: [{ id: this.remoteAccount.id, name: this.remoteAccount.name, files: 0 }], files: 0, sources: [] }] })
    }
    this.autoUpdate = opts.autoUpdate ?? true
    this.updated = opts.updated
    if (opts.update) this.latest = { version: opts.update, url: `https://github.com/somus/trove/releases/tag/v${opts.update}` }
    if (opts.simulate) this.ensureTimer()
  }

  // ---------- corpus ----------

  private seedDefaults(total: number) {
    for (const def of DEFAULT_SOURCES) {
      const rt = this.createSource(def.name, def.volumeUuid, def.root)
      this.generateItems(rt.source, Math.round(total * def.share), def.folders)
      rt.indexedCount = this.items.get(rt.source.id)!.length
    }
    const documents = [...this.sources.values()].find((s) => s.source.name === 'Documents')!
    this.addMedia(documents.source)
    documents.indexedCount = this.items.get(documents.source.id)!.length
    // One source still indexing so the status strip has something to show.
    const projects = [...this.sources.values()].find((s) => s.source.name === 'Projects')!
    projects.indexedCount = Math.floor(this.items.get(projects.source.id)!.length * 0.35)
    const ids = (names: string[]) =>
      [...this.sources.values()].filter((s) => names.includes(s.source.name)).map((s) => s.source.id)
    this.contexts.push({ id: this.nextContextId++, name: 'NGO', sourceIds: ids(['NGO Shared', 'Documents']) })
    this.contexts.push({ id: this.nextContextId++, name: 'Work', sourceIds: ids(['Projects', 'Desktop']) })
  }

  private createSource(name: string, volumeUuid: string, root: string): SourceRuntime {
    const source: FolderSource = {
      id: this.nextSourceId++,
      plugin: 'folder',
      name,
      volumeUuid,
      root,
      enabled: true,
      config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} },
      createdAt: this.now - 90 * DAY,
    }
    const rt: SourceRuntime = { source, indexedCount: 0, scanning: 0, errors: 0 }
    this.sources.set(source.id, rt)
    this.items.set(source.id, [])
    return rt
  }

  private createAccount(name: string, settings: Source['config']['settings'], items: number): AccountRuntime {
    const source: AccountStatus['source'] = { id: this.nextSourceId++, plugin: MAIL.id, volumeUuid: null, root: null, name, enabled: true, config: { settings, collections: {} }, createdAt: this.now }
    const rt: AccountRuntime = { source, items, signedOut: false }
    this.accounts.set(source.id, rt)
    return rt
  }

  private pickKind(): [ItemKind, string] {
    const total = KIND_WEIGHTS.reduce((n, k) => n + k[2], 0)
    let r = this.rand() * total
    for (const [kind, ext, w] of KIND_WEIGHTS) {
      if ((r -= w) < 0) return [kind, ext]
    }
    return ['document', 'docx']
  }

  private generateItems(source: FolderSource, count: number, folders: string[]) {
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(this.rand() * xs.length)]!
    const list = this.items.get(source.id)!
    for (let i = 0; i < count; i++) {
      const subject = pick(SUBJECTS)
      const [kind, ext] = this.pickKind()
      const version = this.rand() < 0.25 ? ` v${1 + Math.floor(this.rand() * 4)}` : ''
      const title = kind === 'image' ? `IMG_${4000 + Math.floor(this.rand() * 5000)}` : `${titleCase(subject)} ${pick(NOUNS)}${version}`
      const body = [pick(SENTENCES), pick(SENTENCES), pick(SENTENCES)]
        .map((s) => s.replace('{s}', this.rand() < 0.7 ? subject : pick(SUBJECTS)))
        .join(' ')
      const folder = pick(folders)
      const file = `${title}.${ext}`
      const mtime = this.now - Math.floor(this.rand() * 720) * DAY - Math.floor(this.rand() * DAY)
      const hasText = !['image', 'video', 'audio', 'archive'].includes(kind)
      list.push({
        id: this.nextItemId++,
        sourceId: source.id,
        kind,
        path: folder ? `${folder}/${file}` : file,
        title,
        ext,
        size: Math.floor(2_000 + this.rand() * 4_000_000),
        mtime,
        birthtime: mtime - Math.floor(this.rand() * 30) * DAY,
        inode: null,
        ...NOT_FROM_AN_ACCOUNT,
        contentHash: null,
        state: hasText ? 'indexed' : 'meta_only',
        error: null,
        indexedAt: mtime + 60,
        body: hasText ? body : '',
        pages: kind === 'pdf' || kind === 'presentation' ? 1 + Math.floor(this.rand() * 40) : null,
      })
    }
  }

  private addMedia(source: FolderSource) {
    const list = this.items.get(source.id)!
    MEDIA.forEach((m, i) => {
      const mtime = this.now - (3 + i) * DAY
      list.push({
        id: this.nextItemId++, sourceId: source.id, kind: m.kind, path: `${m.folder}/${m.title}.${m.ext}`, title: m.title, ext: m.ext,
        size: 2_000_000 + i * 750_000, mtime, birthtime: mtime, inode: null, contentHash: null, state: 'indexed', error: null,
        indexedAt: mtime + 60, ...NOT_FROM_AN_ACCOUNT, body: '', pages: null, media: m.found,
      })
    })
  }

  private addMail(source: { id: number }, messages = MAIL_MESSAGES) {
    const list: FakeItem[] = []
    this.items.set(source.id, list)
    for (const m of messages) {
      const id = this.nextItemId++
      const mtime = this.now - m.daysAgo * DAY
      const shared = { sourceId: source.id, mtime, birthtime: null, inode: null, contentHash: null, state: 'indexed' as const, error: null, indexedAt: mtime + 60, version: null, author: m.author, link: m.link ?? null, pages: null, ...(m.webLink ? { webLink: m.webLink } : {}) }
      list.push({ ...shared, id, kind: 'message', path: `Inbox/${m.title}`, title: m.title, ext: '', size: m.text.length, externalId: String(id), parentId: null, body: m.text, recipients: m.recipients, ...(m.quoted ? { quoted: m.quoted } : {}), ...(m.alsoIn ? { alsoIn: m.alsoIn } : {}) })
      for (const f of m.files ?? []) {
        const fileId = this.nextItemId++
        list.push({ ...shared, id: fileId, kind: f.kind, path: `Inbox/${m.title}/${f.name}`, title: f.name, ext: f.name.split('.').pop()!, size: f.size, externalId: String(fileId), parentId: id, body: f.text })
      }
    }
  }

  // ---------- search ----------

  private vocabulary() {
    return {
      sources: [...this.sources.values(), ...this.accounts.values()].map((s) => ({ id: s.source.id, name: s.source.name })),
      contexts: this.contexts.map((c) => ({ id: c.id, name: c.name })),
      now: this.now,
    }
  }

  private provenance(item: FakeItem): Provenance {
    const slash = item.path.lastIndexOf('/')
    const remote = this.remoteAccount?.id === item.sourceId ? this.remoteAccount : null
    const account = remote ?? this.accounts.get(item.sourceId)?.source
    if (account) return { sourceId: account.id, sourceName: account.name, volumeUuid: '', volumeName: '', online: !remote || this.remoteConnected(), folder: item.path.slice(0, slash), absolutePath: null, account: true, ...(remote ? { device: remote.device } : {}) }
    const source = this.sources.get(item.sourceId)!.source
    const volume = this.volumes.get(source.volumeUuid)!
    const mount = volume.mountPoint === '/' ? '' : volume.mountPoint
    return {
      sourceId: source.id,
      sourceName: source.name,
      volumeUuid: volume.uuid,
      volumeName: volume.name,
      online: volume.online,
      folder: slash < 0 ? '' : item.path.slice(0, slash),
      absolutePath: volume.online ? `${mount}/${source.root ? `${source.root}/` : ''}${item.path}` : null,
    }
  }

  private peerLatency(mode: 'hybrid' | 'keyword', query: string): number {
    const l = this.opts.latency?.live ?? 0
    return typeof l === 'function' ? l(query, mode) : l
  }

  private latency(mode: 'hybrid' | 'keyword', query: string): number {
    const l = this.opts.latency?.[mode]
    if (typeof l === 'function') return l(query)
    if (typeof l === 'number') return l
    return mode === 'keyword' ? 8 + Math.floor(Math.random() * 25) : 120 + Math.floor(Math.random() * 160)
  }

  async search(input: { query: string; limit?: number; mode?: 'hybrid' | 'keyword'; settled?: number; live?: boolean }): ReturnType<Engine['search']> {
    const started = performance.now()
    const mode = input.mode ?? 'hybrid'
    this.calls.push({ query: input.query, mode, ...(input.settled ? { settled: input.settled } : {}), ...(input.live === false ? { live: false as const } : {}) })
    const parsed = parseQuery(input.query, this.vocabulary())
    const semantic = mode === 'hybrid' && this.embedderReady
    const live = input.live !== false
    const connected = this.p2p.peers.some((p) => p.connected)
    await sleep(this.latency(mode, input.query) + (live && connected ? this.peerLatency(mode, input.query) : 0))
    const hits = this.rank(parsed, semantic, live).slice(0, input.limit ?? 50)
    return { hits, tookMs: Math.round(performance.now() - started), keywordOnly: !semantic, query: input.query, parsed, ...(!live && connected ? { unasked: true as const } : {}) }
  }

  private rank(parsed: ParsedQuery, semantic: boolean, live: boolean): SearchHit[] {
    const f = parsed.filters
    const terms = words(parsed.text)
    const related = semantic ? terms.flatMap((t) => RELATED[t] ?? []) : []
    let sourceIds = f.sourceIds ? new Set(f.sourceIds) : null
    if (f.contextIds) {
      const fromContexts = new Set(this.contexts.filter((c) => f.contextIds!.includes(c.id)).flatMap((c) => c.sourceIds))
      sourceIds = sourceIds ? new Set([...sourceIds].filter((id) => fromContexts.has(id))) : fromContexts
    }
    const hits: SearchHit[] = []
    for (const [sourceId, list] of this.items) {
      if (sourceIds && !sourceIds.has(sourceId)) continue
      const remote = sourceId === this.remoteAccount?.id
      // Searched in the copy kept here: its device is away, or was not asked.
      const copied = remote && !(live && this.remoteConnected())
      if (remote && !(this.remoteShared && (!copied || this.remoteListed()))) continue
      const indexedCount = this.sources.get(sourceId)?.indexedCount ?? list.length
      for (let index = 0; index < list.length; index++) {
        const item = list[index]!
        if (f.kinds && !f.kinds.includes(item.kind)) continue
        if (f.exts && !f.exts.includes(item.ext)) continue
        if (f.modified?.from !== undefined && item.mtime < f.modified.from) continue
        if (f.modified?.to !== undefined && item.mtime >= f.modified.to) continue
        if (f.pathContains && ![item.path, ...(item.alsoIn ?? [])].some((p) => p.toLowerCase().includes(f.pathContains!.toLowerCase()))) continue
        const prov = this.provenance(item)
        if (f.includeOffline === false && !prov.online) continue
        if (item.media && terms.length) {
          const found = mediaHit(item.kind, item.media, terms, semantic)
          if (found) {
            hits.push({ itemId: item.id, kind: item.kind, title: item.title, ext: item.ext, size: item.size, mtime: item.mtime, ...found, provenance: prov })
            continue
          }
        }
        const indexed = index < indexedCount
        // Only the subject and the sender of a message are listed here, so nothing else finds it in the copy.
        const scored = copied ? this.score({ ...item, title: [item.title, item.author?.name, item.author?.address].join(' '), body: '' }, terms, [], false) : this.score(item, terms, related, indexed)
        if (!scored) continue
        hits.push({
          itemId: item.id,
          kind: item.kind,
          title: item.title,
          ext: item.ext,
          size: item.size,
          mtime: item.mtime,
          score: scored.score,
          snippet: scored.snippetTerms.length ? snippet(item.body, scored.snippetTerms) : '',
          loc: item.pages && scored.snippetTerms.length ? { page: 1 + (item.id % item.pages), charStart: 0, charEnd: 0 } : null,
          matched: scored.matched,
          ...(scored.snippetTerms.length ? { matchedIn: 'text' as const } : {}),
          ...ofAccount(copied ? { ...item, webLink: undefined } : item),
          provenance: prov,
        })
      }
    }
    hits.sort((a, b) => b.score - a.score || b.mtime - a.mtime)
    return hits
  }

  private score(item: FakeItem, terms: string[], related: string[], indexed: boolean) {
    const recency = 1 - Math.min(1, (this.now - item.mtime) / (720 * DAY))
    if (!terms.length) return { score: recency, matched: ['name' as const], snippetTerms: [] as string[] }
    const titleWords = words(item.title)
    const bodyWords = indexed ? words(item.body) : []
    const hasPrefix = (ws: string[], t: string) => ws.some((w) => w.startsWith(t))
    let score = 0
    let inName = true
    let inBody = true
    for (const t of terms) {
      const n = hasPrefix(titleWords, t)
      const b = hasPrefix(bodyWords, t)
      if (!n) inName = false
      if (!b) inBody = false
      if (!n && !b) {
        inName = inBody = false
        break
      }
      score += (n ? 3 : 0) + (b ? 1 : 0)
    }
    const keywordMatch = score > 0 && terms.every((t) => hasPrefix(titleWords, t) || hasPrefix(bodyWords, t))
    const relatedHits = related.filter((r) => hasPrefix(titleWords, r) || hasPrefix(bodyWords, r))
    if (!keywordMatch && !relatedHits.length) return null
    const matched: SearchHit['matched'] = []
    if (keywordMatch && inName) matched.push('name')
    if (keywordMatch && (inBody || !inName)) matched.push('keyword')
    if (relatedHits.length) matched.push('semantic')
    // Semantic matches add a boost large enough to reorder the keyword list.
    const total = (keywordMatch ? score : 0) + relatedHits.length * 2.5 + recency
    const snippetTerms = keywordMatch && bodyWords.length ? terms : relatedHits.length && bodyWords.length ? relatedHits : []
    return { score: total, matched, snippetTerms }
  }

  // ---------- status ----------

  async status(): Promise<EngineStatus> {
    return this.buildStatus()
  }

  private buildStatus(): EngineStatus {
    const sources: Array<FolderStatus | AccountStatus> = []
    let active = false
    let currentPath: string | null = null
    const stats = { items: 0, indexed: 0, metaOnly: 0, pending: 0, errors: 0, chunks: 0, queued: 0, dbBytes: 0 }
    for (const rt of this.sources.values()) {
      const list = this.items.get(rt.source.id)!
      const volume = this.volumes.get(rt.source.volumeUuid)!
      const total = list.length + rt.scanning
      const pending = total - rt.indexedCount
      let state: SourceStatus['state'] = 'idle'
      if (!volume.online) state = 'offline'
      else if (rt.scanning > 0) state = this.paused ? 'paused' : 'scanning'
      else if (pending > 0) state = this.paused ? 'paused' : 'indexing'
      if ((state === 'indexing' || state === 'scanning') && !active) {
        active = true
        currentPath = `${volume.mountPoint === '/' ? '' : volume.mountPoint}/${rt.source.root}/${list[rt.indexedCount]?.path ?? ''}`
      }
      sources.push({ source: rt.source, volume, items: total, indexed: rt.indexedCount, pending, errors: this.failed.get(rt.source.id)?.length ?? rt.errors, state: this.refused.has(rt.source.id) ? 'error' : state, lastError: this.refused.get(rt.source.id) ?? null, ...(rt.source.id === 1 ? { leftOut: { hidden: { folders: 0, files: 1 }, folder: { folders: 1, files: 0 }, ...(this.datasetRead() ? {} : { dataset: { folders: 1, files: FAKE_DATASET.files } }) } } : {}) })
      stats.items += total
      stats.indexed += rt.indexedCount
      stats.pending += pending
      stats.chunks += rt.indexedCount * 3
    }
    for (const { source, items, signedOut } of this.accounts.values()) {
      sources.push({ source: structuredClone(source), volume: null, items, indexed: items, pending: 0, errors: 0, state: signedOut ? 'error' : 'idle', lastError: signedOut ? REFUSAL : null, ...(signedOut ? { signedOut: true as const } : {}) })
      stats.items += items
      stats.indexed += items
      stats.chunks += items * 3
    }
    stats.queued = stats.pending
    stats.dbBytes = stats.chunks * 3_400
    return {
      sources,
      stats,
      indexing: active && this.reading
        ? { paused: this.paused, active, currentPath: this.reading.path, chunksPerSecond: 0.2, etaSeconds: null, media: this.reading.media }
        : { paused: this.paused, active, currentPath, chunksPerSecond: active ? 180 : 0, etaSeconds: active ? 720 : null, etaLater: active ? this.etaLater : 0 },
      embedder: { modelId: 'fake-embedder-768', ready: this.embedderReady, ...(this.opts.modelDownload && !this.embedderReady ? { download: this.opts.modelDownload } : {}) },
      ...this.mediaStatus(),
      version: VERSION,
      ...(this.diskEncrypted === undefined ? {} : { diskEncrypted: this.diskEncrypted }),
      sandbox: this.sandbox,
      ...(this.latest ? { update: { ...this.latest, ...(this.autoUpdate && !this.opts.packaged ? { auto: true as const } : {}), ...(this.opts.packaged ? { packaged: true as const } : {}), ...(this.later === this.latest.version ? { later: true as const } : {}) } } : {}),
      ...(this.updated ? { updated: { version: this.updated, url: `https://github.com/somus/trove/releases/tag/v${this.updated}` } } : {}),
    }
  }

  /**
   * What reads pictures, recordings and videos, and what writes down what is said, as far as it has come: null when
   * all of it is here. `received` counts the shared encoder first and the speech model after it, as the real engine
   * fetches them; `error` stands for a download that keeps failing.
   */
  mediaDownload: { received: number; error?: string } | null = null

  /** The sources the system does not let be read, and what the engine says of each. */
  private readonly refused = new Map<number, string>()

  setRefused(id: number, error: string | null) {
    if (error) this.refused.set(id, error)
    else this.refused.delete(id)
    this.emitStatus()
  }

  setMediaDownload(download: { received: number; error?: string } | null) {
    this.mediaDownload = download
    this.emitStatus()
  }

  private mediaStatus(): Pick<EngineStatus, 'pictures' | 'audio' | 'video' | 'transcripts'> {
    const on = indexingInForce(this.indexing)
    const d = this.mediaDownload
    const encoder = on.pictures || on.audio || on.video
    const fetched = { encoder: !d || !encoder ? ENCODER_BYTES : Math.min(d.received, ENCODER_BYTES), speech: !d ? SPEECH_BYTES : encoder ? Math.max(0, d.received - ENCODER_BYTES) : d.received }
    const state = (wanted: boolean, received: number, total: number): MediaStatus =>
      !wanted ? { state: 'off' } : received >= total ? { state: 'ready' } : { state: 'downloading', received, total, ...(d?.error ? { error: d.error } : {}) }
    return {
      pictures: state(on.pictures, fetched.encoder, ENCODER_BYTES),
      audio: state(on.audio, fetched.encoder, ENCODER_BYTES),
      video: state(on.video, fetched.encoder, ENCODER_BYTES),
      transcripts: state(on.transcripts, Math.min(fetched.speech, SPEECH_BYTES), SPEECH_BYTES),
    }
  }

  /** Advance the indexing simulation by one step. */
  tick() {
    if (this.paused) return
    const rate = this.opts.indexRate ?? 40
    for (const rt of this.sources.values()) {
      const volume = this.volumes.get(rt.source.volumeUuid)!
      if (!volume.online) continue
      if (rt.scanning > 0) {
        const n = Math.min(rt.scanning, rate * 3)
        rt.scanning -= n
        return this.emitStatus()
      }
      const total = this.items.get(rt.source.id)!.length
      if (rt.indexedCount < total) {
        rt.indexedCount = Math.min(total, rt.indexedCount + rate)
        return this.emitStatus()
      }
    }
  }

  private ensureTimer() {
    if (this.timer || this.closed || !this.opts.simulate) return
    this.timer = setInterval(() => {
      this.tick()
      if (!this.buildStatus().indexing.active && this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
    }, 250)
    this.timer.unref?.()
  }

  private emitStatus() {
    const status = this.buildStatus()
    for (const l of this.listeners) l({ type: 'status', status })
  }

  subscribe(listener: (e: EngineEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // ---------- management ----------

  async addSource(input: { plugin: string; name?: string; fields: Record<string, unknown> }): Promise<Source> {
    if (input.plugin !== 'folder') return this.addAccount(input)
    await sleep(this.opts.simulate ? 80 : 0)
    const path = String(input.fields.folder).replace(/\/+$/, '')
    const work = this.volumes.get('vol-work')!
    const onWork = work.mountPoint && path.startsWith(`${work.mountPoint}/`)
    const volumeUuid = onWork ? 'vol-work' : 'vol-mac'
    const root = onWork ? path.slice(work.mountPoint!.length + 1) : path.replace(/^\//, '')
    const name = input.name ?? path.split('/').pop() ?? path
    if ([...this.sources.values()].some((s) => s.source.volumeUuid === volumeUuid && s.source.root === root)) {
      throw new Error(`${name} is already a source`)
    }
    const rt = this.createSource(name, volumeUuid, root)
    rt.source.config.settings.includeCode = input.fields.includeCode === true
    rt.source.config.settings.exclude = Array.isArray(input.fields.exclude) ? (input.fields.exclude as string[]) : []
    rt.source.createdAt = this.now
    this.generateItems(rt.source, 240, ['', 'Notes', 'Archive'])
    rt.scanning = 240
    this.emitStatus()
    this.ensureTimer()
    return rt.source
  }

  async removeSource(input: { id: number }): Promise<void> {
    if (!this.sources.delete(input.id) && !this.accounts.delete(input.id)) throw new Error(`no source ${input.id}`)
    this.items.delete(input.id)
    this.contexts = this.contexts.map((c) => ({ ...c, sourceIds: c.sourceIds.filter((id) => id !== input.id) }))
    this.emitStatus()
  }

  async rescanSource(input: { id: number }): Promise<void> {
    const rt = this.sources.get(input.id)
    if (this.accounts.has(input.id)) return void this.rescanned.push(input.id)
    if (!rt) throw new Error(`no source ${input.id}`)
    if (!this.volumes.get(rt.source.volumeUuid)!.online) throw new Error(`${rt.source.name} is offline`)
    rt.indexedCount = 0
    this.emitStatus()
    this.ensureTimer()
  }

  /** The kinds of account there are: a test adds one of its own. */
  kinds: Manifest[] = [MAIL]
  /** The accounts asked to be indexed again. */
  readonly rescanned: number[] = []
  /** Set by a test for the mail server to take its time: a sign-in then waits for it. */
  signInWaits: Promise<void> | null = null

  async accountKinds(): Promise<Manifest[]> {
    return this.kinds
  }

  /** What the real engine does before it stores anything: checks the fields and signs in. */
  private async signIn(plugin: string, given: Record<string, unknown>) {
    const kind = this.kinds.find((k) => k.id === plugin)
    if (!kind) throw new Error(`this build has no plugin named ${plugin}`)
    const { settings, secrets } = readFields(kind, given)
    await this.signInWaits
    if (secrets.password === REFUSED_PASSWORD) throw new Error(REFUSAL)
    return settings
  }

  private accountOf(id: number): AccountRuntime {
    const rt = this.accounts.get(id)
    if (!rt) throw new Error(`no account ${id}`)
    return rt
  }

  private async addAccount(input: { plugin: string; name?: string; fields: Record<string, unknown> }): Promise<AccountStatus['source']> {
    const settings = await this.signIn(input.plugin, input.fields)
    const same = [...this.accounts.values()].find((a) => JSON.stringify(a.source.config.settings) === JSON.stringify(settings))
    if (same) throw new Error(`${same.source.name} is already added`)
    const { source } = this.createAccount(input.name ?? String(settings.user), settings, 860)
    source.plugin = input.plugin
    this.emitStatus()
    return structuredClone(source)
  }

  async getAccount(input: { id: number }): Promise<AccountDetails> {
    const { source, signedOut } = this.accountOf(input.id)
    return { source: structuredClone(source), collections: MAILBOXES.map((c) => ({ ...c, read: source.config.collections[c.id] ?? !c.offByDefault })), signedOut, complete: true, error: signedOut ? REFUSAL : null, syncedAt: this.now }
  }

  async updateAccount(input: { id: number; collections?: Record<string, boolean>; fields?: Record<string, unknown> }): Promise<void> {
    const rt = this.accountOf(input.id)
    if (input.fields) {
      rt.source.config.settings = await this.signIn(rt.source.plugin, { ...rt.source.config.settings, ...input.fields })
      rt.signedOut = false
    }
    Object.assign(rt.source.config.collections, input.collections)
    this.emitStatus()
  }

  getAccountFile: Engine['getAccountFile'] = async (input) => {
    const item = this.itemOf(input.itemId)
    if (!item?.externalId || item.kind === 'message') throw new Error(`no file of an account with id ${input.itemId}`)
    return { path: `/data/opened/${item.sourceId}/${item.id}/${item.title}`, size: item.size }
  }

  async listContexts(): Promise<Context[]> {
    return this.contexts.map((c) => ({ ...c, sourceIds: [...c.sourceIds] }))
  }

  async saveContext(input: { id?: number; name: string; sourceIds: number[] }): Promise<Context> {
    const name = input.name.trim()
    if (!name) throw new Error('A context needs a name')
    if (this.contexts.some((c) => c.name.toLowerCase() === name.toLowerCase() && c.id !== input.id)) {
      throw new Error(`A context named ${name} already exists`)
    }
    const ctx: Context = { id: input.id ?? this.nextContextId++, name, sourceIds: [...input.sourceIds] }
    this.contexts = [...this.contexts.filter((c) => c.id !== ctx.id), ctx]
    return ctx
  }

  async removeContext(input: { id: number }): Promise<void> {
    this.contexts = this.contexts.filter((c) => c.id !== input.id)
  }

  private historyOn = true
  private opens = 0

  /** The items opened, newest first, each once. */
  private recent: number[] = []
  /** The queries they were opened from, newest first, each once. */
  private searches: string[] = []

  async recordOpen(input?: { query: string; itemId: number; rank: number }): Promise<void> {
    if (!this.historyOn) return
    this.opens++
    if (!input) return
    this.recent = [input.itemId, ...this.recent.filter((id) => id !== input.itemId)]
    const query = input.query.trim()
    if (query) this.searches = [query, ...this.searches.filter((q) => q.toLowerCase() !== query.toLowerCase())]
  }

  async recentSearches(input: { limit?: number }): Promise<string[]> {
    return this.historyOn ? this.searches.slice(0, input.limit ?? 8) : []
  }

  async recentOpens(input: { limit?: number }): Promise<SearchHit[]> {
    if (!this.historyOn) return []
    const all = [...this.items.values()].flat()
    return this.recent.slice(0, input.limit ?? 8).flatMap((id) => {
      const item = all.find((i) => i.id === id)
      return item ? [{ itemId: id, kind: item.kind, title: item.title, ext: item.ext, size: item.size, mtime: item.mtime, score: 0, snippet: '', loc: null, matched: [], ...ofAccount(item), provenance: this.provenance(item) }] : []
    })
  }

  private checkUpdates = true
  private latest: { version: string; url: string } | null = null
  private checkedAt: number | undefined

  private autoUpdate = true
  private later: string | undefined
  private updated: string | undefined
  /** What the panel said of being on screen, in order. */
  readonly panel: boolean[] = []

  async updates(input: { check?: boolean; auto?: boolean; now?: boolean; later?: string; seen?: true; panel?: boolean; window?: string }): Promise<UpdateStatus> {
    if (input.check !== undefined) this.checkUpdates = input.check
    if (input.panel !== undefined) this.panel.push(input.panel)
    if (input.auto !== undefined) this.autoUpdate = input.auto
    if (input.later !== undefined) this.later = input.later
    if (input.seen) this.updated = undefined
    if (input.auto !== undefined || input.later !== undefined || input.seen) for (const l of this.listeners) l({ type: 'status', status: await this.status() })
    if (input.now) {
      this.checkedAt = this.now
      this.latest = this.opts.update ? { version: this.opts.update, url: `https://github.com/somus/trove/releases/tag/v${this.opts.update}` } : null
      for (const l of this.listeners) l({ type: 'status', status: await this.status() })
    }
    return { check: this.checkUpdates, auto: this.autoUpdate, ...(this.opts.packaged ? { packaged: true as const } : {}), current: VERSION, ...(this.latest ? { latest: this.latest } : {}), ...(this.checkedAt ? { checkedAt: this.checkedAt } : {}) }
  }

  /** What was given out, newest first: empty unless a test or a preview fills it. */
  givenOut: Given[] = []

  async given(input: { limit?: number; clear?: boolean }): Promise<Given[]> {
    if (input.clear) this.givenOut = []
    return this.givenOut.slice(0, input.limit ?? 50)
  }

  async recordGiven(): Promise<void> {}

  async history(input: { enabled?: boolean; clear?: boolean }): Promise<{ enabled: boolean; opens: number }> {
    if (input.enabled !== undefined) this.historyOn = input.enabled
    if (input.clear) {
      this.opens = 0
      this.recent = []
      this.searches = []
    }
    return { enabled: this.historyOn, opens: this.opens }
  }

  indexing: IndexingSettings = {}
  async getIndexing() {
    return { set: this.indexing, inForce: indexingInForce(this.indexing) }
  }
  async setIndexing(input: IndexingSettings) {
    this.indexing = input
    this.emitStatus()
  }
  /** What agents may do and reach: as it is before anything is changed. */
  mcp: McpSettings = { enabled: false }
  /** What the copied command needs in its environment: empty unless a test has Trove in another data folder. */
  mcpEnv: Record<string, string> = {}
  async getMcp() {
    return { settings: structuredClone(this.mcp), command: ['/Applications/Trove.app/Contents/MacOS/trove', 'mcp'], env: this.mcpEnv }
  }
  async setMcp(input: McpChange) {
    checkMcpChange(input, (await this.status()).sources.map((s) => s.source))
    this.mcp = withMcpChange(this.mcp, input)
  }
  async setSourceIgnore(input: { id: number; patterns: string[] }) {
    const s = this.sources.get(input.id)
    if (s) s.source.config.settings.exclude = input.patterns
    this.emitStatus()
  }
  async setSourceReadAnyway(input: { id: number; folders: string[] }) {
    const s = this.sources.get(input.id)
    if (s) s.source.config.settings.readAnyway = input.folders
    this.emitStatus()
  }
  /** Source 1 holds a folder that looks like a dataset, until it is read anyway. */
  private datasetRead() {
    const source = this.sources.get(1)?.source
    return source ? folderRules(source).readAnyway.includes(FAKE_DATASET.path) : false
  }
  async listSkipped(input: { sourceId: number }): Promise<Array<{ path: string; folder: boolean; why: SkipReason; files?: number }>> {
    const dataset = input.sourceId === 1 && !this.datasetRead() ? [{ path: FAKE_DATASET.path, folder: true, why: 'dataset' as const, files: FAKE_DATASET.files }] : []
    return [...dataset, { path: 'node_modules', folder: true, why: 'folder' }, { path: '.env', folder: false, why: 'hidden' }]
  }
  /** Files of each source that could not be read, with why; counted as the source's errors. */
  failed = new Map<number, Array<{ path: string; error: string }>>()
  async listFailed(input: { sourceId: number; limit?: number }) {
    return (this.failed.get(input.sourceId) ?? []).slice(0, input.limit ?? 200)
  }
  /** A recording or video being read, as the real engine reports it: its path and how far into it. */
  reading: { path: string; media: MediaProgress } | null = null
  setReading(reading: { path: string; media: MediaProgress } | null) {
    this.reading = reading
    this.emitStatus()
  }
  /** Recordings and videos waiting, which the estimate leaves out. */
  etaLater = 0
  setEtaLater(n: number) {
    this.etaLater = n
    this.emitStatus()
  }
  async setPaused(input: { paused: boolean }): Promise<void> {
    this.paused = input.paused
    this.emitStatus()
    if (!input.paused) this.ensureTimer()
  }

  async warm() {}
  /** The device group, as far as the UI needs it: tests and the dev app set these directly. */
  p2p: P2pStatus = { enabled: false, id: null, name: 'This Mac', relay: true, address: null, addressFound: false, addressOff: false, sharedSourceIds: [], catalogAccountIds: [], keepText: false, recovery: false, founder: false, joining: null, asking: null, waiting: [], transfers: [], peers: [] }
  async p2pStatus() {
    return structuredClone(this.p2p)
  }
  async peerInvite() {
    // The device that makes the first invite creates the group.
    Object.assign(this.p2p, { enabled: true, id: 'self', founder: this.p2p.founder || !this.p2p.enabled })
    return { invite: 'trove2.fake-invite', expiresAt: Math.floor(Date.now() / 1000) + 600 }
  }
  /** Whether the disk is encrypted, as the status says it; undefined where the system does not say. */
  diskEncrypted: boolean | undefined = true
  /** Whether the programs that read files run in a sandbox. */
  sandbox: 'on' | 'install' | 'none' = 'on'
  setSandbox(state: 'on' | 'install' | 'none') {
    this.sandbox = state
    this.emitStatus()
  }
  /** Says so to whoever shows the status. */
  setDiskEncrypted(is: boolean | undefined) {
    this.diskEncrypted = is
    this.emitStatus()
  }
  /** Set by a test for the other device's user to take their time: `peerJoin` then waits for `letIn`. */
  joinWaits = false
  /** Answers the join that waits, as the user of the other device would. */
  letIn: (allow: boolean) => void = () => {}
  async peerJoin(input: { invite: string }) {
    if (!input.invite.startsWith('trove')) throw new Error('that is not a trove invite')
    if (this.joinWaits) {
      Object.assign(this.p2p, { enabled: true, id: 'self', joining: { name: 'Studio Mac', code: '482 915' } })
      const allowed = await new Promise<boolean | null>((done) => (this.letIn = done))
      Object.assign(this.p2p, { enabled: false, id: null, joining: null })
      if (!allowed) throw new Error(allowed === null ? 'stopped waiting to join' : 'the other device did not allow this one')
    }
    Object.assign(this.p2p, { enabled: true, id: 'self', peers: [{ id: 'dev-a', name: 'Studio Mac', connected: true, path: 'direct', version: '0.3.10', added: [], older: false, newer: false, accounts: [], files: 0, sources: [] }] })
    return { id: 'dev-a', name: 'Studio Mac' }
  }
  async peerJoinCancel() {
    ;(this.letIn as (allow: boolean | null) => void)(null)
  }
  async peerAnswer(input: { id: string; approve: boolean }) {
    const ask = this.p2p.asking
    if (!ask || ask.id !== input.id) throw new Error('no device is asking to join')
    this.p2p.asking = null
    if (input.approve) this.p2p.peers.push({ id: ask.id, name: ask.name, connected: true, path: 'direct', version: null, added: [], older: false, newer: false, accounts: [], files: 0, sources: [] })
  }
  async removePeer(input: { id: string; code?: string; withAdded?: string[] }) {
    if (this.p2p.recovery && input.code !== 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA') throw new Error('that is not the recovery code of this group')
    const out = [input.id, ...(input.withAdded ?? [])]
    this.p2p.peers = this.p2p.peers.filter((p) => !out.includes(p.id))
  }
  async peerRecovery() {
    if (!this.p2p.founder) throw new Error('only the device that created the group can turn the recovery code on')
    if (this.p2p.recovery) throw new Error('this group already has a recovery code')
    this.p2p.recovery = true
    return { code: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' }
  }
  async leaveGroup() {
    Object.assign(this.p2p, { enabled: false, id: null, founder: false, recovery: false, peers: [], waiting: [], transfers: [] })
  }
  /** The address this device has on a tailnet, which `auto` finds. */
  tailnet: string | null = null
  async setPeerAddress(input: { address: string | null }) {
    const typed = input.address !== null && input.address !== 'auto'
    const address = typed ? input.address : input.address === 'auto' ? this.tailnet : null
    Object.assign(this.p2p, { address, addressFound: !typed && address !== null, addressOff: input.address === null })
  }
  async setShared(input: { sourceIds: number[]; catalogAccountIds?: number[] }) {
    const wrong = (input.catalogAccountIds ?? []).filter((id) => !this.accounts.has(id) || !input.sourceIds.includes(id))
    if (wrong.length) throw new Error(`not a shared account: ${wrong.join(', ')}`)
    const before = this.listed()
    this.p2p.sharedSourceIds = input.sourceIds
    this.p2p.catalogAccountIds = (input.catalogAccountIds ?? this.p2p.catalogAccountIds).filter((id) => input.sourceIds.includes(id))
    // A connected device drops its copy at once; one that is away has what was listed until then.
    const now = this.listed()
    for (const p of this.p2p.peers) {
      if (p.connected) continue
      const has = new Map([...(p.copies ?? []), ...before.map((id) => ({ id, sure: true }))].map((c) => [c.id, c]))
      p.copies = [...has.values()].filter((c) => !now.includes(c.id))
    }
  }
  /** What the other devices have a copy of: the shared folders, and the accounts chosen for it. */
  private listed() {
    return this.p2p.sharedSourceIds.filter((id) => !this.accounts.has(id) || this.p2p.catalogAccountIds.includes(id))
  }
  /** Another device of the group goes away, or comes back and drops what is no longer shared. */
  setConnected(name: string, connected: boolean) {
    const peer = this.p2p.peers.find((p) => p.name === name)!
    Object.assign(peer, { connected, path: connected ? 'direct' : null })
    if (connected) delete peer.copies
  }
  async cancelRemoteFile(input: { device: string; itemId: number }) {
    const other = (x: { device: string; itemId: number }) => x.device !== input.device || x.itemId !== input.itemId
    this.p2p.waiting = this.p2p.waiting.filter(other)
    this.p2p.transfers = this.p2p.transfers.filter(other)
  }
  async setKeepText() {}
  async getRemoteText(): Promise<{ title: string; text: string; truncated: boolean }> {
    throw new Error('not connected')
  }
  /** Whether the other device still shares its account: a test turns it off after a search. */
  remoteShared = true
  private remoteConnected() {
    return this.p2p.peers.some((p) => p.id === this.remoteAccount?.device.id && p.connected)
  }
  /** Whether the other device lists its account here, to be found while it is away. */
  private remoteListed() {
    return this.p2p.peers.some((p) => p.accounts.some((a) => a.id === this.remoteAccount?.id && a.files > 0))
  }
  /** The other device goes away after it listed its account here. */
  remoteLeaves() {
    const peer = this.p2p.peers.find((p) => p.id === this.remoteAccount!.device.id)!
    const files = this.items.get(this.remoteAccount!.id)!.length
    Object.assign(peer, { connected: false, path: null, accounts: [{ id: this.remoteAccount!.id, name: this.remoteAccount!.name, files }] })
  }
  /** An item of the other device's account, as that device looks it up. */
  private remoteItem(input: { device: string; itemId: number }): FakeItem {
    const item = this.remoteAccount?.device.id === input.device && this.remoteShared ? this.items.get(this.remoteAccount.id)!.find((i) => i.id === input.itemId) : undefined
    if (!item) throw new Error('no such file')
    return item
  }
  getRemoteFile: Engine['getRemoteFile'] = async (input) => {
    if (!this.remoteConnected()) {
      this.p2p.waiting.push({ device: input.device, itemId: input.itemId, name: input.name ?? `item ${input.itemId}`, dir: null, at: this.now })
      return { queued: true }
    }
    const item = this.remoteItem(input)
    if (item.kind === 'message') throw new Error('no such file')
    return { queued: false, path: `/Users/sam/Downloads/${item.title}`, size: item.size }
  }

  /** Whether a picture was kept of the files that are away: tests turn it off for a drive indexed before pictures were kept. */
  keptPictures = true
  /** Pictures and videos show a small picture, one of two so that a screen of them is not all the same, and a PDF its page; everything else keeps its icon. */
  thumbnail: Engine['thumbnail'] = async (input) => {
    const item = [...this.items.values()].flat().find((i) => i.id === input.itemId)
    const path = item?.kind === 'pdf' ? PAGE : input.itemId % 3 ? PHOTO : PICTURE
    const away = item && (input.device !== undefined || !this.provenance(item).online)
    // A PDF that is here shows its page; none is kept of one that is away.
    const shown = item && (item.kind === 'pdf' ? !away : (item.kind === 'image' || item.kind === 'video') && (!away || this.keptPictures))
    return shown && existsSync(path) ? { path } : null
  }

  async getItemText(input: { itemId: number; maxChars?: number }) {
    const item = this.itemOf(input.itemId)
    if (!item) throw new Error(`no item ${input.itemId}`)
    const max = input.maxChars ?? 20_000
    return { item: plain(item), provenance: this.provenance(item), text: item.body.slice(0, max), truncated: item.body.length > max }
  }

  private itemOf(id: number): FakeItem | undefined {
    return [...this.items.values()].flat().find((i) => i.id === id && i.sourceId !== this.remoteAccount?.id)
  }

  getMessage: Engine['getMessage'] = async (input) => {
    const asked = this.itemOf(input.itemId)
    const item = asked?.parentId ? this.itemOf(asked.parentId) : asked
    if (item?.kind !== 'message') throw new Error(`no message with id ${input.itemId}`)
    const read = await this.getItemText({ ...input, itemId: item.id })
    const attachments = this.items.get(item.sourceId)!.filter((i) => i.parentId === item.id).map(plain)
    // What a message quotes is not part of what is searched: it is given only when asked for.
    return { ...read, ...(input.quoted && item.quoted ? { quoted: item.quoted } : {}), recipients: item.recipients ?? [], alsoIn: item.alsoIn ?? [], attachments, ...(item.webLink ? { webLink: item.webLink } : {}) }
  }

  getRemoteMessage: Engine['getRemoteMessage'] = async (input) => {
    if (!this.remoteConnected()) throw new Error('that device is not connected')
    const asked = this.remoteItem(input)
    const item = asked.parentId ? this.remoteItem({ ...input, itemId: asked.parentId }) : asked
    const attachments = this.items.get(item.sourceId)!.filter((i) => i.parentId === item.id)
    return {
      itemId: item.id, title: item.title, mtime: item.mtime, ...ofAccount(item), text: item.body, truncated: false, ...(input.quoted && item.quoted ? { quoted: item.quoted } : {}), recipients: item.recipients ?? [],
      attachments: attachments.map(({ id, title, ext, kind, size }) => ({ itemId: id, title, ext, kind, size })),
      device: this.remoteAccount!.device,
    }
  }

  /** Mount or unmount a volume (dev and tests). */
  setVolumeOnline(uuid: string, online: boolean) {
    const v = this.volumes.get(uuid)
    if (!v) return
    const mountPoint = online ? (v.mountPoint ?? `/Volumes/${v.name}`) : null
    const next = { ...v, online, mountPoint, lastSeenAt: this.now }
    this.volumes.set(uuid, next)
    for (const l of this.listeners) l({ type: 'volume', volume: next })
    this.emitStatus()
  }

  async shutdown(): Promise<void> {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.listeners.clear()
  }
}

/** What a result of an account has beside what every result has. */
const ofAccount = (item: FakeItem): Pick<SearchHit, 'author' | 'link' | 'webLink'> => ({ ...(item.author ? { author: item.author } : {}), ...(item.link ? { link: item.link } : {}), ...(item.webLink ? { webLink: item.webLink } : {}) })

/** Window of the body around the first match, with matched words wrapped in \u0001 ... \u0002. */
function snippet(body: string, terms: string[]): string {
  const lower = body.toLowerCase()
  let at = -1
  for (const t of terms) {
    const m = new RegExp(`(^|[^\\p{L}\\p{N}])${escape(t)}`, 'u').exec(lower)
    if (m && (at < 0 || m.index < at)) at = m.index + m[1]!.length
  }
  const start = at < 40 ? 0 : body.lastIndexOf(' ', at - 30) + 1
  let text = body.slice(start, start + 140)
  if (start + 140 < body.length) text = `${text.slice(0, text.lastIndexOf(' '))}…`
  if (start > 0) text = `…${text}`
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${terms.map(escape).join('|')})[\\p{L}\\p{N}]*`, 'giu')
  return text.replace(re, (m) => `\u0001${m}\u0002`)
}

/** A picture, recording or video found by what it shows, how it sounds or the words in it, as the real engine returns it. */
function mediaHit(kind: ItemKind, found: FakeMedia['found'], terms: string[], semantic: boolean): Pick<SearchHit, 'score' | 'snippet' | 'loc' | 'matched' | 'matchedIn'> | null {
  const said = found.words ? words(found.words) : []
  const inWords = terms.some((t) => said.some((w) => w.startsWith(t)))
  // What a picture shows and how a recording sounds are compared by the model: not without it.
  if (!inWords && !(semantic && terms.some((t) => found.about.includes(t)))) return null
  const text = inWords ? snippet(found.words!, terms) : ''
  return {
    score: inWords ? 9 : 8,
    snippet: found.second === undefined ? text : `at ${clock(found.second)}${text ? `: ${text}` : ''}`,
    loc: found.second === undefined ? null : { charStart: 0, charEnd: 0, second: found.second },
    matched: inWords ? ['keyword', 'semantic'] : ['semantic'],
    matchedIn: inWords ? 'text' : kind === 'audio' ? 'sound' : 'picture',
  }
}

/** An engine whose filters matched nothing in full, so it searched for the words, as the real one does. */
export function droppingEngine(labels: string[], opts: FakeEngineOptions = { now: 1_795_521_600, latency: { keyword: 0, hybrid: 0 } }) {
  const engine = new FakeEngine(opts)
  const search = engine.search.bind(engine)
  engine.search = async (input) => {
    const found = await search({ ...input, query: 'budget' })
    const dropped = labels.map((label) => ({ kind: 'kind' as const, label, raw: label, start: 0, end: 0 }))
    return { ...found, query: input.query, parsed: { text: input.query, filters: {}, chips: [], dropped } }
  }
  return engine
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
