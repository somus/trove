// Shared contracts for the trove core. Every module codes against these types.
// Times are unix seconds unless a name ends in Ms. Ids are SQLite rowids.
import type { CatalogItem } from './p2p/catalog.ts'
import type { IgnoreSettings, IndexingSettings, McpChange, McpSettings, UnreadSettings } from './settings.ts'
import type { Account, Collection, Config, Item as SourceItem, Manifest, Person } from './source/plugin.ts'
import type { UpdateStatus } from './update.ts'

// ---------- volumes, sources, contexts ----------

export interface Volume {
  uuid: string
  name: string
  /** Current mount point, null while the volume is not mounted. */
  mountPoint: string | null
  isExternal: boolean
  isRemovable: boolean
  fsType: string
  online: boolean
  lastSeenAt: number
}

/** What a source's plugin was given: the values of its fields, and which of its parts are read. */
export interface SourceConfig {
  /**
   * What the plugin's fields were filled in with. Its secrets are in the system keychain, and a field of type
   * `folder` is the source's volume and root. The plugin `folder` has `exclude` (globs relative to the root),
   * `includeCode` and `readAnyway` (folders read although they look like a dataset): see `folderRules`.
   */
  settings: Config
  /** Collections ticked or unticked against what the plugin leaves out by default, by id. */
  collections: Record<string, boolean>
}

interface SourceRecord {
  id: number
  name: string
  enabled: boolean
  createdAt: number
  /** The id in the manifest of the plugin that reads it: 'folder', 'imap'. */
  plugin: string
  config: SourceConfig
}

/**
 * Something trove reads through a source plugin (source/plugin.ts). A source whose plugin has a field of type
 * `folder` is in a folder on this machine, kept as a volume and a path below its mount point, so a drive mounted
 * somewhere else is still the same source. '' is the volume root. Any other source has neither.
 */
export type Source = SourceRecord & ({ volumeUuid: string; root: string } | { volumeUuid: null; root: null })
/** A source in a folder on this machine. */
export type FolderSource = Extract<Source, { volumeUuid: string }>
export type NewSource = Omit<SourceRecord, 'id' | 'createdAt'> & ({ volumeUuid: string; root: string } | { volumeUuid?: null; root?: null })

/** The rules of a source of the plugin `folder`, read from its settings. */
export function folderRules(source: Pick<Source, 'config'>): { exclude: string[]; includeCode: boolean; readAnyway: string[] } {
  const { exclude, includeCode, readAnyway } = source.config.settings
  return { exclude: Array.isArray(exclude) ? exclude : [], includeCode: includeCode === true, readAnyway: Array.isArray(readAnyway) ? readAnyway : [] }
}

/** Where reading an account stands. */
export interface SyncState {
  /** What the plugin's last answer gave, null before the first and after it called the cursor stale. */
  cursor: string | null
  /** The answers since a null cursor have named every item of the account. */
  complete: boolean
  /** What the last sign-in found, kept so its collections can be listed while signed out. */
  account: Account | null
  /** Why the last sync failed, null when it worked. */
  error: string | null
  /** The account refused the sign-in: nothing is tried until the user signs in again. */
  signInFailed: boolean
  syncedAt: number | null
}

/** An account as Settings shows it. Its cursor and its secrets stay in the daemon. */
export interface AccountDetails {
  source: Source
  collections: Array<Collection & { read: boolean }>
  signedOut: boolean
  /** The whole account has been listed once. */
  complete: boolean
  error: string | null
  syncedAt: number | null
}

/** A named group of sources, e.g. "NGO" = two folders and (later) two accounts. */
export interface Context {
  id: number
  name: string
  sourceIds: number[]
}

// ---------- items and chunks ----------

export type ItemKind =
  | 'pdf'
  | 'document' // docx, doc, odt, rtf, pages, epub
  | 'spreadsheet'
  | 'presentation'
  | 'text' // txt, md, html
  | 'code'
  | 'image'
  | 'audio'
  | 'video'
  | 'archive'
  | 'message' // a mail message
  | 'other'

/**
 * pending: known, content not processed yet.
 * indexed: text extracted, chunked and embedded.
 * meta_only: catalogued by name and metadata only (media, unsupported or oversized files).
 * error: extraction or embedding failed; see Item.error.
 */
export type ItemState = 'pending' | 'indexed' | 'meta_only' | 'error'

export interface Item {
  id: number
  sourceId: number
  kind: ItemKind
  /** Path relative to the source root, '/' separated. For an account's item, its trail and name. */
  path: string
  /** The file name, or what an account's item is called. A document's own title is not used: it is often missing, wrong or unrecognisable ("Microsoft Word - Document1"). */
  title: string
  /** Lowercase extension without the dot, '' if none. */
  ext: string
  size: number
  mtime: number
  birthtime: number | null
  inode: number | null
  contentHash: Uint8Array | null
  state: ItemState
  error: string | null
  indexedAt: number | null
  /** The id a plugin gave an account's item. Null for a file of a folder, as are the four below. */
  externalId: string | null
  /** What the plugin said its content was at, compared to tell a change. */
  version: string | null
  /** The item this one came with: the message of an attachment. */
  parentId: number | null
  author: Person | null
  /** Opens the item where it lives. */
  link: string | null
}

export interface ItemStat {
  path: string
  size: number
  mtime: number
  birthtime: number | null
  inode: number | null
}

/** Where a chunk sits inside its item, for "jump to page". */
export interface ChunkLoc {
  page?: number
  charStart: number
  charEnd: number
  headingPath?: string[]
  /** For a window of sound or a frame of a video: the seconds into the file at which it starts. */
  second?: number
}

export interface ChunkInput {
  text: string
  loc: ChunkLoc
  /** L2-normalised float32 embedding, EMBEDDING_DIM long, which the store quantises; or one it already holds. */
  vector: Float32Array | StoredVector
  /** What the vector was made from, when not from `text`. Such a passage has no text. */
  media?: 'picture' | 'audio'
}

/** What a stored vector was made from, as chunk_vec_bin.kind holds it. A query is compared with each kind apart. */
export const VECTOR_KIND = { text: 0, picture: 1, audio: 2 } as const

/** A passage's vector as the store keeps it, handed back for a passage with the same title and text. */
export interface StoredVector {
  i8: Uint8Array
  bin: Uint8Array
}

