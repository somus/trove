// Reads sources through their plugins (source/plugin.ts): opens a session, asks what the source holds, compares
// each item with the version the index holds, writes what differs and queues what is to be read. A plugin lists
// and knows nothing of the index. The indexer asks here for the content of an item when its turn comes in the queue.
//
// A folder is a source whose plugin is given a folder of this machine. Trove follows the volumes: the session is
// opened with the folder's path as it is now, closed when its volume goes and opened again when it is back.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { type Classification, classify } from '../extract/classify.ts'
import { type VolumeEvent, type VolumeService } from '../fs/volumes.ts'
import { type Config, type Content, type Item as SourceItem, type Secrets, type Session, SignInFailed, type SourcePlugin, StaleCursor, TryLater, Unreachable } from '../source/plugin.ts'
import type { AccountStore, FolderSource, HeldItems, Item, ItemKind, SkipReason, Source, SourceProgress, Store } from '../types.ts'
import { FOLDER_PLUGIN, folderPresent } from '../source/folder.ts'
import type { LeftOut, ScanOptions, ScanResult } from './indexer-types.ts'

/** Changes asked for in one answer: stored in one transaction, so search is not held up by a first sync of years of mail. */
const SYNC_LIMIT = 500
/** Items that a whole listing did not name are dropped this many to a transaction. */
const SWEEP_BATCH = 500
/** How often an account is asked what changed, where its plugin also says when something did, and where it does not. */
const POLL_WATCHED_MS = 15 * 60_000
const POLL_MS = 5 * 60_000
/** First wait after an account could not be reached; doubles up to the longest. */
const RETRY_MS = 30_000
const RETRY_MAX_MS = 15 * 60_000
/** While indexing is paused an account is not read: it is looked at again this often. */
const PAUSED_POLL_MS = 5_000
/** How often a source read by a plugin in the daemon is asked, and tried again when it could not be read: a folder that went missing is picked up when it returns. */
const LOCAL_POLL_MS = 30_000

export interface AccountSyncOptions {
  store: Store & AccountStore
  plugins: SourcePlugin[]
  /** What the account's secret fields were filled in with. */
  secrets: (sourceId: number) => Promise<Secrets>
  /** Where a plugin writes the file of an item, each in a folder of its own that is removed once the file is read. */
  dir: string
  /**
   * The ids of the plugins among them that run in the daemon, said by whoever starts them and never by a plugin.
   * Such a plugin names a file where it lives, and its source is listed while indexing is paused.
   */
  local?: string[]
  /** Test seams for the waits above. */
  pollMs?: number
  retryMs?: number
}

interface Deps extends Omit<AccountSyncOptions, 'secrets' | 'dir' | 'local'> {
  secrets?: AccountSyncOptions['secrets']
  /** Absent: no plugin can hand over a file it wrote. */
  dir?: string
  local: ReadonlySet<string>
  /** null: mounts are not followed, and sources are used as the store describes them. */
  volumes: VolumeService | null
  /** How a file of a folder is filed and read by the settings in force, by its path below the folder: asked for once for the items of an answer. */
  classifier: () => (path: string, size: number) => Classification
  /** The settings a folder's session is opened with, the folder being where it is now: see `folderConfig`. */
  folderConfig: (source: FolderSource, folder: string) => Config
  localPollMs?: number
  log: (line: string) => void
  /** The status changed. */
  changed: () => void
  /** Items were queued: wakes the queue loop. */
  kick: () => void
  paused: () => boolean
}

/** A length of time for the log: "42 s", "3 min". */
export const span = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)

/** The content of an item as the indexer reads it, and `done` to call once it has. */
export type Fetched = (Exclude<Content, { none: true }> & { done(): void }) | null

