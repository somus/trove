# 1. Sources are plugins behind one interface

Status: accepted, 23 December 2026. The interface is in `packages/core/src/source/plugin.ts`.

## Context

Trove indexes folders, and the roadmap adds mail and cloud accounts. The indexer assumes a disk throughout:
a source has a volume and a root, an item is named by its path, extractors take a path, and opening a result
needs a local file. A second kind of source built beside that would double the indexer.

Users also have accounts trove will never support itself. They should be able to add one without a change to
trove.

## Decision

Everything items come from is a source plugin: folders, mail, cloud drives, and what users write. All of them
implement the same interface.

| Question | Decision | Why |
| --- | --- | --- |
| What a plugin adds | Sources only | File formats and result actions would each be a second interface to keep stable. |
| How it runs | A user plugin is a process speaking JSON-RPC over stdio. A plugin that ships with trove runs in the daemon. | A process can be in any language and cannot crash or stall the daemon. Folders send too many changes to push through a pipe. |
| Who reads content | The plugin gives text or a file, per item. Trove extracts, chunks, embeds and stores. | An attachment is a file trove reads already. A message body is text the plugin has. |
| What an item is | A name, a trail of containers, a time and a kind, with optional author, recipients, link, parent and other trails it is also in | Mail without a sender or a way to open it would be half a result. Fields a plugin defines would make search depend on each plugin. |
| Who drives a sync | Trove asks with the last cursor. A plugin may say that something changed. | Pausing, power rules and progress stay in one place. |
| What is kept | Text, vectors and thumbnails. An original is fetched when opened, into a cache with a size limit. | A full mirror is a second copy of someone's mail to protect. |
| Secrets | A plugin declares its fields. Trove asks for them and keeps secrets in the system keychain. | No plugin decides where a password is stored. |
| Settings | Fields declared as data, drawn by trove | Every account looks the same, and no plugin runs interface code. |
| Writing | Never. A plugin only reads. | The worst a bad plugin does is a wrong result. |
| Other devices | Stay their own system | They search another index live and carry the group and its keys. |

The interface stays internal until a second, different source has been built on it. It opens to users then,
with how a plugin is installed, what its process may touch, and how it is trusted decided at that point.

### Mail

Mail over IMAP is the first account.

