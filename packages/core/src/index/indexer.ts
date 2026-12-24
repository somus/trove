// The indexer: scans sources into the store, drains the queue (extract -> OCR -> chunk -> embed -> store), follows
// live changes and volume mounts, and reports status.
//
// Deletion rule: an item is dropped only on positive evidence that its file is gone, meaning ENOENT (or a different
// real casing) for that exact path while the source root still exists, is readable and its volume is online. Any other
// failure (unreadable folder, I/O error, vanished root, unplugged drive) leaves the item as it is.
import { accessSync, constants, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createAccountSync } from './accounts.ts'
import { isEmbedderUnavailable } from '../embed/embedder.ts'
import { chunkText } from '../extract/chunk.ts'
import { type Classification, classify, type MediaFormats } from '../extract/classify.ts'
import { createExtractor, type Extracted, MAX_TEXT_CHARS, Unreadable } from '../extract/extractor.ts'
import { defaultOcr, TextTimeout, TIMEOUTS_IN_A_ROW } from '../extract/ocr.ts'
import { defaultAudio, HOP_SECONDS, SPEECH_SECONDS } from '../extract/audio.ts'
import { defaultVideo, FRAME_SECONDS } from '../extract/video.ts'
import { defaultPictures } from '../extract/picture.ts'
import { fileFlags, SF_DATALESS } from '../fs/flags.ts'
import { hashFile, sameHash, statChanged } from '../fs/hash.ts'
import { helperVolumes, type VolumeEvent } from '../fs/volumes.ts'
import { folderFiles, type IgnoreFn, isIgnoredPath, makeIgnore, type SkipReason, walk, type WalkEntry } from '../fs/walk.ts'
import { indexingInForce } from '../settings.ts'
import { type TreeWatcher, watchTree } from '../fs/watcher.ts'
import { toBinary, toInt8 } from '../search/quantize.ts'
import type { Chunk } from '../extract/chunk.ts'
import type { ChunkInput, Item, ItemKind, ItemStat, ItemState, MediaProgress, QueueEntry, QueueOp, FolderSource, StoredVector } from '../types.ts'
import { NOT_ALLOWED } from '../types.ts'
import { datasetFiles, mediaKindOf } from './dataset.ts'
import { pmsetPower, shouldPauseForPower, thermalPressure, withinHours } from './power.ts'
import { addDirs, entryOf, folderOf, message, probe, statOf, under } from './fs-probe.ts'
import { type Indexer, type IndexerOptions, type IndexerStatus, type LeftOut, OCR_OFF_NOTE, SPEECH_REASON, type ScanOptions, type ScanResult, type SourceState } from './indexer-types.ts'

export { type Indexer, type IndexerOptions, type IndexerStatus, type LeftOut, OCR_OFF_NOTE, SPEECH_REASON, type ScanOptions, type ScanResult, type SourceState } from './indexer-types.ts'

const RATE_WINDOW_MS = 20_000
/** The time estimate looks at the files finished in this window, and waits for this much to go on. */
const ETA_WINDOW_MS = 5 * 60_000
const ETA_MIN_MS = 15_000
const ETA_MIN_FILES = 5
/** How long the answer to whether a recording or video is queued is used for the time estimate before it is asked again. */
const MEDIA_QUEUED_MS = 10_000
/** Above this many removals in one batch, moved files are not looked for (one lookup per removal). */
const MOVE_SEARCH_MAX = 20_000
/** An extraction that took at least this long is kept for a long file's second pass. */
const EXTRACT_KEEP_MS = 1000
const IDLE_POLL_MS = 5_000
/** While files are worked through, the log says how many at most this often. */
const PROGRESS_LOG_MS = 600_000
const POWER_POLL_MS = 60_000
/** While the machine is warm or hot, or files are worked through at a pace that follows the heat, it is read this often: the pace follows it, and a wait ends soon after the machine cools. */
const HEAT_POLL_MS = 15_000
/**
 * The rest after each batch, as a share of the time the batch took, while the machine is warm: longer by a step at
 * each reading that finds it still warm, halved at each that finds it cool, and none below the least. At the most
 * the models work a quarter of the time.
 */
const PACE_STEP = 0.5
const PACE_MAX = 3
const PACE_LEAST = 0.25
/** On battery with `onBattery: 'recent'`, files changed within this long are still indexed. */
const RECENT_S = 86_400
const EMBEDDER_RETRY_MAX_MS = 300_000
const FLUSH_ITEMS = 16
const FLUSH_MS = 1_000
const SCAN_BATCH = 500
/** Passages of a long file indexed on its first pass (about 30,000 tokens). */
const FIRST_STEP_CHUNKS = 64
/** Windows of a long recording, or frames of a long video, indexed on its first pass: its first five minutes. */
const FIRST_STEP_PIECES = 60
/** How often the vectors of a recording or video that is being read are put away, so a stop loses no more work than this. */
const MEDIA_KEEP_MS = 30_000
/** Documents with more passages than this are stored a slice at a time. */
const SLICED_CHUNKS = 500
/** Items of accounts read in one round of the queue loop, after the files of that round. */
const ACCOUNT_ROUND = 16
/** Queue reason of the second pass over a long file. The store hands these out last. */
const REST = 'rest'
/** How the note on a recording or video read in part names each part of it. */
const PART_NAMES = { speech: 'what is said', picture: 'what it shows', audio: 'how it sounds' } as const

class Stopped extends Error {}
/** Why indexing waits altogether, as the log says it. */
const HELD = { battery: 'the machine is on battery', heat: 'the machine is hot', hours: 'it is outside the hours set' }
/** A length of time for the log: "42 s", "3 min". */
const span = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)

/** The embedder is unavailable: the current entry stays queued, untouched, until it comes back. */
class EmbedderWait extends Error {}
/** Pictures and scanned pages are not being read in time, one after another: the current entry stays queued, untouched, until one is. */
class PicturesWait extends Error {}

