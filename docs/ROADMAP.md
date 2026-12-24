# Roadmap

trove is at 0.4: folders and mail accounts as sources, on one device or a group of them. This page says
what is being worked on, what is planned after it, and which known gaps each covers. It is a statement of
direction, not a schedule. What does not work today is in [limitations.md](limitations.md).

## In progress

### Connectors

Mail and cloud accounts as sources beside folders, starting with IMAP mail and Google Drive, indexed on
your own device like a folder is. Mail over IMAP is read today, with accounts added in Settings or from the
command line ([usage.md](usage.md#mail)); what is still missing for it is in
[limitations.md](limitations.md#mail). Every source, folders included, is a plugin behind one interface, so an
account trove does not support can be added by a plugin of your own once the interface opens. What was
decided and why is in [adr/0001-source-plugins.md](adr/0001-source-plugins.md). The research on incremental
sync and on authentication for an open source desktop app is in
[research/connectors-sync-and-auth.md](research/connectors-sync-and-auth.md). The open question it leaves
is Google's verification of apps that read Drive, which decides whether trove ships its own OAuth client or
asks you to bring one.

- A message's attachments are files. The PDF inside an email is found by the same filters as a PDF on
  disk (`invoice pdf last month`), shows in the same result row, opens and previews the same way, and is
  left out by the same exclusions. The message is where it came from, as a folder is.
- Mail ranks among files in one list, with no search mode of its own. A query can name a sender
  (`invoice from Priya`).
- An account is shared with your other devices and with agents only once you turn that on.
- A connector's content is indexed on the device, never searched through the service's own search,
  which would send your queries to it.
- The tokens that let a connector read an account are kept in the system's keychain (the macOS
  Keychain, the Secret Service on Linux, the Credential Manager on Windows), not in `settings.json`.

### Signed installers

- A notarised Mac app in a disk image.
- An installer for Windows in place of the archive and its script.
- A Mac build for Intel is not planned.

### Updates

The app and the `trove` command learn of a new release and install it, in place of downloading an
archive again. The daily check, installing what it finds by itself, `trove update` and the app's Install
button are there (see [usage.md](usage.md#updates)); what is left:

- A Mac update is also checked for the Developer ID of the app it replaces, once builds carry one.
- An install from Homebrew is left to it, as one from `apt` is: trove says a version is there and how to
  get it.

### Multi-device hardening

- The recovery code cannot be changed, turned off or replaced, and only the device that created the
  group can turn it on. Without one, a stolen device can remove the others before it is removed.
- Text kept for devices that are away is searched by meaning with a scan in JavaScript, which holds to
  about 100,000 passages. Its words count anywhere in a file rather than within one passage, and no other
  spellings of them are tried. Only the first 300,000 characters of a file are kept.
- A device that keeps text holds vectors only from devices on its own model: after a model change on one
  side, search by meaning of the other's files is off until both run the same build.
- The parser process has no sandbox on Windows, nor on Linux where bubblewrap is missing or may not make
  namespaces. On macOS the system's readers of pictures, PDF pages, sound and video run in a
  profile that allows what it does not name, as Apple's frameworks need services whose names change.
- A release's checksums are signed with a key pinned in the binary, and an update installs nothing that
  signature does not cover. The key is a secret of the repository, read only by a release the maintainer
  approves: whoever takes over the maintainer's GitHub account could still sign. A key held outside
  GitHub, and published build provenance, would close that. The first install is not checked against the
  key, only an update.
- The iroh binding predates fixes for several availability faults (see [SECURITY.md](../SECURITY.md)); it
  is replaced when a fixed one is published, and relays older than protocol version 3 are then refused.
- Every device of a group may search and copy alike. A device that may search and not copy, or that
  cannot invite, is not there yet.
- The relay and discovery servers are n0's public ones, which n0 offers for development and hobby use.
  There is no setting for a relay of your own.
- What another device stopped sharing is written over in the index file. The words of this device's own
  removed folders and deleted files stay in the file's word indexes until SQLite merges them, and may be
  read out of the file until then.
- A file is copied from one member even when a nearer one has it, and the iroh binding caps a copy near
  29 MB/s.
- An invite made with relays off is about 590 characters.
- The other devices search their own copy of this device's catalog and vectors, so which of them searched
  for what is not in the record of what was given out, and the small pictures they were sent are not either.

### A grid for pictures and videos

On the Pictures and Videos tabs, and when nearly all of what a search found is one of those, the results
are tiles in place of rows, with the selected one shown at length beside them. What is left:

- A file on another device has its picture once it was shown while that device was connected. The
  pictures of what a device shares will be fetched ahead, so they are there the first time.
- Tiles are squares, and a picture is cropped to fill one.

## Planned

### A phone and a browser client

A way to search the group from a phone or a browser, answered by the devices that hold the files. A
phone would join the group as a device that shares nothing.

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
