<img src="apps/desktop/assets/trove-256.png" width="96" alt="Trove's icon: a cluster of dots with one lit">

# trove

trove is a private search over your own files. It indexes the folders you choose on each of your
devices and finds files by name, by their words and by meaning, with a small embedding model that runs
on the device. Pictures, recordings and videos can be found by what they show and what is said in them.
Your devices can form a group, so one query on any of them searches all of them. Filters are typed in
plain words: `budget pdf last month in NGO`.

There is no account, no server of ours and no telemetry. The index never leaves your devices.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="apps/desktop/screenshots/search-light.png">
  <img alt="The search panel: results on the left, the selected one at length on the right" src="apps/desktop/screenshots/search-dark.png" width="760">
</picture>

## Status

**0.1, the first public release.** It works, but it is early: expect
rough edges, and expect the index format and settings to change between versions without a migration
path until 1.0.

| | macOS (Apple silicon) | Linux (x64, arm64) | Windows (x64) |
|---|---|---|---|
| Daemon, CLI and MCP server | yes | yes | yes |
| Search panel | yes | x64 | yes |
| OCR | Apple Vision | PaddleOCR | PaddleOCR |
| Parser sandbox | yes | no | no |
| Packaging | unsigned app | archive with install script | archive with install script |

What works today:

- **Folders as sources.** trove watches the folders you add and keeps the index current. External
  drives are tracked by volume, so an unplugged drive's files stay searchable, marked offline.
- **Documents.** Text, Markdown, HTML, PDF, Word, RTF, OpenDocument text, EPUB, Excel and PowerPoint,
  with OCR for scanned PDF pages. Source code is indexed when a folder is added with `--code`.
- **Pictures, recordings and videos**, each turned on separately: pictures by what they show and the
  text in them, recordings and videos by their sound and, with transcripts, by the words said, with the
  minute they were said at.
- **Hybrid ranking.** Keyword matches (SQLite FTS5), semantic matches (EmbeddingGemma through
  llama.cpp) and file name matches, combined. Tested on queries in English, Hindi and ten other scripts.
- **Filters in the query.** Dates, kinds of file, sources and paths, in plain words.
- **Your devices as one index.** Devices join a group with an invite that one of yours approves, and
  answer each other's searches directly, end-to-end encrypted, from the folders each one shares. A device
  that is away still shows by file name, and an always-on device can keep the others' text.
- **Agents.** An MCP server lets a coding or personal agent search the index, off by default and
  limited to the sources you allow.

What does not work yet is in [docs/limitations.md](docs/limitations.md).

## Screenshots

| | |
|---|---|
| ![The files opened most recently, listed before anything is typed](apps/desktop/screenshots/recent-dark.png) Recently opened files, before you type | ![A recording found by what is said in it, with the actions menu open](apps/desktop/screenshots/actions-dark.png) A recording found by what is said, and the actions menu |
| ![A search that found nothing, with ways to widen it](apps/desktop/screenshots/no-results-dark.png) Nothing found: one key widens the search | ![The sources, their state and the contexts that group them](apps/desktop/screenshots/sources-dark.png) Sources and contexts |
| ![The indexing schedule](apps/desktop/screenshots/schedule-dark.png) When Trove indexes, and how fast | ![The Devices pane in the light appearance](apps/desktop/screenshots/devices-light.png) Sharing with your other devices |

The pictures come from the panel's test renderer with made-up files (`bun run shot` in `apps/desktop`).

## Goals

- **Private by default.** Everything is indexed and searched on your own devices. No account, no
  telemetry, no cloud service. Every network connection trove makes is opt-in, a pinned, checksummed
  download, or the daily question to GitHub of whether there is a new release, which you can turn off.
  All of them are [listed](docs/privacy.md).
- **One search for everything you own.** Files, pictures, recordings and videos today, mail and cloud
  accounts next, across every device you have, from one query box. You should not need to remember
  where something is or which machine it is on.