export const EMBEDDING_DIM = 768

// ---------- embedder ----------

export interface EmbedDocumentInput {
  text: string
  /** Document title for the model's "title: … | text: …" prompt. */
  title?: string
}

export interface Embedder {
  /** Identifies model + revision + runtime; a change forces re-embedding. */
  readonly modelId: string
  embedDocuments(inputs: EmbedDocumentInput[]): Promise<Float32Array[]>
  embedQuery(text: string): Promise<Float32Array>
  /** Pictures as encoded files (JPEG, PNG, GIF or BMP), into the space the text vectors are in. Absent: this model has no picture encoder. */
  embedPictures?(images: Uint8Array[]): Promise<Float32Array[]>
  /** Sound as WAV files of a few seconds each, into the same space. Absent: this model has no sound encoder. */
  embedSounds?(wavs: Uint8Array[]): Promise<Float32Array[]>
  /** Start whatever embedQuery needs, without waiting for it. */
  warm?(): void
  /** Stop the model process. Safe to call twice; the next embed call restarts it. */
  stop(): Promise<void>
}

/** The model that writes down what is said. */
export interface Transcriber {
  /** The words said in a stretch of sound, given as a WAV file; '' when nothing is said in it. */
  transcribe(wav: Uint8Array): Promise<string>
  /** Stop the model process. Safe to call twice; the next call restarts it. */
  stop(): Promise<void>
}

// ---------- store (SQLite) ----------

/** An item that waits to be read. */
export interface QueueEntry {
  id: number
  itemId: number
  reason: string
  attempts: number
}

export interface NewItem extends ItemStat {
  sourceId: number
  kind: ItemKind
  title: string
  ext: string
}

/** Per-source item counts by state, for SourceStatus. */
export interface SourceStats {
  items: number
  indexed: number
  metaOnly: number
  pending: number
  errors: number
}

/** A queue entry that failed this many times is dropped; its item stays 'error' until the file changes. */
export const MAX_QUEUE_ATTEMPTS = 5

export interface StoreStats {
  items: number
  indexed: number
  metaOnly: number
  pending: number
  errors: number
  chunks: number
  queued: number
  dbBytes: number
}

/**
 * What the row of a settled item holds of what its plugin gave, by the id the plugin gave. `path` is null when it is
 * that id, as for every file of a folder.
 */
export type HeldItems = Map<string, [externalId: string, id: number, indexed: number, path: string | null, title: string, kind: string, ext: string, size: number, mtime: number, birthtime: number | null, inode: number | null, version: string | null]>

/** What the store keeps for accounts, apart from the folder indexer's Store. */
export interface AccountStore {
  /** Where reading an account stands. One never read has no cursor and no error. */
  syncState(sourceId: number): SyncState
  setSyncState(sourceId: number, patch: Partial<SyncState>): void
  /**
   * Insert or update an account's item as its plugin gave it. Sets state 'pending' when the version changed;
   * returns the id. A parent has to be stored before what came with it.
   */
  upsertAccountItem(sourceId: number, item: SourceItem, as: { kind: ItemKind; ext: string }): number
  /**
   * Stores the items of one answer, comparing each with what is held: one that is the same is not written, and a
   * new one is one insert. Gives for each, in order, its id, its state now, the key kept for it, what it was to
   * the index (`new`, `changed` when its version differs, or `same`), and `read`: something was read of it
   * before. `error`: it could not be stored.
   */
  putAccountItems(sourceId: number, items: Array<{ item: SourceItem; as: { kind: ItemKind; ext: string } }>, held?: HeldItems): Array<{ id: number; was: 'new' | 'changed' | 'same'; state: ItemState; key: number | null; read: boolean } | { error: string }>
  /**
   * The settled items of an account that are held in their rows alone, for a listing of all of it: `putAccountItems`
   * compares with these and reads no row of them. One that differs is read as it is by then.
   */
  heldAccountItems(sourceId: number): HeldItems
  getItemByExternalId(sourceId: number, externalId: string): Item | null
  /** Deletes an account's item, and what came with it. */
  deleteAccountItem(sourceId: number, externalId: string): void
  /** The items of an account at or below a trail. */
  accountItemsUnder(sourceId: number, trail: string[]): Array<Pick<Item, 'id' | 'inode' | 'state'>>
  /** The items of an account that are not among `named`, but those at or below one of the `unlisted` trails. */
  unnamedAccountItems(sourceId: number, named: ReadonlySet<number>, unlisted: string[][]): Array<Pick<Item, 'id' | 'inode' | 'state'> & { externalId: string }>
  /**
   * An item that went and one that came with the same key are one: when both are at the same version, the one that
   * went takes the id, place and name of the one that came, which is deleted, and keeps its content. Returns whether it did.
   */
  moveAccountItem(goneId: number, cameId: number): boolean
  recipients(itemId: number): Person[]
  /** The other folders an account's item is in, beside the one of its path: a message's other mailboxes. */
  alsoIn(itemId: number): string[]
  /** What came with an account's item: the files of a message. */
  attachments(itemId: number): Item[]
  /**
   * What the sender `words` name is called, the one most items are from, or null when no item is from such a
   * sender. `sourceIds`: only among the items of these sources.
   */
  senderNamed(words: string, sourceIds?: number[]): string | null
  /** The same for who items were sent to. */
  recipientNamed(words: string, sourceIds?: number[]): string | null
  /** The items of an account that could not be read are queued to be fetched again. */
  retryAccountItems(sourceId: number): void
}

/**
 * The single owner of the SQLite file. Synchronous, like bun:sqlite.
 * One writer process (the core daemon); readers open their own Store read-only.
 */
export interface Store {
  close(): void
  getMeta(key: string): string | null
  setMeta(key: string, value: string): void

  upsertVolume(v: Omit<Volume, 'lastSeenAt'>): void
  listVolumes(): Volume[]
  getVolume(uuid: string): Volume | null
  setVolumeMount(uuid: string, mountPoint: string | null): void

  addSource(s: NewSource): Source
  listSources(): Source[]
  getSource(id: number): Source | null
  updateSource(id: number, patch: Partial<Pick<Source, 'name' | 'enabled' | 'config'>>): void
  /** Deletes the source with its items, chunks and vectors. */
  removeSource(id: number): void

  listContexts(): Context[]
  saveContext(c: { id?: number; name: string; sourceIds: number[] }): Context
  removeContext(id: number): void