export interface AccountSync {
  /** Reads which volumes are mounted, follows mounts from here on, and asks every source. */
  start(): Promise<void>
  stop(): Promise<void>
  /** Asks the account what changed now. `retryErrors`: items that could not be read are fetched again. */
  sync(sourceId: number, opts?: { retryErrors?: boolean }): void
  /**
   * Lists a source from its start and resolves when the listing ended, with what it found. `reopen`: with a new
   * session, as after its settings changed.
   */
  list(sourceId: number, opts?: ScanOptions & { reopen?: boolean }): Promise<ScanResult>
  /** Signs out of an account that is being removed, or whose settings changed. */
  forget(sourceId: number): Promise<void>
  /** Null: the account cannot be asked now, and the item waits until it is signed in to. Throws what is wrong with the item itself. */
  /** `retry`: the source could not say whether the item is there, and it is asked for again later. */
  content(item: Item): Promise<Fetched | { retry: string }>
  /** The source is read by a plugin in the daemon: a file of it is at hand without being fetched. */
  local(sourceId: number): boolean
  /** Whether what a source's files are read from is there: false when its folder went away under a file being read. */
  present(sourceId: number): boolean
  state(sourceId: number): Pick<SourceProgress, 'state' | 'lastError'> & { leftOut?: LeftOut }
  /** What a source leaves out by its own rules, up to `limit`. */
  leftOut(sourceId: number, limit: number): Promise<Array<{ path: string; folder: boolean; why: SkipReason; files?: number }>>
  /** A source is being listed. */
  busy(): boolean
}

/** What an item is filed as: a message by its media type, anything else by its name. */
export function kindOf(item: Pick<SourceItem, 'name' | 'mime' | 'size'>): { kind: ItemKind; ext: string } {
  // A subject that ends in ".pdf" names no file.
  if (item.mime === 'message/rfc822') return { kind: 'message', ext: '' }
  const c = classify(item.name, item.size ?? 0, { includeCode: true })
  return { kind: c.kind, ext: c.ext }
}

/** A listing of everything an account holds, from the request without a cursor to the answer that says it is whole. */
interface Listing {
  /** The items its answers named: what a listing named is kept here, apart from the items' rows and versions. */
  named: Set<number>
  /** Trails its answers could not list. */
  unlisted: string[][]
  /**
   * The account held items when it began, so what it does not name is dropped at its end. Its cursor is then kept
   * here and not in the index: what it named is lost with this process, and a listing cut short starts over.
   */
  sweeps: boolean
  cursor: string | null
  /** What the account held when it began, to compare with as it is named: see `AccountStore.heldAccountItems`. */
  held: HeldItems | undefined
}

interface Live {
  /** The listing under way, if it began in this process. */
  listing: Listing | null
  /** Items with a key that went in the answers of the sync under way, by key: dropped at its end unless one comes with the same key. */
  went: Map<number, number>
  /** New items with a key that came in the answers of the sync under way, by key. */
  came: Map<number, number>
  session: Session | null
  /** The calls of a session do not overlap: each waits for the one before. */
  chain: Promise<unknown>
  timer: ReturnType<typeof setTimeout> | null
  running: Promise<void> | null
  /** Asked for while a sync ran: it runs once more. */
  again: boolean
  retryMs: number
  syncing: boolean
  /** A sync was asked for and has not started. */
  soon: boolean
  /** The next request has no cursor: the source is listed from its start. */
  fresh: boolean
  /** The folder the session was opened with. */
  root: string | null
  /** What the listing of a folder has found so far, and when it began. */
  result: ScanResult | null
  began: number
  /** Items that could not be read are queued again as they are named. */
  retry: boolean
  /** What the source said it leaves out, when it was last asked. */
  leftOut: LeftOut | undefined
  /** The session is closed and opened again before the next request: its settings changed, or its volume moved. */
  reopen: boolean
}

