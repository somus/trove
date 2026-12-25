// Reads accounts through their source plugins (source/plugin.ts): signs in, asks what an account holds, compares
// each item with the version the index holds, writes what differs and queues what is to be read. A plugin lists
// and knows nothing of the index. The indexer asks here for the content of an item when its turn comes in the queue.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { classify } from '../extract/classify.ts'
import { type Content, type Item as SourceItem, type Secrets, type Session, SignInFailed, type SourcePlugin, StaleCursor, Unreachable } from '../source/plugin.ts'
import type { AccountSource, AccountStore, Item, ItemKind, SourceProgress, Store } from '../types.ts'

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

export interface AccountSyncOptions {
  store: Store & AccountStore
  plugins: SourcePlugin[]
  /** What the account's secret fields were filled in with. */
  secrets: (sourceId: number) => Promise<Secrets>
  /** Where a plugin writes the file of an item, each in a folder of its own that is removed once the file is read. */
  dir: string
  /** Test seams for the waits above. */
  pollMs?: number
  retryMs?: number
}

interface Deps extends AccountSyncOptions {
  log: (line: string) => void
  /** The status changed. */
  changed: () => void
  /** Items were queued: wakes the queue loop. */
  kick: () => void
  paused: () => boolean
}

/** The content of an item as the indexer reads it, and `done` to call once it has. */
export type Fetched = (Content & { done(): void }) | null

export interface AccountSync {
  start(): void
  stop(): Promise<void>
  /** Asks the account what changed now. `retryErrors`: items that could not be read are fetched again. */
  sync(sourceId: number, opts?: { retryErrors?: boolean }): void
  /** Signs out of an account that is being removed, or whose settings changed. */
  forget(sourceId: number): Promise<void>
  /** Null: the account cannot be asked now, and the item waits until it is signed in to. Throws what is wrong with the item itself. */
  content(item: Item): Promise<Fetched>
  state(sourceId: number): Pick<SourceProgress, 'state' | 'lastError'>
  /** An account is being listed. */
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
}