  getItem(id: number): Item | null
  getItemByPath(sourceId: number, path: string): Item | null
  /**
   * Insert or update the row of a file by its path, named and versioned as the folder plugin does. Sets state
   * 'pending' when the stat changed; returns the id.
   */
  upsertItem(item: NewItem): number
  /** Atomically replace an item's chunks and vectors and mark it 'indexed'. */
  /** `days`: dates the file has that are not written in its text (when a picture was taken), each as noon UTC in unix seconds. */
  /** `listened`: a recording or video was listened to in full for what is said in it (see untranscribed). */
  setItemContent(itemId: number, content: { contentHash: Uint8Array; title?: string; chunks: ChunkInput[]; days?: number[]; listened?: boolean }): void
  /**
   * The same for a long document, written a slice at a time with the event loop free in between, so search is not
   * held up for a second. The item counts as pending until the last slice is in.
   */
  setItemContentSliced(itemId: number, content: { contentHash: Uint8Array; title?: string; chunks: ChunkInput[]; days?: number[]; listened?: boolean }): Promise<void>
  /** Keeps the text extracted from a long file between its two passes; `data` is opaque to the store. Dropped when the item's full content is stored. */
  /**
   * Vectors the index already holds for passages with this file name and exactly these texts, null where it has
   * none. Copies of a file, an edited file's unchanged passages and a long file's second pass are not embedded again.
   */
  storedVectors(title: string, texts: string[]): Array<StoredVector | null>
  /** Records that `itemId` was opened from the results of `query`, at position `rank`. Keeps the newest 20,000. */
  recordOpen(open: { at: number; query: string; itemId: number; rank: number }): void
  /** Earlier opens of these items, newest first. */
  opensOf(itemIds: number[]): Array<{ itemId: number; at: number; query: string }>
  /** The items opened most recently, each once, newest first. */
  recentOpens(limit: number): Array<{ itemId: number; at: number }>
  /** The queries results were opened from most recently, each once whatever its case, newest first. */
  recentQueries(limit: number): string[]
  openCount(): number
  clearOpens(): void
  /**
   * Records something given out. Keeps the newest 10,000 of the last 90 days. With `joinWithin`, an entry that follows
   * one of the same act for the same receiver within that many seconds adds to it: a device that keeps text takes
   * the text of every shared file in one go. The file that entry is named after is counted once.
   */
  addGiven(given: Given, joinWithin?: number): void
  /** What was given out, newest first. */
  listGiven(limit: number): Given[]
  clearGiven(): void
  /** Catalog rows of the items in these sources, in id order: all of them, or one bucket's. */
  catalogItems(sourceIds: number[], bucket?: number): IterableIterator<CatalogItem>
  /** A value that changes when the catalog of these sources does, cheap enough to ask for often. */
  catalogStamp(sourceIds: number[]): string
  /** The copy held of another device's catalog, in id order. */
  remoteCatalog(device: string): IterableIterator<CatalogItem>
  /** Replaces one bucket of the copy of `device`'s catalog. */
  setRemoteBucket(device: string, bucket: number, items: CatalogItem[]): void
  /** Forgets the catalogs of, and the copies waited for from, every device not in `keep`. */
  keepRemoteDevices(keep: string[]): void
  /** Ids of the items of `devices` that have every one of `phrases` (FTS5 queries) in their kept text, or in their name and folders: what `only` takes in the searches below. */
  remoteHolding(devices: string[], phrases: string[]): number[]
  /**
   * Items in the catalogs of `devices` whose names or folders have every one of `terms`, best first. If none has
   * them all, those with any.
   */
  searchRemote(devices: string[], terms: string[], filters: Pick<SearchFilters, 'kinds' | 'exts' | 'modified' | 'from'>, limit: number, only?: number[]): Array<CatalogItem & { device: string }>
  getRemoteItem(device: string, itemId: number): CatalogItem | null
  /** The sources `device` shares, as known here, with how many files of each. */
  remoteSources(device: string): Array<{ id: number; name: string; files: number; kept: number; /** 1 for an account. */ account: number }>
  /** Items of `device` whose text is not held here, or is older than the device's. */
  remoteTextDue(device: string, limit: number): Array<{ itemId: number; indexedAt: number }>
  /** Keeps the text of another device's item, as of `indexedAt`. */
  setRemoteText(device: string, itemId: number, indexedAt: number, text: string): void
  remoteText(device: string, itemId: number): string | null
  /** How many files have text kept here, and how many of them have each of `phrases`, counted up to `cap`. */
  remoteTextFrequency(phrases: string[], cap: number): { files: number; df: number[] }
  /**
   * Items of `devices` whose kept text has every one of `phrases`, or with `every` false any of them, best first,
   * with the passage that matched and which of the phrases each has.
   */
  searchRemoteText(devices: string[], phrases: string[], every: boolean, filters: Pick<SearchFilters, 'kinds' | 'exts' | 'modified'>, limit: number, only?: number[]): Array<CatalogItem & { device: string; snippet: string; has: boolean[] }>
  /** Forgets all text and vectors kept for other devices. */
  dropRemoteText(): void
  /** After rows of another device were removed part by part: leaves none of their words to be read out of the file. */
  wipeRemoteRemoved(): void
  /**
   * The passages of text of an item from `from` on, in order, with their vectors: what a device keeping text is
   * sent. An item's vectors of other kinds come after those of its text, so `from` counts text passages.
   */
  /** `media`: also the vectors of what a picture shows and a recording says, each with its kind (VECTOR_KIND) and moment. */
  itemVectors(itemId: number, from: number, limit: number, media?: boolean): Array<{ v: Uint8Array; text: string; kind: number; second?: number }>
  /** Items of `device` whose vectors are not held here, or are older than the device's. */
  remoteVectorsDue(device: string, limit: number): Array<{ itemId: number; indexedAt: number }>
  /** Keeps the vectors of another device's item, as of `indexedAt`. */
  setRemoteVectors(device: string, itemId: number, indexedAt: number, passages: Array<{ v: Uint8Array; snippet: string; kind?: number }>): void
  /**
   * Pictures and videos on mounted drives that can be unplugged, with no small picture kept of them as they are
   * now: those with an id above `after`, lowest first.
   */
  thumbsDue(after: number, limit: number): Item[]
  /** Keeps the small picture of an item as it was at `mtime`, a JPEG. Empty: none could be made. */
  setThumb(itemId: number, mtime: number, data: Uint8Array): void
  thumb(itemId: number): { mtime: number; data: Uint8Array } | null
  /** The same for an item of another device, which sent it. Nothing is kept for an item not in the copy of its catalog. */
  setRemoteThumb(device: string, itemId: number, mtime: number, data: Uint8Array): void
  remoteThumb(device: string, itemId: number): { mtime: number; data: Uint8Array } | null
  /** Every vector kept for other devices, and a number that changes whenever they do. */
  remoteVectors(): { stamp: number; rows: IterableIterator<{ id: number; remoteId: number; v: Uint8Array; kind?: number }> }
  remoteVectorStamp(): number
  /** The files of `devices` that the kept vectors `ids` belong to, with the passage each vector was made from. */
  remotePassages(ids: number[], devices: string[], only?: number[]): Array<CatalogItem & { device: string; id: number; snippet: string }>
  /** Forgets the vectors kept for other devices: they came from another model. */
  dropRemoteVectors(): void
  /** A file to copy from `device` when it is next connected. */
  addWanted(want: Wanted): void
  removeWanted(device: string, itemId: number): void
  listWanted(device?: string): Wanted[]
  saveExtract(itemId: number, contentHash: Uint8Array, data: string): void
  loadExtract(itemId: number, contentHash: Uint8Array): string | null
  setItemState(itemId: number, state: ItemState, error?: string): void
  /**
   * For an embedding model change: deletes every stored vector and marks indexed items 'pending' without a
   * content hash, so the next pass embeds them again. Chunk text stays keyword-searchable meanwhile.
   */
  invalidateEmbeddings(): void
/** The vectors an item has of what it shows and how it sounds, in the order they were stored. */
  mediaVectors(itemId: number): Array<{ media: 'picture' | 'audio'; second: number; vector: StoredVector }>
  /**
   * Indexed recordings and videos not listened to for what is said in them since their bytes were read. One in which
   * nothing is said was listened to, and is not among them although it has no passage of text.
   */
  untranscribed(): number[]
  /** Items of a source in state 'error', with the error, in path order, up to `limit`. */
  failedItems(sourceId: number, limit: number): Array<{ path: string; error: string }>
  /** How many items of these kinds wait in the queue to be read. */
  queuedKinds(kinds: ItemKind[]): number
  /** Marks the indexed items whose note holds `text` 'pending' without a content hash, to be read again, and returns their ids. */
  reopenNoted(text: string): number[]
  deleteItem(id: number): void
  deleteItems(ids: number[]): void