export function createAccountSync(deps: Deps): AccountSync {
  const { store, log } = deps
  const live = new Map<number, Live>()
  /** Started: sources are asked on a timer. Before that one is listed only when asked (`list`). */
  let running = false
  let stopping = false
  /** Counts the folders named for files to be fetched into. */
  let fetches = 0

  const of = (id: number): Live => {
    let l = live.get(id)
    if (!l) live.set(id, (l = { listing: null, went: new Map(), came: new Map(), session: null, chain: Promise.resolve(), timer: null, running: null, again: false, retryMs: 0, syncing: false, soon: false, fresh: false, root: null, result: null, began: 0, retry: false, leftOut: undefined, reopen: false }))
    return l
  }
  const account = (id: number): Source | null => store.getSource(id)
  const pluginOf = (s: Source) => (s.kind === 'folder' ? FOLDER_PLUGIN : s.plugin)
  const isLocal = (s: Source) => deps.local.has(pluginOf(s))
  /** The folder of a source as it is now, null while its volume is not mounted. */
  function rootOf(s: FolderSource): string | null {
    const v = store.getVolume(s.volumeUuid)
    if (!v || !v.online || !v.mountPoint) return null
    return s.root ? join(v.mountPoint, s.root) : v.mountPoint
  }
  const rootNow = (id: number): string | null => {
    const s = account(id)
    return s?.kind === 'folder' ? rootOf(s) : null
  }
  /** What the plugin of a source is opened with, null while a folder's volume is not mounted. */
  function settingsOf(s: Source): Config | null {
    if (s.kind !== 'folder') return s.config.settings
    const folder = rootOf(s)
    return folder === null ? null : deps.folderConfig(s, folder)
  }
  const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

  function locked<T>(l: Live, fn: () => Promise<T>): Promise<T> {
    const next = l.chain.then(fn, fn)
    l.chain = next.catch(() => {})
    return next
  }

  function schedule(id: number, ms: number): void {
    if (!running) return
    const l = of(id)
    if (l.timer) clearTimeout(l.timer)
    l.soon = ms === 0
    l.timer = setTimeout(() => {
      l.timer = null
      l.soon = false
      run(id)
    }, ms)
    l.timer.unref?.()
  }

  function run(id: number): void {
    const l = of(id)
    if (l.running) {
      l.again = true
      return
    }
    l.running = syncOnce(id, l)
      .catch((err) => log(`account ${id}: ${message(err)}`))
      .finally(() => {
        l.running = null
        l.result = null
        l.retry = false
        if (l.syncing) deps.changed()
        l.syncing = false
        if (l.again && !stopping) {
          l.again = false
          run(id)
        }
      })
  }

  async function drop(l: Live): Promise<void> {
    const session = l.session
    l.session = null
    if (session) await locked(l, () => session.close()).catch(() => {})
  }

  /** The account was removed while it was read: a change it reported in the meantime must not keep a session open. */
  async function gone(id: number, l: Live): Promise<void> {
    if (l.timer) clearTimeout(l.timer)
    if (live.get(id) === l) live.delete(id)
    await drop(l)
  }

  /** The account could not be reached: what is indexed stays, and it is tried again later. */
  function unreachable(id: number, l: Live, err: unknown): void {
    const source = account(id)
    if (l.result) l.result.skipped = 'missing_root'
    if (source && isLocal(source)) {
      // Never drop items because a folder went missing: the user may have moved, renamed or unplugged it. It is
      // looked for at a steady pace, and said once.
      l.retryMs = deps.localPollMs ?? LOCAL_POLL_MS
      if (store.syncState(id).error !== message(err)) log(`source ${id}: ${message(err)}; its items are kept`)
    } else {
      l.retryMs = l.retryMs ? Math.min(l.retryMs * 2, RETRY_MAX_MS) : (deps.retryMs ?? RETRY_MS)
      log(`account ${id} could not be read and is tried again in ${Math.round(l.retryMs / 1000)} s: ${message(err)}`)
    }
    store.setSyncState(id, { error: message(err) })
    schedule(id, l.retryMs)
  }

  async function open(id: number, source: Source, l: Live): Promise<Session | null> {
    if (l.session) return l.session
    const plugin = deps.plugins.find((p) => p.manifest.id === pluginOf(source))
    if (!plugin) {
      store.setSyncState(id, { error: `this build has no plugin named ${pluginOf(source)}` })
      return null
    }
    const settings = settingsOf(source)
    // Its volume is not mounted: it is opened when the volume is back.
    if (!settings) return null
    try {
      const session = await plugin.open(settings, (await deps.secrets?.(id)) ?? {})
      if (stopping || !account(id)) {
        await session.close().catch(() => {})
        return null
      }
      l.session = session
      l.root = typeof settings.folder === 'string' && source.kind === 'folder' ? settings.folder : null
      // A folder is listed from its start by every session: nothing says what changed while it was not watched.
      if (isLocal(source)) l.fresh = true
      if (store.syncState(id).error) log(`source ${id} is read again`)
      store.setSyncState(id, { account: session.account, signInFailed: false, error: null })
      session.watch?.(() => schedule(id, 0))
      // What was left to fetch when the account was last signed out of can be fetched now.
      store.enqueueWaiting(id)
      deps.kick()
      return session
    } catch (err) {
      if (err instanceof SignInFailed) {
        // Asking again with the same password would only lock the account: nothing is tried until the user signs in.
        store.setSyncState(id, { signInFailed: true, error: message(err) })
        log(`account ${id} refused the sign-in: ${message(err)}`)
      } else unreachable(id, l, err)
      return null
    }
  }

  /** An item that went: one with a key and content waits for the end of the sync, in case it comes again elsewhere. */
  function itemWent(l: Live, it: Pick<Item, 'id' | 'inode' | 'state'>): void {
    if (l.result) l.result.deleted++
    const cameId = it.inode === null ? undefined : l.came.get(it.inode)
    if (cameId !== undefined && store.moveAccountItem(it.id, cameId)) {
      l.came.delete(it.inode!)
      l.listing?.named.add(it.id)
    } else if (it.inode !== null && it.state === 'indexed') l.went.set(it.inode, it.id)
    else store.deleteItem(it.id)
  }

  /** Found by its name from here on: what was read of it goes. */
  function toName(itemId: number, read: boolean): void {
    if (read) store.setItemContent(itemId, { contentHash: new Uint8Array(0), chunks: [] })
    store.setItemState(itemId, 'meta_only')
  }

  /** Stores a run of items of one answer, and queues those to read. */
  function put(id: number, source: Source, l: Live, items: SourceItem[]): void {
    const queue: Array<{ itemId: number; reason: string }> = []
    // A file of a folder is filed by its path, and whether it is read is known before it is handed over. What an
    // account gives is filed by its name, and read when its turn comes.
    const file = source.kind === 'folder' ? deps.classifier() : null
    // The items of one folder come together, with one trail.
    let trail: string[] | null = null
    let prefix = ''
    const filed = file && items.map((item) => {
      if (item.trail !== trail) {
        trail = item.trail
        prefix = trail.length ? `${trail.join('/')}/` : ''
      }
      return file(prefix + item.name, item.size ?? 0)
    })
    const stored = store.putAccountItems(id, items.map((item, i) => ({ item, as: filed ? filed[i]! : kindOf(item) })), l.listing?.held)
    items.forEach((item, i) => {
      const s = stored[i]!
      if ('error' in s) return log(`account ${id}: item ${item.id} was not stored: ${s.error}`)
      if (l.result) {
        l.result.files++
        l.result[s.was === 'new' ? 'added' : s.was === 'changed' ? 'changed' : 'unchanged']++
      }
      let itemId = s.id
      let state = s.state
      let was = s.was
      // In a first listing nothing can have gone.
      const inode = s.was === 'new' && (!l.listing || l.listing.sweeps) ? s.key : null
      if (inode !== null) {
        // It went from another place in this sync: the item that went is this one, and keeps what was read of it.
        const wentId = l.went.get(inode)
        if (wentId !== undefined && store.moveAccountItem(wentId, itemId)) {
          l.went.delete(inode)
          itemId = wentId
          state = 'indexed'
          was = 'same'
        } else l.came.set(inode, itemId)
      }
      l.listing?.named.add(itemId)
      // The source says so, or the settings do: a kind that is not read, a file too large to read.
      const byName = item.content === 'none' || filed?.[i]!.mode === 'meta_only'
      if (was === 'same') {
        if (state === 'indexed') {
          // What the source no longer hands over keeps the text it has: a cloud placeholder evicted after it was
          // read has lost nothing. A kind that was turned off goes back to its name when its turn comes.
          if (byName && item.content !== 'none') queue.push({ itemId, reason: 'reclassify' })
        } else if (state === 'meta_only') {
          // Listed by name and now to be read: a kind that was turned on, a placeholder that was downloaded.
          if (!byName) {
            store.setItemState(itemId, 'pending')
            queue.push({ itemId, reason: 'reclassify' })
          }
        } else if (item.content === 'none') toName(itemId, s.read)
        // Given again as it was, as a message whose labels changed is: an entry it has stays where it is.
        else if (state === 'pending') queue.push({ itemId, reason: byName ? 'reclassify' : 'resume' })
        else if (l.retry) queue.push({ itemId, reason: 'retry' })
        return
      }
      if (state !== 'pending') return
      // Nothing to fetch: it is found by its name. What was read of an item the settings leave out now goes when its turn comes.
      if (item.content === 'none' || (byName && !s.read)) toName(itemId, s.read)
      else queue.push({ itemId, reason: was })
    })
    store.enqueue(queue)
  }

  function apply(id: number, source: Source, l: Live, changes: Awaited<ReturnType<Session['sync']>>['changes']): void {
    // Changes are taken in the order given, the items between two removals together.
    let run: SourceItem[] = []
    const flush = () => {
      if (run.length) put(id, source, l, run)
      run = []
    }
    for (const change of changes) {
      if ('item' in change) {
        run.push(change.item)
        continue
      }
      flush()
      if ('removed' in change) {
        const it = store.getItemByExternalId(id, change.removed)
        if (it) itemWent(l, it)
      } else for (const it of store.accountItemsUnder(id, change.removedUnder)) itemWent(l, it)
    }
    flush()
  }

  /** The sync is over: what went and did not come again is dropped. */
  function settle(l: Live): void {
    if (l.went.size) store.deleteItems([...l.went.values()])
    l.went.clear()
    l.came.clear()
  }

  /**
   * A whole listing ended: drops what it did not name and could have listed, a batch at a time so search is not
   * held up. One that went with a key and content is first looked for among what came. Returns how many were dropped.
   */
  async function sweep(id: number, l: Live, listing: Listing, session: Session): Promise<number> {
    let gone: number[] = []
    const unnamed = store.unnamedAccountItems(id, listing.named, listing.unlisted)
    const ids = new Map<string, number>()
    for (const it of unnamed) {
      const cameId = it.inode === null ? undefined : l.came.get(it.inode)
      if (cameId !== undefined && store.moveAccountItem(it.id, cameId)) l.came.delete(it.inode!)
      else {
        gone.push(it.id)
        ids.set(it.externalId, it.id)
      }
    }
    if (session.gone && ids.size) {
      // A plugin that can look at one item is asked: a listing that missed one is not proof that it is gone.
      const sure = await locked(l, () => session.gone!([...ids.keys()]))
      gone = sure.flatMap((externalId) => ids.get(externalId) ?? [])
    }
    if (l.result) l.result.deleted += unnamed.length - ids.size + gone.length
    for (let i = 0; i < gone.length; i += SWEEP_BATCH) {
      if (i > 0) await Bun.sleep(0)
      if (stopping || !account(id)) break
      store.deleteItems(gone.slice(i, i + SWEEP_BATCH))
    }
    return gone.length
  }

  async function syncOnce(id: number, l: Live): Promise<void> {
    if (stopping) return
    const source = account(id)
    if (!source) return gone(id, l)
    const local = isLocal(source)
    // A folder is listed while indexing is paused, so a new file is found by its name. An account is not asked.
    if (!local && deps.paused()) return schedule(id, PAUSED_POLL_MS)
    if (!source.enabled || store.syncState(id).signInFailed) return
    if (l.reopen) {
      l.reopen = false
      await drop(l)
    }
    // A look at a folder that is watched shows nothing unless it finds something.
    const quiet = local && l.session !== null && !l.fresh
    if (!quiet) {
      l.syncing = true
      deps.changed()
    }
    const session = await open(id, source, l)
    if (!session) return
    const ticked = source.kind === 'folder' ? {} : source.config.collections
    const collections = session.account.collections.filter((c) => ticked[c.id] ?? !c.offByDefault).map((c) => c.id)
    let restarted = false
    let found = false
    try {
      for (let more = true; more && !stopping && account(id); ) {
        if (!local && deps.paused()) return schedule(id, PAUSED_POLL_MS)
        const cursor = l.fresh ? null : l.listing?.sweeps ? l.listing.cursor : store.syncState(id).cursor
        if (cursor === null) {
          // An account with nothing stored has nothing to drop, and keeps its cursor in the index as it goes.
          const sweeps = store.sourceStats(id).items > 0
          l.listing = { named: new Set(), unlisted: [], sweeps, cursor: null, held: sweeps ? store.heldAccountItems(id) : undefined }
          l.went.clear()
          l.came.clear()
          l.fresh = false
          if (local) {
            l.result ??= { files: 0, added: 0, changed: 0, deleted: 0, unchanged: 0 }
            l.began = Date.now()
            log(`scan of ${source.name} started`)
          }
        }
        const listing = l.listing
        let result: Awaited<ReturnType<Session['sync']>>
        try {
          result = await locked(l, () => session.sync({ cursor, collections, limit: SYNC_LIMIT }))
          // Its volume went, or is mounted somewhere else, while it was read: what looked gone proves nothing.
          if (source.kind === 'folder' && rootNow(id) !== l.root) throw new Unreachable(`folder not found: ${l.root}`)
        } catch (err) {
          if (!(err instanceof StaleCursor) || restarted) return await failed(id, l, err)
          // The account is listed from its start, and what it no longer names is dropped when the list is whole.
          // An item named again at the version it has is not fetched again.
          restarted = true
          if (!local) log(`account ${id} is read from the start: ${message(err)}`)
          l.listing = null
          store.setSyncState(id, { cursor: null, complete: false })
          continue
        }
        if (stopping) return
        if (!account(id)) return gone(id, l)
        const whole = result.complete === true && listing?.sweeps === true
        store.transaction(() => {
          apply(id, source, l, result.changes)
          if (listing?.sweeps) {
            // Kept here until the listing is whole: see `Listing.sweeps`.
            listing.cursor = result.cursor
            // A look that found nothing writes nothing.
            if (!quiet || result.changes.length) store.setSyncState(id, { error: null, syncedAt: Math.floor(Date.now() / 1000) })
          } else if (!quiet || result.changes.length || result.cursor !== cursor) store.setSyncState(id, { cursor: result.cursor, error: null, syncedAt: Math.floor(Date.now() / 1000), ...(result.complete ? { complete: true } : {}) })
        })
        if (listing) listing.unlisted.push(...(result.unlisted ?? []))
        if (result.complete && local && listing?.unlisted.length) {
          const some = listing.unlisted.slice(0, 3).map((trail) => trail.join('/') || '.')
          log(`${source.name}: could not read ${listing.unlisted.length} folder(s) or file(s), what is indexed of them is kept: ${some.join(', ')}`)
        }
        if (whole) {
          // Nothing is dropped for a folder that is not where it was listed.
          if (source.kind === 'folder' && (rootNow(id) !== l.root || !folderPresent(l.root!))) return await failed(id, l, new Unreachable(`folder not found: ${l.root}`))
          const swept = await sweep(id, l, listing!, session)
          if (stopping) return
          if (!account(id)) return gone(id, l)
          store.setSyncState(id, { cursor: result.cursor, complete: true })
          if (swept && !local) log(`account ${id}: ${swept} items it no longer holds were dropped`)
        }
        if (result.complete && local && l.result) {
          const r = l.result
          log(`scan of ${source.name} done in ${span(Date.now() - l.began)}: ${r.files} files, ${r.added} added, ${r.changed} changed, ${r.deleted} deleted`)
        }
        if (result.complete) l.listing = null
        if (!result.more) settle(l)
        more = result.more
        if (result.changes.length || result.complete) {
          found = true
          deps.kick()
          deps.changed()
        }
        // Lets search, RPC and the queue loop run between answers.
        if (more) await Bun.sleep(0)
      }
      if (!account(id)) return gone(id, l)
      if (found && session.leftOut) {
        l.leftOut = (await locked(l, () => session.leftOut!(0))).counts as LeftOut
      }
      l.retryMs = 0
      schedule(id, local ? (deps.localPollMs ?? LOCAL_POLL_MS) : (deps.pollMs ?? (session.watch ? POLL_WATCHED_MS : POLL_MS)))
    } catch (err) {
      if (!local) return await failed(id, l, err)
      // The index could not be written. The folder is as it was: its session stays, and the answer that was lost
      // makes the next one start the listing over.
      log(`source ${id}: ${message(err)}`)
      l.listing = null
      schedule(id, deps.localPollMs ?? LOCAL_POLL_MS)
    }
  }

  /** The source could not be asked: its session is closed, and it is tried again unless it refused the sign-in. */
  async function failed(id: number, l: Live, err: unknown): Promise<void> {
    await drop(l)
    if (stopping) return
    if (err instanceof SignInFailed) {
      store.setSyncState(id, { signInFailed: true, error: message(err) })
      log(`account ${id} refused the sign-in: ${message(err)}`)
    } else unreachable(id, l, err)
    deps.changed()
  }

  // ---------- volumes ----------

  let volumeWatch: { stop(): void } | null = null
  const folders = () => store.listSources().filter((s): s is FolderSource => s.kind === 'folder')

  async function refreshVolumes(): Promise<void> {
    if (!deps.volumes) return
    const mounted = new Map((await deps.volumes.listMounted()).map((v) => [v.uuid, v]))
    for (const m of mounted.values()) store.upsertVolume({ ...m, online: true })
    for (const v of store.listVolumes()) if (v.online && !mounted.has(v.uuid)) store.setVolumeMount(v.uuid, null)
  }

  /** The volume of a source came back, or its mount point moved: it is opened where it is now and listed. */
  const relist = (id: number) => void list(id, { reopen: true }).catch((err) => log(`listing of source ${id} failed: ${message(err)}`))
  /** The volume of a source went: its session is closed, and what is indexed stays. */
  function unmounted(id: number): void {
    const l = live.get(id)
    if (!l) return
    if (l.timer) clearTimeout(l.timer)
    l.again = false
    void drop(l)
  }

  function onVolumeEvent(e: VolumeEvent): void {
    // A store error here must not escape into the helper's read loop.
    try {
      if (e.type === 'mount' || e.type === 'rename') {
        if (!store.getVolume(e.volume.uuid)) return
        store.upsertVolume({ ...e.volume, online: true })
        // Mount: what the system kept of changes is not reliable on external volumes, so the folder is listed. Rename:
        // the mount point moved, so every session on the volume was opened with a path that no longer exists.
        for (const s of folders()) if (s.volumeUuid === e.volume.uuid && s.enabled) relist(s.id)
      } else if (e.type === 'unmount') {
        const v = store.listVolumes().find((x) => x.online && x.mountPoint === e.mountPoint)
        if (!v) return
        for (const s of folders()) if (s.volumeUuid === v.uuid) unmounted(s.id)
        store.setVolumeMount(v.uuid, null)
      } else {
        void resync().catch((err) => log(`volume resync failed: ${message(err)}`))
      }
    } catch (err) {
      log(`volume event ${e.type} failed: ${message(err)}`)
    } finally {
      deps.changed()
    }
  }

  /** The volume watch restarted and may have missed events: re-read the mounts and follow what changed. */
  async function resync(): Promise<void> {
    const before = new Map(store.listVolumes().map((v) => [v.uuid, v.mountPoint]))
    await refreshVolumes()
    for (const v of store.listVolumes()) {
      if (before.get(v.uuid) === v.mountPoint) continue
      for (const s of folders()) {
        if (s.volumeUuid !== v.uuid) continue
        if (v.online && s.enabled) relist(s.id)
        else unmounted(s.id)
      }
    }
  }

  async function list(sourceId: number, opts: ScanOptions & { reopen?: boolean } = {}): Promise<ScanResult> {
    const result: ScanResult = { files: 0, added: 0, changed: 0, deleted: 0, unchanged: 0 }
    const source = account(sourceId)
    if (!source || !source.enabled || stopping) return { ...result, skipped: 'disabled' }
    if (!settingsOf(source)) {
      deps.changed()
      return { ...result, skipped: 'offline' }
    }
    const l = of(sourceId)
    l.fresh = true
    l.reopen ||= opts.reopen ?? false
    l.retry ||= opts.retryErrors ?? false
    if (l.running) {
      // One is under way: the source is listed once more when it ends.
      l.again = true
      return result
    }
    if (l.timer) clearTimeout(l.timer)
    l.timer = null
    l.soon = false
    l.result = result
    run(sourceId)
    await l.running
    return result
  }

  if (deps.dir) mkdirSync(deps.dir, { recursive: true, mode: 0o700 })

  return {
    async start() {
      running = true
      stopping = false
      if (deps.dir) {
        // What a stop in the middle of a file left behind.
        rmSync(deps.dir, { recursive: true, force: true })
        mkdirSync(deps.dir, { recursive: true, mode: 0o700 })
      }
      await refreshVolumes()
      if (stopping) return
      if (deps.volumes) volumeWatch = deps.volumes.watch(onVolumeEvent)
      for (const s of store.listSources()) if (s.enabled) schedule(s.id, 0)
    },

    async stop() {
      running = false
      stopping = true
      volumeWatch?.stop()
      volumeWatch = null
      for (const l of live.values()) if (l.timer) clearTimeout(l.timer)
      await Promise.all([...live.values()].map(async (l) => {
        await l.running
        await drop(l)
      }))
      live.clear()
    },

    sync(sourceId, opts = {}) {
      if (!account(sourceId)) return
      if (opts.retryErrors) {
        // Signing in is tried again too, as is every item that could not be read.
        store.setSyncState(sourceId, { signInFailed: false })
        store.retryAccountItems(sourceId)
        deps.kick()
      }
      schedule(sourceId, 0)
    },

    list,

    async forget(sourceId) {
      const l = live.get(sourceId)
      if (!l) return
      if (l.timer) clearTimeout(l.timer)
      l.again = false
      live.delete(sourceId)
      await l.running
      await drop(l)
    },

    async content(item) {
      const l = live.get(item.sourceId)
      const session = l?.session
      const source = account(item.sourceId)
      if (!l || !session || !source || item.externalId === null) return null
      // A plugin in the daemon mostly names the file where it lives: the folder it could write one to is not made for it.
      const shared = isLocal(source)
      const into = !deps.dir ? '' : shared ? join(deps.dir, `item-${++fetches}`) : mkdtempSync(join(deps.dir, 'item-'))
      const done = () => {
        if (into && (!shared || existsSync(into))) rmSync(into, { recursive: true, force: true })
      }
      try {
        const got = await locked(l, () => session.content(item.externalId!, into))
        if ('none' in got) {
          done()
          return null
        }
        if ('text' in got) {
          done()
          return { text: got.text, ...(got.quoted ? { quoted: got.quoted } : {}), done() {} }
        }
        if ('path' in got) {
          done()
          if (!shared) throw new Error('only a plugin that runs in the daemon may name a file where it lives')
          return { path: got.path, done() {} }
        }
        if (!into) throw new Error('the plugin was given no folder to write a file to')
        // A plugin names the file: it is read only when it is inside the folder it was given.
        const file = realpathSync(got.file)
        if (!file.startsWith(realpathSync(into) + sep)) throw new Error('the plugin gave a file outside the folder it was given')
        return { file, done }
      } catch (err) {
        done()
        if (err instanceof TryLater) return { retry: message(err) }
        if (err instanceof Unreachable || err instanceof SignInFailed) {
          await drop(l)
          if (!stopping && live.get(item.sourceId) === l) {
            if (err instanceof SignInFailed) store.setSyncState(item.sourceId, { signInFailed: true, error: message(err) })
            else unreachable(item.sourceId, l, err)
            deps.changed()
          }
          return null
        }
        throw err
      }
    },

    local(sourceId) {
      const s = account(sourceId)
      return !!s && isLocal(s)
    },

    present(sourceId) {
      const root = live.get(sourceId)?.root
      return !root || folderPresent(root)
    },

    state(sourceId) {
      const sync = store.syncState(sourceId)
      const l = live.get(sourceId)
      const source = account(sourceId)
      const leftOut = l?.leftOut ? { leftOut: l.leftOut } : {}
      if (source?.kind === 'folder') {
        if (!rootOf(source)) return { state: 'offline', lastError: sync.error, ...leftOut }
        if (l?.syncing) return { state: 'scanning', lastError: sync.error, ...leftOut }
        return { state: sync.error ? 'error' : 'idle', lastError: sync.error, ...leftOut }
      }
      if (sync.signInFailed) return { state: 'error', lastError: sync.error }
      if (l?.syncing) return { state: 'scanning', lastError: null }
      if (sync.error) return { state: l?.retryMs ? 'offline' : 'error', lastError: sync.error }
      return { state: 'idle', lastError: null, ...leftOut }
    },

    async leftOut(sourceId, limit) {
      const l = live.get(sourceId)
      const source = account(sourceId)
      let session = l?.session ?? null
      let own: Session | null = null
      if (!session && source && isLocal(source)) {
        // A folder that is not listed now (turned off, or not opened yet) is still asked what its rules leave
        // out: a session of its own is opened for the question.
        const plugin = deps.plugins.find((p) => p.manifest.id === pluginOf(source))
        const settings = settingsOf(source)
        if (plugin && settings) session = own = await plugin.open(settings, {}).catch(() => null)
      }
      if (!session?.leftOut) {
        await own?.close().catch(() => {})
        return []
      }
      try {
        const { entries } = own ? await own.leftOut!(limit) : await locked(l!, () => session.leftOut!(limit))
        return entries.slice(0, limit).map((e) => ({ path: e.trail.join('/'), folder: e.folder, why: e.why as SkipReason, ...(e.files === undefined ? {} : { files: e.files }) }))
      } finally {
        await own?.close().catch(() => {})
      }
    },

    busy() {
      return [...live.values()].some((l) => l.running !== null || l.soon)
    },
  }
}
