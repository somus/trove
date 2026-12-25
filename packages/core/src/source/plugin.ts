/**
 * What a source of items is to trove: a folder, a mail account, a cloud drive. A plugin lists what an account holds
 * and hands over the content of an item; trove extracts, chunks, embeds, stores and searches. See
 * docs/adr/0001-source-plugins.md.
 *
 * Everything that crosses this interface is plain data, so a plugin can run in another process and be written in
 * another language. A plugin only reads: nothing here changes what an account holds.
 */

/** Raised when the interface changes in a way a plugin written for the earlier one cannot follow. */
export const SOURCE_API = 1

/** One setting of an account, drawn by trove in Settings and asked for by the command line. */
export interface Field {
  /** The name the value has in an account's config or secrets. */
  key: string
  /**
   * `secret` is typed hidden and kept in the system keychain, never in the config. `folder` is a folder on this
   * machine, picked by the user: the items of the source are the files in it, and an item's trail and name are its
   * path below it. A manifest has one at most. `list` is several lines of text.
   */
  type: 'text' | 'number' | 'toggle' | 'choice' | 'secret' | 'folder' | 'list'
  /** What a person reads beside the field. A plugin that ships with trove has its wording in the catalog instead. */
  label: string
  placeholder?: string
  /** The values of a `choice`. */
  options?: Array<{ value: string; label: string }>
  default?: string | number | boolean
  optional?: boolean
}

export interface Manifest {
  /** Names the plugin for good: 'folder', 'imap'. Sources in the index refer to it. */
  id: string
  /** What the kind of account is called: 'Mail (IMAP)'. */
  name: string
  api: typeof SOURCE_API
  fields: Field[]
  /** Fields filled in for a provider many people have, by the fields' keys. What they leave out is asked for. */
  presets?: Preset[]
  /** The plugin can say that something changed, so trove does not have to ask on a timer alone. */
  watches: boolean
}

export interface Preset {
  id: string
  /** What the provider is called: 'Gmail'. */
  name: string
  values: Config
}

export type Config = Record<string, string | number | boolean | string[]>
export type Secrets = Record<string, string>

/** A part of an account that can be left out by itself: a mailbox, a shared drive, a top folder. */
export interface Collection {
  id: string
  name: string
  /** Left out unless the user ticks it: junk, trash, drafts. */
  offByDefault?: boolean
}

/** What signing in found. */
export interface Account {
  /** What the account is called in the list of sources: the address of a mailbox, the name of a drive. */
  label: string
  collections: Collection[]
}

export interface Person {
  name?: string
  /** An email address, or what the service names a person by. */
  address?: string
}

export interface Item {
  /** Names the item within the account for as long as it exists there. */
  id: string
  /** Differs whenever the content differs: an etag, a modification sequence, a size and time. */
  version: string
  /** What a result row shows: a file name, the subject of a message. */
  name: string
  /** Where it is, outermost first: ['Inbox'], ['Shared', 'Budgets']. The account is not part of it. */
  trail: string[]
  /** The other places it is in as well, each as `trail` is: the other labels of a message. It is one item, found under any of them. */
  also?: string[][]
  collection: string
  /** Milliseconds since 1970: when it was sent, or last changed. */
  modifiedAt: number
  createdAt?: number
  /** Bytes, where known. */
  size?: number
  /** The media type, where the name does not tell the kind: 'message/rfc822', 'application/vnd.google-apps.document'. */
  mime?: string
  author?: Person
  recipients?: Person[]
  /**
   * The item's own address, the same on every system: `mid:` and the Message-ID for mail, `https:` for a page.
   * Whatever opens the result puts it in the form its system takes. Kept only as `message:`, `mid:` or `https:`.
   */
  link?: string
  /** The item this one came with: the message of an attachment. */
  parent?: string
  /**
   * What stays the same when the item is moved or renamed and its id changes with it: the inode of a file. An item
   * that goes and one that comes with the same key, in the answers of one sync, are one item, which keeps what was
   * read of it. Kept when it is a whole number of at most 18 digits; any other key is ignored.
   */
  key?: string
  /** `text`: the plugin gives the text. `file`: it gives a file for trove to read. `none`: found by name alone. */
  content: 'text' | 'file' | 'none'
}