  /** One entry an item: a later one replaces an earlier one, except with the reason 'resume', which leaves an entry as it is. */
  enqueue(entries: Array<{ itemId: number; reason: string }>): void
  /** Queues the items of a source that wait to be read and have no entry: an entry is dropped while its source cannot be read. */
  enqueueWaiting(sourceId: number): void
  /** Returns up to `limit` ready entries, oldest first, without removing them. */
  peekQueue(limit: number): QueueEntry[]
  completeQueue(ids: number[]): void
  /**
   * Records a failure and applies exponential backoff. The MAX_QUEUE_ATTEMPTS-th failure removes the entry
   * instead; the caller leaves the item in state 'error', and only a later change to the file enqueues it again.
   */
  /** Counts a failed attempt and schedules the next; with `final`, or after the last attempt, the entry is dropped. */
  failQueue(id: number, error: string, final?: boolean): void

  /** Run fn inside one write transaction. */
  transaction<T>(fn: () => T): T
  /** WAL TRUNCATE checkpoint; call when idle. */
  checkpoint(): void
  stats(): StoreStats
  sourceStats(sourceId: number): SourceStats
}

// ---------- search ----------

export interface DateRange {
  /** Inclusive lower bound, unix seconds. */
  from?: number
  /** Exclusive upper bound, unix seconds. */
  to?: number
}

export interface SearchFilters {
  sourceIds?: number[]
  contextIds?: number[]
  kinds?: ItemKind[]
  exts?: string[]
  /** A file matches when any of its dates is in the range: modified, created, or the date in its name. */
  modified?: DateRange
  /** Substring that must appear in the item path (case-insensitive), or in the path it would have in another of its places. */
  pathContains?: string
  /**
   * Who an item is from: it passes when its author matches any of these, by whole words of the name or by the
   * address (see senderMatches in search/filter-sql.ts).
   */
  from?: string[]
  /** Who an item was sent to, To or Cc: it passes when a recipient matches any of these, as an author does for `from`. */
  to?: string[]
  /** false hides items whose volume is not mounted. Default true. */
  includeOffline?: boolean
}

export interface SearchRequest {
  /** Free text left after filters were parsed out. May be empty when filters are present. */
  text: string
  filters: SearchFilters
  limit: number
  /** 'hybrid' is the default; 'keyword' skips the embedder for instant results. */
  mode?: 'hybrid' | 'keyword'
  /** The user's own search: files they opened before rank higher, most of all from this same query. `now` is unix seconds. */
  history?: { now: number; query: string }
  /**
   * A period the query mentions without asking for it outright ("taxes 2023"): files dated in it, by their own
   * dates or by the dates written in their text, rank higher. Nothing is filtered out.
   */
  prefer?: DateRange
  /**
   * `text` without the words of that period: what pictures and recordings are compared with. A photo shows a bear and
   * no year, and "bear 2025" is further from it than "bear".
   */
  shown?: string
  /**
   * Words of `text` first read as a filter that left nothing ("last week", "photos"): they may say when or what
   * kind and be in no file, so no file is a near miss for lacking them.
   */
  guessed?: string
}

export interface Provenance {
  sourceId: number
  sourceName: string
  volumeUuid: string
  volumeName: string
  /** False when the item's volume is not mounted right now, or its account's last sync failed. */
  online: boolean
  /** Folder of the item relative to the source root, '' at the root. */
  folder: string
  /** Absolute path, valid only while online. Null when offline, and always null for a hit from another device. */
  absolutePath: string | null
  /** Set for an item of an account: it has no path, and is opened at its link or through `getAccountFile`. */
  account?: true
  /** Set when the hit came from another device in the group. Absent for this machine's own items. */
  device?: { id: string; name: string }
}

