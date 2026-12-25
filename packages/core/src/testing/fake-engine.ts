// In-memory Engine for tests of the RPC layer, the CLI and the MCP server.

import { parseQuery } from '../query/index.ts'
import { narrowFilters, scopedVocabulary } from '../search/filters.ts'
import { type IndexingSettings, type McpSettings, checkMcpChange, indexingInForce, withMcpChange } from '../settings.ts'
import type { Context, Engine, EngineEvent, EngineStatus, FolderSource, Given, Item, Provenance, SearchHit, Source, SourceStatus, Volume } from '../types.ts'
import type { Manifest } from '../source/plugin.ts'

export interface FakeEngine extends Engine {
  /** Every call as [method, input]. */
  calls: Array<[string, unknown]>
  emit(e: EngineEvent): void
  listenerCount(): number
  shutdownCalled: boolean
  /** What `given` answers. */
  givenOut: Given[]
  /** What the MCP server recorded as given. Not among `calls`, whose last is the call a tool made for its answer. */
  recorded: unknown[]
  indexing: IndexingSettings
  mcp: McpSettings
}

const volume: Volume = {
  uuid: 'VOL-1',
  name: 'Macintosh HD',
  mountPoint: '/',
  isExternal: false,
  isRemovable: false,
  fsType: 'apfs',
  online: true,
  lastSeenAt: 1_790_000_000,
}
const backup: Volume = { ...volume, uuid: 'VOL-2', name: 'Backup', mountPoint: null, isExternal: true, online: false }

const ACCOUNT: Source = { id: 9, plugin: 'imap', volumeUuid: null, root: null, name: 'me@example.org', enabled: true, createdAt: 1_780_000_000, config: { settings: { host: 'imap.example.org', port: 993, user: 'me@example.org' }, collections: {} } }
/** The one kind of account the fake reads. */
const MAIL: Manifest = {
  id: 'imap',
  name: 'Mail (IMAP)',
  api: 1,
  fields: [
    { key: 'host', type: 'text', label: 'Server' },
    { key: 'port', type: 'number', label: 'Port', default: 993 },
    { key: 'user', type: 'text', label: 'User name' },
    { key: 'password', type: 'secret', label: 'Password or app password' },
    { key: 'link', type: 'text', label: 'Webmail link to a message', optional: true },
  ],
  presets: [{ id: 'gmail', name: 'Gmail', values: { host: 'imap.gmail.com', port: 993, link: 'https://mail.google.com/{messageId}' } }],
  watches: true,
}

function source(id: number, name: string, vol: Volume, root: string): FolderSource {
  return { id, plugin: 'folder', name, volumeUuid: vol.uuid, root, enabled: true, config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} }, createdAt: 1_780_000_000 }
}

function item(id: number, sourceId: number, path: string, mtime: number): Item {
  const title = path.split('/').pop()!
  return {
    id,
    sourceId,
    kind: 'pdf',
    path,
    title,
    ext: 'pdf',
    size: 1000 * id,
    mtime,
    birthtime: null,
    inode: id,
    contentHash: new Uint8Array([id, 0, 255, 128]),
    state: 'indexed',
    error: null,
    externalId: null,
    version: null,
    parentId: null,
    author: null,
    link: null,
    indexedAt: mtime,
  }
}