- **Light on the machine.** It runs on an ordinary laptop or a small server: small models, no graphics
  card needed, and indexing that gives way to the battery, to heat and to your own work. Speed and
  search quality are measured by evals and benchmarks in this repository, and changes are judged on them.
- **Open to agents, on your terms.** Agents get the same search you do through MCP, but only when you
  turn it on, and only over the sources and devices you name. The engine enforces that limit; a query
  cannot widen it.

## Roadmap

In progress:

- **Connectors**: mail and cloud accounts (IMAP, Google Drive) as sources beside folders.
- **Signed installers**: a notarised Mac app, and proper packages for Linux and Windows.
- **Updates**: the app installs a new release by itself, and `trove update` does when asked; package
  managers and a group's versions are next.
- **Multi-device hardening**: recovery codes, better search of devices that are away, a parser sandbox
  off macOS.
- **A grid for pictures and videos**: they are shown as tiles, with arrow keys that go four ways; pictures for
  files that are away are next.

Planned:

- **A phone and a browser client** that search the group's devices.

[docs/ROADMAP.md](docs/ROADMAP.md) has the detail.

## Install

Download from the [releases page](https://github.com/somus/trove/releases). Each release lists SHA-256
sums for its files.

**macOS** (13 or later, Apple silicon). With [Homebrew](https://brew.sh):

```sh
brew install --cask somus/trove/trove
```

Or open `Trove-macos-arm64.dmg` and drag Trove to Applications. The app is signed and notarised by Apple, so
it opens like any other.

Option+Space shows the panel. Homebrew puts the `trove` command on your `PATH`. From the disk image it is
inside the app, at `/Applications/Trove.app/Contents/MacOS/trove`; link it into a folder on your `PATH` to use
it from a terminal.

**Linux**

```sh
sudo apt install ./trove_*_amd64.deb                         # Debian, Ubuntu: updates come with the system's
tar -xzf trove-linux-x64.tar.gz && ./linux-x64/install.sh    # any other: updates itself
```

There are packages and archives for arm64, and archives for Alpine (musl) as well. See [docs/linux.md](docs/linux.md).

**Windows**

```powershell
Expand-Archive trove-windows-x64.zip .
powershell -ExecutionPolicy Bypass -File .\windows-x64\install.ps1
```

See [docs/windows.md](docs/windows.md).

Adding the first folder starts the download of the embedding model and llama-server, about 330 MB.
Name and keyword search work meanwhile.

## Quick start

```sh
trove add ~/Documents                         # index a folder
trove status --watch                          # progress
trove search "grant budget pdf last month"    # search
trove config set pictures on                  # also find pictures by what they show
```

## Documentation

| | |
|---|---|
| [Usage](docs/usage.md) | The CLI, query filters, where data is kept |
| [Settings](docs/settings.md) | When indexing runs, what is left out, media and transcripts, proxies |
| [Devices](docs/devices.md) | Searching across your devices |
| [MCP](docs/mcp.md) | Letting an agent search |
| [Privacy](docs/privacy.md) | What runs where, and every outbound connection |
| [Linux](docs/linux.md), [Windows](docs/windows.md) | Platform notes |
| [Limitations](docs/limitations.md) | What does not work, and what was measured |
| [Architecture](docs/ARCHITECTURE.md) | Processes, data flow, schema, ranking |
| [Development](docs/development.md) | Building, testing, evals, releasing |
| [Roadmap](docs/ROADMAP.md) | What is in progress and planned |
| [Writing for the interface](docs/copy.md) | The words the app uses, and how they are written |

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), and
[SECURITY.md](SECURITY.md) for reporting a vulnerability.

Trove is maintained by [Somasundaram Ayyappan](https://github.com/somus).

## License

MIT, see [LICENSE](LICENSE). The packaged builds also ship Xberg's native libraries, including libheif
and libde265 under LGPL-3.0 as separate replaceable libraries; their licence texts are included in each
build.

Icons in the app are from the [Solar icon set](https://solar-icons.dev) by
[480 Design](https://www.figma.com/community/file/1166831539721848736), under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The packaged builds carry this credit with
the other licence texts.