export type Change =
  | { item: Item }
  /** The item with this id is gone. */
  | { removed: string }
  /** Everything below this trail is gone: the plugin does not know which items trove holds there. */
  | { removedUnder: string[] }

export interface SyncRequest {
  /** What the last answer gave, or null the first time and after `Session.sync` threw `StaleCursor`. */
  cursor: string | null
  /** The collections to read: those the user left ticked. */
  collections: string[]
  /** The most changes wanted in one answer. */
  limit: number
}

export interface SyncResult {
  changes: Change[]
  /** Kept by trove and given back with the next request. Its meaning is the plugin's own. */
  cursor: string
  /** There is more to give now: trove asks again at once. */
  more: boolean
  /**
   * The answers since the null cursor, up to this one, name every item the account holds. Trove then drops from
   * the index what none of them named. A first sync gives the newest items first, so search is useful early.
   */
  complete?: boolean
  /**
   * Trails that could not be listed, in the answers since the null cursor: a folder that cannot be read. What the
   * index holds below one stays when the listing is complete.
   */
  unlisted?: string[][]
}

export type Content =
  /** The words of the item, as plain text. `quoted`: what it repeats of earlier items, which is shown on request and never indexed. */
  | { text: string; quoted?: string }
  /** A file the plugin wrote into the folder it was given, under a name of its choosing. Trove reads and removes it. */
  | { file: string }
  /** A file where it lives on this machine. Trove reads it there and leaves it. Only from a plugin that runs in the daemon. */
  | { path: string }
  /**
   * Nothing to hand over: the item is not what was listed any more. The next answers of `sync` say what became of
   * it. Trove reads nothing, and its turn in the queue is over without a failure.
   */
  | { none: true }

/** What a source leaves out of what it lists. */
export interface LeftOut {
  /** How many folders (each counted once, not what is inside) and files, by reason. */
  counts: Record<string, { folders: number; files: number }>
  /** Some of them, as many as were asked for. `files`: how many files a folder left out holds, where that is known. */
  entries: Array<{ trail: string[]; folder: boolean; why: string; files?: number }>
}

/** An account, signed in. One session serves one account, and its calls do not overlap. */
export interface Session {
  account: Account
  sync(request: SyncRequest): Promise<SyncResult>
  /**
   * The content of an item, and the same bytes when it is opened. `into` is an empty folder to write a file to. For
   * a plugin that runs in the daemon it is not made yet: such a plugin mostly names the file where it lives.
   */
  content(id: string, into: string): Promise<Content>
  /**
   * Which of these ids are gone for certain. Asked before a whole listing drops what it did not name, so a plugin
   * that can look at one item says whether the listing missed it: one not given back stays in the index.
   */
  gone?(ids: string[]): Promise<string[]>
  /** Only where the manifest says `watches`: calls `changed` when a sync would find something, until closed. */
  watch?(changed: () => void): void
  /** What the source leaves out by its own rules, with at most `limit` of them named. */
  leftOut?(limit: number): Promise<LeftOut>
  close(): Promise<void>
}

export interface SourcePlugin {
  manifest: Manifest
  /** Signs in. Throws `SignInFailed` when the account refuses what it was given. */
  open(config: Config, secrets: Secrets): Promise<Session>
  /**
   * A web page that shows an item, for an account whose settings say where that is. Asked when a result is shown,
   * with the settings as they are then, and without a session: it must not ask the account anything.
   */
  webLink?(item: { id: string; link?: string }, config: Config): string | undefined
}

/** The account refused the sign-in: the user is asked to sign in again, and nothing is retried until then. */
export class SignInFailed extends Error {}

/** The account cannot be reached now: trove tries again later, and what is indexed stays. */
export class Unreachable extends Error {}

/**
 * From `content`: the item cannot be handed over now, and nothing says it is gone. It stays as it is and is asked
 * for again, later each time.
 */
export class TryLater extends Error {}

/** The cursor no longer says where the last sync ended: trove starts over with a null cursor. */
export class StaleCursor extends Error {}