- **Sign-in:** a password or an app password. Browser sign-in comes with Google Drive.
- **Scope:** every mailbox but junk, trash and drafts, any of which can be ticked. All of it, newest first.
  Mailboxes that repeat mail held elsewhere, such as all mail and flagged, are left unticked too. Gmail is
  read otherwise: see [Gmail's labels](#gmails-labels).
- **Items:** a message is an item, and each attachment is an item whose parent is the message.
- **Body:** quoted earlier messages and signatures are left out where they can be told apart. The quoted
  messages are handed over apart from the text (`quoted`), to be shown and never indexed. A message with no
  plain text is handed over as an HTML file, which trove reads already.
- **Search:** mail ranks among files in one list, and the query understands a sender (`invoice from Priya`).
  Mail queries go into the eval before any scoring is tuned for them.
- **Opening:** a message is read in trove, and from there handed to a mail application or to webmail. An
  attachment is fetched and opened as a file. See [Reading a message](#reading-a-message).
- **Sharing:** an account is not shared with other devices or with agents until that is turned on. A folder
  is open to agents when no list restricts them; an account is not.
- **Words:** the interface calls it an account. Connector and plugin are developer terms.

### Gmail's labels

Gmail shows every label as a mailbox, and holds each message but junk and deleted mail once in All Mail. On a
server that names the capability `X-GM-EXT-1` and lists a mailbox marked `\All`, All Mail is read, and the
labels of a message (`X-GM-LABELS`) say which mailboxes it is in.

- **One item:** a message is listed once, under its UID in All Mail. Archived mail is listed as any other, and
  a message keeps its id when its labels change.
- **One trail:** a label the user made, then the inbox, then Gmail's own mailboxes, then All Mail. Labels come
  before the inbox so that archiving a message does not move it. Of several labels the first by name is shown.
- **Its other mailboxes** are given with the item as `also`, in the same order, and stored as the paths it
  would have there (`item_places`). A path filter matches any of them. Only ticked mailboxes count: one that
  is cleared is named nowhere. The cursor keeps each message's mailboxes, so a label that changes without
  moving the message gives the item again with the same version, and its text is not fetched.
- **Ticking a mailbox** still decides what is read. A message is read when any of its mailboxes is ticked.
  All Mail stands for archived mail, which has no label but Starred or Important, and is ticked. Starred and
  Important are not.
- **Changed labels** are asked for with `CHANGEDSINCE` (CONDSTORE, RFC 7162), so archiving a message costs one
  small answer and not a listing.
- **Junk and deleted mail** are not in All Mail, so each is read by itself when ticked.

| Alternative | Why not |
| --- | --- |
| Read each mailbox and drop what `X-GM-MSGID` says was seen | The cursor would hold an id of up to 20 digits for every message in every mailbox. A label taken off means finding which other mailbox holds the message. |
| Tick All Mail by default and change nothing else | Every labelled message is fetched and stored once for each label, and the trail of a result is whichever copy ranked first. |

An account that keeps All Mail out of IMAP is read by its mailboxes, as any other server is. A server that is
not Gmail is too, and a message copied into two folders there is two items.

### Folders

Folders are one plugin, `folder`, in a package of its own, `packages/source-folder`. It runs in the daemon and its
session is called as any other session is. What a folder needs beyond what mail needs is added to the interface as
plain data, so a plugin that runs as a process can list files too. One thing only a plugin in the daemon may do:
name a file where it lives.

#### What the interface gains

| Addition | What it says | Why |
| --- | --- | --- |
| A field of type `folder` | A folder on this machine, picked by the user. The items of the source are files in it, and an item's trail and name are its path below it. A manifest has one at most. | Trove can then make the path of a result, reveal it and send it to another device without asking the plugin. |
| A field of type `list` | Several lines of text, such as the exclude rules. A config value can be a list of strings. | A folder's rules are a list today. |
| `Item.key` | The same after a move or a rename: an inode. | An id that is a path does not survive a move. |
| `removedUnder` in `Change` | Everything below a trail is gone. | A plugin does not know which items trove holds below a folder that was deleted. |
| `SyncResult.unlisted` | Trails that could not be listed. | A complete listing must not drop the files of a folder that could not be read. |
| `Session.leftOut` | What the source left out, with a reason for each, and how many by reason. | Settings shows what the exclude rules dropped. Mail can say the same of a mailbox later. |
| `Content` as `none` | The item is not what was listed any more, and the next answers say what became of it. Nothing is read and nothing failed. | A file deleted or evicted between its listing and its turn is not an error. |
| `TryLater`, thrown by `content` | The item cannot be handed over now and nothing says it is gone. It stays as it is and is asked for again, later each time. | A file in a folder that cannot be looked at for a moment must not be marked failed. |
| `Session.gone` | Of the ids it is given, those that are gone for certain. Asked before a whole listing drops what it did not name. | A walk can miss a file that moved under it. Looking at the path again keeps the rule that a file leaves on proof alone. |
| `Content` as `path` | The file where it lives. Trove reads it there and leaves it. Refused from a plugin that runs as a process. | Copying a video to read it would double the work and the disk it takes. |

All are additions a plugin need not know, so `SOURCE_API` stays 1.

#### Who does what

| Question | Decision | Why |
| --- | --- | --- |
| Telling what changed | The plugin lists every file with its version and knows nothing of the index. Trove compares each with the version it holds and writes only what differs. | A plugin that is handed what the index holds cannot run as a process. Measured on 100,000 files: see below. |
| A full listing | Asked for with a null cursor: when the daemon starts, on a rescan, and when a volume comes back. Trove marks what each answer names, apart from the version, and at `complete` drops what was not named and is not below an `unlisted` trail. | An unchanged item must outlive the listing without being read again. |
| A file that is gone | Dropped on proof alone. The watcher's plugin gives `removed` when the path answers ENOENT while the folder is there and readable. A folder that is missing makes the session answer `Unreachable`, and one that cannot be read is named in `unlisted`. | A folder that cannot be read, or a drive that was unplugged, says nothing about its files. |
| A move | A removal and an arrival with the same `key`, in the answers of one sync, are one item. It keeps its text and vectors. | The rule is the same for every source, so it is trove's. |
| Many changes at once | The plugin holds what its watcher reported and says that something changed. Trove asks at once and is given them, 500 an answer. | One writer to the index, and one place that decides when a source is read. |
| Volumes | Trove's. A `folder` field is kept as a volume and a path below its mount point. Trove opens the session with the path as it is now, closes it when the volume goes, and opens it again when the volume is back. | A drive mounted somewhere else is still the same source. Results are built in one query that joins sources and volumes. |
| Folders inside each other | Refused by trove when a source is added. | It is a rule about the `folder` field, whatever the plugin. |
| Listing while indexing is paused | A folder is listed, so a new file is found by its name. An account is not asked. That a plugin runs in the daemon is said by the engine that starts it, never by the plugin. | Listing a disk costs no network and little power. |
| When it changed | Its version is its size and its times. The content hash stays trove's, and unchanged bytes are not read again. | A listing compares a string. |
| A cloud placeholder | Given with `content: 'none'`, and found by its name. An item whose version is the same keeps the text it has, and one that was `none` and can now be read is read. | Reading a placeholder downloads it, and one evicted after it was read has lost nothing trove needs. |
| What is read | The plugin says `none` for what the folder decides: a placeholder, code where the folder leaves it out, the media of a dataset. Trove decides by the settings: pictures, recordings, videos and the kinds listed as unread. | The settings hold for every source. The rest is known only where the folder is. |
| What is left out | The plugin's walk and watcher apply the exclude rules, and `leftOut` says what they dropped. | The rules are the folder's own settings. |
| The queue | An entry names an item. Every source's items wait in it, so mail has the retries and waits a file has, and a long file from an account has its opening read first. A removal is not queued. | Second passes, the five-minute give-way and backing off are the queue's, and belong to no kind of source. |
| Pausing, battery, heat, hours | Trove's, as for accounts. | One place. |
| One kind of source | A folder and an account are the same record, told apart by their plugin. A folder is added as any source is, with its plugin and its settings. | Two kinds would keep two ways to add, change and show a source. |
| The settings every folder shares | Trove gives them with the folder's own when it opens the session: the exclude lists and the formats that are read now, as plain values (`folderConfig` in `source/folder.ts`). A change to any of them opens the session again and lists from the start. | A plugin that reads `settings.json` itself cannot run as a process, and would need telling when it changed. The other way, asking trove through a callback, is a second interface. |
| What a folder could not read | The plugin names it in `unlisted` and logs nothing. Trove writes the log line when a whole listing ends. | A plugin has no log of its own. |
| Core's own tests | Core's tests and the search evals index folders through a small plugin in `packages/core/src/testing`, which lists a folder and nothing more. The tests of the walk, the watcher, the rules and placeholders are in the package, with the indexing benchmark. | Core depending on the package for its tests would be a cycle. |

The package imports from core the interface, how a file's name is filed (`classify`), which says what is code,
and the defaults of the exclude lists. `@parcel/watcher` leaves core with it. The plugin's
seams for tests (a watcher, its debounce, the flag of a placeholder) are options of `folderPlugin()`, not of the
indexer.

The kinds listed as unread in the settings are trove's alone. The plugin ends a version in `+name` for code the
folder leaves out and for the media of a dataset, and for nothing else.

#### What comparing in trove costs

Measured on 100,000 small files against the scan that compares in the folder code, on one machine with about
10% between runs:

| Listing | Scan today | Compared by trove, 500 an answer |
| --- | --- | --- |
| Nothing changed | 0.94 s | 0.81 s with what was named held in memory, 1.24 s with it written to the item |
| Every file new | 5.5 s | 6.4 s, of which 4.9 s is storing the items |

It holds only with these, which the steps below include:

- Waiting items are taken through an index. Without one a listing of 100,000 unchanged files takes 28 s, since
  every answer wakes the queue loop and its query reads every row of the source.
- A new item is stored by one insert. That brought the first listing to within 12% of the scan.
- What a listing named is kept apart from the item's row.

#### Comparing a listing

- **What a listing named** is a set of item ids in memory, with the listing's cursor. Neither is written until
  the plugin says the listing is whole, so one cut short by a restart starts over and drops nothing. A first
  listing, of a source that holds nothing, has nothing to drop and stores its cursor with each answer.
- **A stale cursor** starts such a listing. Versions stay, so only what changed is fetched.
- **`key`** is stored in `items.inode`, which holds a whole number. A key that is not one of at most 18 digits
  is ignored: a column of text would be a change on disk that no plugin needs yet.
- **A move** is found within one sync. A removed item with a key and content is held until the sync ends, and
  takes the place of an item that comes with the same key and version. Otherwise it is dropped then.
- **`removedUnder`** removes what is stored at or below the trail, compared as a path.

#### The folder plugin

- **A version** is `size-modified-created` in seconds. A file the folder lists by name alone (code it leaves
  out, the media of a dataset) has `+name` after it, so turning the rule off changes the version and the file
  is read. Without it trove would see the same version and keep the name. The migration gives stored rows the
  same string, so the first listing after an update reads nothing again.
- **A folder that changed** is listed again by the plugin, which keeps the names each folder was listed with
  and gives what is no longer there as `removed`. Asking trove what it holds below a folder was the other way:
  it would be a call from the plugin into the index.
- **`into`** is not made for a plugin that runs in the daemon: it names files where they live.
- **A file gone or evicted when it is read** is answered with `none`, and the next answer removes it or gives
  it as it is now, to be found by its name. One whose path cannot be looked at throws `TryLater`.
- **A removal is proven at the path**, whoever found it. A name missing from a folder listed again, a folder the
  walk did not reach, and what a whole listing did not name are each looked at once more. The item goes when
  nothing or a folder is there, or the rules leave the path out; anything else keeps it.
- **What a folder leaves out** is asked of a session opened for the question when the folder has none, as when
  it is turned off. Opening one starts its watcher for that moment: a second way to ask would be a second
  interface.
- **A listing from the start** reads the settled rows of the source once, in parts of 5,000, and compares in
  memory. Asking the index for the 500 rows of each answer took a quarter longer on 100,000 files.
- **New items** of one answer are one insert. Each as its own statement made a first listing a fifth slower
  than the scan, since a folder's row now has an entry in the index of external ids.

Measured as built, against the scan it replaces, on one machine with 10 to 20% between runs:

| 100,000 files | Scan | Plugin |
| --- | --- | --- |
| First listing | 4.6 to 5.4 s | 4.3 to 4.9 s |
| Reading the queue | 58 to 66 s | 54 to 57 s |
| Nothing changed | 0.84 to 1.05 s | 0.88 to 1.10 s |
| 1,000 changed and 1,000 gone | 1.5 to 2.1 s | 1.8 to 2.3 s |
| Peak memory | 505 to 538 MB | 618 to 644 MB |

#### The queue

- **Order:** what is quickest to read first, the newest of each group: messages and files of text under 1 MB,
  then larger files and what came with a message, pictures, recordings and videos, and second passes last.
- **A source that cannot be read:** an entry met then is dropped and its item stays waiting. Every waiting item
  of the source is queued again when it is back: a folder's when it is listed, an account's at its next sign-in.
- **A removal** changes the index when it is listed, while indexing is paused too.

#### What changes on disk

Each is a migration of its own:

- `index_queue` names an item. Its entries are work to do and are made again from the items that wait.
- `items.version` is filled in for the files of folders from the size and times they have, and their id from
  their path. Without it the first listing after an update would find every file changed and read it again.
- A source of a folder names the plugin `folder`, and its rules move into the settings the plugin declares:
  `exclude`, `includeCode` and `readAnyway`. The column `kind` stays and says whether the source is in a folder.
  The SQL of a search reads it, and dropping it would make the table again.

#### Order

Each step leaves one working product:

1. Listing (volumes, roots, scans, the watcher, datasets) apart from the queue loop, in one module.
2. What the queue loop asks of the disk about a file is answered there too (`locate`), so the loop starts from a
   file and an item.
3. `Content` takes a `path`.
4. The queue names items, and accounts go through it. One function then reads an item, for a file of a folder
   and for what an account gives: until the queue is one, most of what differs between the two is the queue.
5. Trove compares versions for an account: what a listing named is kept apart from the version, and a new item
   is one insert. `key`, `removedUnder` and `unlisted` are honoured.
6. The folder code answers `sync`, `content` and `leftOut` as a plugin, still inside core: `locate` becomes its
   `content`, and the folder indexer goes. Trove follows the volumes and opens the sessions.
7. The plugin moves to `packages/source-folder` with its tests, and core's tests take the small plugin. Trove
   gives the plugin the shared settings as part of its config.
8. A folder and an account become one kind of source: one record, and one call that adds it (`addSource`).
   The calls that change a folder's rules (`setSourceIgnore`, `setSourceReadAnyway`) and an account's sign-in
   (`updateAccount`) stay as they are, and write the same settings.

### Order of work

1. This record and the interface.
2. IMAP on the interface, beside the folder indexer.
3. Folders moved onto it, as one plugin. What differs by system (the watcher, file flags, cloud placeholders)
   stays as parts inside it. See [Folders](#folders).
4. Google Drive, once Google's rules for an app that reads all of Drive are settled.
5. The interface opened to users.

## Consequences

### The schema changes

The IMAP work carries a migration:

- `sources.volume_uuid` and `sources.root` become optional, and a source names its plugin. An account's
  config goes in the existing `config` column. Queries that join `volumes` have to take a source with none.
- `items` gains an id the plugin gave, a parent item, an author, a link and the plugin's version string.
  `path` holds the trail and name for an account's item, so name search and path filters work unchanged.
- A table for recipients, and one for each source's cursor and sign-in state.
- "Online" comes to mean mounted for a folder and reachable for an account.

### The pipeline splits where content is handed over

Everything after extraction is free of paths today. Extraction has to take text a plugin gives, and a file
that is not at its final path. The folder indexer's assumption that a file missing from disk is a deleted
item belongs to the folder plugin alone.

### Results without a path

Open, reveal, copy path, preview and thumbnails need a local path today. Results from other devices already
have none and are fetched before they open; an account's items follow that route. Reveal and copy path do
not apply to them and say so.

### Reading a message

A message is read in the panel: its sender, who it went to, its date, its text and what came with it. That is
the one way to see a message that works on every device, whatever mail application it has. Spotlight and X1
Search show the whole message in the search tool too, and hand over only for what a mail application does.

Two ways out are offered where they can work on the device at hand, and neither is the default:

- **A mail application.** The plugin gives the message's standard address, `mid:` and its Message-ID, the same
  on every system. Whatever opens the result puts it in the form its system takes: Mail on a Mac answers only
  `message:`. A link in one system's form, made when the message was listed, would be of no use on another.
- **Webmail.** A plugin can make a web page for an item from the account's settings (`webLink`). It is asked
  when a result is shown, so a change of settings is not a reason to list the account again.

The text shown is the text indexed: plain, with quoted messages and signatures left out. The quoted messages
are kept nowhere: the panel asks the account for them when a message is opened and shows them on request, so
they need no place in the index and are not there while the account cannot be reached. Trove fetches no
remote content for a message, so reading it here tells its sender nothing. A message that needs its layout is
read in the mail application.

Reply, forward and anything that changes the account stay out: trove only reads.

### An account on the other devices

An account is shared with the group only when it is put in the list of shared sources, as a folder is. It
is then searched and read on the device that holds it, each time it is asked for:

- **Nothing is copied unless asked.** A folder's names go to every device, and its text and vectors to one
  that keeps text. An account's do not. Mail away from the device that signed in would outlive the choice to
  stop sharing it, and a server that keeps text would hold every member's mail.
- **Away means not found**, so a shared account gives no results while its device is asleep or off.
- **A second choice lists it.** A shared account can also have its subjects, senders, mailboxes, dates and
  the names of attached files copied to the other devices, as a folder's names are. Its messages are then found by those while the device
  is away or slow, and read once it is back. Subjects and senders are what mail is searched by. The text of
  a message is never copied, on a device that keeps text included. Turned off, or with the account no longer
  shared, a connected device drops the copies at once and one that is away does so when it next connects. Until
  then the holding device names it.
- **A message is read whole** by asking its device, with the same view as on the device itself. A file that
  came with it is fetched there first, then copied as any file is.
- **Links are made for the asker.** The `mid:` address works where the same account is set up in a mail
  application, and the web page is made by the holding device from its settings.
- **Agents stay out.** An agent that is allowed a device reaches its folders alone. An account is opened to
  agents only on the device that signed in to it.

### Wording

A plugin's field labels are strings a person reads. For a plugin that ships with trove they come from the
catalog in `apps/desktop/src/i18n/en.ts`, under the plugin's id and the field's key. A user plugin's labels
are shown as it gives them. "Account" joins the vocabulary table in `docs/copy.md` with the first string
that uses it.

### A plugin is a package

A plugin that ships with trove is a workspace package of its own, such as `packages/source-imap`. It imports
the interface from core, as a user's plugin would. Core does not import a plugin: whatever
starts the engine hands it the plugins. A plugin's dependencies stay out of core.

### New dependencies

The IMAP plugin uses two packages:

| Package | For | Alternative |
| --- | --- | --- |
| `imapflow` | IMAP, with CONDSTORE, QRESYNC and IDLE | Writing a client. No other maintained IMAP client exists for TypeScript. |
| `email-reply-parser` | Telling quoted text and signatures from new text | Rules of our own. |

No message parser is needed. The server describes a message's parts, and `imapflow` fetches and decodes one
part at a time, so the text of a message is read without downloading its attachments.

### What is not decided

- How Google Drive signs in. An app that reads all of Drive may need Google's yearly security review, or
  each user brings an OAuth client of their own. The research is in
  [research/connectors-sync-and-auth.md](../research/connectors-sync-and-auth.md).
- Where a user plugin is installed from, its sandbox and its permissions.
