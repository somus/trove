# trove architecture

A short map of how the pieces fit.

## Processes

| Process | What it is | Lifetime |
|---|---|---|
| Daemon | `trove daemon` (Bun). Owns the SQLite file, the indexer, the watchers and the searcher; serves the Engine over newline-delimited JSON-RPC on `<dataDir>/core.sock` (mode 0600) | Started by the CLI or the app through `ensureDaemon`; runs until `trove stop` |
| Extractor child | The same runtime running `extract/xberg-child.ts` (in the compiled binary: `trove` again with `TROVE_EXTRACTOR_CHILD=1`). Runs Xberg so a native crash cannot take the daemon down. On macOS it runs under `sandbox-exec` with a profile that refuses what it does not name: it reads files, writes temporary folders and starts programs held to the same, with no network and no service of the system, and with `HF_HUB_OFFLINE=1`. ffmpeg runs under the same profile; the system helper under one that allows what it does not name and refuses the network, writes, signals and opening other programs | Started on the first document, killed and restarted when a file takes over 60 s or 4 GB of memory (that file is not retried) or after a crash, killed at once by `trove stop` |
| llama-server, twice | Stock llama.cpp `llama-server` with EmbeddingGemma 2 (Q8_0), each on a Unix socket in the data directory (no TCP port) with a random API key, wrapped in `sh` so it dies with the daemon. One embeds documents (`llama.sock`), one queries (`llama-q.sock`), so a search never waits behind an indexing batch | Started at daemon start, each stopped after its idle time (5 and 10 minutes), restarted by the next embedding call |
| llama-server for speech | The same `llama-server` with Qwen3-ASR 0.6B (Q8_0) and its sound encoder on `llama-s.sock`, only with `transcripts` on. It is given thirty seconds of a recording or a video's sound at a time and answers with the words said; each answer is stored as a passage of text with the second it starts at, embedded like any other text | Started by the first stretch of sound, stopped after a minute without one |
| Helpers | `volume-helper` (volume identity, mount, unmount and rename events), `ocr-helper` (Apple Vision on PDF pages, paced one page at a time, and on pictures, drawn on white first), `pmset` (battery) | Short-lived, except `volume-helper watch`, which is restarted with backoff if it dies |
| Desktop UI | `trove-app` (Bun + GPUIX) with the Swift `trove-hotkey-helper`. A client of the daemon like the CLI | Started by the user |
| MCP server | `trove mcp`: a stdio MCP server that is a client of the daemon | Started by the MCP client |

Clients never open the database for writing. Every call goes through the `Engine` interface in
`packages/core/src/types.ts`, which the RPC layer mirrors method for method.

## Where the code is

Under `packages/core/src`:

| Path | What |
|---|---|
| `types.ts` | The contract: `Engine`, `Store`, items, hits, status |
| `engine.ts`, `engine-search.ts` | The engine: what it owns and starts, and its search across this device and the group |
| `settings.ts` | `settings.json`: defaults, validation, reading and writing |
| `db/` | Schema and migrations (`schema.ts`), the store (`store.ts`, `rows.ts`) and its part about other devices (`remote-store.ts`) |
| `index/` | The indexer's queue loop (`indexer.ts`, its types in `indexer-types.ts`), listing every source (`accounts.ts`), sources, battery and heat (`power.ts`) |
| `fs/` | Volumes and hashing |
| `extract/` | Classifying files, the parser child, OCR, chunking, pictures, sound and video |
| `embed/` | The pinned models and their download (`model.ts`), llama-server (`server.ts`), the embedder and transcriber, and how the engine runs them (`background.ts`) |
| `query/` | The query parser: filters, dates, seasons, chips |
| `search/` | The searcher (`searcher.ts`), its arms (`arms.ts`), constants (`scoring.ts`), filter SQL, result building, the in-memory binary index |
| `source/` | What a source of items is to trove (`plugin.ts`, see [ADR 1](adr/0001-source-plugins.md)), checking what its fields were filled in with (`fields.ts`), where its secrets are kept (`secrets.ts`) and the settings a folder's session is opened with (`folder.ts`) |
| `p2p/` | The device group: the endpoint (`node.ts`), what the engine does with it (`sharing.ts`), catalogs, kept vectors, transfers, search of devices that are away (`away-hits.ts`) |
| `rpc/` | The socket protocol, server and client, and `ensureDaemon` |
| `testing/` | Fakes shared by the tests |

`packages/cli/src` has the entry (`main.ts`), one module per group of commands (`commands/`), output formatting
(`format.ts`) and the MCP server (`mcp.ts`).

A source plugin that ships with Trove is a package of its own: `packages/source-imap` is mail over IMAP and
`packages/source-folder` is folders on a disk (the walk, the watcher, the exclude rules, datasets, cloud
placeholders). Core imports no plugin: the daemon loads them and hands them to `createEngine`. Core's tests and
the search evals index folders through `testing/folder-plugin.ts`, which lists a folder and nothing more. What
depends on the real plugin is tested in its package, with the indexing benchmark.

## Data flow