export interface SearchHit {
  itemId: number
  kind: ItemKind
  title: string
  ext: string
  size: number
  mtime: number
  score: number
  /** Best matching passage with matched terms wrapped in \u0001 … \u0002. Empty for name-only hits. */
  snippet: string
  loc: ChunkLoc | null
  /** Which signals matched. */
  matched: Array<'keyword' | 'semantic' | 'name'>
  /**
   * What of the file the snippet and `loc` come from, which is what decided its place: `text` for the words of its
   * text, of the text in a picture or of what a recording says, `picture` for what a picture or a frame of a video
   * shows, `sound` for how a stretch of a recording or a video's soundtrack sounds. Absent when only the name matched.
   */
  matchedIn?: 'text' | 'picture' | 'sound'
  /** True for a result well below the best one: clients fold these under "weaker matches". */
  weak?: boolean
  /** Other files with the same content, which the results leave out. */
  copies?: number
  /** Who an account's item is from: the sender of a message, or of the message an attachment came with. */
  author?: Person
  /** The address of an account's item, as its plugin gave it: `mid:` for mail. Whatever opens it puts it in its system's form. */
  link?: string
  /** A web page that shows the item, when its account's settings say where that is. */
  webLink?: string
  provenance: Provenance
}

export interface Message {
  item: Item
  provenance: Provenance
  text: string
  truncated: boolean
  /**
   * The earlier messages it quotes, which are not in the index: read from its account when asked for with `quoted`.
   * Absent when it quotes nothing, or its account cannot be asked now.
   */
  quoted?: string
  recipients: Person[]
  /** The other mailboxes it is in, beside the one of its path. */
  alsoIn: string[]
  attachments: Item[]
  webLink?: string
}

/** A message read from another device of the group: what its device sent, checked field by field. */
export interface RemoteMessage {
  itemId: number
  title: string
  mtime: number
  author?: Person
  link?: string
  webLink?: string
  text: string
  truncated: boolean
  /** As `Message.quoted`. A device on a Trove from before it was asked for sends none. */
  quoted?: string
  recipients: Person[]
  attachments: Array<{ itemId: number; title: string; ext: string; kind: ItemKind; size: number }>
  device: { id: string; name: string }
}

export interface SearchResponse {
  hits: SearchHit[]
  tookMs: number
  /** True when semantic results were skipped (mode 'keyword' or embedder unavailable). */
  keywordOnly: boolean
}

export interface Searcher {
  search(req: SearchRequest): Promise<SearchResponse>
}

// ---------- query parsing ----------

export type ChipKind = 'date' | 'kind' | 'ext' | 'source' | 'context' | 'path' | 'sort' | 'from' | 'to'

/**
 * A parsed filter shown next to the query. removeChip() takes it out of the query, its words with it.
 */
export interface Chip {
  kind: ChipKind
  label: string
  /** A preference: nothing is filtered out and the words stay in the search. */
  soft?: boolean
  raw: string
  /** Character range of `raw` in the original input. */
  start: number
  end: number
}

export interface ParsedQuery {
  text: string
  filters: SearchFilters
  chips: Chip[]
  /** From a bare year, month or quarter: a preference, with the words left in `text`. */
  prefer?: DateRange
  /** `text` without the words of that period, when they are not all of it: what a picture or a recording is compared with. */
  shown?: string
  /** From "latest", "newest", "oldest" at the start of the query. */
  sort?: 'newest' | 'oldest'
  /**
   * From the word picture, photo or image: videos found by what a frame shows count as well. With the filter strict,
   * "picture of" before 30 descriptions of scenes found the video for 2; with frames counted, for 26 in the first
   * five, and the right photo came first as often (38 of 47 captions that have such a word).
   */
  frames?: boolean
  /** Filters that matched nothing and were searched as words instead; `chips` no longer has them. */
  dropped?: Chip[]
}

export interface ParserVocabulary {
  sources: Array<{ id: number; name: string }>
  contexts: Array<{ id: number; name: string }>
  /** Unix seconds; injected so tests are deterministic. */
  now: number
  /** IANA zone used for "last week" boundaries. */
  timeZone: string
  /**
   * Asked for the words after "from": what the sender they name is called, or null when nothing is from such a
   * sender, and the words are then left in the search. Absent: no sender is known.
   */
  sender?: (words: string) => string | null
  /** The same for the words after "to" and who items were sent to. */
  recipient?: (words: string) => string | null
  /** The index holds mail: "email" and "mail" then ask for messages. */
  mail?: boolean
}

// ---------- engine (what the daemon exposes over RPC) ----------

/**
 * How `SourceStatus.lastError` starts when the folder is there and the system does not let it be listed: on a Mac,
 * its privacy settings have not allowed it. The folder's path follows.
 */
export const NOT_ALLOWED = 'not allowed to read'

/** A folder with the volume it is on, or an account, which is on none. */
export type FolderStatus = SourceProgress & { source: FolderSource; volume: Volume }
/** `signedOut`: the account refused the sign-in, and nothing is read until the user signs in again. */
export type AccountStatus = SourceProgress & { source: Exclude<Source, FolderSource>; volume: null; signedOut?: true }
export type SourceStatus = FolderStatus | AccountStatus

export interface SourceProgress {
  items: number
  indexed: number
  /** Items catalogued by name only (SourceStats.metaOnly). Optional so older engines still type-check. */
  metaOnly?: number
  pending: number
  errors: number
  state: 'idle' | 'scanning' | 'indexing' | 'offline' | 'paused' | 'error'
  lastError: string | null
  /**
   * What the last scan left out under the ignore rules, by reason; a folder counts once, whatever it holds. Under
   * 'dataset', `files` counts the pictures, recordings and videos of those folders, which are listed by name.
   */
  leftOut?: Partial<Record<SkipReason, { folders: number; files: number }>>
}

/**
 * Why the ignore rules leave a path out (the folder plugin). 'dataset': a folder that looks like training data or an
 * export, whose pictures, recordings and videos are listed by name and not read.
 */
export type SkipReason = 'hidden' | 'folder' | 'project' | 'package' | 'optout' | 'library' | 'pattern' | 'dataset'

/**
 * 'off' when not asked for, 'downloading' while what reads this kind of file is on its way (`received` of `total`
 * bytes; `error` while that keeps failing), 'ready' once such files are read.
 */
