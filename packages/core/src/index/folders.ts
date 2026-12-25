// Lists folders for the indexer: follows volumes and roots, walks a source and compares it with the store, and takes
// in what the watcher reports. A file to read goes into the queue, which the indexer's loop reads; one that is gone
// leaves the index here.
//
// Deletion rule: an item is dropped only on positive evidence that its file is gone, meaning ENOENT (or a different
// real casing) for that exact path while the source root still exists, is readable and its volume is online. Any other
// failure (unreadable folder, I/O error, vanished root, unplugged drive) leaves the item as it is.
import { accessSync, constants, type Stats, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { type Classification, classify, type MediaFormats } from '../extract/classify.ts'
import { fileFlags } from '../fs/flags.ts'
import { statChanged } from '../fs/hash.ts'
import { type VolumeEvent, type VolumeService } from '../fs/volumes.ts'
import { folderFiles, type IgnoreFn, isIgnoredPath, makeIgnore, type SkipReason, walk, type WalkEntry } from '../fs/walk.ts'
import { type TreeWatcher, watchTree } from '../fs/watcher.ts'
import { indexingInForce } from '../settings.ts'
import type { FolderSource, ItemStat, ItemState, Store } from '../types.ts'
import { NOT_ALLOWED } from '../types.ts'
import { datasetFiles, mediaKindOf } from './dataset.ts'
import { addDirs, entryOf, folderOf, message, probe, statOf, under } from './fs-probe.ts'
import type { Indexer, LeftOut, ScanOptions, ScanResult } from './indexer-types.ts'

/** Above this many removals in one batch, moved files are not looked for (one lookup per removal). */
const MOVE_SEARCH_MAX = 20_000
const SCAN_BATCH = 500

/** Thrown out of work that a stop interrupted. */
export class Stopped extends Error {}
/** A length of time for the log: "42 s", "3 min". */
export const span = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)

interface Deps {
  store: Store
  policy: () => ReturnType<typeof indexingInForce>
  /** The picture and sound formats that are read now. */
  media: () => MediaFormats
  volumes: VolumeService | null
  log: (line: string) => void
  /** The status changed. */
  changed: () => void
  /** Entries were queued: wakes the queue loop. */
  kick: () => void
  running: () => boolean
  /** Stopping, with the queue loop still on its way out: a walk ends there. */
  stopping: () => boolean
  datalessFlag: number
  watch?: boolean
  watchDebounceMs?: number
  rootCheckMs?: number
}

/**
 * What the path of a queued item holds now: a file to read, or what its entry comes to without one. `drop`: the entry
 * is done with and its item stays. `remove`: the item goes too. `retry`: the disk did not say, and the entry is tried again.
 */
export type Located = { source: FolderSource; root: string; abs: string; stats: Stats } | { drop: true } | { remove: true } | { retry: string }

export interface FolderSync {
  /** Reads which volumes are mounted, and follows mounts from here on. */
  start(): Promise<void>
  /** Scans every enabled folder, and looks at their roots on a timer. */
  scanAll(): void
  stop(): Promise<void>
  scan(sourceId: number, o?: ScanOptions): Promise<ScanResult>
  rescan(sourceId: number, o?: ScanOptions): Promise<ScanResult>
  /** Stops watching a source that is being removed. */
  unwatch(sourceId: number): Promise<void>
  /** Drops what is kept in memory about a source that was removed. */
  forget(sourceId: number): void
  folder(id: number): FolderSource | null
  rootPresent(s: FolderSource): string | null
  locate(sourceId: number, path: string): Located
  classifyIn(source: FolderSource, rel: string, size: number): Classification
  /** What listing says of each folder: offline, scanning or in error, and null where only the queue loop can say. */
  states(): Array<{ id: number; state: 'offline' | 'scanning' | 'error' | null; lastError: string | null; leftOut?: LeftOut }>
  listSkipped: Indexer['listSkipped']
  /** A scan is running. */
  busy(): boolean
  /** Resolves once the scans begun at start have ended. */
  ready(): Promise<void>
}

