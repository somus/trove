// In-memory Store for indexer tests. Follows the contract in types.ts; search-side methods are not needed here.
import type { Item as SourceItem } from '../source/plugin.ts'
import type {
  AccountStore, ChunkInput, Context, Item, ItemKind, ItemStat, ItemState, NewItem, NewSource, QueueEntry, Source, SourceStats, Store, StoreStats, SyncState, Volume,
} from '../types.ts'
import { MAX_QUEUE_ATTEMPTS } from '../types.ts'

interface QueueRow extends QueueEntry {
  readyAt: number
  error: string | null
}

export class FakeStore implements Store, AccountStore {
  meta = new Map<string, string>()
  volumes = new Map<string, Volume>()
  sources = new Map<number, Source>()
  contexts = new Map<number, Context>()
  items = new Map<number, Item>()
  chunks = new Map<number, ChunkInput[]>()
  /** The dates each file was stored with that are not written in its text. */
  days = new Map<number, number[]>()
  queue: QueueRow[] = []
  checkpoints = 0
  transactions = 0
  private nextId = 1
  /** Test clock for queue backoff, ms. */
  now = () => Date.now()

  close() {}
  getMeta(key: string) {
    return this.meta.get(key) ?? null
  }
  setMeta(key: string, value: string) {
    this.meta.set(key, value)
  }

  upsertVolume(v: Omit<Volume, 'lastSeenAt'>) {
    this.volumes.set(v.uuid, { ...v, lastSeenAt: Math.floor(this.now() / 1000) })
  }
  listVolumes() {
    return [...this.volumes.values()]
  }
  getVolume(uuid: string) {
    return this.volumes.get(uuid) ?? null
  }
  setVolumeMount(uuid: string, mountPoint: string | null) {
    const v = this.volumes.get(uuid)
    if (!v) return
    v.mountPoint = mountPoint
    v.online = mountPoint !== null
    if (v.online) v.lastSeenAt = Math.floor(this.now() / 1000)
  }

  addSource(s: NewSource) {
    const src = { ...s, volumeUuid: s.volumeUuid ?? null, root: s.root ?? null, id: this.nextId++, createdAt: Math.floor(this.now() / 1000) } as Source
    this.sources.set(src.id, src)
    return src
  }
  listSources() {
    return [...this.sources.values()]
  }
  getSource(id: number) {
    return this.sources.get(id) ?? null
  }
  updateSource(id: number, patch: Partial<Pick<Source, 'name' | 'enabled' | 'config'>>) {
    const s = this.sources.get(id)
    // A new object, as the database hands out: a caller holding the old one sees it as it was.
    if (s) this.sources.set(id, { ...s, ...patch } as Source)
  }
  removeSource(id: number) {
    this.sources.delete(id)
    for (const it of [...this.items.values()]) if (it.sourceId === id) this.deleteItem(it.id)
  }

  listContexts() {
    return [...this.contexts.values()]
  }
  saveContext(c: { id?: number; name: string; sourceIds: number[] }) {
    const ctx: Context = { id: c.id ?? this.nextId++, name: c.name, sourceIds: c.sourceIds }
    this.contexts.set(ctx.id, ctx)
    return ctx
  }
  removeContext(id: number) {
    this.contexts.delete(id)
  }

