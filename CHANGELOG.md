# Changelog

Notable changes for each release. Versions follow [semantic versioning](https://semver.org); until 1.0
the index format and settings can change in any release.

## Unreleased

- The app opens a new install on a setup of three steps: the folders to search, with Documents, Desktop
  and Downloads offered; what is read, with pictures, recordings, videos and transcripts to switch on
  and how far the downloads have got; and the shortcut, which can be changed and tried there. A folder
  inside one of them can be excluded, a group joined with a copied invite, and a folder macOS would not
  let Trove read is named with a way to its privacy settings. It can be skipped.
- Indexing reads what is quickest first: text and documents, then pictures, then recordings and videos,
  the newest of each first. Pictures were read among the text files by date, so a folder of recent
  pictures held up everything older for hours.
- On macOS pictures no longer hold up an index for a minute each. To read text in them the system
  first makes its models ready, which can take a minute or two; Trove stopped waiting after one minute,
  so the system never finished and every picture waited again. The first picture is now given five
  minutes. After that one not read within five seconds is put back in the queue and tried again later,
  and when five in a row are not read indexing waits a minute, then longer, and gives the next one
  five minutes again. Each is named in the log. A scanned PDF is given the same five minutes for its
  first page, and for the first page after one was not read within a minute, and its pages count
  among the five.
- On macOS a picture or scanned PDF that was not read in time is given five minutes when it is tried
  again, and is given up only if that is not enough either. The system makes some of its text models
  ready when the first file that needs them comes, which took up to 40 seconds for a page read in
  half a second after; stopped early every time, such a file was never read. A scanned page is now
  given 20 seconds, not a minute: the slowest of 208 took 4.
- A recording, video or picture whose decoder gives nothing for two minutes no longer holds up
  indexing for good: the decoder is stopped and the file is tried again later.
- The footer's count of files to index includes pictures, recordings and videos that were listed by
  name and are now to be read, from the moment their kind is turned on. They were counted only once
  each had been read, so "13 of 13,773 files" could leave out tens of thousands.
- The model is downloaded when the first folder is added or a group is joined, not when the daemon first
  starts: an install with nothing to read fetches nothing.
- A folder the system does not allow to be read says so on its source, where it looked like an empty one.
- `trove status` says how far the model download has got.
- While a model is on its way the app's footer says so and how far it has got, where it said only that
  indexing was paused.

## 0.1.1

- `trove update` installs the latest release in place of the one it is run from, after checking it against
  the release's checksums, and `trove update --check` only says whether there is one.
- The daemon asks GitHub once a day for the latest release, and the app and `trove status` say when there
  is one. Settings has Install and What's New. `trove update off` stops the daily check.
- Xberg 1.5.5, which reads documents and scanned pages, with its newer ONNX Runtime. Bun 1.4.5.

## 0.1.0

The first public release.

- Folders as sources, watched for changes, with external drives tracked by volume and kept searchable
  while unplugged.
- Text extraction from plain text, Markdown, HTML, PDF, DOCX, DOC, RTF, ODT, EPUB, XLSX, XLS, PPTX and
  PPT, with OCR of scanned PDF pages (Apple Vision on macOS, PaddleOCR on Linux and Windows).
- Search by name, by keyword (SQLite FTS5) and by meaning (EmbeddingGemma through llama.cpp), ranked
  together, with dates, kinds, sources and paths as filters typed in the query.
- Pictures, recordings and videos found by what they show and how they sound, and by what is said in
  them with transcripts. Each is off until turned on.
- Keyword search in Indic, Arabic, Hebrew, Chinese, Japanese, Korean and Thai text.
- A group of your devices that search each other and copy files between them, with a catalogue of
  devices that are away and optional kept text on an always-on device.
- An MCP server with `search`, `fetch`, `list_sources` and `get_file`, off by default and limited by an
  allow-list.
- The search panel on macOS (Apple silicon), Linux x64 and Windows x64; the daemon and CLI also on
  Linux arm64 and Alpine.
- In the panel: the selected result shown at length beside the list, tabs for the kinds of file, the
  files opened most recently before anything is typed, and ways to widen a search that found nothing.
- Indexing that gives way to battery, heat and set hours, with exclusions for all sources or one.