1. A source is one record whatever reads it: its plugin, what the plugin's fields were filled in with, and which
   of its parts are read. `addSource` takes the plugin and the fields. For a plugin with a field of type `folder`
   it resolves the folder's volume (UUID, mount point) and stores a volume-relative root, so a drive mounted
   elsewhere later still matches. That place is the only thing that tells a folder from an account.
2. A folder is a source with the plugin `folder` (`packages/source-folder`), listed as an account is (see
   [Accounts](#accounts)). Its session walks the tree (skipping dotfiles, `node_modules`, VCS folders, bundles,
   user globs) and gives each file with a version made of its size and times. Trove compares each with the row
   it holds, writes what differs and queues what is to be read. Names are searchable right away. A file that is
   gone leaves the index when the listing that misses it ends, paused or not: a removal is never queued.
3. The queue loop drains what is quickest to read first: text under 1 MB, larger files, pictures, then
   recordings and videos. Within each of those groups, the newest go first. The steps are:
   - Hash: skip unchanged bytes.
   - Extract: direct read for text, Xberg for documents, Vision OCR for PDF pages without text. Side-by-side
     columns of prose are read one after the other, not line by line across the page.
   - Chunk: about 480 tokens with 15% overlap, headings and pages kept.
   - Embed in batches of 32. A passage whose file name and text the index already holds takes the stored
     vector. So copies of a file, the unchanged parts of an edited one and a long file's second pass are not
     embedded again.
   - Replace the item's chunks and vectors in one transaction. A document of more than 500 passages is
     written 250 at a time, so search is never blocked for long. It counts as pending until the last slice.

   A failing file backs off exponentially and is dropped from the queue after 5 attempts. It stays in state
   `error` until it changes again or its source is rescanned. When the embedder itself is unavailable, no
   file is blamed: the queue pauses and retries with backoff. Status then shows indexing paused and the
   embedder not ready.

   Dataless iCloud placeholders are catalogued as `meta_only` without being read, and text past 20 million
   characters is dropped.
4. FSEvents (through @parcel/watcher, debounced 500 ms) report changed paths to the session, which says that
   something changed and gives them with the next answer. A new, moved or vanished folder is listed again and
   compared with the names it was listed with before. Trove follows the volumes: an unmount closes the session,
   and a mount or a volume rename opens it where the folder is now and lists it from its start.

   An item is deleted only on proof: its exact path returns ENOENT (or a different real casing) or holds a
   folder, while the source root exists, is readable and its volume is online. A listing that lacks a name is
   not proof: the path is looked at again (`left` in the plugin, and `Session.gone` for a whole listing). A folder that
   cannot be read is named in `unlisted` and keeps what is below it. A vanished root or an unplugged drive makes
   the session answer `Unreachable`, which drops nothing. A root that comes back is picked up within 30 s.
5. `search` parses the query into free text, filters and chips, intersects the filters with any
   caller filters (the MCP allow-list), and runs the searcher.

On start the engine compares the stored embedding model id with the current one. On a mismatch it
drops every vector, marks indexed items pending and queues them again, so vectors from two models
are never mixed.

Keyword search works the whole time. The model is downloaded in the background once there is a folder to
read or a group to search. `status().embedder.ready` turns true once the server has warmed up.

## Schema (SQLite 3.54 with FTS5, WAL)

- `volumes` (uuid, name, mount point, online), `contexts` and `context_sources`.
- `sources`: a folder (volume uuid + relative root) or an account read through a source plugin (the plugin's
  id, no volume and no root), with its config as JSON. `source_sync` holds where reading an account stands:
  the plugin's cursor, what the last sign-in found and the last error.
- `items`: one row per file: kind, path, title, ext, size, mtime, birthtime, inode, content hash,
  state (`pending`, `indexed`, `meta_only`, `error`). `items_fts` indexes title, path and the words inside a
  run-together name. An account's item also has the id and version its plugin gave, a parent item, an author
  and a link, and its recipients in `recipients`. A folder has one row per path. An account can have several,
  as with two messages of one subject, told apart by the plugin's id.
- `chunks` (text, location JSON with page and character range) with `chunks_fts` (unicode61, diacritics
  removed, prefix indexes 2 and 3).
- `chunk_vec_bin` (96-byte sign bits) and `chunk_vec_i8` (768-byte int8) per chunk, and
  `chunk_tombstones` so the in-memory binary index can follow deletions incrementally.
- `index_queue`, one entry an item that waits to be read, with attempts and backoff. An entry goes with its
  item.
- `item_dates`: the dates written in a file's text, with how often and whether they lead the file.
- `opens`: which file was opened from which search, and at what position (see [History](#history)).
- `given`: what was given out, to a device of the group or to an agent through MCP. A device gets the text
  of a file or a file; an agent gets a search, the text of a file or a file. It is written where the device is served
  (`sharing.ts`) and by the MCP server through `recordGiven`. The newest 10,000 of the last 90 days are kept.
- `meta`: schema version, embedding model id.

## Settings

`settings.ts` is the one place for what the user can change. Settings are validated on read and on write, so a
misspelt key is an error and not a setting left at its default. The sections are `indexing`, `mcp`, `p2p` and
the two top-level keys of the app.

`INDEXING_DEFAULTS` holds every default, the lists of ignored names among them. `indexingInForce` lays what the
file says over it. A list in the file replaces its default whole, so an entry can be removed as well as added.

The engine keeps the section in memory and hands it to the indexer as a function, so a change (`setIndexing`)
takes effect at once. On a change, battery, heat and hours are read again. A change to the ignore lists
rescans every source, which also drops what the rules now leave out.

### When the indexer waits

The indexer waits for one of four reasons, shown in the status:

- the user paused it
- the battery: under 20%, or `onBattery`
- heat: `notifyutil -g com.apple.system.thermalpressurelevel` at 2 or more
- the hours set.

With `onBattery: recent`, the default, a round takes only items changed in the last day. Each group of the
queue is newest first, so those are at its head.

### Ignored paths

`makeIgnore` returns the reason a path is left out, and a listing of a whole folder counts them (`leftOut` in the
status, from the session's `leftOut`). `listSkipped` asks the session, which walks the folder again to name the
paths: nothing about them is stored. A folder with no session, as one that is turned off, has one opened for
the question.

A source's own patterns (`exclude` in the settings on its row, set by `setSourceIgnore`) are added to
`exclude.patterns` for that source's walks and watcher. They are part of the source, not of `settings.json`, so
they go when it does.

### Datasets

A folder that looks like a dataset (`dataset.ts` in `packages/source-folder`) has its pictures, recordings and videos listed by name.
The walk hands each folder's file names to `onFolder` before it yields them. So the folder is judged before its
files are noted, from names alone. The watcher judges a folder again from a listing when a media file in it
comes or goes.

The answer is kept in memory per folder, across sessions, with the files it lists. It is reported as `leftOut.dataset` and first
in `listSkipped`. A folder that changes either way goes through the same reclassify path a settings change
uses: the version of a file the folder lists by name ends in `+name`, so it differs from the version it is read
with. Folders the user has read anyway are `readAnyway` in the settings on the source row (`setSourceReadAnyway`).

### Accounts

An account is read in two steps, and the second goes through the queue as a file does.

- **Listing** (`index/accounts.ts`): one session per source, a folder as an account. The plugin is asked with the
  cursor from `source_sync`, 500 changes an answer, and each answer is stored with its cursor in one transaction.
  It is asked at start, when the plugin says something changed, and every 15 minutes (5 for a plugin that does
  not watch).
- **A plugin that runs in the daemon** is named by the engine that starts it (`localPlugins`, and `folder`
  always), never by its manifest. Its source is listed while indexing is paused and from its start by every
  session, it may name a file where it lives, and a folder that is missing is looked for every 30 s.
- **Comparing**: trove decides what an answer changes. An item at the version it is stored with is not written
  and not fetched, and one at another version is queued. The new items of an answer are one insert. A listing
  from the start reads the settled rows of the source once and compares with them in memory.
- **Content**: an item to read is queued when its answer is stored, and one function in `indexer.ts` reads the
  item of an entry, whatever its source. Pausing, battery, heat, the embedder, retries with backoff and the
  first pass over a long item so apply to mail as to files. What came with a message is ordered with the large
  files, after messages. An entry met while its account is signed out of is dropped: the item stays `pending`,
  and the next sign-in queues every item of the account that waits.
- **Nothing to read**: `content` answers `none` for an item that is not what was listed any more, which ends
  its turn without a failure, and throws `TryLater` when it cannot say, which leaves the item waiting and tries
  again with the queue's backoff.
- **A file from a plugin** is written into a folder of its own under `fetched/` in the data folder, read as a
  file of a folder is, and removed. A file outside that folder is refused. A plugin that runs in the daemon can
  name a file where it lives instead (`path`): it is read there, left, and opened from there. A file is fetched
  again for a second pass, and for a recording or video read on after a stop: what was made of it is kept in
  `extract_cache` as for a file of a folder.
- **A listing from the start** (no cursor, or a stale one) of an account that holds items keeps the ids it named
  in memory, and its cursor with them. When the plugin says it is whole, what it did not name is deleted, 500 at
  a time, and the cursor is stored. Cut short, it starts over, so nothing is dropped on half a list. Nothing
  below a trail in `unlisted` is dropped.
- **A move**: an item that goes and one that comes in the same sync with the same `key` and version are one
  item, which keeps its text and vectors. The key is kept in `items.inode` when it is a whole number.
- **Failures**: an account that is not reached is tried again after 30 s, doubling to 15 minutes, and keeps what
  is indexed. A refused sign-in is not tried again until the user signs in or asks for a rescan.
- **Agents** reach an account only when `mcp.allowedAccountIds` names it. With no allow-list MCP sees every
  folder and no account, and the lists of sources and contexts open folders alone.
- **A sender** is a filter (`from`). `from:` always filters. Plain "from Priya" filters only when a sender in
  scope has those words as whole words of its name or address. After "from" a word like "scratch", or a journey
  ("from pune to dehradun"), needs a sender's whole name or address. A plain sender that leaves nothing is searched
  as words (see [Ordering and dropped filters](#ordering-and-dropped-filters)). A scoped caller's lookup sees its own accounts alone.
- **A recipient** is a filter too (`to`), over the `recipients` table, which holds To and Cc for a message and
  for each of its attachments. `to:` always filters. Plain "to" is always in doubt, as a journey is for "from": it
  needs a recipient's whole name of several words, or an address. The copy of an away device's catalog has no
  recipients and gives no results for the filter.
- **Opening**: an item holds its standard address (`mid:` for mail), and the panel puts it in the form its
  system's mail application takes. A web page comes from the plugin's `webLink`, asked with the account's
  settings each time a result is shown. `getMessage` gives a message whole. A file is fetched by `getAccountFile` into
  `opened/<source>/<item>-<version hash>/` in the data folder, once for a version. Past 500 MB the files opened
  longest ago go, and removing the account removes its folder.
- **Secrets** go to the system keychain under `account <id> (<data folder>)`. Where the keychain cannot be used,
  as for the device key, they are in `account-secrets.json`, readable by this user only.

## Text and scripts

Every keyword index uses `FTS_TOKENIZER` (`search/query-text.ts`): SQLite's `unicode61` with marks counted as
letters. Marks count as letters because the vowel signs of the Indic scripts are marks, and the default splits a
word at each one.

Text goes into the index, and a query is matched, as `searchText` leaves it:

- soft hyphens, joiners and direction marks dropped
- ligatures and Arabic presentation forms as plain letters
- Arabic without short vowels and with one alef, yeh, heh and kaf.

A passage whose text that changes keeps the changed form in `chunks.norm`. `chunks_fts` reads
`coalesce(norm, text)` through the view `chunks_search`. The text itself is stored and shown as written. A word
in an Indic or Arabic script, or in Korean, is also matched as the start of a longer word, since those attach
endings. The tokenizer setting and those rules are DigUp's (MIT), narrowed to what changes a match.

Chinese, Japanese, Thai, Lao, Khmer and Burmese are written without spaces, and the tokenizer would keep a
sentence as one word. `searchText` puts a space at each word break the runtime's dictionary finds
(`Intl.Segmenter`, which is ICU). It does so for the index and the query alike, so both hold the same words. A
word of those scripts also matches the start of a longer one, for where the dictionary cut a compound shorter
in the query. Hebrew loses its points.

The evals have a `script` tag: 19 queries over ten notes in Kannada, Tamil, Bengali, Arabic, Chinese,
Japanese, Korean, Thai, Hebrew and hyphenated English, all found in keyword mode alone.

`MODEL_ID` names the vectors, not the llama.cpp build. `embedder.real.test.ts` runs with `TROVE_REAL_EMBEDDER=1`,
as CI does on Linux. A new build keeps the id while that test reproduces `reference-vectors.json`, so updating
the runtime does not make every device embed everything again.

## Search ranking

Three arms produce candidate files:

- Keyword: BM25 over chunks with AND semantics, collapsed to the best chunk per item before the
  limit so one long document cannot hide other matches. If
  fewer than 5 hits match, an OR query over the selective terms is added; stopwords never take part
  in that OR query. Queries made only of very common terms rank the newest matches (up to 300 items
  or 500 chunks) instead of scoring every match.
- Semantic: the query embedding scans the in-memory sign-bit index (Hamming distance, native kernel)
  for the nearest chunks of the nearest items, at most 2 per item. Those chunks are rescored with int8 dot
  products.
- Name: BM25 over title, path and name words, weighted 10, 1 and 5. If fewer than 5 names have every word,
  names with some of the words are added: a file with no text indexed can only be found this way. When the
  whole query is a sender's name, address or domain, what they sent is added, and counts as a folder's name does.
  The name index has no senders: they are read into a temporary table, so a name beside other words finds
  nothing without `from`.

Filters apply inside every arm. If the embedder is not ready or fails, the semantic part is skipped and the
response says `keywordOnly`. Queries use a model server of their own (see [Processes](#processes)), so they
never wait behind an indexing batch.

### Other spellings of a query word

A query word also matches its other spellings, when the index has them:

- the singular or plural (`agreements`, `agreement`)
- letters and digits apart (`form16`, `form 16`)
- the word joined with its neighbour or split in two (`pitchdeck`, `pitch deck`)
- for a word no file has, up to three words from file and folder names one typing slip away (`rentel`,
  `rental`).

A word in at most three places is treated the same way when the name word is in ten times as many. This is
because other people's typos are in the index too.

The forms are tried at query time, so the index holds only what the files say. The last word, while it still
matches as the start of a word, is left alone. Words in quotes have no other spellings.

One spelling is handled when indexing instead: the words inside a name written as one (`QuickTerminalScreen`,
`Form16`). They are stored in `items.words` and indexed next to the name, since no query-time form can find
the middle of a word.

### Words in quotes

Every result has each quoted phrase, whichever arm found it. The phrase is in one passage of its text, or in its
name and folders. Case, accents and punctuation are ignored, as the index ignores them. While the quote is still
open, its last word matches as the start of a word.

The files that have the phrases are looked up once, before the arms run, and narrow all of them as a filter
does (`holding` in `search/filter-sql.ts`). Files of devices that are away are held to the same rule
(`remoteHolding`). One whose text is not kept here can only have the phrase in its name and folders. A device
that answers applies the rule of its own version.

### Relevance score

Each candidate gets a relevance score, and a file must clear a bar to appear at all:

- Semantic part: the best passage's cosine as a z-score against a random sample of up to 2,000
  vectors scored with the same query. It counts when z is at least 2 and the cosine is at least
  0.66. The floor was set on the eval corpus for EmbeddingGemma 2; another model needs its own.
- Word part: the share of the query's meaningful words found together in the file's best single passage or
  its name, cubed and weighted 2. Added to it is the share found in the name with its folders, weighted 2.
  Words are weighted by rarity (a word few passages have counts for more), and a word no file has counts as
  an average one.

  A file with at least half the weight counts on this alone. When the words are in its text and the model
  has found the text unrelated, it needs 0.7. That is because half the words of "cat vaccination schedule"
  are in any insurance policy. Words scattered across a long document do not add up: an insurance policy has
  most common words somewhere.
- Name part: the share of the words in the file's own name, folders aside, cubed and weighted 9. A file named
  with every word of the query ranks with the best matches by meaning, whether or not it has text. A name
  with only some of the words gets little.
- An exact identifier match (`INV-2024-00157`) or exact phrase adds a fixed bonus, and BM25 order
  breaks ties. A file of a period the query prefers (see [Dates](#dates)) gets 1.5. For queries made only
  of identifiers, the word part is doubled and the semantic part halved.

A file with every meaningful word of the query together, in one passage or its name, is never ranked below a
file with less than half of them. That holds however close in meaning that other file is. The keyword-only
results that the panel shows first put such a file at the top, and the full results must not take it away.

Files with the same content hash show once, as the best scoring copy, with the number of other
copies on the hit (`copies`). Files with no text indexed have no hash and are never folded.

### Weak matches

Results below 0.6 of the best score are marked `weak`, and clients fold them as weaker matches. A near miss is
marked the same way, whatever it scores. A near miss is a file with both of these:

- its name has 0.45 of the query's words by weight
- it has nowhere, in its name or its text, a word worth 0.2 of them.

A file of the period the query names is exempt, and so are words no file has and words first read as a filter
that left nothing ("last week").

### Tuning

These numbers are fitted, not chosen. `evals/tune.ts` fits them on the `dev` queries. A change is kept only if
`evals/compare.ts` shows no loss on the `test` queries, which are never tuned on. A fit that raised the
similarity floor to 0.68, for instance, gained on `dev` and lost a tenth of the natural-language questions on
`test`.

`bun run eval` scores the fictional set in `packages/core/evals`: 120 files, 160 hand-written queries and 160
generated ones, half of those held out. A mailbox of 42 messages is indexed beside the files, with 80 queries of
its own.

## Dates

A date phrase with a preposition or a relative period (`in March`, `before 2024`, `last week`, `since
monday`, `after:2026-01-01`) is a filter. A file is in a period when any of its dates is: modified, created,
or the date in its name (`2024-03-15 bill.pdf`, `Receipt_15Aug2026`; stored in `items.name_date`). A scan
named for a day and touched a year later still belongs to that day.

A bare period (`taxes 2023`, `march 2024 budget`, `report q1 2024`, `audit 2023-24`) is not a filter. That is
because it is as often what the file is about as when it was changed. Its words stay in the search, and files
of the period score higher, by their own dates or by the dates written in their text.

### Dates written in the text

Written dates are read by rules when a file is indexed and kept in `item_dates`. The rules read forms such as
`12 August 2025`, `2024-03-18`, `15-Aug-26` and `March 2024`. `05/03/2024` is read in the order the document's
other dates show, else the region's.

A written date counts in two cases:

- it is one of the first two in the file, where a letter or an invoice carries its own date
- the period holds a fifth of all the dates the file mentions, so a diary that names every month is about
  none.

Written dates only ever prefer; they never filter.

### Ordering and dropped filters

`latest`, `newest`, `most recent`, `oldest` or `earliest` at the start of a query orders the matches above
the weak fold by modified date.

When a kind, period, sender or recipient given in plain words leaves nothing, its words are searched instead and the answer
lists the filter in `parsed.dropped`, which the panel and the CLI show. A sender beside other filters is tried
without them first, then they without the sender: "code review from farhan" is mail from Farhan, and no code file.
"Nothing" means no match by words. For mail and senders it means none by meaning either, and for pictures and
recordings none by what they show or sound like. A recipient counts as a sender does in all of this. Filters typed as `type:`, `kind:`, `from:` or `to:` always stand.

## History

When a result is opened or revealed from the panel, the engine records the search text, the file and its
position in the `opens` table. The newest 20,000 are kept.

A later search by the same user counts when it is the same text, or the start of it while it is typed. It
adds 3 per earlier open of a file from that search, halving every 60 days, up to 4.

Opens from other searches add nothing, and a replay of 208 opens on real files shows why. In it, a general
boost for opened files took unrelated searches from 82% right-first to 77%. The same-search boost took
repeated searches from 93% to 98% and changed nothing else.

Only searches marked `personal` (the panel and the CLI) are ranked this way. Other devices and the MCP server
never are, so their results do not show what this user opens.

The record stays in the index database. It is turned off with `trove history off` (`history: false` in
settings) and forgotten with `trove history clear`. It is also the log of which results were right, which is
what the evals lack. The panel shows it under Sources, with the same switch and a Clear button.

## Device group

`p2p/node.ts` is the transport (iroh: QUIC connections dialled by public key, one stream per request), and
`p2p/group.ts` decides who is answered. There is no server, so the group is a set of signed records that every
member keeps in `settings.json` and exchanges on each connection:

- an add: a member vouches for a new device. Every add leads back to the founder, whose key is the group's id.
- a removal: a member takes a device out, or a device takes itself out. It is permanent for that key; a device
  that comes back generates a new one.
- an info: a device's own name, address ticket and fixed addresses, newest wins.

Records are only added, never changed, so two copies merge to the same list in any order. A removal names the
members its signer knew of, which has two effects:

- Adds signed by the removed device count only for those members. This stops a removed device from letting
  others in afterwards.
- The signer vouches for them. This keeps the group whole when the devices that invited others are gone.

Any device that was ever a member can remove others. A stolen device can so break the group up, but gains no
access.

### Recovery code

A recovery code stops a stolen device from breaking the group up. The device that created the group turns it
on once (`trove peer recovery on`). The code is 25 random characters, shown once and stored nowhere, from which
an ed25519 key is made. Its public half goes into the group, signed by the founder, with the list of devices
already removed.

From then on a removal counts only in these cases:

- the device signed it for itself (it left)
- that key signed it
- it is for a device on that list.

So a member removes nobody, and whoever has the code removes anyone, from any device. Each device keeps the
first recovery key it is given and ignores any other, so a stolen founder cannot swap it. There is no way to
change the code.

Two devices that remove each other both end up out. That is deliberate: with no server and no owner's secret,
nothing tells a stolen device from an honest one. Any rule that kept one of them (the first heard, the older
member) would in some order of events keep the stolen one.

### Joining

The invite carries the inviter, a one-time token and the group's id. Its form depends on relays:

- With relays on, the inviter is found by its id, and the invite is those three packed into about 75
  characters.
- With relays off, the invite carries the inviter's addresses as a ticket and is several times as long.

The joiner sends the token and its signed info, and gets the group back with an add for itself. It then checks
that the records lead from the founder named in the invite to both devices. Members connect to each other in
the background and pass changes on. A device that calls after it was removed is sent the group, so it turns
sharing off.

### What a member can take

Beside its version, a device sends `can`: the names of what it can take beyond what every release could
(`PEER_CAPABILITIES` in `p2p/sharing.ts`). A version says how old a device is, and this says what it
understands, so a new kind of data is held back from a device that would store it wrongly. A device that
has not sent `accounts` is treated in every method as a caller that sent `folders: true`. One that sends
`holdings` reports what it holds copies of (see [What the others still hold](#what-the-others-still-hold)), and is reported to. Add a name here
when a reply gains something an older release would mishandle, not for a field it would ignore.

### What a member may ask for

A member may ask for `search`, `text` (the extracted text of one item) and `file`. All three see only the
sources listed in `p2p.sharedSourceIds`, which starts empty. An item outside them is reported as not existing.
A search from another device runs with the shared sources as its filter and as its whole vocabulary, so a
query cannot name the others. An account in that list is searched and read live, by `search`, `message` and `file`. `vectors` and `text`
see folders alone, and `catalog` lists an account only when it was chosen for that (see below). A caller that sends `folders: true`,
as MCP does for an agent, is kept to folders in every method.

### File transfer

`file` is answered with the file itself (`p2p/transfer.ts`):

1. a header with name, size, mtime and starting offset
2. the bytes in 256 KB writes
3. a SHA-256 of the whole file.

The asker writes to `<dataDir>/transfers/<device>-<item>.part` and notes size and mtime beside it. If the
connection drops, the next request carries what it holds, and the sender continues from there. It starts from
0 instead if the file has changed. The part is moved into place only when its hash matches.

The iroh binding passes bytes as arrays of numbers, which caps a transfer at about 29 MB/s on one machine. Real
links between devices have been far slower than that.

### MCP and other devices

`mcp.allowedDevices` lists the devices the MCP server may reach, each wholly or only in some of its sources.
When it is absent, the server reaches none. `search` passes them to the engine as `devices`, which is also how
a search with local filters gets to ask other devices at all.

The source limit is sent to the device with the search. It is checked again here against the results and, for
`fetch` and `get_file`, against the catalog.

`fetch` takes the `device` of a result and reads its text. `get_file` copies the file through the same wanted
list as `trove get` (see [Waiting copies](#waiting-copies)). A device not on the list is answered as if the
item did not exist.

### Linux, and client mode

On Linux with glibc the engine is the same as on a Mac, with these parts swapped:

| Part | macOS | Linux |
|---|---|---|
| SQLite | the app's own build | Bun's, which has FTS5 there |
| Vector scan | `libtrove-kernel.dylib` | the same loop in JavaScript (`scanJs`): 7 ms for 200,000 passages against 0.6 ms, measured on a Mac |
| Volumes | `volume-helper` | `findmnt`, polled every 30 s; a filesystem without a UUID (tmpfs, overlay, a network share) cannot hold a source |
| File changes | FSEvents | inotify, both through @parcel/watcher |
| Extractor | Xberg under `sandbox-exec` | Xberg under bubblewrap (`extract/sandbox.ts`: no network, a seccomp filter that refuses new sockets, files read-only but for temporary folders) where `bwrap` runs; otherwise with only its offline environment |
| OCR | Apple Vision | PaddleOCR through Xberg, models shipped in the build; one child process per document; Devanagari and Tamil models tried when a page reads poorly |
| Battery check | `pmset` | none |
| llama-server | Metal | CPU; needs the system's libgomp |

`packages/cli/scripts/build-linux.sh` cross-compiles the CLI and ships the Linux addons of iroh, Xberg and the
watcher beside it in `native/`. The core and CLI tests run on Linux in CI.

llama.cpp publishes no server for musl, so the musl build carries one built from the same tag with the same
flags (`build-llama-musl.sh`). It is found in `native/llama-<tag>/` before any download.

A build for a platform with no extractor or watcher is made with `TROVE_CLIENT` set. `createEngine` then runs
as a client (`client: true`). No embedding model for documents, extractor, volume service or power check is
started, and `addSource` is refused. The store, the device group, the catalog copies and the transfers work as
elsewhere.

### Catalog and waiting copies

A shared account is in the catalog only when `p2p.catalogAccountIds` names it. Its rows have `account` set,
the sender and the `mid:` address, and an index time of 0, so no text or vectors are ever fetched for them.
A file is hashed without those fields, as before accounts, and an account's item with them.

Each device keeps a copy of what the others share, by name. `remote_items` holds id, source, path, name, kind,
size, mtime and when its text was last indexed. `remote_fts` indexes names and folders.

A search asks the connected devices as before, and a member that does not answer is searched in this copy.
With `live: false` no device is asked and every member is searched in this copy, so the answer does not wait
on the network. The panel shows that answer first, by keyword and then by meaning, and the full one takes its
place when it arrives. The order of the answers is in `search-session.ts`. A
file with every query word in its name or folders scores as a full name match. With fewer, the score falls
with the square of the share, and under half is no match. Such hits have `online: false` unless the device is
connected.

#### Keeping the catalog current

The copy is kept current without the sender tracking changes (`p2p/catalog.ts`):

1. Items fall into buckets of 512 by id.
2. The asker requests one hash per bucket (`catalog`) and hashes its own rows the same way.
3. It fetches only the buckets that differ (`catalogPage`).

This runs when a device connects, every ten minutes while it stays connected, and when it says that what it
shares has changed. It says so this way: every 30 seconds a device compares a cheap stamp of its shared items
(count, newest id, sums of size and dates). It tells the others when the stamp moved.

A change of what is shared or listed is told at once (`setShared`). The asker then drops the rows that are gone,
with their entry in the name index, text, vectors and small pictures:

- A fetch of text or vectors that is under way stops at the next file, so that the drop does not wait for it.
- With the disk down to its reserve nothing new is taken, and rows that are gone still go.
- The first exchange after a start may come before the two have sent `can`. Once they have, both sync again.

#### What the others still hold

After each sync, before it fetches text, a device sends the holder the ids of the holder's sources it has rows of
(`holds`). `p2p/holdings.ts` keeps two lists per device in the `meta` table, under `peer_holdings`:

- `held`: what the device last reported. It is absent for one that never did.
- `sent`: the sources the device was given a catalog of since that report.

`p2pStatus().peers[].copies` is what those lists name and the catalog no longer does, with `sure` for the ids in
`held`. A device without `holdings` only ever has `sent`, so its entry stays until it is updated and reports.

A report is the other device's word. It is cut at 10,000 entries, and only integers that are in one of the two
lists count. Nothing but the notice depends on it.

#### Kept text

A device with `p2p.keepText` also fetches the text of each catalog item whose index time is newer than the
text it holds. It stores it in `remote_text`, an FTS5 table keyed by the catalog row. It searches that text for
members that do not answer. When another member searches, it adds those hits to its own answer, marked
`onBehalf` of the device they belong to.

The asker accepts them only for a member that did not answer itself. A request for the text of a device that
is away is passed to the others with `of`, and a device that keeps it answers. These hits are found by
keyword, with all words in the text.

#### Kept vectors

A device with `p2p.keepText` also fetches the vectors of the catalog items (`vectors`) into `remote_vec`. A
reply holds 400 passages: the int8 vector and the first 240 characters of each passage. It fetches them only
from a device on its own model id, since vectors of two models cannot be compared. `vec_at` on the catalog row
says which index time they are from, and a change of model here drops them all.

`p2p/vectors.ts` holds them in memory as one block and scans it whole for each query, with no native code. A
passage counts under the rules of the local search: the similarity floor and the z-score against all kept
passages. A device built as a client runs the model for queries only (no document server), and starts it when
keeping text is turned on.

#### Scoring files of devices that are away

A file of a device that did not answer is scored once, from all that is known of it here
(`p2p/away-hits.ts`). The score uses the formula of the local search:

- the z-score of its best kept passage
- the word term: every word in its kept text, or else the share of them in its name and folders
- the name term
- the title term.

So it sorts among the local results as the same file on this device would, short of the weighting of words by
rarity. A device that answers for one that is away sends those scores with its own.

#### Thumbnails

A picture or a video that can go away keeps a small picture, a JPEG of 256 pixels a side (a video's first
frame).

- For a file on an external or removable volume, it is in `thumbs`. The engine makes it a little after the
  status last changed (`Store.thumbsDue`: mounted such volumes, no row for the file as it is now). A row with
  no data says none could be made.
- For a file of another device, it is asked of that device (`thumbnail`) when the result is first shown. It
  is kept in `remote_thumbs` with the time of the file it was made of, and asked for again once the catalog
  has a newer one. An answer with no picture is kept too. So a device that could not try (no decoder yet, or
  the file not there) answers with an error, and is asked again.

The panel is given either as a file in `thumbs/`.

#### Waiting copies

A file asked for is first written to the `wanted` table. If the device cannot be reached or the transfer is cut
short, the row stays and the copy is tried again each time that device connects. A refusal (not shared, gone,
damaged in transit) or a cancel removes it.

A copy that was waiting ends with a macOS notification. Progress of running copies is in
`p2pStatus().transfers`. Parts nobody is waiting for are deleted after a week.

## Desktop window workarounds (GPUIX 0.11.0)

GPUIX has no API to hide, position or float a window and always shows a Dock icon. The app keeps one
window for its whole life and drives the `NSWindow` through `bun:ffi` and the Objective-C runtime
(`apps/desktop/src/macos-window.ts`):

- accessory activation policy (no Dock icon)
- hidden traffic lights
- status-window level
- `orderOut:` to hide and `makeKeyAndOrderFront:` to show.

Focus loss is detected through the helper's `NSWorkspace` activation events, because GPUIX has no blur event.
GPUIX's text input swallows Backspace, so an invisible U+200B in an empty field marks "Backspace on
empty", which removes the last chip. The compiled UI embeds the GPUIX addon as a file asset and sets
`NAPI_RS_NATIVE_LIBRARY_PATH` before loading the app.

## Measurements

These numbers come from a manual run on 2026-11-25:

- Apple M1 Pro, macOS, Bun 1.4.4
- real daemon (`bun packages/cli/src/main.ts daemon`), real model, fresh temporary data directory
- corpus: 357 files (25 MB) outside an ignored `node_modules` of 3,000 tiny files.

The corpus held:

- eight public-domain novels split into about 14 KB parts as txt, md and html. Some were converted to docx
  and rtf with `textutil` and to PDF with the fixture generator.
- three rasterised "scanned" PDFs
- office fixtures (xlsx, pptx, docx, epub, an arXiv PDF, a Hindi PDF and a Hindi scan)
- dated notes, Hinglish notes, 24 images and 3 zips.

| Measure | Value |
|---|---|
| Daemon start to socket up | 157 ms |
| Model warm-up (llama-server healthy) | 1.0 s |
| A folder added to first name-search hit | 54 ms |
| Total indexing time (all 329 text items embedded) | 264 s |
| Chunks | 4,074 (329 indexed, 28 name-only, 0 errors) |
| Embedding throughput | 15.4 chunks/s overall, 18.4 peak (status) |
| Database | 19.6 MB after checkpoint (WAL empty) |
| Peak RSS: daemon / llama-server / extractor child / ocr-helper | 110 MB / 489 MB / 127 MB / 95 MB |
| Search over the socket, keyword mode | p50 1.4 ms, p95 2.8 ms (100 queries) |
| Search over the socket, hybrid | p50 13.2 ms, p95 42.1 ms (100 queries) |
| Idle CPU after settling (all trove processes, 30 s) | 0.6% of one core |
| Embedder idle shutdown | llama-server stopped 300 s after the last query; `ready` stays true |
| First hybrid query after the idle stop (re-warm) | 772 ms, semantic results included; next queries 15 ms |

Known ranking weak spots seen in that run (not tuned yet):

- Paraphrased questions find the right book. But neighbouring books that share common words can
  take second and third place (Frankenstein query: two War of the Worlds parts in the top three).
- Cross-language paraphrase (an English question for a Hinglish note) did not surface the note;
  Hinglish keywords (`bijli ka bill`) do.
