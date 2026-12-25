// The indexer as the engine sees it: its options, its status and what a scan returns.
import { type Extractor } from '../extract/extractor.ts'
import { type VolumeService } from '../fs/volumes.ts'
import { type SkipReason } from '../fs/walk.ts'
import { indexingInForce } from '../settings.ts'
import type { AccountStore, Embedder, Item, MediaProgress, SourceStatus, Store, Transcriber } from '../types.ts'
import type { AccountSyncOptions, Fetched } from './accounts.ts'
import { type PowerSource } from './power.ts'

export type SourceState = SourceStatus['state']

export interface IndexerStatus {
  paused: boolean
  /** 'embedder': the embedding server is unavailable; the queue waits and retries with backoff. */
  /** 'pictures': several pictures or scanned pages in a row were not read in time; the queue waits and retries with backoff. */
  /** 'battery', 'heat' and 'hours' follow the indexing settings (settings.ts). */
  pauseReason: 'user' | 'battery' | 'heat' | 'hours' | 'embedder' | 'pictures' | null
  /** Why the embedder cannot be used, while it is unavailable. */
  embedderError: string | null
  /** Work is being done (scanning or draining the queue). */
  active: boolean
  /** Indexing rests between batches because the machine is warm (the `slowWhenWarm` setting). */
  slowed: boolean
  /** Absolute path of the file being processed. */
  currentPath: string | null
  chunksPerSecond: number
  /**
   * Rough time until the queue is empty of everything but recordings and videos, at the recent pace; null when idle,
   * too early to say, or while a recording or video is read: one takes minutes, and how many is not known before it
   * is read. `etaLater` is how many of those wait in the queue and are left out of the estimate.
   */
  etaSeconds: number | null
  etaLater: number
  /** While the file being processed is a recording or video: which part of it is read and how far that has got. */
  media: MediaProgress | null
  /** Last queue-loop failure (a store error), cleared by the next successful round. */
  error: string | null
  sources: Record<number, { state: SourceState; lastError: string | null; leftOut?: LeftOut }>
}

/** What the last full scan of a source left out, by reason: folders (each counted once, not what is inside) and files. */
export type LeftOut = Partial<Record<SkipReason, { folders: number; files: number }>>

export interface IndexerOptions {
  /** The indexing settings in force, read whenever they matter. Default: INDEXING_DEFAULTS. */
  policy?: () => ReturnType<typeof indexingInForce>
  /**
   * How hot the machine is: 0 cool, 1 warm (indexing rests between batches), 2 or more hot (indexing waits).
   * Default: macOS thermal pressure, unless `power` is null. null never rests or waits for heat.
   */
  heat?: (() => Promise<number>) | null
  /** Test seam for the time of day. */
  clock?: () => Date
  store: Store & AccountStore
  embedder: Embedder
  /** Writes down what is said in recordings and videos, when the settings ask for that. Absent: nothing is written down. */
  transcriber?: Transcriber
  /** Default: Xberg child process with Vision OCR when the helper is built. Closed by stop() only if created here. */
  extractor?: Extractor
  /** Default: the native volume-helper. null disables mount tracking (sources are used as the store describes them). */
  volumes?: VolumeService | null
  /** Watch online sources for live changes. Default true. */
  watch?: boolean
  /** How long a watched folder must be quiet before its changes are taken in. Default 500 ms. */
  watchDebounceMs?: number
  /** Default: pmset. null disables the battery policy. */
  power?: PowerSource | null
  onStatus?: (s: IndexerStatus) => void
  /** Diagnostics (unreadable folders, truncated documents, embedder outages). Default: dropped. */
  log?: (line: string) => void
  /** Chunks per embed call; pause and stop are honoured between calls. Default 32. */
  embedBatch?: number
  /** Queue entries taken per round. Default 64. */
  queueWindow?: number
  /** How often source roots are checked, so a folder that went missing is picked up again when it returns. Default 30 s. */
  rootCheckMs?: number
  /** First wait after the embedder became unavailable; doubles up to 5 minutes. Default 5 s. */
  embedderRetryMs?: number
  /** First wait after several pictures or scanned pages in a row were not read in time; doubles up to 5 minutes. Default 60 s. */
  picturesRetryMs?: number
  /** st_flags bit of a dataless (cloud placeholder) file. Test seam; default SF_DATALESS. */
  datalessFlag?: number
  /** Where a fetched ffmpeg is kept. Default: the models folder of the data directory. */
  modelsDir?: string
  /** The accounts to read, through their plugins. Absent: only folders are read. */
  accounts?: AccountSyncOptions
}

export interface ScanResult {
  skipped?: 'offline' | 'disabled' | 'missing_root'
  files: number
  added: number
  changed: number
  deleted: number
  unchanged: number
}

/** Ends the note on an item whose scanned pages, or whose text as a picture, were left unread. Turning OCR on finds the items by it (see setIndexing in engine.ts). */
export const OCR_OFF_NOTE = 'not read: OCR is off'

export interface ScanOptions {
  /** Queue items in state 'error' again even when their file did not change. */
  retryErrors?: boolean
}

export interface Indexer {
  /** Refreshes volume state, starts watchers and the queue loop, and scans every enabled source. */
  start(): Promise<void>
  /** Aborts in-flight extraction and OCR, then waits for the loops to end. */
  stop(): Promise<void>
  setPaused(paused: boolean): void
  /** Walks one source and diffs it against the store. Offline sources are skipped and keep their items. */
  scanSource(sourceId: number, opts?: ScanOptions): Promise<ScanResult>
  /** (Re)starts the source's watcher and scans it. An account is asked what changed. */
  rescan(sourceId: number, opts?: ScanOptions): Promise<ScanResult>
  /** Signs out of an account whose settings changed; the next rescan signs in with them. */
  forgetAccount(sourceId: number): Promise<void>
  /** The content of an account's item, fetched now. Null while its account cannot be asked. */
  accountContent(item: Item): Promise<Fetched>
  /** Stops watching the source and deletes it with its items. */
  removeSource(sourceId: number): Promise<void>
  /** Retries now when the queue is waiting for the embedder (call when it became available). */
  wake(): void
  /** The indexing settings changed: reads battery, heat and hours against them now. */
  policyChanged(): Promise<void>
  /** The files and folders of a source that the rules leave out, with the reason, up to `limit`; folders that look like a dataset first. */
  listSkipped(sourceId: number, limit: number): Promise<Array<{ path: string; folder: boolean; why: SkipReason; files?: number }>>
  status(): IndexerStatus
  /** Resolves once no scan is running and no queue entry is ready. */
  idle(): Promise<void>
}
/**
 * Queue reason of a recording or video that was read before what is said in files was written down: it is listened
 * to for its words, and keeps the vectors it has.
 */
export const SPEECH_REASON = 'transcripts'