export interface MediaStatus {
  state: 'off' | 'downloading' | 'ready'
  received?: number
  total?: number
  error?: string
}

/** How far the reading of a recording or video has got: see EngineStatus.indexing. */
export interface MediaProgress {
  part: 'speech' | 'picture' | 'audio'
  second: number
  /** How long the file is in seconds; absent until its decoder has said so, or when it does not. */
  duration?: number
}

export interface EngineStatus {
  sources: SourceStatus[]
  stats: StoreStats
  /**
   * `why`: what indexing is waiting for while paused. `etaSeconds` is null while a recording or video is read, and
   * leaves out those that wait to be read (`etaLater` of them): they take minutes each, and how long is not known
   * before they are read. `media`: while
   * `currentPath` is a recording or video, which part of it is read (what is said, what it shows, how it sounds;
   * one after another) and how far into the file that part has got, in seconds.
   */
  indexing: { paused: boolean; why?: 'user' | 'battery' | 'heat' | 'hours' | 'embedder' | 'pictures'; active: boolean; slowed?: true; currentPath: string | null; chunksPerSecond: number; etaSeconds: number | null; etaLater?: number; media?: MediaProgress }
  /**
   * `error`: why the model could not be downloaded, while that keeps failing; search then goes by words only.
   * `download`: the bytes here of those of the model's files that are on their way, on a first run.
   */
  embedder: { modelId: string; ready: boolean; error?: string; download?: { received: number; total: number } }
  /** Whether pictures are found by what they show. */
  pictures?: MediaStatus
  /** Whether recordings are found by how they sound, and by what is said in them while `transcripts` is ready. */
  audio?: MediaStatus
  /** Whether videos are found by what they show and how they sound, and by what is said in them while `transcripts` is ready. */
  video?: MediaStatus
  /** Whether what is said in recordings and videos is written down. 'off' while it is not asked for, and while neither audio nor video is on. */
  transcripts?: MediaStatus
  version: string
  /** Whether the disk the index is on is encrypted. Absent where the system does not say. */
  diskEncrypted?: boolean
  /**
   * Whether the programs that read files run in a sandbox: 'install' on Linux without a bubblewrap it can use,
   * 'none' where Trove has no sandbox.
   */
  sandbox?: 'on' | 'install' | 'none'
  /**
   * A release newer than this build, once the daily check found one. `auto`: it is installed by itself once the
   * panel is not in use. `later`: its notice in the panel was put off.
   */
  update?: { version: string; url: string; auto?: true; later?: true; packaged?: true }
  /** This build was installed by itself, and the panel has not said so yet. */
  updated?: { version: string; url: string }
}

/** Something this device gave out, to a device of its group or to an agent through MCP. */
export interface Given {
  at: number
  via: 'device' | 'mcp'
  /** The device's name, or the name the agent gave for itself. */
  who: string
  act: 'search' | 'text' | 'file'
  /** The query of a search, or the name of the file whose text was read or that was copied. */
  what: string
  /** The source the file is in, or the device it was fetched from for an agent. */
  place: string | null
  /** The results a search gave, or the files of this entry: `what` names the first. */
  n: number
}

/** The record of files opened from search results. */
export interface HistoryStatus {
  /** False stops recording and stops ranking by it; what was recorded stays until cleared. */
  enabled: boolean
  opens: number
}

export type EngineEvent =
  | { type: 'status'; status: EngineStatus }
  | { type: 'volume'; volume: Volume }