export function createFolderSync(deps: Deps): FolderSync {
  const { store, policy, media, volumes, log, changed, kick, datalessFlag } = deps
  const running = deps.running
  // Folders are read here. An account is read through its plugin.
  const folders = () => store.listSources().filter((s) => s.kind === 'folder')
  const folder = (id: number) => {
    const s = store.getSource(id)
    return s?.kind === 'folder' ? s : null
  }
  let volumeWatch: { stop(): void } | null = null
  let rootTimer: ReturnType<typeof setInterval> | null = null
  let startupScans: Promise<void> | null = null
  const leftOut = new Map<number, LeftOut>()
  /**
   * Per source, the folders that look like a dataset, with how many of their files are listed by name for it. Kept
   * in memory: the first scan after a start decides again, by the bar a folder has to clear to become one.
   */
  const datasets = new Map<number, Map<string, number>>()
  const datasetsOf = (sourceId: number) => {
    let d = datasets.get(sourceId)
    if (!d) datasets.set(sourceId, (d = new Map()))
    return d
  }
  /**
   * Decides from the names of its files whether a folder looks like a dataset. Never the source's root, which the
   * user chose, nor a folder they asked to have read. True when the answer changed.
   */
  function judgeFolder(source: FolderSource, dir: string, names: string[]): boolean {
    const known = datasetsOf(source.id)
    const was = known.has(dir)
    const files = dir === '' || readAnyway(source, dir) ? 0 : datasetFiles(names, mediaKindOf(media()), was)
    if (files) known.set(dir, files)
    else known.delete(dir)
    return was !== files > 0
  }
  /** Asked to be read: from the moment it is asked, before the scan that follows has reached the folder. */
  const readAnyway = (source: FolderSource, dir: string) => (source.config.readAnyway ?? []).some((r) => under(dir, r))
  /** The folders of a source that look like a dataset, with how many files each lists by name. */
  const datasetsIn = (source: FolderSource) => [...(datasets.get(source.id) ?? [])].filter(([dir]) => !readAnyway(source, dir))
  /** How a file is read: as classify says, except that the media of a folder that looks like a dataset is listed by name. */
  function classifyIn(source: FolderSource, rel: string, size: number): Classification {
    const c = classify(rel, size, source.config, policy().unread, media())
    const timed = c.mode === 'picture' || c.mode === 'audio' || c.mode === 'video'
    const dir = folderOf(rel)
    return timed && datasets.get(source.id)?.has(dir) && !readAnyway(source, dir) ? { ...c, mode: 'meta_only' } : c
  }
  const ignoreFor = (source: FolderSource, root: string): IgnoreFn => {
    const g = policy().exclude
    return makeIgnore(root, { excludeGlobs: [...g.patterns, ...source.config.excludeGlobs], includeHidden: !g.hidden, folders: g.folders, projectFolders: g.projectFolders, projectMarkers: g.projectMarkers, packages: g.packages })
  }

  const watchers = new Map<number, TreeWatcher>()
  const scanning = new Set<number>()
  /** Sources to scan again once the running scan ends; the value is retryErrors. */
  const rescanAgain = new Map<number, boolean>()
  /** Folders to scan once the running scan of their source ends. */
  const pendingFolders = new Map<number, Set<string>>()
  /** Folders known to hold items, per source, so a vanished path can be told apart from a temp file. */
  const knownDirs = new Map<number, Set<string>>()
  /** Sources whose root folder was missing; the root check rescans them when it is back. */
  const missingRoot = new Set<number>()
  /** Sources whose watcher failed and was closed; the root check starts a new one. */
  const deadWatch = new Set<number>()
  const lastError = new Map<number, string>()

  // ---------- sources and volumes ----------

  /** Absolute root of an online source, null while its volume is offline. */
  function sourceRoot(s: FolderSource): string | null {
    const v = store.getVolume(s.volumeUuid)
    if (!v || !v.online || !v.mountPoint) return null
    return s.root ? join(v.mountPoint, s.root) : v.mountPoint
  }

  /** The root, when it is an existing, readable folder on an online volume: only then is a missing file really gone. */
  function rootPresent(s: FolderSource): string | null {
    const root = sourceRoot(s)
    if (!root) return null
    try {
      if (!statSync(root).isDirectory()) return null
      // Windows has no search permission on a folder to ask about.
      accessSync(root, process.platform === 'win32' ? constants.R_OK : constants.R_OK | constants.X_OK)
    } catch {
      return null
    }
    return root
  }

  /** Never delete items because a root went missing: the user may have moved, renamed or unplugged it. */
  function markMissing(sourceId: number, root: string): void {
    if (!missingRoot.has(sourceId)) log(`source ${sourceId}: folder not found or unreadable: ${root}; its items are kept`)
    missingRoot.add(sourceId)
    lastError.set(sourceId, `folder not found: ${root}`)
    void unwatch(sourceId)
    changed()
  }

  function dirsOf(sourceId: number): Set<string> {
    let d = knownDirs.get(sourceId)
    if (!d) knownDirs.set(sourceId, (d = new Set()))
    return d
  }

  async function refreshVolumes(): Promise<void> {
    if (!volumes) return
    const mounted = new Map((await volumes.listMounted()).map((v) => [v.uuid, v]))
    for (const m of mounted.values()) store.upsertVolume({ ...m, online: true })
    for (const v of store.listVolumes()) if (v.online && !mounted.has(v.uuid)) store.setVolumeMount(v.uuid, null)
  }

  const rescanLogged = (sourceId: number) =>
    void rescan(sourceId).catch((err) => {
      if (!(err instanceof Stopped)) log(`rescan of source ${sourceId} failed: ${message(err)}`)
    })

  function onVolumeEvent(e: VolumeEvent): void {
    // A store error here must not escape into the helper's read loop.
    try {
      if (e.type === 'mount' || e.type === 'rename') {
        if (!store.getVolume(e.volume.uuid)) return
        store.upsertVolume({ ...e.volume, online: true })
        // Mount: FSEvents history is not reliable on external volumes, so rescan by stat. Rename: the mount point moved,
        // so every watcher on the volume points at a path that no longer exists. rescan() re-watches either way.
        for (const s of folders()) if (s.volumeUuid === e.volume.uuid && s.enabled) rescanLogged(s.id)
      } else if (e.type === 'unmount') {
        const v = store.listVolumes().find((x) => x.online && x.mountPoint === e.mountPoint)
        if (!v) return
        for (const s of folders()) if (s.volumeUuid === v.uuid) void unwatch(s.id)
        store.setVolumeMount(v.uuid, null)
      } else {
        void resync().catch((err) => log(`volume resync failed: ${message(err)}`))
      }
    } catch (err) {
      log(`volume event ${e.type} failed: ${message(err)}`)
    } finally {
      changed()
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
        if (v.online && s.enabled) rescanLogged(s.id)
        else void unwatch(s.id)
      }
    }
  }

  /** Picks up roots that came back, and drops watchers on roots that went away. */
  function checkRoots(): void {
    try {
      for (const s of folders()) {
        if (!s.enabled || scanning.has(s.id) || !sourceRoot(s)) continue
        const root = rootPresent(s)
        if (!root) {
          if (watchers.has(s.id) || deadWatch.has(s.id)) markMissing(s.id, sourceRoot(s)!)
        } else if (missingRoot.has(s.id) || deadWatch.has(s.id)) {
          log(`source ${s.id}: ${missingRoot.has(s.id) ? 'folder is back' : 'watching again'}: ${root}`)
          rescanLogged(s.id)
        }
      }
    } catch (err) {
      log(`root check failed: ${message(err)}`)
    }
  }

  function locate(sourceId: number, path: string): Located {
    const source = folder(sourceId)
    // A removed source took its items with it.
    if (!source) return { drop: true }
    const root = sourceRoot(source)
    // Offline: drop the entry; the item stays as it is and the rescan on mount enqueues it again.
    if (!root) return { drop: true }
    const abs = join(root, path)
    // A path the skip rules now exclude (a rule was added, or a folder became a code project) leaves the index
    // even though the file is still on disk.
    if (isIgnoredPath(ignoreFor(source, root), path, false)) return { remove: true }
    // Deletes and upserts both start from what is on disk now: a delete whose file is back is indexed instead.
    const p = probe(abs, path)
    // Not evidence of anything: retry with backoff, the item stays as it is.
    if (p.kind === 'unknown') return { retry: p.error }
    if (p.kind === 'gone' || p.stats.isDirectory()) {
      // The whole root is missing (moved, renamed, unplugged): keep the item; the root check rescans on return.
      if (rootPresent(source) !== root) {
        markMissing(source.id, root)
        return { drop: true }
      }
      return { remove: true }
    }
    // Symlinks, sockets and the like are not indexed; leave whatever the item says.
    if (!p.stats.isFile()) return { drop: true }
    return { source, root, abs, stats: p.stats }
  }

  // ---------- scanning ----------

  type Known = ItemStat & { id: number; state: ItemState }

  /** A file to queue: its item, why, and its time, which orders the queue. */
  type Queued = { id: number; path: string; reason: string; mtime: number }

  /** Upserts metadata for one file and returns the queue entry it needs, if any. */
  function noteFile(source: FolderSource, f: WalkEntry, known: Known | undefined, force: boolean, retryErrors = false): Queued | null {
    const stat = statOf(f.rel, f)
    const c = classifyIn(source, f.rel, f.size)
    // A cloud placeholder: reading it would download it. Catalogue it by name until it is local.
    const dataless = (f.flags & datalessFlag) !== 0
    const mode = dataless ? 'meta_only' : c.mode
    if (known && !statChanged(known, stat) && !force) {
      // A file part read is read on, unless it is no longer to be read (its kind was turned off on the way).
      const queued = (reason: string): Queued => ({ id: known.id, path: f.rel, reason, mtime: stat.mtime })
      if (known.state === 'pending') return queued(mode === 'meta_only' ? 'reclassify' : 'resume')
      if (known.state === 'error') return retryErrors ? queued('retry') : null
      // Evicted to the cloud after indexing: the indexed text still matches the bytes.
      if (dataless && known.state === 'indexed') return null
      // Classification changed (includeCode toggled, or a placeholder was downloaded) without a content change.
      if ((mode === 'meta_only') !== (known.state === 'meta_only')) {
        // Listed by name and now to be read (its kind was turned on): it counts among what waits to be read from here on.
        if (known.state === 'meta_only') store.setItemState(known.id, 'pending')
        return queued('reclassify')
      }
      return null
    }
    const id = store.upsertItem({ ...stat, sourceId: source.id, kind: c.kind, title: basename(f.rel), ext: c.ext })
    // Media and other catalogue-only files never need the queue unless they used to have content.
    if (mode === 'meta_only' && !(known && known.state === 'indexed')) {
      store.setItemState(id, 'meta_only')
      return null
    }
    return { id, path: f.rel, reason: known ? 'changed' : 'new', mtime: stat.mtime }
  }

  /**
   * Drops the items of paths that a listing no longer found, each on proof alone: the rules leave the path out now,
   * or nothing is there while the root is. A path that holds a file after all is noted as a changed file is, and
   * returned to be queued. Anything else says nothing, and the item stays.
   */
  async function dropGone(source: FolderSource, root: string, paths: string[]): Promise<Queued[]> {
    const ignore = ignoreFor(source, root)
    const back: Queued[] = []
    for (let i = 0; i < paths.length; i += SCAN_BATCH) {
      if (i > 0) await Bun.sleep(0)
      const now = folder(source.id)
      if (!now || sourceRoot(now) !== root) break
      const gone: string[] = []
      const found: WalkEntry[] = []
      let proven = true
      for (const rel of paths.slice(i, i + SCAN_BATCH)) {
        // A path the skip rules now exclude (a rule was added, or a folder became a code project) leaves the index
        // even though the file is still on disk.
        if (isIgnoredPath(ignore, rel, false)) {
          gone.push(rel)
          continue
        }
        const abs = join(root, rel)
        const p = probe(abs, rel)
        if (p.kind === 'gone' || (p.kind === 'present' && p.stats.isDirectory())) {
          gone.push(rel)
          proven = false
        } else if (p.kind === 'present' && p.stats.isFile()) found.push(entryOf(rel, p.stats, fileFlags(abs)))
      }
      // The whole root is missing (moved, renamed, unplugged): nothing is proven gone, and the root check rescans on return.
      if (!proven && rootPresent(now) !== root) {
        markMissing(source.id, root)
        break
      }
      store.transaction(() => {
        for (const rel of gone) store.deleteItemByPath(source.id, rel)
        for (const f of found) {
          const q = noteFile(now, f, knownItem(source.id, f.rel), true)
          if (q) back.push(q)
        }
      })
    }
    return back
  }

  /** Changes being taken in after their listing ended. */
  let settling = 0

  async function enqueue(source: FolderSource, root: string, deletes: string[], upserts: Queued[]) {
    settling++
    try {
      await settle(source, root, deletes, upserts)
    } finally {
      settling--
    }
  }

  async function settle(source: FolderSource, root: string, deletes: string[], upserts: Queued[]) {
    const sourceId = source.id
    // A file that vanished from one path and appeared at another is the same file moved or renamed: its item takes
    // the new path and keeps its passages, instead of being removed and indexed again.
    const fresh = upserts.filter((u) => u.reason === 'new')
    if (deletes.length && fresh.length && deletes.length <= MOVE_SEARCH_MAX) {
      const oldPath = new Map<number, string>()
      for (const path of deletes) {
        const it = store.getItemByPath(sourceId, path)
        if (it && it.inode !== null && it.state === 'indexed') oldPath.set(it.inode, path)
      }
      const moved = new Set<string>()
      if (oldPath.size) {
        for (const u of fresh) {
          const inode = store.getItemByPath(sourceId, u.path)?.inode
          const from = inode == null ? undefined : oldPath.get(inode)
          if (from === undefined || !store.moveItem(sourceId, from, u.path)) continue
          oldPath.delete(inode!)
          moved.add(from).add(u.path)
        }
      }
      if (moved.size) {
        deletes = deletes.filter((p) => !moved.has(p))
        upserts = upserts.filter((u) => !moved.has(u.path))
        changed()
      }
    }
    if (deletes.length) {
      upserts.push(...(await dropGone(source, root, deletes)))
      changed()
    }
    // Newest files first, for a store that hands out entries in the order they were queued.
    upserts.sort((a, b) => b.mtime - a.mtime)
    const entries = upserts.map((u) => ({ itemId: u.id, reason: u.reason }))
    // A first scan queues every file; in one transaction that would hold up search for seconds.
    for (let i = 0; i < entries.length; i += SCAN_BATCH) {
      if (i > 0) await Bun.sleep(0)
      store.enqueue(entries.slice(i, i + SCAN_BATCH))
    }
    if (entries.length) kick()
  }

  /**
   * Scans a whole source, or only `folders` below its root (new, moved or vanished folders from the watcher). Runs in
   * batches that yield to the event loop, so search and RPC stay responsive.
   */
  async function scan(sourceId: number, o: ScanOptions & { folders?: string[]; again?: boolean } = {}): Promise<ScanResult> {
    const result: ScanResult = { files: 0, added: 0, changed: 0, deleted: 0, unchanged: 0 }
    if (scanning.has(sourceId)) {
      if (o.folders) {
        const set = pendingFolders.get(sourceId) ?? new Set()
        for (const f of o.folders) set.add(f)
        pendingFolders.set(sourceId, set)
      } else rescanAgain.set(sourceId, (rescanAgain.get(sourceId) ?? false) || (o.retryErrors ?? false))
      return result
    }
    const source = folder(sourceId)
    if (!source || !source.enabled) return { ...result, skipped: 'disabled' }
    const root = sourceRoot(source)
    if (!root) {
      changed()
      return { ...result, skipped: 'offline' }
    }
    if (rootPresent(source) !== root) {
      markMissing(sourceId, root)
      return { ...result, skipped: 'missing_root' }
    }
    if (!o.folders) {
      missingRoot.delete(sourceId)
      deadWatch.delete(sourceId)
      lastError.delete(sourceId)
    }
    scanning.add(sourceId)
    changed()
    const startedAt = Date.now()
    // A scan of single folders is what the watcher asks for all day, and a short scan is walked once more for what
    // the watcher missed while it started (rescan): those are only worth a line when they found something.
    const always = !o.folders && !o.again
    if (always) log(`scan of ${source.name} started`)
    try {
      await walkAndDiff(source, root, o.folders ?? null, o.retryErrors ?? false, result)
      if (always || result.added + result.changed + result.deleted > 0) {
        const what = o.folders ? `${o.folders.length} changed folder(s) of ${source.name}` : source.name
        log(`scan of ${what} done in ${span(Date.now() - startedAt)}: ${result.files} files, ${result.added} added, ${result.changed} changed, ${result.deleted} deleted`)
      }
      return result
    } finally {
      scanning.delete(sourceId)
      changed()
      const again = rescanAgain.get(sourceId)
      rescanAgain.delete(sourceId)
      const folders = pendingFolders.get(sourceId)
      pendingFolders.delete(sourceId)
      const next = again !== undefined ? { retryErrors: again } : folders?.size ? { folders: [...folders] } : null
      if (next && running()) {
        void scan(sourceId, next).catch((err) => {
          if (!(err instanceof Stopped)) log(`scan of source ${sourceId} failed: ${message(err)}`)
        })
      }
    }
  }

  async function walkAndDiff(source: FolderSource, root: string, folderList: string[] | null, retryErrors: boolean, result: ScanResult) {
    const ignore = ignoreFor(source, root)
    const dirs = dirsOf(source.id)
    // Nested folders are covered by their parent.
    const folders = folderList
      ?.filter((f) => !isIgnoredPath(ignore, f, true))
      .filter((f, _, all) => !all.some((g) => g !== f && under(f, g)))
    const inScope = (path: string) => !folders || folders.some((f) => under(path, f))

    const known = new Map<string, Known>()
    // A folder scan only needs the known items below folders that held some.
    if (!folders || folders.some((f) => dirs.has(f))) {
      for (const s of store.iterateItemStats(source.id)) if (inScope(s.path)) known.set(s.path, s)
    }
    if (!folders) {
      dirs.clear()
      for (const p of known.keys()) addDirs(dirs, p)
    }

    // Folders and files the walk could not read: their absence proves nothing, so their items are kept.
    const failedDirs: { rel: string; code: string }[] = []
    const failedFiles = new Set<string>()
    const onError = (rel: string, err: NodeJS.ErrnoException, isDir: boolean) => {
      if (isDir) failedDirs.push({ rel, code: err.code ?? err.message })
      else if (err.code !== 'ENOENT') failedFiles.add(rel)
    }
    // What a scan of the whole source leaves out, for the user to see (a scan of some folders says nothing of the rest).
    const skipped: LeftOut = {}
    const onSkip = (_rel: string, isDir: boolean, why: SkipReason) => {
      const n = (skipped[why] ??= { folders: 0, files: 0 })
      if (isDir) n.folders++
      else n.files++
    }
    const starts: string[] = []
    if (!folders) starts.push('')
    for (const f of folders ?? []) {
      const p = probe(join(root, f), f)
      if (p.kind === 'present' && p.stats.isDirectory()) starts.push(f)
      else if (p.kind === 'unknown') failedDirs.push({ rel: f, code: p.error })
      else {
        // Gone (deleted, moved away or renamed): everything known below it is a delete candidate.
        dirs.delete(f)
        for (const d of dirs) if (d.startsWith(`${f}/`)) dirs.delete(d)
      }
    }

    // Each folder is judged from its names before its files are noted, so they are noted as it now is.
    const seen = new Set<string>()
    const onFolder = (dir: string, names: string[]) => {
      seen.add(dir)
      judgeFolder(source, dir, names)
    }
    const upserts: Queued[] = []
    let batch: WalkEntry[] = []
    const flush = () => {
      store.transaction(() => {
        for (const f of batch) {
          const k = known.get(f.rel)
          known.delete(f.rel)
          addDirs(dirs, f.rel)
          const q = noteFile(source, f, k, false, retryErrors)
          if (!k) result.added++
          else if (statChanged(k, statOf(f.rel, f))) result.changed++
          else result.unchanged++
          if (q) upserts.push(q)
        }
      })
      batch = []
    }
    for (const from of starts) {
      for (const f of walk(root, ignore, { from, onError, onSkip, onFolder })) {
        if (deps.stopping()) throw new Stopped()
        result.files++
        batch.push(f)
        if (batch.length >= SCAN_BATCH) {
          flush()
          changed()
          await Bun.sleep(0) // let watchers, RPC and the queue loop run
        }
      }
    }
    flush()
    if (!folders) leftOut.set(source.id, skipped)
    // A folder the walk did not reach (gone, or now left out) is no longer a dataset; one it could not read stays as it was.
    const ds = datasetsOf(source.id)
    for (const d of ds.keys()) if (inScope(d) && !seen.has(d) && !failedDirs.some((f) => under(d, f.rel))) ds.delete(d)

    let deletes: string[] = []
    if (rootPresent(source) !== root) {
      // The root vanished, became unreadable or its volume went offline during the walk: nothing is proven gone.
      log(`scan of ${source.name}: the folder disappeared during the scan; no items were removed`)
      markMissing(source.id, root)
    } else {
      deletes = [...known.keys()].filter((p) => !failedFiles.has(p) && !failedDirs.some((d) => under(p, d.rel)))
    }
    if (failedDirs.length) {
      const sample = failedDirs.slice(0, 3).map((d) => `${d.rel || '.'} (${d.code})`).join(', ')
      log(`scan of ${source.name}: could not read ${failedDirs.length} folder(s), their items are kept: ${sample}`)
      // The folder itself is there and may not be listed: said on the source, where an empty folder would look the same.
      if (!folders && failedDirs.some((d) => d.rel === '' && (d.code === 'EPERM' || d.code === 'EACCES'))) lastError.set(source.id, `${NOT_ALLOWED} ${root}`)
    }
    result.deleted = deletes.length
    await enqueue(source, root, deletes, upserts)
  }

  // ---------- watching ----------

  async function watchSource(source: FolderSource): Promise<void> {
    if (deps.watch === false || watchers.has(source.id)) return
    const root = rootPresent(source)
    if (!root) return
    const ignore = ignoreFor(source, root)
    const w = await watchTree(root, {
      ignore,
      ...(deps.watchDebounceMs ? { debounceMs: deps.watchDebounceMs } : {}),
      onChanges: (paths) => onChanges(source.id, root, ignore, paths),
      onOverflow: () => rescanLogged(source.id),
      onError: (err) => {
        // A watcher that failed reports nothing more: on Windows that is what deleting the folder does to it, and the
        // folder can be back before the next look at the roots. That look starts a new one.
        log(`source ${source.id}: watcher failed: ${err.message}`)
        lastError.set(source.id, `watcher: ${err.message}`)
        deadWatch.add(source.id)
        void unwatch(source.id)
        changed()
      },
    })
    if (watchers.has(source.id) || !running()) await w.close()
    else watchers.set(source.id, w)
  }

  /** Watchers being closed. Not everyone who closes one waits for it (markMissing), and the next one must. */
  const closes = new Map<number, Promise<void>>()

  /** Resolves when the source has no watcher, one closed earlier and still on its way out included. */
  async function unwatch(sourceId: number): Promise<void> {
    const w = watchers.get(sourceId)
    watchers.delete(sourceId)
    if (w) {
      const before = closes.get(sourceId)
      const p: Promise<void> = (async () => {
        await before?.catch(() => {})
        await w.close()
      })().finally(() => {
        if (closes.get(sourceId) === p) closes.delete(sourceId)
      })
      closes.set(sourceId, p)
    }
    await closes.get(sourceId)
  }

  function onChanges(sourceId: number, root: string, ignore: IgnoreFn, paths: Set<string>): void {
    // Runs on a timer: a throw here would be an uncaught exception that ends the daemon.
    try {
      handleChanges(sourceId, root, ignore, paths)
    } catch (err) {
      log(`watcher update for source ${sourceId} failed: ${message(err)}`)
    }
  }

  function handleChanges(sourceId: number, root: string, ignore: IgnoreFn, paths: Set<string>): void {
    const source = folder(sourceId)
    if (!source || !source.enabled || sourceRoot(source) !== root) return
    if (paths.has('') || rootPresent(source) !== root) {
      // The root itself was deleted, moved or replaced. Its subscription may be dead: start over (or wait for it).
      rescanLogged(sourceId)
      return
    }
    const dirs = dirsOf(sourceId)
    const deletes: string[] = []
    const upserts: Queued[] = []
    const folders: string[] = []
    // A picture, recording or video that came or went can make its folder a dataset, or stop it being one: the folder
    // is judged again from its names, as a scan does, before its files are noted. One that changed is scanned, so
    // what was read in it goes back to its name, or what was listed by name is read.
    const kindOf = mediaKindOf(media())
    for (const dir of new Set([...paths].filter((rel) => kindOf(rel)).map(folderOf))) {
      if (!dir) continue
      let names: string[]
      try {
        names = folderFiles(root, dir, ignore)
      } catch {
        continue // gone or unreadable: its own event, or the next scan, settles it
      }
      if (judgeFolder(source, dir, names)) folders.push(dir)
    }
    store.transaction(() => {
      for (const rel of paths) {
        const abs = join(root, rel)
        const p = probe(abs, rel)
        if (p.kind === 'unknown') continue
        if (p.kind === 'gone') {
          if (store.getItemByPath(sourceId, rel)) deletes.push(rel)
          // A folder with indexed files went away (or was renamed; the new name arrives as its own event).
          else if (dirs.has(rel)) folders.push(rel)
        } else if (p.stats.isDirectory()) {
          // Moved or copied in: FSEvents may report only the folder itself. Scanned in yielding batches.
          if (!isIgnoredPath(ignore, rel, true)) folders.push(rel)
        } else if (p.stats.isFile()) {
          const q = noteFile(source, entryOf(rel, p.stats, fileFlags(abs)), knownItem(sourceId, rel), true)
          addDirs(dirs, rel)
          if (q) upserts.push(q)
        }
      }
    })
    void enqueue(source, root, deletes, upserts).catch((err) => log(`could not queue changes: ${message(err)}`))
    if (folders.length) {
      void scan(sourceId, { folders }).catch((err) => {
        if (!(err instanceof Stopped)) log(`scan of changed folders in source ${sourceId} failed: ${message(err)}`)
      })
    }
    changed()
  }

  function knownItem(sourceId: number, rel: string): Known | undefined {
    const it = store.getItemByPath(sourceId, rel)
    return it ? { path: it.path, size: it.size, mtime: it.mtime, birthtime: it.birthtime, inode: it.inode, id: it.id, state: it.state } : undefined
  }

  async function rescan(sourceId: number, o: ScanOptions = {}): Promise<ScanResult> {
    // A watcher on a root that was deleted or moved away can be dead while still in the map: always start a new one.
    const closing = unwatch(sourceId)
    // scan() marks the source as scanning before its first await, so status never shows a gap.
    const scanned = scan(sourceId, o)
    scanned.catch(() => {}) // handled by the await below; this keeps an early failure from counting as unhandled
    // @parcel/watcher shares one stream per path: the old subscription must be gone before the new one starts.
    // The new one is up while the walk runs, so changes made during a long scan are not missed.
    let walked = false
    scanned.then(() => (walked = true), () => {})
    await closing
    const source = folder(sourceId)
    if (source && source.enabled && running()) await watchSource(source)
    // On Windows the watcher's addon says it is subscribed before it has asked the system for changes (it queues that
    // for its own thread), and what happens until then is never reported: on a busy machine a write 20 ms later was
    // missed, one 100 ms later was not. The wait is here, where stop() can already close the watcher.
    if (process.platform === 'win32' && watchers.has(sourceId)) await Bun.sleep(250)
    // A short walk can be over before the watcher is up. A file made in between was seen by neither: walk once more.
    const again = walked && running() && watchers.has(sourceId)
    let r = await scanned
    if (again && !r.skipped) r = await scan(sourceId, { ...o, again: true })
    if (r.skipped) await unwatch(sourceId)
    return r
  }

  return {
    async start() {
      await refreshVolumes()
      if (volumes) volumeWatch = volumes.watch(onVolumeEvent)
    },

    scanAll() {
      rootTimer = setInterval(checkRoots, deps.rootCheckMs ?? 30_000)
      rootTimer.unref?.()
      startupScans = (async () => {
        for (const s of folders()) {
          if (!s.enabled || !running()) continue
          await rescan(s.id).catch((err) => {
            if (err instanceof Stopped) return
            log(`scan of ${s.name} failed: ${message(err)}`)
            lastError.set(s.id, message(err))
          })
        }
        changed()
      })()
    },

    async stop() {
      volumeWatch?.stop()
      volumeWatch = null
      if (rootTimer) clearInterval(rootTimer)
      rootTimer = null
      await startupScans
      await Promise.all([...watchers.keys()].map(unwatch))
    },

    scan,
    rescan,
    unwatch,
    forget(sourceId) {
      lastError.delete(sourceId)
      datasets.delete(sourceId)
      missingRoot.delete(sourceId)
      knownDirs.delete(sourceId)
    },
    folder,
    rootPresent,
    locate,
    classifyIn,

    states() {
      return folders().map((s) => {
        const state = !sourceRoot(s) ? 'offline' : scanning.has(s.id) ? 'scanning' : lastError.has(s.id) ? 'error' : null
        const ds = datasetsIn(s)
        const out: LeftOut | undefined = ds.length ? { ...leftOut.get(s.id), dataset: { folders: ds.length, files: ds.reduce((n, [, files]) => n + files, 0) } } : leftOut.get(s.id)
        return { id: s.id, state, lastError: lastError.get(s.id) ?? null, ...(out ? { leftOut: out } : {}) }
      })
    },

    listSkipped(sourceId, limit) {
      const source = folder(sourceId)
      const root = source && rootPresent(source)
      if (!source || !root) return []
      const out: Array<{ path: string; folder: boolean; why: SkipReason; files?: number }> = datasetsIn(source)
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, limit)
        .map(([path, files]) => ({ path, folder: true, why: 'dataset' as const, files }))
      if (out.length < limit) for (const _ of walk(root, ignoreFor(source, root), { onSkip: (path, folder, why) => void (out.length < limit && out.push({ path, folder, why })) })) if (out.length >= limit) break
      return out
    },

    busy: () => scanning.size > 0 || settling > 0,
    ready: async () => void (await startupScans),
  }
}