  getItem(id: number) {
    const it = this.items.get(id)
    return it ? { ...it } : null
  }
  getItemByPath(sourceId: number, path: string) {
    for (const it of this.items.values()) if (it.sourceId === sourceId && it.path === path) return { ...it }
    return null
  }
  upsertItem(n: NewItem) {
    for (const it of this.items.values()) {
      if (it.sourceId !== n.sourceId || it.path !== n.path) continue
      const statChanged = it.size !== n.size || it.mtime !== n.mtime || it.inode !== n.inode
      Object.assign(it, { kind: n.kind, title: n.title, ext: n.ext, size: n.size, mtime: n.mtime, birthtime: n.birthtime, inode: n.inode })
      if (statChanged) it.state = 'pending'
      return it.id
    }
    const id = this.nextId++
    this.items.set(id, {
      ...n, id, contentHash: null, state: 'pending', error: null, indexedAt: null, externalId: n.path, version: `${n.size}-${n.mtime}-${n.birthtime ?? ''}`, parentId: null, author: null, link: null,
    })
    return id
  }
  async setItemContentSliced(itemId: number, content: { contentHash: Uint8Array; title?: string; chunks: ChunkInput[]; days?: number[]; listened?: boolean }) {
    this.setItemContent(itemId, content)
  }
  /** Recordings and videos listened to for what is said in them. */
  listened = new Set<number>()
  setItemContent(itemId: number, content: { contentHash: Uint8Array; title?: string; chunks: ChunkInput[]; days?: number[]; listened?: boolean }) {
    const it = this.items.get(itemId)
    if (!it) throw new Error(`no item ${itemId}`)
    it.contentHash = content.contentHash
    if (content.title) it.title = content.title
    it.state = 'indexed'
    it.error = null
    it.indexedAt = Math.floor(this.now() / 1000)
    this.chunks.set(itemId, content.chunks)
    this.days.set(itemId, content.days ?? [])
    if (content.listened) this.listened.add(itemId)
    else this.listened.delete(itemId)
  }
  extracts = new Map<number, { hash: string; data: string }>()
  recordOpen() {}
  opensOf() {
    return []
  }
  recentOpens() {
    return []
  }
  recentQueries() {
    return []
  }
  openCount() {
    return 0
  }
  clearOpens() {}
  addGiven() {}
  listGiven() {
    return []
  }
  clearGiven() {}
  *catalogItems() {}
  catalogStamp() {
    return ''
  }
  *remoteCatalog() {}
  setRemoteBucket() {}
  keepRemoteDevices() {}
  remoteHolding() {
    return []
  }
  searchRemote() {
    return []
  }
  getRemoteItem() {
    return null
  }
  remoteSources() {
    return []
  }
  remoteTextDue() {
    return []
  }
  setRemoteText() {}
  remoteText() {
    return null
  }
  remoteTextFrequency(phrases: string[]) {
    return { files: 0, df: phrases.map(() => 0) }
  }
  searchRemoteText() {
    return []
  }
  dropRemoteText() {}
  wipeRemoteRemoved() {}
  itemVectors() {
    return []
  }
  remoteVectorsDue() {
    return []
  }
  setRemoteVectors() {}
  thumbsDue() {
    return []
  }
  setThumb() {}
  thumb() {
    return null
  }
  setRemoteThumb() {}
  remoteThumb() {
    return null
  }
  remoteVectors() {
    return { stamp: 0, rows: [][Symbol.iterator]() }
  }
  remoteVectorStamp() {
    return 0
  }
  remotePassages() {
    return []
  }
  dropRemoteVectors() {}
  addWanted() {}
  removeWanted() {}
  listWanted() {
    return []
  }
  /** The fake keeps no vectors to hand back: every passage is embedded. */
  storedVectors(_title: string, texts: string[]) {
    return texts.map(() => null)
  }
  saveExtract(itemId: number, contentHash: Uint8Array, data: string) {
    this.extracts.set(itemId, { hash: contentHash.join(), data })
  }
  loadExtract(itemId: number, contentHash: Uint8Array) {
    const e = this.extracts.get(itemId)
    return e && e.hash === contentHash.join() ? e.data : null
  }
  setItemState(itemId: number, state: ItemState, error?: string) {
    const it = this.items.get(itemId)
    if (!it) return
    it.state = state
    it.error = error ?? null
    if (state === 'indexed' || state === 'meta_only') it.indexedAt = Math.floor(this.now() / 1000)
    // As the store: a file listed by name keeps neither content nor the hash it was made from.
    if (state === 'meta_only') {
      if (this.chunks.has(itemId)) this.chunks.set(itemId, [])
      it.contentHash = null
    }
  }
  mediaVectors(itemId: number) {
    return (this.chunks.get(itemId) ?? []).flatMap((c) => (c.media && !(c.vector instanceof Float32Array) ? [{ media: c.media, second: c.loc.second ?? 0, vector: c.vector }] : []))
  }
  untranscribed() {
    return [...this.items.values()]
      .filter((it) => it.state === 'indexed' && (it.kind === 'audio' || it.kind === 'video') && !this.listened.has(it.id))
      .map((it) => it.id)
  }
  failedItems(sourceId: number, limit: number) {
    return [...this.items.values()]
      .filter((it) => it.sourceId === sourceId && it.state === 'error')
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, limit)
      .map((it) => ({ path: it.path, error: it.error ?? '' }))
  }
  queuedKinds(kinds: ItemKind[]) {
    return this.queue.filter((q) => kinds.includes(this.items.get(q.itemId)?.kind as ItemKind)).length
  }
  reopenNoted(text: string) {
    const out: number[] = []
    for (const it of this.items.values()) {
      if (it.state !== 'indexed' || !it.error?.includes(text)) continue
      it.state = 'pending'
      it.contentHash = null
      out.push(it.id)
    }
    return out
  }
  invalidateEmbeddings() {
    for (const it of this.items.values()) {
      if (it.state !== 'indexed') continue
      it.state = 'pending'
      it.contentHash = null
    }
  }
  deleteItem(id: number) {
    this.items.delete(id)
    this.chunks.delete(id)
    // An entry goes with its item.
    this.queue = this.queue.filter((q) => q.itemId !== id)
  }
  deleteItems(ids: number[]) {
    for (const id of ids) this.deleteItem(id)
  }

  // ---------- what a plugin lists ----------

  sync = new Map<number, SyncState>()
  syncState(sourceId: number): SyncState {
    return this.sync.get(sourceId) ?? { cursor: null, complete: false, account: null, error: null, signInFailed: false, syncedAt: null }
  }
  setSyncState(sourceId: number, patch: Partial<SyncState>) {
    this.sync.set(sourceId, { ...this.syncState(sourceId), ...patch })
  }
  private held(sourceId: number, externalId: string) {
    for (const it of this.items.values()) if (it.sourceId === sourceId && it.externalId === externalId) return it
    return undefined
  }
  heldAccountItems() {
    return new Map()
  }
  putAccountItems(sourceId: number, items: Array<{ item: SourceItem; as: { kind: ItemKind; ext: string } }>) {
    return items.map(({ item, as }) => {
      const was = this.held(sourceId, item.id)
      const row = {
        kind: as.kind, ext: as.ext, title: item.name, path: [...item.trail, item.name].join('/'), size: item.size ?? 0,
        mtime: Math.floor(item.modifiedAt / 1000), birthtime: item.createdAt === undefined ? null : Math.floor(item.createdAt / 1000),
        inode: item.key !== undefined && /^\d{1,18}$/.test(item.key) ? Number(item.key) : null, version: item.version,
      }
      if (!was) {
        const id = this.nextId++
        const state: ItemState = item.content === 'none' ? 'meta_only' : 'pending'
        this.items.set(id, { ...row, id, sourceId, contentHash: null, state, error: null, indexedAt: state === 'meta_only' ? Math.floor(this.now() / 1000) : null, externalId: item.id, parentId: null, author: null, link: null })
        return { id, was: 'new' as const, state, key: row.inode, read: false }
      }
      const read = was.indexedAt !== null && was.state !== 'meta_only'
      const changed = was.version !== item.version
      Object.assign(was, row)
      if (changed) Object.assign(was, { state: 'pending', error: null })
      return { id: was.id, was: changed ? ('changed' as const) : ('same' as const), state: was.state, key: row.inode, read }
    })
  }
  upsertAccountItem(sourceId: number, item: SourceItem, as: { kind: ItemKind; ext: string }) {
    const [stored] = this.putAccountItems(sourceId, [{ item, as }])
    return stored!.id
  }
  getItemByExternalId(sourceId: number, externalId: string) {
    const it = this.held(sourceId, externalId)
    return it ? { ...it } : null
  }
  deleteAccountItem(sourceId: number, externalId: string) {
    const it = this.held(sourceId, externalId)
    if (it) this.deleteItem(it.id)
  }
  accountItemsUnder(sourceId: number, trail: string[]) {
    const at = trail.join('/')
    return [...this.items.values()].filter((it) => it.sourceId === sourceId && it.externalId !== null && (!at || it.path === at || it.path.startsWith(`${at}/`)))
  }
  unnamedAccountItems(sourceId: number, named: ReadonlySet<number>, unlisted: string[][]) {
    const kept = unlisted.map((t) => t.join('/'))
    if (kept.includes('')) return []
    return [...this.items.values()].filter((it) => it.sourceId === sourceId && it.externalId !== null && !named.has(it.id) && !kept.some((k) => it.path === k || it.path.startsWith(`${k}/`))).map((it) => ({ ...it, externalId: it.externalId! }))
  }
  moveAccountItem(goneId: number, cameId: number) {
    const gone = this.items.get(goneId)
    const came = this.items.get(cameId)
    if (!gone || !came || gone.state !== 'indexed' || gone.version === null || gone.version !== came.version) return false
    this.deleteItem(came.id)
    this.queue = this.queue.filter((q) => q.itemId !== gone.id)
    Object.assign(gone, { externalId: came.externalId, path: came.path, title: came.title, ext: came.ext, kind: came.kind, parentId: came.parentId })
    return true
  }
  retryAccountItems(sourceId: number) {
    const again = [...this.items.values()].filter((it) => it.sourceId === sourceId && it.state === 'error')
    for (const it of again) Object.assign(it, { state: 'pending', error: null })
    this.enqueue(again.map((it) => ({ itemId: it.id, reason: 'retry' })))
  }
  recipients() {
    return []
  }
  alsoIn() {
    return []
  }
  attachments() {
    return []
  }
  senderNamed() {
    return null
  }
  recipientNamed() {
    return null
  }

  /** For tests: the paths of the queued items, in the queue's order. */
  queuedPaths(): string[] {
    return this.queue.map((q) => this.items.get(q.itemId)!.path)
  }
  enqueue(entries: Array<{ itemId: number; reason: string }>) {
    for (const e of entries) {
      if (!this.items.has(e.itemId)) continue
      if (e.reason === 'resume' && this.queue.some((q) => q.itemId === e.itemId)) continue
      this.queue = this.queue.filter((q) => q.itemId !== e.itemId)
      // A new id every time, never one used before, as the store's: completing an entry that was being worked on
      // must not remove one queued after it.
      this.queue.push({ ...e, id: this.nextId++, attempts: 0, readyAt: 0, error: null })
    }
  }
  enqueueWaiting(sourceId: number) {
    this.enqueue([...this.items.values()].filter((it) => it.sourceId === sourceId && it.state === 'pending').map((it) => ({ itemId: it.id, reason: 'resume' })))
  }
  peekQueue(limit: number): QueueEntry[] {
    const now = this.now()
    return this.queue
      .filter((q) => q.readyAt <= now)
      .slice(0, limit)
      .map(({ id, itemId, reason, attempts }) => ({ id, itemId, reason, attempts }))
  }
  completeQueue(ids: number[]) {
    const set = new Set(ids)
    this.queue = this.queue.filter((q) => !set.has(q.id))
  }
  failQueue(id: number, error: string, final = false) {
    const q = this.queue.find((x) => x.id === id)
    if (!q) return
    q.attempts++
    if (final || q.attempts >= MAX_QUEUE_ATTEMPTS) {
      this.queue = this.queue.filter((x) => x !== q)
      return
    }
    q.error = error
    q.readyAt = this.now() + 1000 * 2 ** q.attempts
  }

  transaction<T>(fn: () => T): T {
    this.transactions++
    return fn()
  }
  checkpoint() {
    this.checkpoints++
  }
  stats(): StoreStats {
    const items = [...this.items.values()]
    const count = (s: ItemState) => items.filter((i) => i.state === s).length
    return {
      items: items.length,
      indexed: count('indexed'),
      metaOnly: count('meta_only'),
      pending: count('pending'),
      errors: count('error'),
      chunks: [...this.chunks.values()].reduce((n, c) => n + c.length, 0),
      queued: this.queue.length,
      dbBytes: 0,
    }
  }

  sourceStats(sourceId: number): SourceStats {
    const items = [...this.items.values()].filter((i) => i.sourceId === sourceId)
    const count = (s: ItemState) => items.filter((i) => i.state === s).length
    return { items: items.length, indexed: count('indexed'), metaOnly: count('meta_only'), pending: count('pending'), errors: count('error') }
  }

  /** Test helper: item by path, or throws. */
  item(sourceId: number, path: string): Item {
    const it = this.getItemByPath(sourceId, path)
    if (!it) throw new Error(`no item ${path}`)
    return it
  }
}
