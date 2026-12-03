# Roadmap

trove is at 0.1: folders as sources, on one device or a group of them. This page says what is being
worked on, what is planned after it, and which known gaps each covers. It is a statement of direction,
not a schedule. What does not work today is in [limitations.md](limitations.md).

## In progress

### Connectors

Mail and cloud accounts as sources beside folders, starting with IMAP mail and Google Drive, indexed on
your own device like a folder is. The research on incremental sync and on authentication for an open
source desktop app is in [research/connectors-sync-and-auth.md](research/connectors-sync-and-auth.md).
The open question it leaves is Google's verification of apps that read mail and Drive, which decides
whether trove ships its own OAuth client or asks you to bring one.

- A message's attachments are files. The PDF inside an email is found by the same filters as a PDF on
  disk (`invoice pdf last month`), shows in the same result row, opens and previews the same way, and is
  left out by the same exclusions. The message is where it came from, as a folder is. Mail and cloud
  accounts get no search mode or filters of their own.
- A connector's content is indexed on the device, never searched through the service's own search,
  which would send your queries to it.
- The tokens that let a connector read an account are kept in the system's keychain (the macOS
  Keychain, the Secret Service on Linux, the Credential Manager on Windows), not in `settings.json`.

### Signed installers

- A notarised Mac app in a disk image, started at login.
- Packages for Linux (`.deb`, and a repository) and an installer for Windows in place of the archives
  and their scripts.
- A Mac build for Intel is not planned.

### Updates

The app and the `trove` command learn of a new release and install it, in place of downloading an
archive again.

- The check asks GitHub for the latest release and sends nothing about you or your files. It is the
  only request trove makes besides model downloads, it is said in [privacy.md](privacy.md), and it can
  be turned off.
- The app says a new version is there and installs it when you say so, or by itself if you choose
  that. The daemon is restarted with it; indexing carries on where it stopped.
- `trove update` does the same from a terminal, and `trove update --check` only says what is new. On a
  server it is the whole mechanism.
- A download is verified before it replaces anything: against the release's signature once builds are
  signed, and against its checksums until then.
- An install from a package manager (Homebrew, `apt`) is left to that manager: trove says a version is
  there and how to get it.
- In a group, a device says which of the others runs a version too old to search with it.

### Multi-device hardening

- The recovery code cannot be changed, turned off or replaced, and only the device that created the
  group can turn it on. Without one, a stolen device can remove the others before it is removed.
- The app can use a recovery code but not make one.
- Text kept for devices that are away is found by keyword only when every word is in it, is scored
  without weighting words by rarity, and is scanned in JavaScript, which holds to about 100,000 passages.
  Only the first 300,000 characters of a file are kept.
- A device that keeps text holds vectors only from devices on its own model: after a model change on one
  side, search by meaning of the other's files is off until both run the same build.
- The parser process has no sandbox on Linux and Windows, as it has on macOS.
- A file is copied from one member even when a nearer one has it, and the iroh binding caps a copy near
  29 MB/s.
- `trove get` takes a reference, not a query, and Ctrl-C leaves the copy running (`--cancel` stops it).
  MCP's `get_file` always saves to Downloads.
- An invite made with relays off is about 590 characters.
- Nothing shows what was given out. A record kept on the device, read with `trove log` or in Settings,
  will list which device searched which sources, which files were copied where, and what each agent
  asked for through MCP and was given. It is never sent anywhere.

## Planned

### A phone and a browser client

A way to search the group from a phone or a browser, answered by the devices that hold the files. A
phone would join the group as a device that shares nothing.

### A first-run setup

A new install opens on an empty panel and leaves the rest to you. The first start will walk through
what trove needs, one step at a time, and each step can be skipped and done later in Settings.

- Choose the folders to search, with the usual ones (Documents, Desktop, Downloads) offered, and say
  what to leave out.
- The model download, about 330 MB, is shown with its size and progress before it starts. Search by
  name and keyword works while it runs.
- Choose the shortcut that shows the panel, and try it. A shortcut another app holds is said there,
  not in an error later.
- On macOS, the folders that need permission are asked for here, with the reason, in place of a
  system prompt in the middle of indexing.
- It says what leaves the device (the model download and nothing else) and that indexing is local.
- It ends on a search that works: a few queries to try over what has been indexed so far.
- A device joining a group can paste its invite here.

### Tailscale

Devices in a group can already reach each other over a tailnet, with the relays off and each device's
Tailscale IP typed in by hand (`trove peer address`). trove will find that address itself.

- A device on a tailnet announces its Tailscale address to the group, and follows it when it changes.
- An address can be a MagicDNS name, not only an IP.
- With relays off, an invite made on a tailnet carries the Tailscale address, so joining needs no
  second step.
- Identity stays with the group: a device is let in by its invite and its key, not because it is on
  the tailnet. Tailscale is the path, and a tailnet's other machines see nothing.
- trove asks the local Tailscale client and no service of Tailscale's, and does not bundle one.

### A grid for pictures and videos

Pictures and videos are judged by eye, and a list shows seven of them at a time. On the Pictures and
Videos tabs, and when most of what a search found is one of those, the results are tiles in place of
rows.

- A video's tile is the frame at the moment that was found, not its first frame, with the moment on
  it.
- The arrow keys move in two directions, and the selected tile is shown at length beside the grid as a
  row is today: larger, with where it is and the words found in it.
- The same filters, kinds and keys apply; the grid is another way to lay out results, not another
  search.
- A file on a drive that is away or on another device still has its tile, from a small picture kept
  when it was indexed, and the tile says where the file is.

### Private sources

A source or context marked private stays indexed but is left out of results, recent opens and the
panel until a search names it (`in Private`), so a medical folder does not show while someone sees your
screen. Left out means absent, not shown and then refused, for the panel, the group's devices and MCP
alike.

### Search quality

- Ranking constants are tuned on a fictional corpus and one private set. More kinds of real folders, and
  screenshots, drawings and diagrams for pictures, are not measured yet.
- English words match in singular and plural only; other languages are not stemmed.
- PDFs in Bengali and Tamil from producers other than macOS, and Arabic PDFs with shaped glyphs, are read
  with letters or words out of order. OCR off macOS reads six scripts.
- iWork files and OpenDocument spreadsheets and presentations are found by name only.

### Indexing

- Network volumes on macOS.
- Indexing speed is bound by the embedding model, about 11 to 15 passages a second on an M1 Pro.
- Heat is read on macOS only.
