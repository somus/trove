// The core engine: one per data directory, run by the daemon (`trove daemon`) and exposed over RPC.
// It owns the store, the indexer with its watchers, the searcher and the embedding model.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { openStore } from './db/store.ts'
import { EmbedderUnavailableError } from './embed/embedder.ts'
import { MODEL_ID } from './embed/model.ts'
import type { Extractor } from './extract/extractor.ts'
import { defaultPages } from './extract/pages.ts'
import { defaultPictures } from './extract/picture.ts'
import { defaultVideo } from './extract/video.ts'
import { helperVolumes, linuxVolumes, windowsVolumes, type VolumeEvent, type VolumeService } from './fs/volumes.ts'
import { createIndexer, type Indexer, OCR_OFF_NOTE, SPEECH_REASON } from './index/indexer.ts'
import type { PowerSource } from './index/power.ts'
import { addFolderSource } from './index/sources.ts'
import { COMPILED, dataDirEnv, troveCommand, trovePaths } from './paths.ts'
import { latestRelease, newerThan, type Release, UPDATED_FILE, type UpdateStatus } from './update.ts'
import { VERSION } from './version.ts'
import { Unreadable } from './extract/extractor.ts'
import { sandboxState } from './extract/sandbox.ts'
import { createThumbs, remotePictureName, type Thumbs } from './thumbs.ts'
import { createSearcher, type Scoring } from './search/searcher.ts'
import { type IndexingSettings, changeMcp, checkMcpChange, indexingInForce, parseIndexing, pruneMcpAllowList, readSettings, updateSettings } from './settings.ts'
import { type ChunkLoc, type Embedder, type Engine, type EngineEvent, type EngineStatus, folderRules, type Item, type SearchHit, type SourceStatus } from './types.ts'
import { MEDIA_KINDS, type MediaKind, backgroundEmbedder } from './embed/background.ts'
import { provenanceOf } from './search/provenance.ts'
import { createEngineSearch } from './engine-search.ts'
import { diskEncrypted, excludeFromBackups } from './disk.ts'
import { type SecretStore, systemStore } from './p2p/key.ts'
import { createSharing } from './p2p/sharing.ts'
import { openedFiles } from './source/opened.ts'
import { folderField, readFields } from './source/fields.ts'
import type { SourcePlugin } from './source/plugin.ts'
import { accountSecrets } from './source/secrets.ts'

export { VERSION } from './version.ts'

/** A new release is asked for this long after the daemon starts, and once a day after. */
const UPDATE_FIRST_CHECK_MS = 60_000
const UPDATE_CHECK_MS = 24 * 60 * 60 * 1000
/** The panel says every minute that it is on screen: after this long without, it is taken to be gone. */
const PANEL_SHOWN_MS = 150_000

/** Status events are coalesced to at most one per this interval. */
const STATUS_INTERVAL_MS = 300
const MAX_HISTORY_QUERY_CHARS = 500
const MAX_RECENT_OPENS = 50
const MAX_GIVEN_LISTED = 1000
const META_MODEL = 'embedding_model_id'
const IDLE_COLLECT_MS = 60_000
/** How long after the last change of status the small pictures to keep are looked for. */
const KEEP_PICTURES_MS = 2000
const KEEP_FAILURES = 3
/** Which model the vectors kept for other devices came from. */
const META_KEPT_MODEL = 'kept_vectors_model'

export interface EngineOptions {
  /** Default: trovePaths().dataDir (TROVE_DATA_DIR, or the platform's folder for application data). */
  dataDir?: string
  /**
   * A device that indexes nothing: it joins a group, searches the other devices and fetches from them. No model,
   * extractor or volume helper is started, so it runs where those do not exist. Default: true where trove has no
   * build that indexes (anything but macOS, Linux and Windows), or with TROVE_CLIENT=1.
   */
  client?: boolean
  /** Test seam: replaces the managed llama-server embedder. Treated as always ready. */
  embedder?: Embedder
  /** Test seam: default is the native volume-helper. */
  volumes?: VolumeService
  /** Test seam: default is the Xberg child process with Vision OCR. */
  extractor?: Extractor
  /** Test seam: default is pmset; null disables the battery policy. */
  power?: PowerSource | null
  /** Test seam: clock for date phrases, unix seconds. */
  now?: () => number
  /** Test seam: IANA zone for date phrases. Default: the system zone. */
  timeZone?: string
  /** For the evals: the numbers of the relevance score to try in place of SCORING's. */
  scoring?: Partial<Scoring>
  /** Tells the user something happened while they were not looking. Default: a macOS notification; nothing elsewhere. */
  notify?: (text: string) => void
  /** The system's store of secrets, for the device's key. Default: the system's in an installed build, none otherwise. */
  secrets?: SecretStore | null
  /** Whether the disk of the data folder is encrypted. Default: asked of the system. */
  diskEncrypted?: () => Promise<boolean | null>
  /** Whether the programs that read files run in a sandbox. Default: as this machine has it. */
  sandbox?: 'on' | 'install' | 'none'
  /** Test seam: the latest release. Given one, the daemon checks as a build does; a source checkout does not. */
  release?: () => Promise<Release>
  /**
   * Installs the latest release in place of this one, once the panel is not in use: `trove update --background`,
   * which stops this daemon when it does. Rejects with why it did not. Absent, a release is never installed by itself.
   */
  installUpdate?: () => Promise<void>
  /** This trove came as the system's package, which installs its releases. */
  packaged?: boolean
  /** This device's address on its tailnet, or null: the daemon asks the Tailscale client. Absent, it is never looked for. */
  tailnet?: () => Promise<string | null>
  /** Test seam: the version this device tells the others in its group; null tells none. Default: VERSION. */
  peerVersion?: string | null
  /** Test seam: false joins as a release from before a device was asked about did, with the invite alone. */
  peerAsks?: boolean
  /** Test seam: how often a device waiting to be let in asks again. Default 1 s. */
  joinPollMs?: number
  /** Test seam: the longest a shutdown waits for the connections to the other devices to close. Default: until they are. */
  closeWaitMs?: number
  /** Log sink for model download and server messages. Default: stderr (the daemon's log file). */
  log?: (line: string) => void
  /** The source plugins, the one for folders among them. Whatever starts the engine hands them over: core imports none. */
  plugins?: SourcePlugin[]
  /** The ids of those that run in the daemon: such a plugin names a file where it lives. Said here, never by a plugin. */
  localPlugins?: string[]
}