export function createIndexer(opts: IndexerOptions): Indexer {
  const { store, embedder } = opts
  // Folders are read here. An account is read through its plugin.
  const folders = () => store.listSources().filter((s) => s.kind === 'folder')
  const folder = (id: number) => {
    const s = store.getSource(id)
    return s?.kind === 'folder' ? s : null
  }
  const ownExtractor = !opts.extractor
  const policy = opts.policy ?? (() => indexingInForce())
  const ocr = defaultOcr()
  // With OCR turned off in the settings no page is read: a scan keeps what text it has, and a note of it.
  const extractor = opts.extractor ?? createExtractor({ ocr, pictures: defaultPictures(opts.modelsDir, (line) => log(line)), audio: defaultAudio(opts.modelsDir), video: defaultVideo(opts.modelsDir), ocrOn: () => policy().ocr })
  /** The picture and sound formats to read: none of a kind unless it is turned on and the model has the encoder for it. */
  const media = (): MediaFormats => ({
    pictures: policy().pictures && embedder.embedPictures ? extractor.pictureExts : undefined,
    audio: policy().audio && embedder.embedSounds ? extractor.audioExts : undefined,
    video: policy().video && embedder.embedPictures && embedder.embedSounds ? extractor.videoExts : undefined,
  })
  const volumes = opts.volumes === undefined ? helperVolumes() : opts.volumes
  // pmset is macOS: elsewhere (servers, mostly) nothing is paused for the battery.
  const power = opts.power === undefined ? (process.platform === 'darwin' ? pmsetPower : null) : opts.power
  const log = opts.log ?? (() => {})
  const embedBatch = opts.embedBatch ?? 32
  const queueWindow = opts.queueWindow ?? 64
  const datalessFlag = opts.datalessFlag ?? SF_DATALESS
  const embedderRetryMs = opts.embedderRetryMs ?? 5_000
  const picturesRetryMs = opts.picturesRetryMs ?? 60_000

  let running = false
  let userPaused = false
  /** What the settings and the machine's state say right now: wait altogether, or do only recent files. */
  let held: 'battery' | 'heat' | 'hours' | null = null
  let heldSince = 0
  /** The rest after each batch as a share of the time it took: above zero while the machine is warm (PACE_STEP). */
  let pace = 0
  let pacedSince = 0
  let recentOnly = false
  /** On battery with only older files queued: nothing runs, and the status says why. */
  let backlogWaits = false
  // A caller that turns the battery check off (tests, the evals) is not waiting on the machine's state at all.
  const heat = opts.heat === undefined ? (power && process.platform === 'darwin' ? thermalPressure : null) : opts.heat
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
  let loop: Promise<void> | null = null
  const accounts = opts.accounts ? createAccountSync({ ...opts.accounts, log, changed, kick: () => kick(), paused: () => paused() }) : null
  let wakeUp: (() => void) | null = null
  let currentPath: string | null = null
  let draining = false
  let checkpointed = true
  let volumeWatch: { stop(): void } | null = null
  let powerTimer: ReturnType<typeof setTimeout> | null = null
  let rootTimer: ReturnType<typeof setInterval> | null = null
  /** Aborted by stop(): kills the extractor child or OCR helper working on the current file. */
  let abort = new AbortController()
  let embedderDown: { error: string; waitMs: number; retryAt: number } | null = null
  let picturesDown: { waitMs: number; retryAt: number } | null = null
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
  const rate: { t: number; n: number }[] = []
  /** When each recent queue entry finished, for the time estimate. */
  const finished: number[] = []
  let activeSince = 0
  /** The file being processed is a recording or video. */
  let currentTimed = false
  let mediaAt: MediaProgress | null = null
  /** When the last recording or video was done with: the time estimate goes by what was finished after it. */
  let timedUntil = 0
  let mediaQueued = { at: 0, value: 0 }
  let currentSource: number | null = null
  let startupScans: Promise<void> | null = null
  let loopError: string | null = null

  // ---------- status ----------

  let statusTimer: ReturnType<typeof setTimeout> | null = null
  /** Stopped: the store may be closed by now, and work that ends late must not ask it for the status. */
  let stopped = false
  function changed() {
    if (!opts.onStatus || statusTimer || stopped) return
    statusTimer = setTimeout(() => {
      statusTimer = null
      opts.onStatus?.(status())
    }, 250)
  }

  function chunksPerSecond(): number {
    const now = Date.now()
    while (rate.length && rate[0]!.t < now - RATE_WINDOW_MS) rate.shift()
    if (!draining || !rate.length) return 0
    const span = Math.max(1000, now - Math.max(activeSince, now - RATE_WINDOW_MS))
    return (rate.reduce((s, r) => s + r.n, 0) * 1000) / span
  }

  function eta(): { etaSeconds: number | null; etaLater: number } {
    const etaSeconds = estimate()
    return { etaSeconds, etaLater: etaSeconds === null ? 0 : mediaQueued.value }
  }

  function estimate(): number | null {
    const now = Date.now()
    while (finished.length && finished[0]! < now - ETA_WINDOW_MS) finished.shift()
    const span = now - Math.max(activeSince, timedUntil, now - ETA_WINDOW_MS)
    // Too little to go on right after a start: a guess from three files would jump around.
    if (!draining || currentTimed || finished.length < ETA_MIN_FILES || span < ETA_MIN_MS) return null
    const queued = store.stats().queued
    if (!queued) return null
    // A recording or video still to come takes minutes, however fast the documents went: those are counted apart and the estimate is for the rest.
    if (now - mediaQueued.at > MEDIA_QUEUED_MS) {
      const m = media()
      const kinds: ItemKind[] = [...(m.audio ? (['audio'] as const) : []), ...(m.video ? (['video'] as const) : [])]
      mediaQueued = { at: now, value: kinds.length ? store.queuedKinds(kinds) : 0 }
    }
    const rest = queued - mediaQueued.value
    return rest > 0 ? Math.round((rest * span) / finished.length / 1000) : null
  }

  function status(): IndexerStatus {
    const pauseReason = userPaused ? 'user' : (held ?? (backlogWaits && recentOnly ? 'battery' : embedderDown ? 'embedder' : picturesDown ? 'pictures' : null))
    const sources: IndexerStatus['sources'] = {}
    const current = currentPath
    for (const s of folders()) {
      let state: SourceState = 'idle'
      if (!sourceRoot(s)) state = 'offline'
      else if (scanning.has(s.id)) state = 'scanning'
      else if (lastError.has(s.id)) state = 'error'
      else if (pauseReason) state = 'paused'
      else if (current && currentSource === s.id) state = 'indexing'
      const ds = datasetsIn(s)
      const out: LeftOut | undefined = ds.length ? { ...leftOut.get(s.id), dataset: { folders: ds.length, files: ds.reduce((n, [, files]) => n + files, 0) } } : leftOut.get(s.id)
      sources[s.id] = { state, lastError: lastError.get(s.id) ?? null, ...(out ? { leftOut: out } : {}) }
    }
    for (const s of accounts ? store.listSources() : []) {
      if (s.kind !== 'account') continue
      const a = accounts!.state(s.id)
      sources[s.id] = a.state !== 'idle' ? a : { state: pauseReason ? 'paused' : current && currentSource === s.id ? 'indexing' : 'idle', lastError: null }
    }
    return {
      paused: pauseReason !== null,
      pauseReason,
      embedderError: embedderDown?.error ?? null,
      active: draining || scanning.size > 0 || (accounts?.busy() ?? false),
      slowed: pace > 0,
      currentPath: current,
      chunksPerSecond: chunksPerSecond(),
      ...eta(),
      media: current ? mediaAt : null,
      error: loopError,
      sources,
    }
  }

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

  // ---------- scanning ----------

  type Known = ItemStat & { id: number; state: ItemState }

  /** Upserts metadata for one file and returns the queue entry it needs, if any. */
  function noteFile(source: FolderSource, f: WalkEntry, known: Known | undefined, force: boolean, retryErrors = false): { reason: string; mtime: number } | null {
    const stat = statOf(f.rel, f)
    const c = classifyIn(source, f.rel, f.size)
    // A cloud placeholder: reading it would download it. Catalogue it by name until it is local.
    const dataless = (f.flags & datalessFlag) !== 0
    const mode = dataless ? 'meta_only' : c.mode
    if (known && !statChanged(known, stat) && !force) {
      // A file part read is read on, unless it is no longer to be read (its kind was turned off on the way).
      if (known.state === 'pending') return { reason: mode === 'meta_only' ? 'reclassify' : 'resume', mtime: stat.mtime }
      if (known.state === 'error') return retryErrors ? { reason: 'retry', mtime: stat.mtime } : null
      // Evicted to the cloud after indexing: the indexed text still matches the bytes.
      if (dataless && known.state === 'indexed') return null
      // Classification changed (includeCode toggled, or a placeholder was downloaded) without a content change.
      if ((mode === 'meta_only') !== (known.state === 'meta_only')) {
        // Listed by name and now to be read (its kind was turned on): it counts among what waits to be read from here on.
        if (known.state === 'meta_only') store.setItemState(known.id, 'pending')
        return { reason: 'reclassify', mtime: stat.mtime }
      }
      return null
    }
    const id = store.upsertItem({ ...stat, sourceId: source.id, kind: c.kind, title: basename(f.rel), ext: c.ext })
    // Media and other catalogue-only files never need the queue unless they used to have content.
    if (mode === 'meta_only' && !(known && known.state === 'indexed')) {
      store.setItemState(id, 'meta_only')
      return null
    }
    return { reason: known ? 'changed' : 'new', mtime: stat.mtime }
  }

  async function enqueue(sourceId: number, deletes: string[], upserts: { path: string; mtime: number; reason: string }[]) {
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
    // Newest files first, for a store that hands out entries in the order they were queued.
    upserts.sort((a, b) => b.mtime - a.mtime)
    const entries: { sourceId: number; path: string; op: QueueOp; reason: string }[] = []
    for (const path of deletes) entries.push({ sourceId, path, op: 'delete', reason: 'vanished' })
    for (const u of upserts) entries.push({ sourceId, path: u.path, op: 'upsert', reason: u.reason })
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
      if (next && running) {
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
    const upserts: { path: string; mtime: number; reason: string }[] = []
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
          if (q) upserts.push({ path: f.rel, ...q })
        }
      })
      batch = []
    }
    for (const from of starts) {
      for (const f of walk(root, ignore, { from, onError, onSkip, onFolder })) {
        if (!running && loop) throw new Stopped()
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
    await enqueue(source.id, deletes, upserts)
  }

  // ---------- watching ----------

  async function watchSource(source: FolderSource): Promise<void> {
    if (opts.watch === false || watchers.has(source.id)) return
    const root = rootPresent(source)
    if (!root) return
    const ignore = ignoreFor(source, root)
    const w = await watchTree(root, {
      ignore,
      ...(opts.watchDebounceMs ? { debounceMs: opts.watchDebounceMs } : {}),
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
    if (watchers.has(source.id) || !running) await w.close()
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
    const upserts: { path: string; mtime: number; reason: string }[] = []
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
          if (q) upserts.push({ path: rel, ...q })
        }
      }
    })
    // Deletes are confirmed again when the queue runs them.
    void enqueue(sourceId, deletes, upserts).catch((err) => log(`could not queue changes: ${message(err)}`))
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

  // ---------- queue ----------

  function kick() {
    wakeUp?.()
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms)
      function done() {
        clearTimeout(t)
        wakeUp = null
        resolve()
      }
      wakeUp = done
    })
  }

  const paused = () => userPaused || held !== null

  /** The rest after work begun at `began`: as long as the work took when opted into, and by the pace while the machine is warm. */
  async function rest(began: number, gentle = policy().gentle): Promise<void> {
    const share = Math.max(gentle ? 1 : 0, pace)
    if (share > 0) await sleep((Date.now() - began) * share)
  }

  async function waitWhilePaused(): Promise<void> {
    while (running && paused()) await sleep(IDLE_POLL_MS)
    if (!running) throw new Stopped()
  }

  function noteEmbedderDown(err: unknown): void {
    const waitMs = embedderDown ? Math.min(embedderDown.waitMs * 2, EMBEDDER_RETRY_MAX_MS) : embedderRetryMs
    embedderDown = { error: message(err), waitMs, retryAt: Date.now() + waitMs }
    log(`embedder unavailable, indexing waits and retries in ${Math.round(waitMs / 1000)} s: ${message(err)}`)
    changed()
  }

  function noteEmbedderUp(): void {
    if (!embedderDown) return
    embedderDown = null
    log('embedder available again, indexing resumes')
    changed()
  }

  function notePicturesDown(): void {
    const waitMs = picturesDown ? Math.min(picturesDown.waitMs * 2, EMBEDDER_RETRY_MAX_MS) : picturesRetryMs
    picturesDown = { waitMs, retryAt: Date.now() + waitMs }
    log(`pictures and scanned pages are not being read in time, indexing waits and retries in ${Math.round(waitMs / 1000)} s`)
    changed()
  }

  function notePicturesUp(): void {
    if (!picturesDown) return
    picturesDown = null
    log('pictures and scanned pages are read again, indexing resumes')
    changed()
  }

  async function drainLoop(): Promise<void> {
    /** Files worked through since the queue last had something in it, and what the log last said of them. */
    let worked = 0
    let progress = { at: 0, worked: 0 }
    while (running) {
      if (paused()) {
        await sleep(IDLE_POLL_MS)
        continue
      }
      if (embedderDown && Date.now() < embedderDown.retryAt) {
        await sleep(embedderDown.retryAt - Date.now())
        continue
      }
      if (picturesDown && Date.now() < picturesDown.retryAt) {
        await sleep(picturesDown.retryAt - Date.now())
        continue
      }
      const entries = store.peekQueue(queueWindow)
      const fetched = accounts?.due(ACCOUNT_ROUND) ?? []
      if (!entries.length && !fetched.length) {
        if (draining) {
          draining = false
          // One saved file is not worth a line; a run of them is, as is how long it took.
          if (Date.now() - activeSince > 60_000) log(`nothing is left to index: ${worked} files were worked through in ${span(Date.now() - activeSince)}`)
          currentPath = null
          currentSource = null
          changed()
        }
        if (!checkpointed) {
          store.checkpoint()
          checkpointed = true
        }
        await sleep(IDLE_POLL_MS)
        continue
      }
      if (!draining) {
        draining = true
        activeSince = Date.now()
        worked = 0
        progress = { at: Date.now(), worked: 0 }
        changed()
      }
      checkpointed = false
      const writes: (() => void)[] = []
      let firstWriteAt = 0
      const flush = () => {
        if (!writes.length) return
        store.transaction(() => {
          for (const w of writes) w()
        })
        writes.length = 0
      }
      try {
        // On battery, by default, only what was changed in the last day is indexed: the file just saved, not the
        // backlog of a folder just added. Each group of the queue is newest first, so those are at its head.
        const round = recentOnly ? prioritize(entries).filter((e) => e.op === 'delete' || recent(e)) : prioritize(entries)
        const items = recentOnly ? fetched.filter((it) => it.mtime > Date.now() / 1000 - RECENT_S) : fetched
        const nothing = round.length === 0 && items.length === 0
        if (backlogWaits !== nothing) {
          backlogWaits = nothing
          changed()
        }
        if (nothing) {
          await sleep(IDLE_POLL_MS)
          continue
        }
        leftInRound = round.length
        roundIds = new Set(entries.map((e) => e.id))
        for (const [i, e] of round.entries()) {
          if (!running || paused()) break
          if (!writes.length) firstWriteAt = Date.now()
          leftInRound--
          readAhead(round[i + 1], e)
          await processEntry(e, writes)
          finished.push(Date.now())
          worked++
          if (Date.now() - progress.at >= PROGRESS_LOG_MS) {
            log(`${worked - progress.worked} files worked through in the last ${span(Date.now() - progress.at)}, ${store.stats().queued} queued`)
            progress = { at: Date.now(), worked }
          }
          if (currentTimed) {
            currentTimed = false
            mediaAt = null
            timedUntil = Date.now()
            finished.length = 0
          }
          if (writes.length >= FLUSH_ITEMS || Date.now() - firstWriteAt > FLUSH_MS) flush()
        }
        for (const item of items) {
          if (!running || paused()) break
          if (!writes.length) firstWriteAt = Date.now()
          await processAccountItem(item, writes)
          finished.push(Date.now())
          worked++
          if (currentTimed) {
            currentTimed = false
            mediaAt = null
            timedUntil = Date.now()
            finished.length = 0
          }
          if (writes.length >= FLUSH_ITEMS || Date.now() - firstWriteAt > FLUSH_MS) flush()
        }
        flush()
        loopError = null
      } catch (e) {
        if (e instanceof Stopped || e instanceof EmbedderWait || e instanceof PicturesWait) flush()
        else {
          // A store failure: report it and retry the round later rather than killing the loop.
          if (message(e) !== loopError) log(`indexing stopped on an error and tries again every ${span(IDLE_POLL_MS)}: ${message(e)}`)
          loopError = message(e)
          changed()
          await sleep(IDLE_POLL_MS)
        }
      } finally {
        currentPath = null
        currentSource = null
        currentTimed = false
        mediaAt = null
      }
    }
  }

  /** Deletes first, then upserts in the queue's order (peekQueue): what is quickest to read, the newest of each first. */
  function prioritize(entries: QueueEntry[]): QueueEntry[] {
    const order = new Map<number, [group: number, mtime: number]>()
    for (const e of entries) {
      if (e.op !== 'upsert') continue
      const item = store.getItemByPath(e.sourceId, e.path)
      const group = e.reason === REST ? 5 : item?.kind === 'audio' || item?.kind === 'video' ? 4 : item?.kind === 'image' ? 3 : (item?.size ?? 0) > 1048576 ? 2 : 1
      order.set(e.id, [group, item?.mtime ?? 0])
    }
    return [...entries].sort((a, b) => {
      if (a.op !== b.op) return a.op === 'delete' ? -1 : 1
      const [ga, ma] = order.get(a.id) ?? [0, 0]
      const [gb, mb] = order.get(b.id) ?? [0, 0]
      return ga - gb || mb - ma
    })
  }

  const recent = (e: QueueEntry) => (store.getItemByPath(e.sourceId, e.path)?.mtime ?? 0) > Date.now() / 1000 - RECENT_S

  /** Entries of the current round not started yet. Finished ones stay in the queue table until the round's writes flush. */
  let leftInRound = 0
  /** The entries taken for the current round. Any other that is ready was queued since, or did not fit in it. */
  let roundIds = new Set<number>()
  /**
   * Work other than the current file is waiting. Queue ids only grow, so what was queued while the file is read is
   * not in the round; the second pass of another long file queued since is not work to give way to.
   */
  const othersWaiting = () => leftInRound > 0 || store.peekQueue(queueWindow + 1).some((q) => !roundIds.has(q.id) && q.reason !== REST)

  /**
   * The next picture of the round, being read while the file before it is embedded. Reading a picture and embedding
   * it take about as long, on different parts of the machine (the system's decoder and text reading, and the model on
   * the GPU): 150 pictures went at 2.7 a second one after the other and 4.1 with two under way, on an M1 Pro. More
   * than one ahead gains nothing, as the model takes one picture at a time. Kept by queue entry: the one read ahead
   * for the file now being worked on, and the one for the file after it.
   */
  const ahead = new Map<number, { abs: string; extracted: Promise<Extracted | null> }>()

  function readAhead(e: QueueEntry | undefined, current: QueueEntry): void {
    // One never taken up (its round ended early) is dropped.
    for (const id of ahead.keys()) if (id !== current.id && id !== e?.id) ahead.delete(id)
    // Opted into, or the machine is warm: it is to work part of the time, not on two files at once.
    if (!e || e.op !== 'upsert' || e.reason === REST || ahead.has(e.id) || policy().gentle || pace > 0) return
    const source = folder(e.sourceId)
    const root = source && sourceRoot(source)
    if (!source || !root || isIgnoredPath(ignoreFor(source, root), e.path, false)) return
    const abs = join(root, e.path)
    const p = probe(abs, e.path)
    if (p.kind !== 'present' || !p.stats.isFile() || (fileFlags(abs) & datalessFlag) !== 0) return
    const c = classifyIn(source, e.path, p.stats.size)
    if (c.mode !== 'picture') return
    const extracted = extractor.extract(abs, c, { signal: abort.signal, beforePage: waitWhilePaused })
    // Its failure is the file's when its turn comes; one never taken up (the round ended first) is nobody's.
    extracted.catch(() => {})
    ahead.set(e.id, { abs, extracted })
  }

  /** The passages of a file or a message with their vectors, embedded a batch at a time. */
  async function embedPassages(title: string, chunks: Chunk[]): Promise<ChunkInput[]> {
    const inputs: ChunkInput[] = []
    for (let i = 0; i < chunks.length; i += embedBatch) {
      await waitWhilePaused()
      const slice = chunks.slice(i, i + embedBatch)
      // A passage the index already holds under this name (a copy, an unchanged part of an edited file, the
      // opening of a long file on its second pass) keeps its vector.
      const vectors: ChunkInput['vector'][] = store.storedVectors(title, slice.map((ch) => ch.text)).map((v) => v ?? new Float32Array(0))
      const fresh = slice.flatMap((ch, j) => (vectors[j] instanceof Float32Array ? [{ j, text: ch.text }] : []))
      if (fresh.length) {
        const began = Date.now()
        const embedded = await embedder.embedDocuments(fresh.map((f) => ({ text: f.text, title })))
        fresh.forEach((f, k) => (vectors[f.j] = embedded[k]!))
        noteEmbedderUp()
        await rest(began)
      }
      slice.forEach((ch, j) => {
        const loc: ChunkInput['loc'] = { charStart: ch.charStart, charEnd: ch.charEnd }
        if (ch.page !== undefined) loc.page = ch.page
        if (ch.headingPath) loc.headingPath = ch.headingPath
        inputs.push({ text: ch.text, loc, vector: vectors[j]! })
      })
      rate.push({ t: Date.now(), n: slice.length })
      changed()
    }
    return inputs
  }

  /**
   * Fetches the content of an account's item and indexes it: the text its plugin gives, or the file, read as a file
   * of a folder is. A recording or a video is read whole in one pass: what was made of it is kept as for a file, so
   * after a stop it is fetched again and read on from where it was.
   */
  async function processAccountItem(it: Item, writes: (() => void)[]): Promise<void> {
    const source = store.getSource(it.sourceId)
    if (!accounts || !source) return
    /** Stored only if the item is still there as it was fetched: a sync in between may have removed or changed it. */
    const write = (fn: () => void) =>
      writes.push(() => {
        const now = store.getItem(it.id)
        if (now && now.version === it.version) fn()
      })
    currentPath = `${source.name}/${it.path}`
    currentSource = source.id
    changed()
    let got: Awaited<ReturnType<typeof accounts.content>> = null
    /** Its kind is still read, by the settings as they are now. */
    let stillOn = () => true
    let timed = false
    try {
      got = await accounts.content(it)
      // The account cannot be asked now: the item waits until it can.
      if (!got) return
      let hash: Uint8Array
      let extracted: Extracted | null
      if ('text' in got) {
        hash = new Uint8Array(new Bun.CryptoHasher('sha256').update(got.text).digest())
        extracted = { text: got.text.slice(0, MAX_TEXT_CHARS), ocrPages: 0, truncated: got.text.length > MAX_TEXT_CHARS }
      } else {
        const c = classify(basename(got.file), statSync(got.file).size, { includeCode: true }, policy().unread, media())
        if (c.mode === 'meta_only') return void write(() => store.setItemState(it.id, 'meta_only'))
        const { file } = got
        stillOn = () => classify(basename(file), statSync(file).size, { includeCode: true }, policy().unread, media()).mode === c.mode
        timed = c.mode === 'audio' || c.mode === 'video'
        currentTimed = timed
        mediaAt = null
        hash = await hashFile(got.file)
        extracted = sameHash(it.contentHash, hash) ? null : await extractor.extract(got.file, c, { signal: abort.signal, beforePage: waitWhilePaused })
      }
      // The same bytes as before, as after the account was listed from its start: what is indexed stays.
      if (it.indexedAt !== null && sameHash(it.contentHash, hash)) return void write(() => store.setItemState(it.id, 'indexed'))
      if (!extracted) return void write(() => store.setItemState(it.id, 'meta_only'))
      if (!running) throw new Stopped()
      const inputs = await embedPassages(it.title, chunkText(extracted.text, { pages: extracted.pages }))
      if (extracted.picture) {
        await waitWhilePaused()
        const [vector] = await embedder.embedPictures!([extracted.picture]).catch((err) => {
          throw isEmbedderUnavailable(err) || !running ? err : new Unreadable(`the picture could not be read: ${message(err)}`)
        })
        noteEmbedderUp()
        inputs.push({ text: '', loc: { charStart: 0, charEnd: 0 }, vector: vector!, media: 'picture' })
        rate.push({ t: Date.now(), n: 1 })
      }
      const transcriber = timed && policy().transcripts ? opts.transcriber : undefined
      if (extracted.frames || extracted.sound) {
        const read = await readTimed(it, hash, extracted, inputs, { title: it.title, transcriber, forSpeech: false, stillOn, giveWay: false })
        if (read.turnedOff) return void write(() => store.setItemState(it.id, 'meta_only'))
      }
      const content = { contentHash: hash, chunks: inputs, listened: transcriber !== undefined, ...(extracted.taken ? { days: [extracted.taken] } : {}) }
      const note = extracted.truncated ? `text truncated to its first ${extracted.text.length} characters (per-file limit)` : undefined
      write(() => {
        store.setItemContent(it.id, content)
        store.setItemState(it.id, 'indexed', note)
      })
    } catch (err) {
      if (err instanceof Stopped || !running) throw new Stopped()
      if (isEmbedderUnavailable(err)) {
        noteEmbedderDown(err)
        throw new EmbedderWait()
      }
      if (err instanceof TextTimeout && err.inARow >= TIMEOUTS_IN_A_ROW) {
        notePicturesDown()
        throw new PicturesWait()
      }
      const msg = message(err)
      log(`not indexed: ${source.name}/${it.path}: ${msg}`)
      write(() => store.setItemState(it.id, 'error', msg))
    } finally {
      got?.done()
    }
  }

  /**
   * Reads a recording or a video a piece at a time and adds its vectors to `inputs`, for a file of a folder and for
   * one that came with a message. `stillOn`: asked for each piece, false once it is no longer to be read. `giveWay`:
   * after its first five minutes other work that is waiting goes first, and `firstNote` says what was read by then.
   */
  async function readTimed(
    it: Item,
    hash: Uint8Array,
    extracted: Extracted,
    inputs: ChunkInput[],
    o: { title: string; transcriber: IndexerOptions['transcriber']; forSpeech: boolean; stillOn: () => boolean; giveWay: boolean },
  ): Promise<{ turnedOff?: boolean; firstNote?: string }> {
    // What was made so far is kept with the second to go on from, so a recording or a video of hours that was
    // stopped part way, or whose opening was indexed first, is not read from its start again.
    type Piece = { second: number; i8: string; bin: string; text?: string }
    /** `whole`: nothing more of this is to be read. */
    type Kept = { next: number; pieces: Piece[]; whole?: true }
    type Part = 'speech' | 'picture' | 'audio'
    const base64 = (v: StoredVector): Pick<Piece, 'i8' | 'bin'> => ({ i8: Buffer.from(v.i8).toString('base64'), bin: Buffer.from(v.bin).toString('base64') })
    const saved = store.loadExtract(it.id, hash)
    const done: Record<Part, Kept> = { speech: { next: 0, pieces: [] }, picture: { next: 0, pieces: [] }, audio: { next: 0, pieces: [] }, ...(saved ? JSON.parse(saved) : {}) }
    if (o.forSpeech && !saved) {
      // What it shows and how it sounds were read from these same bytes: only its words are missing.
      for (const media of ['picture', 'audio'] as const) done[media].whole = true
      for (const m of store.mediaVectors(it.id)) done[m.media].pieces.push({ second: m.second, ...base64(m.vector) })
    }
    /** What is said comes first among the passages, as text does: see Store.itemVectors. */
    const spoken: ChunkInput[] = []
    const add = (part: Part, p: Piece) => {
      const vector = { i8: new Uint8Array(Buffer.from(p.i8, 'base64')), bin: new Uint8Array(Buffer.from(p.bin, 'base64')) }
      if (part !== 'speech') return void inputs.push({ text: '', loc: { charStart: 0, charEnd: 0, second: p.second }, vector, media: part })
      const charStart = spoken.at(-1)?.loc.charEnd ?? 0
      spoken.push({ text: p.text!, loc: { charStart, charEnd: charStart + p.text!.length, second: p.second }, vector })
    }
    for (const part of ['speech', 'picture', 'audio'] as const) for (const p of done[part].pieces) add(part, p)
    const keep = () => store.saveExtract(it.id, hash, JSON.stringify(done))
    // What is said, then for a video its frames, then the sound.
    const parts: Array<{ part: Part; read: ((from: number) => AsyncIterable<{ start: number; data: Uint8Array; duration?: number }>) | undefined; hop: number; make: (data: Uint8Array) => Promise<{ vector: Float32Array; text?: string } | null> }> = [
      {
        part: 'speech',
        read: o.transcriber && extracted.speech,
        hop: SPEECH_SECONDS,
        // A stretch in which nothing is said has no passage.
        make: async (data) => {
          const text = await o.transcriber!.transcribe(data)
          return text ? { text, vector: (await embedder.embedDocuments([{ text, title: o.title }]))[0]! } : null
        },
      },
      { part: 'picture', read: extracted.frames, hop: FRAME_SECONDS, make: async (data) => ({ vector: (await embedder.embedPictures!([data]))[0]! }) },
      { part: 'audio', read: extracted.sound, hop: HOP_SECONDS, make: async (data) => ({ vector: (await embedder.embedSounds!([data]))[0]! }) },
    ]
    let fresh = 0
    /** How long the file is, once a decoder has said so: shown with how far the reading has got. */
    let duration: number | undefined
    let keptAt = Date.now()
    let turnedOff = false
    let firstNote: string | undefined
    try {
      parts: for (const part of parts) {
        const kept = done[part.part]
        if (!part.read || firstNote || kept.whole) continue
        mediaAt = { part: part.part, second: kept.next, ...(duration ? { duration } : {}) }
        changed()
        for await (const piece of part.read(kept.next)) {
          await waitWhilePaused()
          if (!running) throw new Stopped()
          // Its kind was turned off, or its folder came to look like a dataset, while it was read: it goes back to being listed by name.
          if (!o.stillOn()) {
            turnedOff = true
            break parts
          }
          const began = Date.now()
          duration = piece.duration ?? duration
          mediaAt = { part: part.part, second: piece.start, ...(duration ? { duration } : {}) }
          changed()
          // The model refusing a piece does so every time; a server that is down does not.
          const made = await part.make(piece.data).catch((err) => {
            throw isEmbedderUnavailable(err) || !running ? err : new Unreadable(`the file could not be read: ${message(err)}`)
          })
          noteEmbedderUp()
          if (made) {
            const p = { second: piece.start, ...base64({ i8: new Uint8Array(toInt8(made.vector).buffer), bin: toBinary(made.vector) }), ...(made.text ? { text: made.text } : {}) }
            add(part.part, p)
            kept.pieces.push(p)
          }
          kept.next = piece.start + part.hop
          // The last of it: going on from past the end, after other work went first, a decoder calls a failure.
          if (duration !== undefined && kept.next >= duration) kept.whole = true
          rate.push({ t: Date.now(), n: 1 })
          changed()
          // Counted in the five seconds a frame or a window of sound stands for, so the first pass is as long for words.
          fresh += part.hop / HOP_SECONDS
          // After five minutes of it, other work that is waiting goes first, however long this file has been read:
          // what was made is kept, and this pass goes on from there once that is done.
          if (o.giveWay && fresh >= FIRST_STEP_PIECES && othersWaiting()) {
            // The parts before this one were read in full, the ones after it not at all.
            const whole = parts.slice(0, parts.indexOf(part)).filter((p) => p.read).map((p) => PART_NAMES[p.part])
            const upTo = `${PART_NAMES[part.part]} in the first ${Math.round(kept.next / 60)} minutes`
            firstNote = `${whole.length ? `${whole.join(' and ')} ${whole.length > 1 ? 'are' : 'is'} indexed, and ${upTo}` : `${upTo} is indexed`}; the rest follows`
            break
          }
          if (Date.now() - keptAt >= MEDIA_KEEP_MS) {
            keep()
            keptAt = Date.now()
          }
          await rest(began)
        }
      }
    } catch (err) {
      if (fresh) keep()
      throw err
    }
    if (turnedOff) return { turnedOff }
    inputs.unshift(...spoken)
    if (firstNote) keep()
    return { firstNote }
  }

  async function processEntry(e: QueueEntry, writes: (() => void)[]): Promise<void> {
    const complete = () => store.completeQueue([e.id])
    const source = folder(e.sourceId)
    // A removed source took its items with it.
    if (!source) return void writes.push(complete)
    const root = sourceRoot(source)
    // Offline: drop the entry; the item stays as it is and the rescan on mount enqueues it again.
    if (!root) return void writes.push(complete)
    const abs = join(root, e.path)
    // A path the skip rules now exclude (a rule was added, or a folder became a code project) leaves the index
    // even though the file is still on disk.
    if (isIgnoredPath(ignoreFor(source, root), e.path, false)) {
      return void writes.push(() => {
        store.deleteItemByPath(e.sourceId, e.path)
        complete()
      })
    }
    // Deletes and upserts both start from what is on disk now: a delete whose file is back is indexed instead.
    const p = probe(abs, e.path)
    if (p.kind === 'unknown') {
      // Not evidence of anything: retry with backoff, the item stays as it is.
      return void writes.push(() => store.failQueue(e.id, p.error))
    }
    if (p.kind === 'gone' || p.stats.isDirectory()) {
      if (rootPresent(source) !== root) {
        // The whole root is missing (moved, renamed, unplugged): keep the item; the root check rescans on return.
        markMissing(source.id, root)
        return void writes.push(complete)
      }
      return void writes.push(() => {
        store.deleteItemByPath(e.sourceId, e.path)
        complete()
      })
    }
    // Symlinks, sockets and the like are not indexed; leave whatever the item says.
    if (!p.stats.isFile()) return void writes.push(complete)
    const s = p.stats
    let itemId: number | null = null
    try {
      const c = classifyIn(source, e.path, s.size)
      let item = store.getItemByPath(e.sourceId, e.path)
      const stat = statOf(e.path, entryOf(e.path, s, 0))
      const dataless = (fileFlags(abs) & datalessFlag) !== 0
      if (dataless && item?.state === 'indexed' && !statChanged(item, stat)) return void writes.push(complete)
      if (!item || statChanged(item, stat)) {
        store.upsertItem({ ...stat, sourceId: source.id, kind: c.kind, title: basename(e.path), ext: c.ext })
        item = store.getItemByPath(e.sourceId, e.path)!
      }
      const it = item
      itemId = it.id
      /** How the file is to be read by now, with the source as it is now: the user can change it while the file is read. */
      const modeNow = () => {
        const now = folder(e.sourceId)
        return now ? classifyIn(now, e.path, s.size).mode : 'meta_only'
      }
      // Writes wait for a batch of files (FLUSH_ITEMS, FLUSH_MS), and a scan in between sees the item as it was before
      // this one: what the settings or the folder say by the time it is written decides, or that scan's change is lost.
      const nameOnly = () => {
        if (!dataless && modeNow() !== 'meta_only') return store.enqueue([{ sourceId: e.sourceId, path: e.path, op: 'upsert', reason: 'reclassify' }])
        // Drop content an earlier classification produced (e.g. includeCode switched off).
        if (it.indexedAt !== null) store.setItemContent(it.id, { contentHash: it.contentHash ?? new Uint8Array(0), chunks: [] })
        store.setItemState(it.id, 'meta_only')
        complete()
      }
      // A dataless file (cloud placeholder) is never read: hashing or extracting it would download it.
      if (dataless || c.mode === 'meta_only') return void writes.push(nameOnly)
      const timed = c.mode === 'audio' || c.mode === 'video'
      currentPath = abs
      currentSource = source.id
      currentTimed = timed
      mediaAt = null
      changed()
      const hash = await hashFile(abs)
      const transcriber = timed && policy().transcripts ? opts.transcriber : undefined
      const same = it.indexedAt !== null && sameHash(it.contentHash, hash)
      /** Read before, and now only to be listened to for its words. */
      const forSpeech = same && e.reason === SPEECH_REASON && !!transcriber
      if (same && !forSpeech) {
        // Touched, copied back or restored: same bytes, keep the existing chunks.
        writes.push(() => {
          store.setItemState(it.id, 'indexed')
          complete()
        })
        return
      }
      if (!running) throw new Stopped()
      // Already staged (an empty hash with content): this pass finishes it, however the entry got here.
      const staged = it.contentHash !== null && it.contentHash.length === 0 && it.indexedAt !== null
      // The first pass over a long file keeps what it extracted, so the second does not read or OCR the file again.
      // A recording or a video keeps its vectors there instead: see below.
      const kept = !timed && (e.reason === REST || staged) ? store.loadExtract(it.id, hash) : null
      const extractStarted = Date.now()
      const begun = ahead.get(e.id)
      ahead.delete(e.id)
      const read = begun?.abs === abs && c.mode === 'picture' ? begun.extracted : null
      const extracted = kept ? (JSON.parse(kept) as Extracted) : await (read ?? extractor.extract(abs, c, { signal: abort.signal, beforePage: waitWhilePaused }))
      if (!kept && (extracted?.picture || extracted?.ocrPages)) notePicturesUp()
      const keepExtract = !kept && !timed && Date.now() - extractStarted >= EXTRACT_KEEP_MS
      if (!extracted) {
        writes.push(() => {
          store.setItemState(it.id, 'meta_only')
          complete()
        })
        return
      }
      const cut = extracted.truncated ? `text truncated to its first ${extracted.text.length} characters (per-file limit)` : null
      if (cut) log(`${abs}: ${cut}`)
      const held = !extracted.ocrHeld ? null : extracted.picture ? `text in the picture was ${OCR_OFF_NOTE}` : `${extracted.ocrHeld} pages without text were ${OCR_OFF_NOTE}`
      const note = cut && held ? `${cut}; ${held}` : (cut ?? held)
      const all = chunkText(extracted.text, { pages: extracted.pages })
      // A long file gets its opening indexed now and the whole of it once nothing else is waiting, so one large
      // document does not hold up everything behind it.
      let firstStep = e.reason !== REST && !staged && all.length > 2 * FIRST_STEP_CHUNKS && othersWaiting()
      let firstNote = `the first ${FIRST_STEP_CHUNKS} of ${all.length} passages are indexed; the rest follows`
      const chunks = firstStep ? all.slice(0, FIRST_STEP_CHUNKS) : all
      // Bounded by the extractor's MAX_TEXT_CHARS (about 12,000 chunks); all vectors are held until the file is stored.
      const inputs = await embedPassages(basename(e.path), chunks)
      if (extracted.picture) {
        await waitWhilePaused()
        const began = Date.now()
        // The model refusing a picture (a file its decoder cannot read) does so every time; a server that is down does not.
        const [vector] = await embedder.embedPictures!([extracted.picture]).catch((err) => {
          throw isEmbedderUnavailable(err) || !running ? err : new Unreadable(`the picture could not be read: ${message(err)}`)
        })
        noteEmbedderUp()
        // After the passages of its text: see Store.itemVectors.
        inputs.push({ text: '', loc: { charStart: 0, charEnd: 0 }, vector: vector!, media: 'picture' })
        rate.push({ t: Date.now(), n: 1 })
        // Reading the picture took about as long as this did (see readAhead), and is not under way for the next one.
        await rest(2 * began - Date.now(), false)
      }
      if (extracted.frames || extracted.sound) {
        const read = await readTimed(it, hash, extracted, inputs, { title: basename(e.path), transcriber, forSpeech, stillOn: () => modeNow() === c.mode, giveWay: true })
        if (read.turnedOff) return void writes.push(nameOnly)
        if (read.firstNote) {
          firstStep = true
          firstNote = read.firstNote
        }
      }
      // A long document is stored here, a slice at a time; in the round's one transaction it would block search for a second.
      const sliced = !firstStep && inputs.length > SLICED_CHUNKS
      // Listened to for its words: a recording or video read whole with what is said being written down.
      const content = { contentHash: hash, chunks: inputs, listened: transcriber !== undefined, ...(extracted.taken ? { days: [extracted.taken] } : {}) }
      if (sliced) await store.setItemContentSliced(it.id, content)
      // What is said was turned on while this was read without it: it is listened to next, and keeps its vectors.
      const listenNext = timed && !transcriber && opts.transcriber !== undefined && policy().transcripts
      writes.push(() => {
        if (modeNow() === 'meta_only') return nameOnly()
        if (firstStep) {
          // An empty hash never matches, so the second pass (or any later event for this file) indexes it in full.
          store.setItemContent(it.id, { contentHash: new Uint8Array(0), chunks: inputs })
          if (keepExtract) store.saveExtract(it.id, hash, JSON.stringify(extracted))
          // 'pending' keeps these passages searchable and makes every later scan queue the file again, so a second
          // pass that was dropped (drive unplugged, folder missing) is never lost.
          store.setItemState(it.id, 'pending', firstNote)
          // Replaces this entry with one that sorts after all other work.
          return store.enqueue([{ sourceId: e.sourceId, path: e.path, op: 'upsert', reason: REST }])
        }
        if (!sliced) store.setItemContent(it.id, content)
        // Kept on the item (state stays 'indexed') so previews and fetch can say the text is incomplete.
        store.setItemState(it.id, 'indexed', note ?? undefined)
        if (listenNext) return store.enqueue([{ sourceId: e.sourceId, path: e.path, op: 'upsert', reason: SPEECH_REASON }])
        complete()
      })
    } catch (err) {
      // A failure while stopping (the extractor was aborted, the embedder shut down under us) is not the file's fault.
      if (err instanceof Stopped || !running) throw new Stopped()
      if (isEmbedderUnavailable(err)) {
        // Nobody's fault but the server's: the entry stays queued without using an attempt, the item stays as it is.
        noteEmbedderDown(err)
        throw new EmbedderWait()
      }
      // One after another is the system's doing, not the files': none uses an attempt, and nothing is read for a while.
      if (err instanceof TextTimeout && err.inARow >= TIMEOUTS_IN_A_ROW) {
        notePicturesDown()
        throw new PicturesWait()
      }
      const msg = message(err)
      // A root that went away mid-file is not the file's fault: leave the item for the rescan.
      const rootOk = rootPresent(source) === root
      if (rootOk) log(`not indexed: ${abs}: ${msg}`)
      writes.push(() => {
        if (!rootOk) return complete()
        // A file that ran past the time or memory allowed does so every time: it is not tried again until asked.
        store.failQueue(e.id, msg, err instanceof Unreadable)
        if (itemId !== null) store.setItemState(itemId, 'error', msg)
      })
    }
  }

  // ---------- controls ----------

  async function rescan(sourceId: number, o: ScanOptions = {}): Promise<ScanResult> {
    if (store.getSource(sourceId)?.kind === 'account') {
      accounts?.sync(sourceId, o)
      return { files: 0, added: 0, changed: 0, deleted: 0, unchanged: 0 }
    }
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
    if (source && source.enabled && running) await watchSource(source)
    // On Windows the watcher's addon says it is subscribed before it has asked the system for changes (it queues that
    // for its own thread), and what happens until then is never reported: on a busy machine a write 20 ms later was
    // missed, one 100 ms later was not. The wait is here, where stop() can already close the watcher.
    if (process.platform === 'win32' && watchers.has(sourceId)) await Bun.sleep(250)
    // A short walk can be over before the watcher is up. A file made in between was seen by neither: walk once more.
    const again = walked && running && watchers.has(sourceId)
    let r = await scanned
    if (again && !r.skipped) r = await scan(sourceId, { ...o, again: true })
    if (r.skipped) await unwatch(sourceId)
    return r
  }

  /** Reads the battery, the heat and the clock against the settings. Runs every minute, more often while the machine is warm, and when the settings change. */
  async function pollPower(): Promise<void> {
    const p = policy()
    let hold: typeof held = null
    let recent = false
    let level = 0
    try {
      const state = power ? await power() : null
      if (state && shouldPauseForPower(state)) hold = 'battery'
      else if (state?.onBattery && p.onBattery === 'nothing') hold = 'battery'
      else if (state?.onBattery && p.onBattery === 'recent') recent = true
      if (!hold && (p.pauseWhenHot || p.slowWhenWarm) && heat) level = await heat()
    } catch {}
    if (level >= 2 && p.pauseWhenHot) hold = 'heat'
    const before = pace
    pace = !p.slowWhenWarm ? 0 : level >= 2 ? PACE_MAX : level === 1 ? Math.min(PACE_MAX, pace + PACE_STEP) : pace / 2 < PACE_LEAST ? 0 : pace / 2
    if (!before && pace) {
      pacedSince = Date.now()
      if (!hold) log('indexing rests between batches because the machine is warm')
    } else if (before && !pace) log(`indexing is at its full pace again: the machine was warm for ${span(Date.now() - pacedSince)}`)
    if (!hold && p.hours && !withinHours(p.hours, (opts.clock ?? (() => new Date()))())) hold = 'hours'
    if (hold === held && recent === recentOnly) return
    if (hold !== held) {
      if (held) log(`indexing waited ${span(Date.now() - heldSince)} because ${HELD[held]}`)
      if (hold) log(`indexing waits because ${HELD[hold]}`)
      heldSince = Date.now()
    }
    if (recent !== recentOnly) log(recent ? 'on battery: only files changed in the last day are indexed' : 'every queued file is indexed again, not only those changed in the last day')
    const resumed = (held !== null && hold === null) || (recentOnly && !recent)
    held = hold
    recentOnly = recent
    if (resumed) kick()
    changed()
  }

  function wake(): void {
    if (embedderDown) embedderDown.retryAt = 0
    if (picturesDown) picturesDown.retryAt = 0
    kick()
  }

  return {
    async start() {
      if (running) return
      running = true
      stopped = false
      abort = new AbortController()
      await refreshVolumes()
      if (volumes) volumeWatch = volumes.watch(onVolumeEvent)
      await pollPower()
      const pollAgain = () => {
        powerTimer = setTimeout(async () => {
          await pollPower()
          if (running) pollAgain()
        }, pace > 0 || held === 'heat' || (policy().slowWhenWarm && currentPath !== null) ? HEAT_POLL_MS : POWER_POLL_MS)
        powerTimer.unref?.()
      }
      pollAgain()
      rootTimer = setInterval(checkRoots, opts.rootCheckMs ?? 30_000)
      rootTimer.unref?.()
      loop = drainLoop()
      accounts?.start()
      startupScans = (async () => {
        for (const s of folders()) {
          if (!s.enabled || !running) continue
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
      if (!running) return
      running = false
      // Kill the extractor child or OCR helper now rather than wait minutes for a long document.
      abort.abort()
      kick()
      volumeWatch?.stop()
      volumeWatch = null
      if (powerTimer) clearTimeout(powerTimer)
      powerTimer = null
      if (rootTimer) clearInterval(rootTimer)
      rootTimer = null
      await startupScans
      await Promise.all([...watchers.keys()].map(unwatch))
      await accounts?.stop()
      await loop
      loop = null
      draining = false
      stopped = true
      if (statusTimer) clearTimeout(statusTimer)
      statusTimer = null
      if (ownExtractor) await extractor.close()
    },

    setPaused(p) {
      if (p !== userPaused) log(p ? 'indexing paused on request' : 'indexing resumed on request')
      userPaused = p
      if (!p) wake()
      changed()
    },

    scanSource: (sourceId, o) => scan(sourceId, o),
    rescan,
    wake,
    policyChanged: pollPower,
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
    status,

    forgetAccount: async (sourceId) => accounts?.forget(sourceId),
    accountContent: async (item) => accounts?.content(item) ?? null,

    async removeSource(sourceId) {
      await unwatch(sourceId)
      await accounts?.forget(sourceId)
      store.removeSource(sourceId)
      lastError.delete(sourceId)
      datasets.delete(sourceId)
      missingRoot.delete(sourceId)
      knownDirs.delete(sourceId)
      changed()
    },

    async idle() {
      await startupScans
      while (scanning.size > 0 || store.peekQueue(1).length > 0 || currentPath !== null || accounts?.busy() || accounts?.due(1).length) await Bun.sleep(20)
    },
  }
}
