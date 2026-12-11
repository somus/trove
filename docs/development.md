# Development

## Layout

| Path | What |
|---|---|
| `packages/core` | The engine: store, indexer, extraction, embedding, search, query parser, RPC |
| `packages/cli` | The `trove` command: daemon, CLI and MCP server |
| `apps/desktop` | The search panel (GPUIX), see [`apps/desktop/README.md`](../apps/desktop/README.md) |
| `native/` | Native parts: SQLite build, Hamming kernel, Swift helpers |
| `docs/` | User guides, `ARCHITECTURE.md`, the roadmap and research notes |

## Requirements

- macOS 13 or later on Apple silicon for the whole project. The engine and the CLI also build and test on Linux
  and Windows, without the native helpers.
- Bun 1.4.5
- Xcode Command Line Tools (`clang`, `swiftc`); full Xcode is not needed

## Build

```sh
bun install
bun run build:native     # native/bin: SQLite with FTS5, kernel, ocr-helper, volume-helper, hotkey helper
```

`native/build.sh` runs every `native/*/build.sh` and stops at the first failure. The SQLite build
downloads the official amalgamation once from sqlite.org and checks its SHA-256.

## Desktop app

```sh
cd apps/desktop
bun run dev       # fake engine, for UI work
bun run start     # real engine: starts the daemon from packages/cli if needed
bun run package   # builds dist/Trove.app
```

Option+Space shows the panel. [`apps/desktop/README.md`](../apps/desktop/README.md) lists the keys and the bundle layout.

`dist/Trove.app` contains the UI binary (`Contents/MacOS/trove-app`), the compiled CLI and daemon
(`Contents/MacOS/trove`) and the native libraries and helpers (`Contents/MacOS/native`). It is about
350 MB and unsigned. The app starts the daemon from its own bundle. To try it without touching your
real index, launch it with a temporary data directory:

```sh
TROVE_DATA_DIR=$(mktemp -d) apps/desktop/dist/Trove.app/Contents/MacOS/trove-app
```

To install it on your own Mac, sign it with a code signing identity from your keychain, so the
permissions you grant it survive a rebuild, and copy it into place with Trove quit:

```sh
security find-identity -v -p codesigning   # lists your identities
TROVE_SIGN_IDENTITY=<identity> bun run package
ditto dist/Trove.app /Applications/Trove.app
```


The release build is signed ad hoc (`TROVE_SIGN_IDENTITY=-`), which is what the release workflow does.
Notarisation is on the [roadmap](ROADMAP.md): it needs a Developer ID certificate, the hardened runtime
with Bun's JIT entitlements (`com.apple.security.cs.allow-jit`,
`com.apple.security.cs.allow-unsigned-executable-memory`) on both binaries, and the GPUIX addon shipped
signed beside the binary instead of extracted to `$TMPDIR`, which library validation rejects.

## Run from source

```sh
bun packages/cli/src/main.ts daemon     # the daemon in the foreground
bun packages/cli/src/main.ts add ~/Documents
bun packages/cli/src/main.ts search "grant budget pdf last month"
```

Every command in [usage.md](usage.md) works this way. Set `TROVE_DATA_DIR` to a short temporary path to
keep a development index apart from your own.

## Checks

```sh
bun run typecheck
bun run test          # every package; the app's tests need macOS
bun run test:unit     # the engine and the CLI, which is what runs on Linux and Windows
bun run test:real     # the tests against the real models, with TROVE_DATA_DIR naming a folder that holds them
```

Tests sit beside the code they cover as `*.test.ts`, and `*.real.test.ts` for those that need the models. Fakes
shared between tests are in `packages/core/src/testing/` (and `apps/desktop/src/testing/` for the app's harness);
sample files are in `packages/core/test-fixtures/`. Some tests need more than the checkout and skip themselves
without it:

| Needs | How it is given | Tests |
|---|---|---|
| The embedding models and llama-server | `TROVE_REAL_EMBEDDER=1`, with `TROVE_DATA_DIR` naming a data folder that holds them (`bun packages/cli/scripts/fetch-media-models.ts <ffmpeg dir>` fetches them, about 2 GB) | `packages/core/src/embed/*.real.test.ts` |
| PaddleOCR models (Linux, Windows) | `TROVE_OCR_MODELS=<dir>`, filled by `packages/cli/scripts/fetch-ocr-models.sh <dir>` | `extract/ocr-xberg.test.ts` |
| ffmpeg (Linux, Windows) | on the `PATH` | picture, audio, video and thumbnail tests |
| The native helpers (macOS) | `bun run build:native` | extraction, volumes, thumbnails |

What an installed Trove does is tested on the built archives, in CI: `test-linux.sh` and `test-windows.sh` install
one and search with it, and `packages/cli/scripts/test-update.sh` installs an older build of the checkout and has
it update itself to the checkout's own archive, served in place of GitHub's release (`TROVE_RELEASE_URL` names
where a Trove asks for the latest release). The update test replaces the Trove of the user it runs as, so it
refuses to run without `CI` set. It runs for pull requests that touch the updater or an installer, and in the
release workflow before anything is published.

## Search quality

A change to ranking, the query parser or extraction is judged on the evals, not by eye:

```sh
bun run eval -- --out before.json     # on the base
bun run eval -- --out after.json      # on the change
bun packages/core/evals/compare.ts before.json after.json
```

[`packages/core/evals/README.md`](../packages/core/evals/README.md) describes the corpus, the query sets and
how to score a private set from your own files. `bun run eval:media` does the same for pictures, recordings
and videos. `packages/core/bench/search-bench.ts` and the Bench workflow measure speed.

## Continuous integration

| Workflow | Runs | What |
|---|---|---|
| `ci.yml` | every push to `master` and every pull request | typecheck and all tests on macOS; engine and CLI tests on Linux with the real models |
| `windows.yml` | by hand | the engine and CLI tests on Windows, then the archive built, installed and searched |
| `release.yml` | a new version on `master`, a `v*` tag, or by hand | builds and tests every archive and the Mac app, and publishes the GitHub release |
| `bench.yml` | by hand | indexing speed for pictures, recordings and videos on runners without a graphics chip |

The maintainer's pull requests also carry evidence from Boat sandboxes (`.boat/`), a private tool; outside
contributions do not need it.

## Releasing

1. Set the version in `packages/core/src/version.ts` (`VERSION`) and the three `package.json` files, and add a
   section for it to `CHANGELOG.md`.
2. Merge. The Release workflow sees the new version on `master`, tags the commit `v<version>`, builds and
   tests the archives, and publishes a GitHub release with them, their SHA-256 sums and the changelog section
   as notes. A `v<version>` tag pushed by hand releases the same way.

If a build fails after the tag is made, run the failed jobs again. A fix that needs a new commit needs the tag
and the draft release deleted first, or a new version.