/** The whole public surface of the core. The RPC layer mirrors it method for method. */
export interface Engine {
  /**
   * Parses `query`, then searches. `filters` are intersected with the parsed filters: a caller can narrow the
   * search (e.g. an MCP allow-list) but a query can never widen it. The response echoes `query` so a client can
   * match responses to requests.
   */
  search(input: {
    query: string
    limit?: number
    mode?: 'hybrid' | 'keyword'
    filters?: SearchFilters
    /**
     * When true, the parser only knows the sources and contexts that `filters` allows (scopedVocabulary in
     * search/filters.ts), so other names stay plain text and never appear in `parsed`. For callers that must not
     * learn names outside their scope, such as the MCP server.
     */
    scopeVocabulary?: boolean
    /** True searches this machine only. Default false: the other devices in the group that are connected are asked too. */
    local?: boolean
    /**
     * False asks no other device: theirs are found in what this device holds of them, by name, and by text where it
     * keeps that. The answer comes at once, and `unasked` says whether a device that could have answered was left
     * out. For a first answer shown while the full one is on its way.
     */
    live?: boolean
    /**
     * The devices of the group to search besides this one, each wholly or only in some of its sources. Default:
     * all of them, or none when `filters` is set, since those name this machine's sources and another device
     * cannot apply them.
     */
    devices?: Array<{ id: string; sourceIds?: number[]; folders?: true }>
    /**
     * True for the user's own searches (the panel, the CLI): files they opened before rank higher. Never set for a
     * device in the group or the MCP server, whose results must not show what this user opens.
     */
    personal?: boolean
    /**
     * How much of the start of `query` holds filters the user has settled on: the panel's tokens, and the kind
     * its tab shows. With any there, a filter that leaves nothing is not searched as a word: the answer is that
     * nothing was found, with the filters as they were.
     */
    settled?: number
  }): Promise<SearchResponse & { query: string; parsed: ParsedQuery; /** A connected device was not asked, because `live` was false. */ unasked?: true }>
  /** The user opened `itemId` from the results of `query`. Ignored when history is off. */
  recordOpen(input: { query: string; itemId: number; rank: number }): Promise<void>
  /**
   * The files opened from results most recently, each once, newest first, as hits with no snippet. Empty while
   * history is off. For the user's own panel: never offered to a device in the group or the MCP server.
   */
  recentOpens(input: { limit?: number }): Promise<SearchHit[]>
  /**
   * The searches a result was opened from most recently, each once, newest first: one that found nothing worth
   * opening is not kept. Empty while history is off, and forgotten with it. For the user's own panel, as recentOpens is.
   */
  recentSearches(input: { limit?: number }): Promise<string[]>
  /** Reads the history setting; `enabled` changes it and `clear` forgets every recorded open. */
  history(input: { enabled?: boolean; clear?: boolean }): Promise<HistoryStatus>
  /**
   * What this device gave out, newest first: the text read and the files copied by the devices of its group, and
   * what agents searched for, read and copied through MCP. Kept on this device only. `clear` forgets it all.
   */
  given(input: { limit?: number; clear?: boolean }): Promise<Given[]>
  /** The MCP server's: records what it gave the agent that asked. */
  recordGiven(input: { agent: string; act: Given['act']; what: string; place?: string; n?: number }): Promise<void>
  /**
   * What is known about releases. `check` turns the daily check on or off, `auto` the installing of what it finds,
   * and `now` asks GitHub before answering. `later` puts off the panel's notice of that release, `seen` is the panel
   * having said that this build was installed by itself, and `panel` is the panel saying whether it is on screen,
   * which it repeats every minute while it is. `window` tells the windows that say so apart: the daemon sets it to
   * the connection the request came on, and a window whose connection closes is off the screen.
   */
  updates(input: { check?: boolean; auto?: boolean; now?: boolean; later?: string; seen?: true; panel?: boolean; window?: string }): Promise<UpdateStatus>
  status(): Promise<EngineStatus>
  /**
   * Adds a source read by the plugin named and starts listing it. `fields` holds a value for each field of the
   * plugin's manifest. For the plugin `folder` that is `folder`, an absolute path, and its rules: `exclude` and
   * `includeCode`. For an account it is what it signs in with, its secrets included: those go to the system
   * keychain, and the call throws when the account refuses the sign-in or is not reached.
   */
  addSource(input: { plugin: string; name?: string; fields: Record<string, unknown> }): Promise<Source>
  removeSource(input: { id: number }): Promise<void>
  rescanSource(input: { id: number }): Promise<void>
  /** The kinds of account this build reads, each with the fields it asks for. */
  accountKinds(): Promise<Manifest[]>
  /** The parts of an account with whether each is read, and where reading it stands. */
  getAccount(input: { id: number }): Promise<AccountDetails>
  /**
   * `collections` ticks or unticks parts of the account by id. `fields` changes what it signs in with, such as a
   * new password: the values given replace those held, and the sign-in is tried before anything is stored.
   */
  updateAccount(input: { id: number; collections?: Record<string, boolean>; fields?: Record<string, unknown> }): Promise<void>
  /**
   * A file of an account, such as one that came with a message, fetched to this machine to be opened. It is kept
   * in the data folder and fetched once. `sourceIds` is the caller's scope, as for a search.
   */
  getAccountFile(input: { itemId: number; sourceIds?: number[] }): Promise<{ path: string; size: number }>
  listContexts(): Promise<Context[]>
  saveContext(input: { id?: number; name: string; sourceIds: number[] }): Promise<Context>
  removeContext(input: { id: number }): Promise<void>
  setPaused(input: { paused: boolean }): Promise<void>
  /** The indexing settings: what settings.json says (`set`) and what is in force once defaults fill the rest. */
  getIndexing(): Promise<{ set: IndexingSettings; inForce: Required<Omit<IndexingSettings, 'hours' | 'exclude' | 'unread'>> & { hours?: { from: string; to: string }; exclude: Required<IgnoreSettings>; unread: Required<UnreadSettings> } }>
  /** Replaces the indexing settings. A change to what is ignored scans every source again. */
  setIndexing(input: IndexingSettings): Promise<void>
  /** What agents may do and reach through the MCP server, and what an agent runs to start that server: the command, and the environment it needs. */
  getMcp(): Promise<{ settings: McpSettings; command: string[]; env: Record<string, string> }>
  /** Changes what agents may do and reach. It holds from an agent's next call on. */
  setMcp(input: McpChange): Promise<void>
  /** The files and folders of a source left out by the ignore rules, with the reason. */
  /** Replaces the glob patterns one source leaves out, on top of the settings every source shares, and scans it again. */
  setSourceIgnore(input: { id: number; patterns: string[] }): Promise<void>
  /** Replaces the folders of one source read in full although they look like a dataset (`readAnyway` in its settings), and scans it again. */
  setSourceReadAnyway(input: { id: number; folders: string[] }): Promise<void>
  /** `files`: for a folder that looks like a dataset, how many of its files are listed by name. */
  listSkipped(input: { sourceId: number; limit?: number }): Promise<Array<{ path: string; folder: boolean; why: SkipReason; files?: number }>>
  /** The files of a source that could not be read (SourceStatus.errors), with why, up to `limit`. */
  listFailed(input: { sourceId: number; limit?: number }): Promise<Array<{ path: string; error: string }>>
  /** Chunk texts of one item, for previews and the MCP fetch tool. */
  getItemText(input: { itemId: number; maxChars?: number }): Promise<{ item: Item; provenance: Provenance; text: string; truncated: boolean }>
  /**
   * A message as it is read: its text, who it went to and what came with it. Given a file that came with a message,
   * the message it came with. `sourceIds` is the caller's scope, as for a search.
   */
  getMessage(input: { itemId: number; maxChars?: number; sourceIds?: number[]; quoted?: true }): Promise<Message>
  /**
   * A small picture of a picture, of a video at `second` or of a PDF's page `page` (its first when none is given), as
   * a file on this machine to show beside its result. Null when there is none to show: another kind of file, a
   * format this build cannot read, a PDF where nothing here draws pages, a file that is away with no picture kept
   * of it. `large` asks for the one shown at length beside the results, in place of the one a
   * row or a tile shows. A file on a drive that is unplugged has the small one that was kept, whatever is asked.
   * `device`: the item is that device's, and its picture is the one the device sends, kept here from then on.
   */
  thumbnail(input: { itemId: number; second?: number; page?: number; large?: true; device?: string }): Promise<{ path: string } | null>
  /** Subscribe to status and volume events. Returns an unsubscribe function. */
  subscribe(listener: (e: EngineEvent) => void): () => void
  p2pStatus(): Promise<P2pStatus>
  /** Returns a one-time invite into this device's group, creating the group if there is none. */
  peerInvite(): Promise<{ invite: string; expiresAt: number }>
  /** Joins the group of the device that issued `invite`. A device is in one group at a time. */
  peerJoin(input: { invite: string }): Promise<{ id: string; name: string }>
  /** Stops waiting for the other device to let this one in; the `peerJoin` that waits then fails. */
  peerJoinCancel(): Promise<void>
  /** Lets in the device that asks to join with the open invite (`P2pStatus.asking`), or turns it away. */
  peerAnswer(input: { id: string; approve: boolean }): Promise<void>
  /** Takes a device out of the group, for every member. */
  /** In a group with a recovery code, `code` is needed to remove another device. */
  removePeer(input: { id: string; code?: string; /** Also these devices it let in, as the user was shown them: none that came since is taken out unseen. */ withAdded?: string[] }): Promise<void>
  /** Turns the group's recovery code on and returns it. Only on the device that created the group, and only once. */
  peerRecovery(): Promise<{ code: string }>
  /** Leaves the group and turns device sharing off. */
  leaveGroup(): Promise<void>
  /** Chooses the sources the other devices in the group may search and fetch from. */
  setShared(input: { sourceIds: number[]; /** Shared accounts to list on the other devices too; left as they were when absent. */ catalogAccountIds?: number[] }): Promise<void>
  /** The extracted text of a file on another device, by the `itemId` and `provenance.device.id` of a search hit. */
  /** A message of an account another device shares, read from that device now. Nothing of it is kept here. */
  getRemoteMessage(input: { device: string; itemId: number; quoted?: true }): Promise<RemoteMessage>
  getRemoteText(input: { device: string; itemId: number; maxChars?: number; sourceIds?: number[]; folders?: true }): Promise<{ title: string; text: string; truncated: boolean }>
  /**
   * Copies a file from another device into `dir` (default: the Downloads folder) and returns where it is. If the
   * device is not connected or the copy is cut short, the request is kept (`queued`) and the copy is made, or
   * continues where it stopped, when the device is next connected.
   */
  getRemoteFile(input: { device: string; itemId: number; /** What to call it while it waits, for a file the catalog copy does not hold. */ name?: string; dir?: string; sourceIds?: number[]; folders?: true }): Promise<{ queued: false; path: string; size: number } | { queued: true }>
  /** Stops a copy that is running or waiting, and discards what arrived of it. */
  cancelRemoteFile(input: { device: string; itemId: number }): Promise<void>
  /**
   * Whether this device keeps the text of what the others share, so that their files are found by content, here
   * and by the rest of the group, while they are away. For a device that is always on. Turning it off discards the text.
   */
  setKeepText(input: { enabled: boolean }): Promise<void>
  /**
   * Sets a fixed address, an IPv4 address or a name with or without `:port`, that the group reaches this device on. 'auto' forgets it and announces
   * the address found on a tailnet, if any, which is how a device starts; null announces none.
   */
  setPeerAddress(input: { address: string | null }): Promise<void>
  /** Starts the query model if it has stopped for being idle. The panel calls this when it opens, so the restart is over before the first search. */
  warm(): Promise<void>
  shutdown(): Promise<void>
}