export async function createEngine(opts: EngineOptions = {}): Promise<Engine> {
  const paths = trovePaths(opts.dataDir)
  // The index holds file names and text: only this user may enter the directory, even one created earlier with a
  // looser mode, and every file the daemon creates (database, WAL, log, model downloads, sockets) is 0600 / 0700.
  mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 })
  chmodSync(paths.dataDir, 0o700)
  process.umask(0o077)
  // Log lines carry file and source names, so control characters are stripped before they reach a terminal or the log file.
  const sink = opts.log ?? ((line: string) => console.error(`[trove] ${new Date().toISOString()} ${line}`))
  const log = (line: string) => sink(line.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '\ufffd'))
  // A removed id must not stay in the MCP allow-list. A malformed settings file already disables MCP, so only log.
  const pruneAllowList = (removed: { sourceIds?: number[]; contextIds?: number[] }) => {
    try {
      pruneMcpAllowList(removed, paths.dataDir)
    } catch (err) {
      log(`could not update MCP allow-list: ${(err as Error).message}`)
    }
  }
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000))
  const timeZone = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone

  const store = openStore(paths.dbFile)
  // What protects the index on a machine that is off is the disk's encryption, so its state is in the status. What
  // can be made again stays out of Time Machine: a backup of it is a second copy of the names and text of the files.
  let diskIsEncrypted: boolean | null = null
  const sandbox = opts.sandbox ?? sandboxState()
  void (opts.diskEncrypted ?? (() => diskEncrypted(paths.dataDir)))().then((is) => (diskIsEncrypted = is), () => {})
  void excludeFromBackups([paths.dbFile, `${paths.dbFile}-wal`, `${paths.dbFile}-shm`, paths.modelsDir, paths.logFile, join(paths.dataDir, 'update.log'), join(paths.dataDir, 'thumbs'), join(paths.dataDir, 'transfers'), join(paths.dataDir, 'opened')])
  const listeners = new Set<(e: EngineEvent) => void>()
  let closing: Promise<void> | null = null
  const emit = (e: EngineEvent) => {
    for (const l of listeners) l(e)
  }

  // ---------- status events, throttled ----------

  let statusTimer: ReturnType<typeof setTimeout> | null = null
  let lastStatusAt = 0
  // A search or a round of indexing leaves the heap full of what it used. Nothing gives that back while the daemon
  // then sits for hours, so it is collected once after a minute without work (measured on the store and searcher
  // alone: 44 MB after forty searches, 25 MB once collected).
  let lastWork = Date.now()
  let collected = false
  const worked = () => {
    lastWork = Date.now()
    collected = false
  }
  const idleTimer = setInterval(() => {
    if (collected || Date.now() - lastWork < IDLE_COLLECT_MS) return
    collected = true
    Bun.gc(true)
  }, IDLE_COLLECT_MS)
  idleTimer.unref?.()
  /** Made when a small picture is first asked for: only the daemon is asked, and making it empties the directory. */
  let thumbs: Thumbs | undefined
  const thumbsOf = () => (thumbs ??= createThumbs({ dir: join(paths.dataDir, 'thumbs'), pictures: defaultPictures(join(paths.dataDir, 'models')), video: defaultVideo(join(paths.dataDir, 'models')), pages: defaultPages() }))
  // A picture or a video on a drive that can be unplugged keeps its small picture in the index, to show while the
  // drive is away. They are made a little after the last change of status, which is when files were indexed or a
  // drive was plugged in, one at a time.
  let keeping = false
  let keepTimer: ReturnType<typeof setTimeout> | null = null
  async function keepPictures(): Promise<void> {
    if (keeping) return
    keeping = true
    try {
      let failed = 0
      for (let after = 0; !closing; ) {
        const due = store.thumbsDue(after, 20)
        if (!due.length) return
        for (const item of due) {
          after = item.id
          const path = provenanceOf(store, item).absolutePath
          if (!path || closing) return
          let data: Uint8Array | null = null
          try {
            data = await thumbsOf().jpeg(item, path)
            failed = 0
          } catch (err) {
            // A file that cannot be decoded has no picture. Anything else is not the file's doing, a decoder that
            // is not here yet or one that ran out of time: it is asked again later, and several in a row end the round.
            if (!(err instanceof Unreadable)) {
              if (++failed >= KEEP_FAILURES) return
              continue
            }
          }
          // Nothing is concluded about a file that is not there: its drive was unplugged, or it is being deleted.
          if (closing || (!data && !existsSync(path))) continue
          store.setThumb(item.id, item.mtime, data ?? new Uint8Array(0))
        }
      }
    } catch (err) {
      log(`keeping small pictures: ${(err as Error).message}`)
    } finally {
      keeping = false
    }
  }
  function keepSoon(): void {
    if (keepTimer || closing) return
    keepTimer = setTimeout(() => {
      keepTimer = null
      void keepPictures()
    }, KEEP_PICTURES_MS)
    keepTimer.unref?.()
  }
  const statusChanged = () => {
    worked()
    keepSoon()
    if (statusTimer || listeners.size === 0) return
    const wait = Math.max(0, lastStatusAt + STATUS_INTERVAL_MS - Date.now())
    statusTimer = setTimeout(() => {
      statusTimer = null
      lastStatusAt = Date.now()
      if (listeners.size > 0 && !closing) emit({ type: 'status', status: status() })
    }, wait)
  }

  // Indexing needs the extractor, the watcher and a llama-server build: macOS, Linux and Windows have them. A build for
  // anything else is made with TROVE_CLIENT set, and searches the other devices in its group.
  const client = opts.client ?? (process.env.TROVE_CLIENT === '1' || !['darwin', 'linux', 'win32'].includes(process.platform))
  // The text goes in as an argument, never into the script: a file name cannot become AppleScript.
  const banner = (text: string) => void Bun.spawn(['osascript', '-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Trove"', '-e', 'end run', '--', text], { stdout: 'ignore', stderr: 'ignore' })
  const notify = opts.notify ?? (process.platform === 'darwin' ? banner : () => {})
  const noIndex = () => Promise.reject(new Error('this device does not index files; it searches the other devices in its group'))
  const managed = opts.embedder || client
    ? null
    : backgroundEmbedder(
        paths.dataDir,
        log,
        () => {
          // Runs after a download and warm-up, long after `indexer` below is assigned.
          indexer.wake()
          statusChanged()
        },
        true,
        // What pictures or recordings waited for arrived: those listed by name so far are read.
        () => {
          rescanAll()
          transcribeRead()
        },
        // Fetched once there is a use for it: see `modelWanted`.
        true,
        // How far a download has got is part of the status.
        () => statusChanged(),
      )
  // With nothing indexed there is nothing for a model to search: queries fall back to keywords, which find nothing.
  const noModel: Embedder = { modelId: 'none', embedDocuments: noIndex, embedQuery: () => Promise.reject(new EmbedderUnavailableError('no model on this device')), stop: async () => {} }
  const embedder = opts.embedder ?? (client ? noModel : managed!.embedder)
  // A device that indexes nothing still needs the model for one thing: to search, by meaning, what it keeps for
  // the others. It is downloaded and started only once that is turned on.
  let keeperModel: ReturnType<typeof backgroundEmbedder> | null = null
  const queryModel = (): Embedder => (client && !opts.embedder ? (keeperModel ??= backgroundEmbedder(paths.dataDir, log, () => {}, false)).embedder : embedder)
  // Kept vectors are searched with this device's model, so they are only kept from devices with the same one.
  const keptModel = client && !opts.embedder ? MODEL_ID : embedder.modelId
  if (store.getMeta(META_KEPT_MODEL) !== keptModel) {
    store.dropRemoteVectors()
    store.setMeta(META_KEPT_MODEL, keptModel)
  }

  // Vectors from another model are not comparable: drop them and embed everything again.
  const storedModel = store.getMeta(META_MODEL)
  if (storedModel !== embedder.modelId) {
    if (storedModel !== null || store.stats().chunks > 0) {
      log(`embedding model changed (${storedModel ?? 'unknown'} -> ${embedder.modelId}); re-embedding all items`)
      store.invalidateEmbeddings()
      for (const s of store.listSources()) store.enqueueWaiting(s.id)
    }
    store.setMeta(META_MODEL, embedder.modelId)
  }

  // Volume events reach the indexer first (it updates the store), then the engine's subscribers.
  const noVolumes: VolumeService = { info: noIndex, listMounted: async () => [], watch: () => ({ stop() {} }) }
  const baseVolumes = opts.volumes ?? (client ? noVolumes : process.platform === 'darwin' ? helperVolumes(undefined, { log }) : process.platform === 'win32' ? windowsVolumes({ log }) : linuxVolumes({ log }))
  const volumes: VolumeService = {
    info: (path) => baseVolumes.info(path),
    listMounted: () => baseVolumes.listMounted(),
    watch(onEvent) {
      return baseVolumes.watch((e: VolumeEvent) => {
        const uuid =
          e.type === 'mount' || e.type === 'rename'
            ? e.volume.uuid
            : e.type === 'unmount'
              ? store.listVolumes().find((v) => v.online && v.mountPoint === e.mountPoint)?.uuid
              : undefined
        onEvent(e)
        const volume = uuid ? store.getVolume(uuid) : null
        if (volume) emit({ type: 'volume', volume })
        statusChanged()
      })
    },
  }

  // The indexing settings are read once and kept here; setIndexing changes both this and the file.
  let indexing: IndexingSettings = {}
  try {
    indexing = readSettings(paths.dataDir).indexing ?? {}
  } catch {}
  const mediaReady = (kind: MediaKind) => (managed ? managed.media(kind).state === 'ready' : true)
  /** `retryErrors`: also files that could not be read, which a change of what is read may have settled. */
  const rescanAll = (retryErrors = false) => {
    for (const s of store.listSources()) void indexer.rescan(s.id, { retryErrors }).catch((err) => log(`rescan of source ${s.id} failed: ${(err as Error).message}`))
    statusChanged()
  }
  /**
   * Once what is said can be written down, at start or when it is turned on, the recordings and videos read without
   * being listened to for their words are listened to. They keep the vectors they have. One being read when it is
   * turned on is queued again by the indexer once it is stored.
   */
  let transcribing = false
  const transcribeRead = () => {
    const now = mediaReady('transcripts') && indexingInForce(indexing).transcripts
    if (now && !transcribing && managed) {
      store.enqueue(store.untranscribed().map((itemId) => ({ itemId, reason: SPEECH_REASON })))
      indexer.wake()
    }
    transcribing = now
  }
  const plugins = client ? [] : (opts.plugins ?? [])
  const systemSecrets = opts.secrets === undefined ? systemStore() : opts.secrets
  const secrets = accountSecrets(paths.dataDir, systemSecrets, log)
  const pluginOf = (id: string) => {
    const plugin = plugins.find((p) => p.manifest.id === id)
    if (!plugin) throw new Error(`this build has no plugin named ${id}`)
    return plugin
  }
  const opened = openedFiles(join(paths.dataDir, 'opened'))
  /** The page of its account's webmail that shows an item, where the account has one. Only a web page is passed on. */
  const webLinkOf = (item: Item): string | undefined => {
    const source = item.externalId === null ? null : store.getSource(item.sourceId)
    if (!source || source.volumeUuid !== null) return undefined
    const link = plugins.find((p) => p.manifest.id === source.plugin)?.webLink?.({ id: item.externalId!, ...(item.link ? { link: item.link } : {}) }, source.config.settings)
    return link && /^https:\/\//i.test(link) ? link : undefined
  }
  const withWebLink = (hit: SearchHit): SearchHit => {
    const item = hit.provenance.account && !hit.provenance.device ? store.getItem(hit.itemId) : null
    const webLink = item ? webLinkOf(item) : undefined
    return webLink ? { ...hit, webLink } : hit
  }
  /** The glob patterns a folder leaves out, as they were given: trimmed, each once. */
  const patterns = (given: unknown, what: string): string[] => {
    if (!Array.isArray(given) || given.length > 200 || given.some((p) => typeof p !== 'string' || !p.trim())) throw new Error(`${what} must be a list of up to 200 glob patterns`)
    return [...new Set((given as string[]).map((p) => p.trim()))]
  }
  const accountOf = (id: number) => {
    const source = store.getSource(id)
    if (!source) throw new Error(`no source with id ${id}`)
    if (source.volumeUuid !== null) throw new Error(`${source.name} is a folder, not an account`)
    return source
  }
  const indexer: Indexer = createIndexer({
    store,
    ...(plugins.length ? { accounts: { store, plugins, secrets: (id) => secrets.get(id), dir: join(paths.dataDir, 'fetched'), local: opts.localPlugins ?? [] } } : {}),
    policy: () => {
      const p = indexingInForce(indexing)
      return { ...p, pictures: p.pictures && mediaReady('pictures'), audio: p.audio && mediaReady('audio'), video: p.video && mediaReady('video'), transcripts: p.transcripts && mediaReady('transcripts') }
    },
    ...(managed ? { transcriber: managed.transcriber } : {}),
    modelsDir: join(paths.dataDir, 'models'),
    embedder,
    volumes,
    ...(opts.extractor ? { extractor: opts.extractor } : client ? { extractor: { extract: noIndex, close: async () => {} } } : {}),
    power: client ? null : opts.power,
    onStatus: statusChanged,
    log,
  })
  const searcher = createSearcher({ store, embedder, log, ...(opts.scoring ? { scoring: opts.scoring } : {}) })
  // Pictures and recordings are read once they are asked for and what reads them is here; until then they are listed
  // by name. After the indexer is made: the model can be ready, and wake it, while this is waited for.
  await managed?.setMedia(indexingInForce(indexing))
  // What was read but not listened to for its words when the daemon last stopped is listened to now.
  transcribeRead()

  // A malformed settings.json must not keep the daemon from starting: log it and index unpaused.
  let paused = false
  // On unless turned off: which results the user opens, kept in this database only.
  let historyOn = true
  // On unless turned off: once a day GitHub is asked for the latest release.
  let checkUpdates = true
  // On unless turned off: a release that is found is installed without being asked.
  let autoUpdate = true
  let updateLater: string | undefined
  try {
    const settings = readSettings(paths.dataDir)
    paused = settings.paused === true
    historyOn = settings.history !== false
    checkUpdates = settings.checkUpdates !== false
    autoUpdate = settings.autoUpdate !== false
    updateLater = settings.updateLater
  } catch (err) {
    log(`ignoring settings: ${(err as Error).message}`)
  }
  indexer.setPaused(paused)
  await indexer.start()

  function status(): EngineStatus {
    const ix = indexer.status()
    const sources = store.listSources().map((source): SourceStatus => {
      const counts = store.sourceStats(source.id)
      const s = ix.sources[source.id] ?? { state: 'idle' as const, lastError: null }
      return {
        ...(source.volumeUuid !== null ? { source, volume: store.getVolume(source.volumeUuid)! } : { source, volume: null, ...(store.syncState(source.id).signInFailed ? { signedOut: true as const } : {}) }),
        items: counts.items,
        indexed: counts.indexed,
        pending: counts.pending,
        errors: counts.errors,
        metaOnly: counts.metaOnly,
        state: s.state,
        lastError: s.lastError,
        ...(s.leftOut ? { leftOut: s.leftOut } : {}),
      }
    })
    return {
      sources,
      stats: store.stats(),
      // An embedder outage shows as paused indexing with a not-ready embedder (the reason is in the log).
      indexing: { paused: ix.paused, ...(ix.pauseReason ? { why: ix.pauseReason } : {}), active: ix.active, ...(ix.slowed ? { slowed: true as const } : {}), currentPath: ix.currentPath, chunksPerSecond: Math.round(ix.chunksPerSecond * 10) / 10, etaSeconds: ix.etaSeconds, ...(ix.etaLater ? { etaLater: ix.etaLater } : {}), ...(ix.media ? { media: ix.media } : {}) },
      embedder: { modelId: embedder.modelId, ready: ix.pauseReason !== 'embedder' && (managed ? managed.ready() : true), ...((managed ?? keeperModel)?.error() ? { error: (managed ?? keeperModel)!.error()! } : {}), ...((managed ?? keeperModel)?.download() ? { download: (managed ?? keeperModel)!.download()! } : {}) },
      ...(managed ? { pictures: managed.media('pictures'), audio: managed.media('audio'), video: managed.media('video'), transcripts: managed.media('transcripts') } : {}),
      version: VERSION,
      ...(diskIsEncrypted === null ? {} : { diskEncrypted: diskIsEncrypted }),
      sandbox,
      ...(update.latest ? { update: { ...update.latest, ...(installsItself() ? { auto: true as const } : {}), ...(opts.packaged ? { packaged: true as const } : {}), ...(updateLater === update.latest.version ? { later: true as const } : {}) } } : {}),
      ...(updated ? { updated } : {}),
    }
  }

  // ---------- releases ----------

  const update: Pick<UpdateStatus, 'latest' | 'checkedAt' | 'error' | 'autoError'> = {}
  /** The release this build is, when it was installed by itself and the panel has not said so. */
  let updated: { version: string; url: string } | undefined
  try {
    const noted = JSON.parse(readFileSync(join(paths.dataDir, UPDATED_FILE), 'utf8')) as { version: string; url: string }
    if (noted.version === VERSION) {
      updated = { version: noted.version, url: noted.url }
      log(`this is trove ${VERSION}, installed by itself`)
    }
    else rmSync(join(paths.dataDir, UPDATED_FILE), { force: true })
  } catch {}
  /**
   * When each window last said it was on screen, in ms: the panel and Settings each say it of themselves, and one
   * hiding says nothing of the other. Each says so every minute, so one that hangs is not waited for.
   */
  const windowsSeenAt = new Map<string, number>()
  const panelShown = () => [...windowsSeenAt.values()].some((at) => Date.now() - at < PANEL_SHOWN_MS)
  /** The release that was not installed by itself: it is left to the user until the next daily check. */
  let notInstalled: string | undefined
  let installing = false
  const installsItself = () => autoUpdate && !!opts.installUpdate && notInstalled !== update.latest?.version
  const installUpdate = () => {
    const latest = update.latest
    if (!latest || !installsItself() || installing || closing) return
    installing = true
    log(`trove ${latest.version} is out: it is downloaded, and installed once the panel is not in use`)
    opts.installUpdate!().then(
      () => {},
      (err) => {
        notInstalled = latest.version
        update.autoError = (err as Error).message
        log(`trove ${latest.version} was not installed by itself: ${update.autoError}`)
        statusChanged()
      },
    ).finally(() => {
      installing = false
    })
  }
  let updateTimer: ReturnType<typeof setTimeout> | null = null
  const checkForUpdate = async () => {
    try {
      const release = await (opts.release ?? latestRelease)()
      delete update.error
      update.checkedAt = now()
      const had = update.latest?.version
      if (newerThan(release.version, VERSION)) update.latest = { version: release.version, url: release.url }
      else delete update.latest
      if (update.latest?.version !== had) statusChanged()
      installUpdate()
    } catch (err) {
      update.error = (err as Error).message
    }
  }
  /** One timer, set again after each check: a daemon that sleeps through a day checks when it wakes. */
  const scheduleUpdateCheck = (ms: number) => {
    if (updateTimer) clearTimeout(updateTimer)
    updateTimer = null
    if (!checkUpdates || closing || (!opts.release && !COMPILED)) return
    updateTimer = setTimeout(() => {
      // One that could not be installed by itself yesterday is tried again today.
      notInstalled = undefined
      delete update.autoError
      void checkForUpdate().then(() => scheduleUpdateCheck(UPDATE_CHECK_MS))
    }, ms)
    updateTimer.unref?.()
  }
  scheduleUpdateCheck(UPDATE_FIRST_CHECK_MS)

  /** The small picture of a file of this device, as another device is sent it: the one kept, or one made of the file. */
  async function smallPicture(item: Item): Promise<Uint8Array | null> {
    const kept = store.thumb(item.id)
    const path = provenanceOf(store, item).absolutePath
    if (kept && (kept.mtime === item.mtime || !path)) return kept.data.length ? kept.data : null
    if (!path) return null
    try {
      return await thumbsOf().jpeg(item, path)
    } catch (err) {
      // Only a file that cannot be decoded has no picture. With no decoder here yet, or the file gone, the device
      // that asked is told nothing: it keeps what it is told, and would not ask again.
      if (err instanceof Unreadable && existsSync(path)) return null
      throw err
    }
  }
  const sharing = createSharing({
    picture: smallPicture,
    store,
    dataDir: paths.dataDir,
    log,
    notify,
    secrets: systemSecrets,
    now,
    embedder,
    queryModel,
    keptModel,
    closing: () => closing !== null,
    search: (input) => engine.search(input),
    getItemText: (input) => engine.getItemText(input),
    getMessage: (input) => engine.getMessage(input),
    accountFile: (item) => engine.getAccountFile({ itemId: item.id }),
    ...(opts.tailnet ? { tailnet: opts.tailnet } : {}),
    version: opts.peerVersion === undefined ? VERSION : opts.peerVersion,
    asks: opts.peerAsks ?? true,
    ...(opts.joinPollMs ? { joinPollMs: opts.joinPollMs } : {}),
    ...(opts.closeWaitMs ? { closeWaitMs: opts.closeWaitMs } : {}),
    warm: () => warmModels(),
  })
  function warmModels() {
    embedder.warm?.()
    if (sharing.keepText()) queryModel().warm?.()
  }

  /**
   * The model is fetched once there is something for it to do: a folder to read, or a group whose devices are
   * searched. A new install downloads nothing before one of the two.
   */
  const modelWanted = () => {
    if (store.listSources().length || sharing.inGroup()) managed?.begin()
  }
  modelWanted()

  const engine: Engine = {
    search: createEngineSearch({ store, searcher, now, timeZone, client, worked, historyOn: () => historyOn, node: sharing.node, awayHits: sharing.awayHits, shown: withWebLink }),

    async warm() {
      warmModels()
      sharing.warmPeers()
    },

    ...sharing.methods,
    async peerInvite() {
      const invite = await sharing.methods.peerInvite()
      modelWanted()
      return invite
    },
    async peerJoin(input) {
      const peer = await sharing.methods.peerJoin(input)
      modelWanted()
      return peer
    },

    async status() {
      return status()
    },

    async removeSource(input) {
      const gone = store.getSource(input.id)
      if (!gone) throw new Error(`no source with id ${input.id}`)
      await indexer.removeSource(input.id)
      if (gone.volumeUuid === null) {
        await secrets.delete(input.id)
        opened.forget(input.id)
      }
      log(`source ${gone.name} was removed`)
      pruneAllowList({ sourceIds: [input.id] })
      statusChanged()
    },

    async getIndexing() {
      return { set: indexing, inForce: indexingInForce(indexing) }
    },
    async setIndexing(input) {
      const next = parseIndexing(input)
      const rules = (i: IndexingSettings) => JSON.stringify([indexingInForce(i).exclude, indexingInForce(i).unread])
      const ignoreChanged = rules(next) !== rules(indexing)
      updateSettings((s) => {
        if (Object.keys(next).length) s.indexing = next
        else delete s.indexing
      }, paths.dataDir)
      const ocrTurnedOn = indexingInForce(next).ocr && !indexingInForce(indexing).ocr
      const mediaChanged = MEDIA_KINDS.filter((k) => indexingInForce(next)[k] !== indexingInForce(indexing)[k])
      log(`the indexing settings were changed: ${JSON.stringify(next)}`)
      indexing = next
      // Turned on without what reads them here, that is fetched first, and the scan follows when it has arrived.
      if (mediaChanged.length) await managed?.setMedia(indexingInForce(next))
      await indexer.policyChanged()
      // The scans read while OCR was off are read again, now with it.
      if (ocrTurnedOn) {
        store.enqueue(store.reopenNoted(OCR_OFF_NOTE).map((itemId) => ({ itemId, reason: 'ocr' })))
        indexer.wake()
      }
      transcribeRead()
      // What is ignored decides what is in the index: every source is walked again, which also drops what the
      // rules now leave out and starts its watcher with them.
      // The same when pictures or recordings start or stop being read: each is read, or goes back to being listed by name.
      // Turned off, a picture or recording that could not be read is no longer an error: it is listed by name like the rest.
      // Transcripts change no file's kind: what was written down stays, and what was not is queued above.
      const kinds = mediaChanged.filter((k) => k !== 'transcripts')
      if (ignoreChanged || kinds.some((k) => mediaReady(k) || !indexingInForce(next)[k])) rescanAll(kinds.some((k) => !indexingInForce(next)[k]))
      statusChanged()
    },
    async getMcp() {
      return { settings: readSettings(paths.dataDir).mcp, command: troveCommand('mcp'), env: dataDirEnv(paths.dataDir) }
    },
    async setMcp(input) {
      checkMcpChange(input, store.listSources())
      changeMcp(input, paths.dataDir)
      log(`what agents may reach was changed: ${JSON.stringify(input)}`)
    },
    async setSourceIgnore(input) {
      const source = store.getSource(input.id)
      if (!source) throw new Error(`no source with id ${input.id}`)
      if (source.volumeUuid === null) throw new Error(`${source.name} is an account, not a folder`)
      store.updateSource(source.id, { config: { ...source.config, settings: { ...source.config.settings, exclude: patterns(input.patterns, 'patterns') } } })
      log(`source ${source.name} has ${folderRules(store.getSource(source.id)!).exclude.length} exclusions now`)
      // As with the shared rules: the walk drops what is now left out and restarts the watcher.
      void indexer.rescan(source.id).catch((err) => log(`rescan of source ${source.id} failed: ${(err as Error).message}`))
      statusChanged()
    },
    async setSourceReadAnyway(input) {
      const source = store.getSource(input.id)
      if (!source) throw new Error(`no source with id ${input.id}`)
      if (source.volumeUuid === null) throw new Error(`${source.name} is an account, not a folder`)
      // As `trove excluded` prints them: relative to the source's root, with a slash after the name. Its root is never a dataset.
      const folders = Array.isArray(input.folders) ? [...new Set(input.folders.map((f) => (typeof f === 'string' ? f.trim().replace(/^\.\/|\/+$/g, '') : '')))] : []
      if (!Array.isArray(input.folders) || folders.length > 200 || folders.some((f) => !f || f.startsWith('/'))) throw new Error('folders must be a list of up to 200 folders inside the source, relative to its root')
      store.updateSource(source.id, { config: { ...source.config, settings: { ...source.config.settings, readAnyway: folders } } })
      log(`source ${source.name} has ${folders.length} folders read whatever the exclusions say`)
      // The scan judges each folder again: what is now to be read is queued, and what is not goes back to its name.
      void indexer.rescan(source.id).catch((err) => log(`rescan of source ${source.id} failed: ${(err as Error).message}`))
      statusChanged()
    },
    async listSkipped(input) {
      if (!store.getSource(input.sourceId)) throw new Error(`no source with id ${input.sourceId}`)
      return indexer.listSkipped(input.sourceId, Math.min(5000, Math.max(1, Math.floor(input.limit ?? 200))))
    },
    async listFailed(input) {
      if (!store.getSource(input.sourceId)) throw new Error(`no source with id ${input.sourceId}`)
      return store.failedItems(input.sourceId, Math.min(5000, Math.max(1, Math.floor(input.limit ?? 200))))
    },
    async rescanSource(input) {
      if (!store.getSource(input.id)) throw new Error(`no source with id ${input.id}`)
      // An explicit rescan also retries files that failed before.
      void indexer.rescan(input.id, { retryErrors: true }).catch((err) => log(`rescan of source ${input.id} failed: ${(err as Error).message}`))
    },

    async accountKinds() {
      return plugins.filter((p) => !folderField(p.manifest)).map((p) => p.manifest)
    },

    async addSource(input) {
      if (client) return noIndex()
      const plugin = pluginOf(input.plugin)
      const place = folderField(plugin.manifest)
      if (place) {
        // Where the folder is, is kept as a volume and a path below it. Its other fields are its settings.
        const { [place.key]: path, ...rest } = input.fields
        if (typeof path !== 'string' || !path) throw new Error(`${place.key} is missing`)
        if (rest.exclude !== undefined) rest.exclude = patterns(rest.exclude, 'exclude')
        const { settings } = readFields({ ...plugin.manifest, fields: plugin.manifest.fields.filter((f) => f !== place) }, rest)
        const source = await addFolderSource(store, path, { volumes, plugin: input.plugin, settings, ...(input.name ? { name: input.name } : {}) })
        const exclusions = folderRules(source).exclude.length
        log(`source ${source.name} was added: ${path}${exclusions ? `, ${exclusions} exclusions` : ''}`)
        // Scanning a large folder takes a while; callers follow progress through status.
        modelWanted()
        void indexer.rescan(source.id).catch((err) => log(`scan of ${source.name} failed: ${(err as Error).message}`))
        statusChanged()
        return source
      }
      const fields = readFields(plugin.manifest, input.fields)
      const same = store.listSources().find((s) => s.volumeUuid === null && s.plugin === input.plugin && JSON.stringify(s.config.settings) === JSON.stringify(fields.settings))
      if (same) throw new Error(`${same.name} is already added`)
      // Signed in once here, so a wrong password is said to whoever typed it and nothing of it is stored.
      const session = await plugin.open(fields.settings, fields.secrets)
      const account = session.account
      await session.close().catch(() => {})
      const source = store.addSource({ plugin: input.plugin, name: input.name?.trim() || account.label, enabled: true, config: { settings: fields.settings, collections: {} } })
      await secrets.set(source.id, fields.secrets)
      store.setSyncState(source.id, { account })
      log(`account ${source.name} was added`)
      modelWanted()
      void indexer.rescan(source.id)
      statusChanged()
      return source
    },

    async getAccount(input) {
      const source = accountOf(input.id)
      const sync = store.syncState(source.id)
      return {
        source,
        collections: (sync.account?.collections ?? []).map((c) => ({ ...c, read: source.config.collections[c.id] ?? !c.offByDefault })),
        signedOut: sync.signInFailed,
        complete: sync.complete,
        error: sync.error,
        syncedAt: sync.syncedAt,
      }
    },

    async getAccountFile(input) {
      const item = typeof input.itemId === 'number' ? store.getItem(input.itemId) : null
      const source = item && store.getSource(item.sourceId)
      if (!item || !source || source.volumeUuid !== null || (input.sourceIds && !input.sourceIds.includes(source.id))) throw new Error(`no file of an account with id ${input.itemId}`)
      if (item.kind === 'message') throw new Error(`${item.title} is a message, not a file`)
      const held = opened.held(item)
      if (held) return { path: held, size: statSync(held).size }
      const got = await indexer.accountContent(item)
      if (!got) throw new Error(`${source.name} cannot be reached now`)
      try {
        if ('text' in got) throw new Error(`${item.title} is not a file`)
        // A file that is on this machine already is opened where it lives.
        const path = 'path' in got ? got.path : opened.keep(item, got.file)
        return { path, size: statSync(path).size }
      } finally {
        got.done()
      }
    },

    async updateAccount(input) {
      const source = accountOf(input.id)
      let config = source.config
      if (input.collections) {
        if (typeof input.collections !== 'object' || Object.values(input.collections).some((v) => typeof v !== 'boolean')) throw new Error('collections must say yes or no for each id')
        config = { ...config, collections: { ...config.collections, ...input.collections } }
      }
      if (input.fields) {
        const plugin = pluginOf(source.plugin)
        // What is not given stays as it is: a new password alone is a sign-in with the settings held.
        const fields = readFields(plugin.manifest, { ...config.settings, ...(await secrets.get(source.id)), ...input.fields })
        const session = await plugin.open(fields.settings, fields.secrets)
        store.setSyncState(source.id, { account: session.account })
        await session.close().catch(() => {})
        await secrets.set(source.id, fields.secrets)
        config = { ...config, settings: fields.settings }
      }
      store.updateSource(source.id, { config })
      log(`account ${source.name} was changed`)
      // Signed in again with what is held now. An unticked part leaves the index with the next answer.
      await indexer.forgetAccount(source.id)
      void indexer.rescan(source.id, { retryErrors: true })
      statusChanged()
    },

    async listContexts() {
      return store.listContexts()
    },

    async saveContext(input) {
      for (const id of input.sourceIds) if (!store.getSource(id)) throw new Error(`no source with id ${id}`)
      return store.saveContext(input)
    },

    async removeContext(input) {
      store.removeContext(input.id)
      pruneAllowList({ contextIds: [input.id] })
    },

    async recordOpen(input) {
      if (!historyOn || !store.getItem(input.itemId)) return
      store.recordOpen({ at: now(), query: input.query.slice(0, MAX_HISTORY_QUERY_CHARS), itemId: input.itemId, rank: Math.max(1, Math.floor(input.rank)) })
    },

    async recentOpens(input) {
      if (!historyOn) return []
      return store.recentOpens(Math.min(Math.max(1, Math.floor(input.limit ?? 8)), MAX_RECENT_OPENS)).flatMap(({ itemId }) => {
        const item = store.getItem(itemId)
        if (!item) return []
        return [withWebLink({ itemId, kind: item.kind, title: item.title, ext: item.ext, size: item.size, mtime: item.mtime, score: 0, snippet: '', loc: null, matched: [], ...(item.author ? { author: item.author } : {}), ...(item.link ? { link: item.link } : {}), provenance: provenanceOf(store, item) })]
      })
    },

    async recentSearches(input) {
      return historyOn ? store.recentQueries(Math.min(Math.max(1, Math.floor(input.limit ?? 8)), MAX_RECENT_OPENS)) : []
    },

    async history(input) {
      if (input.enabled !== undefined) {
        updateSettings((s) => {
          s.history = input.enabled!
        }, paths.dataDir)
        historyOn = input.enabled
      }
      if (input.clear) store.clearOpens()
      return { enabled: historyOn, opens: store.openCount() }
    },

    async given(input) {
      if (input.clear) store.clearGiven()
      return store.listGiven(Math.min(Math.max(1, Math.floor(input.limit ?? 50)), MAX_GIVEN_LISTED))
    },

    async recordGiven(input) {
      const short = (text: string) => text.slice(0, MAX_HISTORY_QUERY_CHARS)
      store.addGiven({ at: now(), via: 'mcp', who: short(input.agent) || 'an agent', act: input.act, what: short(input.what), place: input.place ? short(input.place) : null, n: Math.max(0, Math.floor(input.n ?? 1)) })
    },

    async updates(input) {
      if (input.check !== undefined) {
        updateSettings((s) => {
          s.checkUpdates = input.check!
        }, paths.dataDir)
        checkUpdates = input.check
        log(`looking for new releases was turned ${input.check ? 'on' : 'off'}`)
        scheduleUpdateCheck(UPDATE_CHECK_MS)
      }
      if (input.auto !== undefined) {
        updateSettings((s) => {
          s.autoUpdate = input.auto!
        }, paths.dataDir)
        autoUpdate = input.auto
        log(`installing new releases by itself was turned ${input.auto ? 'on' : 'off'}`)
        statusChanged()
        installUpdate()
      }
      if (input.later !== undefined) {
        updateSettings((s) => {
          s.updateLater = input.later!
        }, paths.dataDir)
        updateLater = input.later
        statusChanged()
      }
      if (input.seen && updated) {
        updated = undefined
        rmSync(join(paths.dataDir, UPDATED_FILE), { force: true })
        statusChanged()
      }
      if (input.panel !== undefined) {
        const window = input.window ?? 'panel'
        if (input.panel) windowsSeenAt.set(window, Date.now())
        else windowsSeenAt.delete(window)
      }
      if (input.now) await checkForUpdate()
      return { check: checkUpdates, current: VERSION, ...update, auto: autoUpdate, ...(opts.packaged ? { packaged: true as const } : {}), ...(panelShown() ? { panelShown: true as const } : {}) }
    },

    async setPaused(input) {
      updateSettings((s) => {
        s.paused = input.paused
      }, paths.dataDir)
      indexer.setPaused(input.paused)
      statusChanged()
    },

    async getMessage(input) {
      const asked = typeof input.itemId === 'number' ? store.getItem(input.itemId) : null
      const item = asked?.parentId ? store.getItem(asked.parentId) : asked
      const source = item && store.getSource(item.sourceId)
      if (!item || item.kind !== 'message' || !source || source.volumeUuid !== null || (input.sourceIds && !input.sourceIds.includes(source.id))) throw new Error(`no message with id ${input.itemId}`)
      const read = await engine.getItemText({ itemId: item.id, ...(input.maxChars === undefined ? {} : { maxChars: input.maxChars }) })
      const webLink = webLinkOf(item)
      // Only the sender's own words are indexed: what the message quotes is asked of its account, when that answers.
      const got = input.quoted ? await indexer.accountContent(item).catch(() => null) : null
      got?.done()
      const quoted = got && 'text' in got ? got.quoted : undefined
      return { ...read, ...(quoted ? { quoted } : {}), recipients: store.recipients(item.id), alsoIn: store.alsoIn(item.id), attachments: store.attachments(item.id), ...(webLink ? { webLink } : {}) }
    },

    async getItemText(input) {
      const item = store.getItem(input.itemId)
      if (!item) throw new Error(`no item with id ${input.itemId}`)
      // Consecutive chunks overlap; their char ranges rebuild the extracted text without repeats.
      const rows = store.db.query('select text, loc from chunks where item_id = ? order by ord').all(item.id) as Array<{ text: string; loc: string }>
      let text = ''
      let end = 0
      for (const r of rows) {
        const loc = JSON.parse(r.loc) as ChunkLoc
        const skip = Math.max(0, end - loc.charStart)
        if (skip < r.text.length) text += (text && skip === 0 ? '\n' : '') + r.text.slice(skip)
        end = Math.max(end, loc.charEnd)
      }
      const max = input.maxChars ?? text.length
      return { item, provenance: provenanceOf(store, item), text: text.slice(0, max), truncated: text.length > max }
    },

    async thumbnail(input) {
      if (input.device) {
        // Another device's: the one kept here, or the one it sends while it can be asked, which is then kept.
        const listed = store.getRemoteItem(input.device, input.itemId)
        let kept = store.remoteThumb(input.device, input.itemId)
        if (!kept || kept.mtime !== listed?.mtime) {
          const sent = await sharing.picture(input.device, input.itemId).catch(() => null)
          // No longer shared by the time the picture came: nothing of it is kept.
          if (listed && !store.getRemoteItem(input.device, input.itemId)) return null
          if (sent) {
            store.setRemoteThumb(input.device, input.itemId, sent.mtime, sent.data)
            kept = sent
          }
        }
        return kept?.data.length ? { path: thumbsOf().kept(remotePictureName(input.device, input.itemId, kept.mtime), kept.data) } : null
      }
      const item = store.getItem(input.itemId)
      if (!item) return null
      const path = provenanceOf(store, item).absolutePath
      if (path) {
        const file = await thumbsOf().of(item, path, input.second, input.large, input.page)
        return file ? { path: file } : null
      }
      const kept = store.thumb(item.id)
      return kept?.data.length ? { path: thumbsOf().kept(`kept-${item.id}-${kept.mtime}`, kept.data) } : null
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    shutdown() {
      closing ??= (async () => {
        if (statusTimer) clearTimeout(statusTimer)
        statusTimer = null
        listeners.clear()
        // End waits on the model download first, so the indexer can finish its round and stop.
        managed?.close()
        keeperModel?.close()
        clearInterval(idleTimer)
        if (keepTimer) clearTimeout(keepTimer)
        if (updateTimer) clearTimeout(updateTimer)
        await sharing.close()
        await indexer.stop()
        await embedder.stop()
        await keeperModel?.embedder.stop()
        store.checkpoint()
        store.close()
      })()
      return closing
    },
  }
  return engine
}