export function createAccountSync(deps: Deps): AccountSync {
  const { store, log } = deps
  const live = new Map<number, Live>()
  let running = false

  const of = (id: number): Live => {
    let l = live.get(id)
    if (!l) live.set(id, (l = { listing: null, went: new Map(), came: new Map(), session: null, chain: Promise.resolve(), timer: null, running: null, again: false, retryMs: 0, syncing: false, soon: false }))
    return l
  }
  const account = (id: number): AccountSource | null => {
    const s = store.getSource(id)
    return s?.kind === 'account' ? s : null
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
        l.syncing = false
        deps.changed()
        if (l.again && running) {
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
    l.retryMs = l.retryMs ? Math.min(l.retryMs * 2, RETRY_MAX_MS) : (deps.retryMs ?? RETRY_MS)
    store.setSyncState(id, { error: message(err) })
    log(`account ${id} could not be read and is tried again in ${Math.round(l.retryMs / 1000)} s: ${message(err)}`)
    schedule(id, l.retryMs)
  }

  async function open(id: number, source: AccountSource, l: Live): Promise<Session | null> {
    if (l.session) return l.session
    const plugin = deps.plugins.find((p) => p.manifest.id === source.plugin)
    if (!plugin) {
      store.setSyncState(id, { error: `this build has no plugin named ${source.plugin}` })
      return null
    }
    try {
      const session = await plugin.open(source.config.settings, await deps.secrets(id))
      if (!running || !account(id)) {
        await session.close().catch(() => {})
        return null
      }
      l.session = session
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
    const cameId = it.inode === null ? undefined : l.came.get(it.inode)
    if (cameId !== undefined && store.moveAccountItem(it.id, cameId)) {
      l.came.delete(it.inode!)
      l.listing?.named.add(it.id)
    } else if (it.inode !== null && it.state === 'indexed') l.went.set(it.inode, it.id)
    else store.deleteItem(it.id)
  }

  /** Stores a run of items of one answer, and queues those to read. */
  function put(id: number, l: Live, items: SourceItem[]): void {
    const queue: Array<{ itemId: number; reason: string }> = []
    const stored = store.putAccountItems(id, items.map((item) => ({ item, as: kindOf(item) })))
    items.forEach((item, i) => {
      const s = stored[i]!
      if ('error' in s) return log(`account ${id}: item ${item.id} was not stored: ${s.error}`)
      let itemId = s.id
      let state = s.state
      // In a first listing nothing can have gone.
      const inode = s.was === 'new' && (!l.listing || l.listing.sweeps) ? s.key : null
      if (inode !== null) {
        // It went from another place in this sync: the item that went is this one, and keeps what was read of it.
        const wentId = l.went.get(inode)
        if (wentId !== undefined && store.moveAccountItem(wentId, itemId)) {
          l.went.delete(inode)
          itemId = wentId
          state = 'indexed'
        } else l.came.set(inode, itemId)
      }
      l.listing?.named.add(itemId)
      if (state !== 'pending') return
      // Nothing to fetch: it is found by its name.
      if (item.content === 'none') store.setItemState(itemId, 'meta_only')
      // Given again as it was, as a message whose labels changed is: an entry it has stays where it is.
      else queue.push({ itemId, reason: s.was === 'same' ? 'resume' : s.was })
    })
    store.enqueue(queue)
  }

  function apply(id: number, l: Live, changes: Awaited<ReturnType<Session['sync']>>['changes']): void {
    // Changes are taken in the order given, the items between two removals together.
    let run: SourceItem[] = []
    const flush = () => {
      if (run.length) put(id, l, run)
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
  async function sweep(id: number, l: Live, listing: Listing): Promise<number> {
    const gone: number[] = []
    for (const it of store.unnamedAccountItems(id, listing.named, listing.unlisted)) {
      const cameId = it.inode === null ? undefined : l.came.get(it.inode)
      if (cameId !== undefined && store.moveAccountItem(it.id, cameId)) l.came.delete(it.inode!)
      else gone.push(it.id)
    }
    for (let i = 0; i < gone.length; i += SWEEP_BATCH) {
      if (i > 0) await Bun.sleep(0)
      if (!running || !account(id)) break
      store.deleteItems(gone.slice(i, i + SWEEP_BATCH))
    }
    return gone.length
  }

  async function syncOnce(id: number, l: Live): Promise<void> {
    if (!running) return
    if (deps.paused()) return schedule(id, PAUSED_POLL_MS)
    const source = account(id)
    if (!source) return gone(id, l)
    if (!source.enabled || store.syncState(id).signInFailed) return
    l.syncing = true
    deps.changed()
    const session = await open(id, source, l)
    if (!session) return
    const collections = session.account.collections.filter((c) => source.config.collections[c.id] ?? !c.offByDefault).map((c) => c.id)
    let restarted = false
    try {
      for (let more = true; more && running && account(id); ) {
        if (deps.paused()) return schedule(id, PAUSED_POLL_MS)
        const cursor = l.listing?.sweeps ? l.listing.cursor : store.syncState(id).cursor
        if (cursor === null) {
          // An account with nothing stored has nothing to drop, and keeps its cursor in the index as it goes.
          l.listing = { named: new Set(), unlisted: [], sweeps: store.sourceStats(id).items > 0, cursor: null }
          l.went.clear()
          l.came.clear()
        }
        const listing = l.listing
        let result: Awaited<ReturnType<Session['sync']>>
        try {
          result = await locked(l, () => session.sync({ cursor, collections, limit: SYNC_LIMIT }))
        } catch (err) {
          if (!(err instanceof StaleCursor) || restarted) throw err
          // The account is listed from its start, and what it no longer names is dropped when the list is whole.
          // An item named again at the version it has is not fetched again.
          restarted = true
          log(`account ${id} is read from the start: ${message(err)}`)
          l.listing = null
          store.setSyncState(id, { cursor: null, complete: false })
          continue
        }
        if (!running) return
        if (!account(id)) return gone(id, l)
        const whole = result.complete === true && listing?.sweeps === true
        store.transaction(() => {
          apply(id, l, result.changes)
          if (listing?.sweeps) {
            // Kept here until the listing is whole: see `Listing.sweeps`.
            listing.cursor = result.cursor
            store.setSyncState(id, { error: null, syncedAt: Math.floor(Date.now() / 1000) })
          } else store.setSyncState(id, { cursor: result.cursor, error: null, syncedAt: Math.floor(Date.now() / 1000), ...(result.complete ? { complete: true } : {}) })
        })
        if (listing) listing.unlisted.push(...(result.unlisted ?? []))
        if (whole) {
          const swept = await sweep(id, l, listing!)
          if (!running) return
          if (!account(id)) return gone(id, l)
          store.setSyncState(id, { cursor: result.cursor, complete: true })
          if (swept) log(`account ${id}: ${swept} items it no longer holds were dropped`)
        }
        if (result.complete) l.listing = null
        if (!result.more) settle(l)
        more = result.more
        if (result.changes.length) {
          deps.kick()
          deps.changed()
        }
        // Lets search, RPC and the queue loop run between answers.
        await Bun.sleep(0)
      }
      if (!account(id)) return gone(id, l)
      l.retryMs = 0
      schedule(id, deps.pollMs ?? (session.watch ? POLL_WATCHED_MS : POLL_MS))
    } catch (err) {
      await drop(l)
      if (!running) return
      if (err instanceof SignInFailed) {
        store.setSyncState(id, { signInFailed: true, error: message(err) })
        log(`account ${id} refused the sign-in: ${message(err)}`)
      } else unreachable(id, l, err)
    }
  }

  mkdirSync(deps.dir, { recursive: true, mode: 0o700 })

  return {
    start() {
      running = true
      // What a stop in the middle of a file left behind.
      rmSync(deps.dir, { recursive: true, force: true })
      mkdirSync(deps.dir, { recursive: true, mode: 0o700 })
      for (const s of store.listSources()) if (s.kind === 'account' && s.enabled) schedule(s.id, 0)
    },

    async stop() {
      running = false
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
      if (!l || !session || item.externalId === null) return null
      const into = mkdtempSync(join(deps.dir, 'item-'))
      const done = () => rmSync(into, { recursive: true, force: true })
      try {
        const got = await locked(l, () => session.content(item.externalId!, into))
        if ('text' in got) {
          done()
          return { text: got.text, ...(got.quoted ? { quoted: got.quoted } : {}), done() {} }
        }
        if ('path' in got) {
          done()
          return { path: got.path, done() {} }
        }
        // A plugin names the file: it is read only when it is inside the folder it was given.
        const file = realpathSync(got.file)
        if (!file.startsWith(realpathSync(into) + sep)) throw new Error('the plugin gave a file outside the folder it was given')
        return { file, done }
      } catch (err) {
        done()
        if (err instanceof Unreachable || err instanceof SignInFailed) {
          await drop(l)
          if (running && live.get(item.sourceId) === l) {
            if (err instanceof SignInFailed) store.setSyncState(item.sourceId, { signInFailed: true, error: message(err) })
            else unreachable(item.sourceId, l, err)
            deps.changed()
          }
          return null
        }
        throw err
      }
    },

    state(sourceId) {
      const sync = store.syncState(sourceId)
      const l = live.get(sourceId)
      if (sync.signInFailed) return { state: 'error', lastError: sync.error }
      if (l?.syncing) return { state: 'scanning', lastError: null }
      if (sync.error) return { state: l?.retryMs ? 'offline' : 'error', lastError: sync.error }
      return { state: 'idle', lastError: null }
    },

    busy() {
      return [...live.values()].some((l) => l.running !== null || l.soon)
    },
  }
}
