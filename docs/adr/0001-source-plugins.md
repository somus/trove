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

Folders are one plugin, `folder`, in `packages/core/src/source/folder/`. It runs in the daemon, and its session is
called as any other session is: trove asks, and it answers with objects that are handed over, not written out
and read back. What a folder needs beyond what mail needs is below.

| Question | Decision | Why |
| --- | --- | --- |
| Many changes at once | The plugin holds what its watcher reported and says that something changed. Trove asks at once and is given them, 500 an answer. | One writer to the index, and one place that decides when a source is read. A call by which a plugin pushes changes would be a second of each. |
| Listing while indexing is paused | A folder is listed, so a new file is found by its name. An account is not asked. | Listing a disk costs no network and little power. That a plugin runs in the daemon is said by the engine that starts it, never by the plugin. |
| Telling what changed | The plugin is given the ids and versions trove holds for the source (`Host`), and gives only what differs. | A walk of 100,000 files would otherwise hand trove 100,000 items to find that one changed. |
| A file that is gone | The plugin gives a removal only on proof: the path answers ENOENT while the folder is there, readable, and its volume is mounted. | A folder that cannot be read, or a drive that was unplugged, says nothing about its files. Only the plugin can tell these apart. |
| A file already on disk | `Content` has a third form, `path`: the file where it lives. Trove reads it there and leaves it. It is refused from a plugin that runs as a process. | Copying a video to read it would double the work and the disk it takes. |
| What an item is called | Its path below the folder. A file that left one path and came at another with the same inode is one change, `moved`, and the item keeps its text and vectors. | A path is what the index holds for every folder today, so no item changes. An id that survives a move does not exist on every file system. |
| When it changed | Its version is its size, its times and its inode. The content hash stays trove's, and unchanged bytes are not read again. | A scan compares a string. The inode travels in it, so the interface needs no field for one. |
| A cloud placeholder | Given with `content: 'none'`, and found by its name. A file evicted after it was read has the version it had, so it is not given again. | Reading a placeholder downloads it. |
| What is read | The plugin says `none` for what the folder decides: a placeholder, code where the folder leaves it out, the media of a dataset. Trove decides by the settings: pictures, recordings, videos and the kinds listed as unread. | The settings hold for every source. The rest is known only where the folder is. |
| What is left out | The plugin's walk and watcher apply the exclude rules. What they left out, and why, is asked of the folder plugin by the engine, outside the interface. | No other source has rules about paths. |
| A drive that is away | The session answers `Unreachable`. The items stay, and the plugin says that something changed when the volume is mounted or the folder is back. | An account that cannot be reached is the same case. |
| The queue | An entry names an item. Every source's items wait in it, so mail has the retries and waits a file has, and a long file from an account has its opening read first. A removal is not queued. | Second passes, the five-minute give-way and backing off are the queue's, and belong to no kind of source. |
| Opening, revealing, copying a path | Unchanged. A folder keeps its volume and its root in `sources`, and a result's path is made of them. | Results are built in one query, for thousands of rows. |
| Pausing, battery, heat, hours | Trove's, as for accounts. | One place. |
| Where the plugin lives | In core, and no package of its own. | Volumes are in the schema, `addFolder` is the engine's, and core's tests and evals index folders. |

`Host`, `path` and `moved` are additions a plugin need not know, so `SOURCE_API` stays 1.

Two changes reach the index on disk, each a migration of its own:

- `index_queue` names an item. Its entries are work to do and are made again from the items that wait.
- `items.version` is filled in for the files of folders from the size, times and inode they have. Without it the
  first scan after an update would find every file changed and read it again.

The folder indexer is moved in this order. Each step leaves one working product:

1. Listing (volumes, roots, scans, the watcher, datasets) apart from the queue loop, in `index/folders.ts`.
2. One function that reads an item, for a file of a folder and for what an account gives.
3. `Content` takes a `path`.
4. The queue names items, and accounts go through it.
5. What the queue loop asks of the disk about a file moves behind the folder plugin's `content`.
6. Scans and the watcher answer `sync`, with `Host`, `moved` and versions.
7. The folder indexer goes, and `accounts.ts` reads every source.

### Order of work

1. This record and the interface.
2. IMAP on the interface, beside the folder indexer.
3. Folders moved onto it, as one plugin. What differs by system (volumes, file flags, cloud placeholders)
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
the interface from core and nothing else, as a user's plugin would. Core does not import a plugin: whatever
starts the engine hands it the plugins. A plugin's dependencies stay out of core. The folder plugin is the one
exception: see [Folders](#folders).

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