// ---------- device group ----------

/** A file this device is waiting to copy from another. */
export interface Wanted {
  device: string
  itemId: number
  name: string
  /** Where to put it; null is the Downloads folder. */
  dir: string | null
  /** Unix seconds. */
  at: number
}

/** Another device in this one's group. `id` is its iroh endpoint id (a public key). */
export interface Peer {
  id: string
  name: string
  /** The address ticket it last announced, used to dial when discovery by id is unavailable. Empty if none. */
  ticket: string
  /** Fixed `ip:port` or `name:port` addresses it says it can always be reached on. */
  addrs: string[]
}

export interface P2pStatus {
  enabled: boolean
  /** This device's endpoint id; null while sharing is off, is starting, or could not start. */
  id: string | null
  /** Why sharing could not start, while it is on and not running. */
  error?: string
  name: string
  /** False keeps traffic off the public relays and discovery servers (same network only). */
  relay: boolean
  /** The fixed `ip:port` or `name:port` this device tells the group it can be reached on, or null. */
  address: string | null
  /** Whether that address was found on a tailnet, not typed in. */
  addressFound: boolean
  /** True when it was told to announce no address (`trove peer address off`), so none is looked for on a tailnet. */
  addressOff: boolean
  /** The sources (folders) the other devices may search and fetch from. Empty shares nothing. */
  sharedSourceIds: number[]
  /** The shared accounts whose subjects and senders are also copied to the other devices, to be found while this one is away. */
  catalogAccountIds: number[]
  /** Whether this device keeps the text of what the others share. */
  keepText: boolean
  /** Whether the group has a recovery code, which removing a device then needs. */
  recovery: boolean
  /** Whether this device created the group it is in, which only that device can make a recovery code for. */
  founder: boolean
  /** The device this one waits to be let in by, with the digits both show. `peerJoin` is still running. */
  joining: { name: string; code: string } | null
  /** The device that asks to join with this one's invite, until it is let in or turned away. */
  asking: { id: string; name: string; code: string; /** Unix seconds. */ expiresAt: number } | null
  /** Files waiting to be copied from a device that is not connected. */
  waiting: Wanted[]
  /** Copies in progress. */
  transfers: Array<{ device: string; itemId: number; name: string; received: number; size: number }>
  /** The other devices in the group. */
  peers: Array<{ id: string; name: string; connected: boolean; path: 'direct' | 'relay' | null; /** Where the connection goes now: the device's address on a direct path, the relay's on the other. */ at?: string; /** The Trove version it said it runs; null when it is not known. */ version: string | null; /** The devices that are in the group only because this one let them in. */ added: Array<{ id: string; name: string }>; /** It runs an older Trove than this device, or sent no version since it connected, as releases up to 0.3.10 do. Not set for a device that has not connected since the daemon started. */ older: boolean; /** It runs a newer release than this device, which is the one to update. */ newer: boolean; /** Files it shares, as known here by name. */ files: number; /** The sources those are in, and for how many of the files the text is kept here. */ sources: Array<{ id: number; name: string; files: number; kept: number }>; /** The accounts it shares. `files` counts what is listed here of one, to be found while it is away; an account with none is known only while its device is connected. */ accounts: Array<{ id: number; name: string; files: number }>; /** The sources of this device that are no longer shared, or no longer listed, and that it holds a copy of still. `sure` when it said so; otherwise it was sent one and never said, as on an older release. Absent when there are none. */ copies?: Array<{ id: number; sure: boolean }> }>
}

// ---------- paths ----------

export interface TrovePaths {
  /** ~/Library/Application Support/Trove on macOS. */
  dataDir: string
  dbFile: string
  socketFile: string
  modelsDir: string
  logFile: string
}