/** `account`: there is also a mail account, source 9, holding one message. */
export function createFakeEngine(opts: { account?: boolean } = {}): FakeEngine {
  const sources: Source[] = [
    source(1, 'Documents', volume, 'Users/me/Documents'),
    source(2, 'NGO Drive', volume, 'Users/me/NGO'),
    source(3, 'Old Backup', backup, 'Archive'),
    ...(opts.account ? [ACCOUNT] : []),
  ]
  const volumes = new Map([volume, backup].map((v) => [v.uuid, v]))
  let contexts: Context[] = [{ id: 10, name: 'NGO', sourceIds: [2] }]
  const items = [
    item(100, 1, 'tax/2026 budget.pdf', 1_773_446_400), // 14 Mar 2026
    item(200, 2, 'grants/budget plan.pdf', 1_773_446_400),
    item(300, 3, 'old/budget 2019.pdf', 1_560_000_000),
    ...(opts.account ? [{ ...item(900, 9, 'Inbox/Re: budget for the offsite', 1_773_446_400), kind: 'message' as const, ext: '', inode: null, externalId: 'm1', version: '1', author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:m1' }] : []),
  ]
  const listeners = new Set<(e: EngineEvent) => void>()
  let paused = false

  const provenance = (it: Item): Provenance => {
    const s = sources.find((x) => x.id === it.sourceId)!
    const folder = it.path.includes('/') ? it.path.slice(0, it.path.lastIndexOf('/')) : ''
    if (s.volumeUuid === null) return { sourceId: s.id, sourceName: s.name, volumeUuid: '', volumeName: '', online: true, folder, absolutePath: null }
    const v = volumes.get(s.volumeUuid)!
    return {
      sourceId: s.id,
      sourceName: s.name,
      volumeUuid: v.uuid,
      volumeName: v.name,
      online: v.online,
      folder,
      absolutePath: v.online ? `/${s.root}/${it.path}` : null,
    }
  }

  const status = (): EngineStatus => ({
    sources: sources.map(
      (s): SourceStatus => ({
        ...(s.volumeUuid !== null ? { source: s, volume: volumes.get(s.volumeUuid)! } : { source: s, volume: null }),
        items: items.filter((i) => i.sourceId === s.id).length,
        indexed: items.filter((i) => i.sourceId === s.id).length,
        metaOnly: 0,
        pending: 0,
        errors: 0,
        state: s.volumeUuid === null || volumes.get(s.volumeUuid)!.online ? 'idle' : 'offline',
        lastError: null,
      }),
    ),
    stats: { items: items.length, indexed: items.length, metaOnly: 0, pending: 0, errors: 0, chunks: 9, queued: 0, dbBytes: 4096 },
    indexing: { paused, active: false, currentPath: null, chunksPerSecond: 0, etaSeconds: null },
    embedder: { modelId: 'fake-model', ready: true },
    version: '0.0.1-test',
  })

  const engine: FakeEngine = {
    calls: [],
    shutdownCalled: false,
    givenOut: [],
    recorded: [],
    indexing: {},
    mcp: { enabled: false },
    emit: (e) => listeners.forEach((l) => l(e)),
    listenerCount: () => listeners.size,

    async search(input) {
      engine.calls.push(['search', input])
      if (input.query === 'boom') throw new Error('search exploded: boom')
      const names = sources.map((s) => ({ id: s.id, name: s.name }))
      const vocab = input.scopeVocabulary ? scopedVocabulary(input.filters, names, contexts) : scopedVocabulary(undefined, names, contexts)
      const parsed = parseQuery(input.query, { ...vocab, now: 1_795_000_000, timeZone: 'UTC' })
      const filters = narrowFilters(parsed.filters, input.filters, contexts)
      const allowed = filters.sourceIds || filters.contextIds
        ? new Set([
            ...(filters.sourceIds ?? []),
            ...contexts.filter((c) => filters.contextIds?.includes(c.id)).flatMap((c) => c.sourceIds),
          ])
        : null
      const words = parsed.text.toLowerCase().split(/\s+/).filter(Boolean)
      const hits: SearchHit[] = items
        .filter((it) => !allowed || allowed.has(it.sourceId))
        .filter((it) => words.every((w) => it.path.toLowerCase().includes(w)))
        .slice(0, input.limit ?? 20)
        .map((it, i) => ({
          itemId: it.id,
          kind: it.kind,
          title: it.title,
          ext: it.ext,
          size: it.size,
          mtime: it.mtime,
          score: 1 / (i + 1),
          snippet: `the \u0001budget\u0002 for ${it.title}`,
          loc: { page: 1, charStart: 0, charEnd: 20 },
          matched: ['keyword'],
          ...(it.author ? { author: it.author } : {}),
          ...(it.link ? { link: it.link } : {}),
          provenance: provenance(it),
        }))
      return { hits, tookMs: 3, keywordOnly: input.mode === 'keyword', query: input.query, parsed }
    },
    async status() {
      engine.calls.push(['status', undefined])
      return status()
    },
    async removeSource(input) {
      engine.calls.push(['removeSource', input])
      const i = sources.findIndex((s) => s.id === input.id)
      if (i < 0) throw new Error(`no source with id ${input.id}`)
      sources.splice(i, 1)
    },
    async rescanSource(input) {
      engine.calls.push(['rescanSource', input])
    },
    async accountKinds() {
      engine.calls.push(['accountKinds', undefined])
      return [MAIL]
    },
    async addSource(input) {
      engine.calls.push(['addSource', input])
      if (input.plugin === 'folder') {
        const path = String(input.fields.folder)
        const s = source(sources.length + 1, input.name ?? path.split('/').pop()!, volume, path.slice(1))
        s.config.settings.includeCode = input.fields.includeCode === true
        sources.push(s)
        return s
      }
      if (input.plugin !== MAIL.id) throw new Error(`this build has no plugin named ${input.plugin}`)
      if (input.fields.password === 'wrong') throw new Error('the sign-in was refused')
      return { id: 9, plugin: MAIL.id, volumeUuid: null, root: null, name: input.name ?? String(input.fields.user), enabled: true, createdAt: 1_780_000_000, config: { settings: {}, collections: {} } }
    },
    async getAccount(input) {
      engine.calls.push(['getAccount', input])
      if (input.id !== 9) throw new Error(`no source with id ${input.id}`)
      return {
        source: ACCOUNT,
        collections: [{ id: 'INBOX', name: 'INBOX', read: true }, { id: 'Clubs.Chess', name: 'Clubs/Chess', read: true }, { id: 'Junk', name: 'Junk', offByDefault: true, read: false }],
        signedOut: false,
        complete: true,
        error: null,
        syncedAt: 1_790_000_000,
      }
    },
    async getAccountFile(input) {
      engine.calls.push(['getAccountFile', input])
      throw new Error(`no file of an account with id ${input.itemId}`)
    },
    async updateAccount(input) {
      engine.calls.push(['updateAccount', input])
      if (input.fields?.password === 'wrong') throw new Error('the sign-in was refused')
    },
    async listContexts() {
      engine.calls.push(['listContexts', undefined])
      return contexts
    },
    async saveContext(input) {
      engine.calls.push(['saveContext', input])
      const c = { id: input.id ?? 10 + contexts.length, name: input.name, sourceIds: input.sourceIds }
      contexts = [...contexts.filter((x) => x.id !== c.id), c]
      return c
    },
    async removeContext(input) {
      engine.calls.push(['removeContext', input])
      contexts = contexts.filter((c) => c.id !== input.id)
    },
    async setPaused(input) {
      engine.calls.push(['setPaused', input])
      paused = input.paused
    },
    async getIndexing() {
      return { set: engine.indexing, inForce: indexingInForce(engine.indexing) }
    },
    async setIndexing(input) {
      engine.calls.push(['setIndexing', input])
      engine.indexing = input
    },
    async getMcp() {
      return { settings: engine.mcp, command: ['/Applications/Trove.app/Contents/MacOS/trove', 'mcp'], env: {} }
    },
    async setMcp(input) {
      engine.calls.push(['setMcp', input])
      checkMcpChange(input, sources)
      engine.mcp = withMcpChange(engine.mcp, input)
    },
    async setSourceIgnore(input) {
      engine.calls.push(['setSourceIgnore', input])
      const s = sources.find((x) => x.id === input.id)
      if (!s || s.volumeUuid === null) throw new Error(`no source with id ${input.id}`)
      s.config.settings.exclude = input.patterns
    },
    async setSourceReadAnyway(input) {
      engine.calls.push(['setSourceReadAnyway', input])
      const s = sources.find((x) => x.id === input.id)
      if (!s || s.volumeUuid === null) throw new Error(`no source with id ${input.id}`)
      s.config.settings.readAnyway = input.folders
    },
    async listSkipped(input) {
      engine.calls.push(['listSkipped', input])
      return [{ path: 'Photos/coco', folder: true, why: 'dataset', files: 600 }, { path: 'node_modules', folder: true, why: 'folder' }, { path: '.env', folder: false, why: 'hidden' }]
    },
    async listFailed(input) {
      engine.calls.push(['listFailed', input])
      return [{ path: 'Videos/broken.mp4', error: 'the file could not be read: no video stream' }]
    },
    async recordOpen(input) {
      engine.calls.push(['recordOpen', input])
    },
    async recentOpens(input) {
      engine.calls.push(['recentOpens', input])
      return []
    },
    async recentSearches(input) {
      engine.calls.push(['recentSearches', input])
      return []
    },
    async history(input) {
      engine.calls.push(['history', input])
      return { enabled: input.enabled ?? true, opens: 0 }
    },
    async given(input) {
      engine.calls.push(['given', input])
      return engine.givenOut
    },
    async recordGiven(input) {
      engine.recorded.push(input)
    },
    async updates(input) {
      engine.calls.push(['updates', input])
      return { check: input.check ?? true, auto: input.auto ?? true, current: '0.0.1-test', ...(input.now ? { latest: { version: '0.0.2', url: 'https://example.test/releases/v0.0.2' }, checkedAt: 1_750_000_000 } : {}) }
    },
    async thumbnail(input) {
      engine.calls.push(['thumbnail', input])
      return null
    },
    async getItemText(input) {
      engine.calls.push(['getItemText', input])
      const it = items.find((i) => i.id === input.itemId)
      if (!it) throw new Error(`no item with id ${input.itemId}`)
      const full = `Full text of ${it.title}. `.repeat(50)
      const max = input.maxChars ?? full.length
      return { item: it, provenance: provenance(it), text: full.slice(0, max), truncated: full.length > max }
    },
    async getRemoteMessage(input) {
      engine.calls.push(['getRemoteMessage', input])
      throw new Error('no such message')
    },
    async getMessage(input) {
      engine.calls.push(['getMessage', input])
      const it = items.find((i) => i.id === input.itemId)
      if (!it || it.kind !== 'message') throw new Error(`no message with id ${input.itemId}`)
      return { ...(await engine.getItemText(input)), recipients: [{ address: 'me@example.org' }], alsoIn: [], attachments: [] }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async warm() {},
    async p2pStatus() {
      return { enabled: false, id: null, name: 'test', relay: true, address: null, addressFound: false, addressOff: false, sharedSourceIds: [], catalogAccountIds: [], keepText: false, recovery: false, founder: false, joining: null, asking: null, waiting: [], transfers: [], peers: [] }
    },
    async peerInvite(): Promise<{ invite: string; expiresAt: number }> {
      throw new Error('device sharing is not available in the fake engine')
    },
    async peerJoin(): Promise<{ id: string; name: string }> {
      throw new Error('device sharing is not available in the fake engine')
    },
    async peerJoinCancel() {},
    async peerAnswer() {},
    async removePeer() {},
    async peerRecovery() {
      return { code: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' }
    },
    async leaveGroup() {},
    async setPeerAddress() {},
    async setShared() {},
    async cancelRemoteFile() {},
    async setKeepText() {},
    async getRemoteText(): Promise<{ title: string; text: string; truncated: boolean }> {
      throw new Error('not connected')
    },
    async getRemoteFile(): Promise<{ queued: true }> {
      throw new Error('not connected')
    },
    async shutdown() {
      engine.calls.push(['shutdown', undefined])
      engine.shutdownCalled = true
    },
  }
  return engine
}
