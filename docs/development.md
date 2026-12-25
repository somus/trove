# Development

## Layout

| Path | What |
|---|---|
| `packages/core` | The engine: store, indexer, extraction, embedding, search, query parser, RPC |
| `packages/cli` | The `trove` command: daemon, CLI and MCP server |
| `packages/source-folder`, `packages/source-imap` | The source plugins that ship with Trove: folders on a disk, and mail over IMAP |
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


A release is signed with a Developer ID and notarised when the Release workflow has the secrets listed under
[Releasing](#signing-the-mac-app). Without them it is signed ad hoc (`TROVE_SIGN_IDENTITY=-`), as a build of
your own is. `package.sh` signs for notarisation when the identity is a `Developer ID Application`: with the
hardened runtime, a timestamp, and the entitlements of `apps/desktop/scripts/entitlements.plist` on the two
Bun programs. Under the hardened runtime a program loads only libraries signed by its own team, so every
addon ships as a file in `native/` and none is built into a binary, which would write it to the folder for
temporary files before loading it. An identity made on your own Mac names no team and is not signed that way.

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

Tests sit beside the code they cover as `*.test.ts`, and `*.real.test.ts` for those that need the models or a server. Fakes
shared between tests are in `packages/core/src/testing/` (and `apps/desktop/src/testing/` for the app's harness);
sample files are in `packages/core/test-fixtures/`. Some tests need more than the checkout and skip themselves
without it:

| Needs | How it is given | Tests |
|---|---|---|
| The embedding models and llama-server | `TROVE_REAL_EMBEDDER=1`, with `TROVE_DATA_DIR` naming a data folder that holds them (`bun packages/cli/scripts/fetch-media-models.ts <ffmpeg dir>` fetches them, about 2 GB) | `packages/core/src/embed/*.real.test.ts`, `packages/source-imap/src/media.real.test.ts` |
| An IMAP server | `TROVE_REAL_IMAP=1`, with Docker: the test starts Dovecot in a container and removes it | `packages/source-imap/src/plugin.real.test.ts` |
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

A change to how folders are scanned, watched or read is measured with `bun packages/source-folder/bench/index-bench.ts`
on the base and on the change. It prints processor time beside wall-clock time, which holds on a busy machine.

## Continuous integration

| Workflow | Runs | What |
|---|---|---|
| `ci.yml` | every push to `master` and every pull request | the jobs the change needs: typecheck, engine and CLI tests on Linux with the real models and on macOS, and the app's tests on macOS |
| `windows.yml` | by hand | the engine and CLI tests on Windows, then the archive built, installed and searched |
| `release.yml` | a new version on `master`, a `v*` tag, or by hand | builds and tests every archive and the Mac app, and publishes the GitHub release |
| `bench.yml` | by hand | indexing speed for pictures, recordings and videos on runners without a graphics chip |
| `rerun.yml` | when `ci.yml`, `update.yml` or `release.yml` ends without success | starts the jobs again that GitHub found no runner for, up to three times; a run with a job that ran and failed is left alone |

### What a pull request runs

`ci.yml` starts with a `plan` job that reads the files a pull request changes
(`.github/scripts/plan.sh`). Branch protection asks for `check`, which passes when every job the plan called
for passed.

| The pull request changes | Jobs |
|---|---|
| only Markdown, `docs/` or the app's pictures | none |
| only `apps/desktop` | `types` and `desktop` |
| anything else | `types`, `linux`, `mac` and `desktop` |

A push to `master` runs every job.

### Where the macOS jobs run

The maintainer's own Mac takes the maintainer's work while it is online, so that work does not wait for one of
GitHub's. Everything else runs on `macos-latest`.

- **Which runner:** two repository variables name a self-hosted runner by its label, `OWN_MAC_RUNNER` for `mac`
  and `OWN_DESKTOP_RUNNER` for `desktop`. `desktop` needs Apple silicon, because the toolkit's test renderer is
  built for nothing else.
- **The update test:** the `macos` job of `update.yml` goes to the `OWN_MAC_RUNNER` runner too. It replaces the
  Trove of the user it runs as, so that runner must run under an account nobody uses Trove in.
- **The release** always builds on `macos-latest`: what is signed and published is not built on a personal machine.
- **Whose work:** a push to `master`, and a pull request the owner opened from a branch of this repository.
- **What that does not stop:** a fork's pull request runs the workflow file it brings, which can name the
  runner's label itself. The repository therefore asks for approval before any outside contributor's run
  starts (Settings, Actions, General). Read a fork's changes under `.github/` before approving its run.
- **Whether it is online:** `.github/scripts/own-runner.sh` asks GitHub with the secret `RUNNER_STATUS_TOKEN`, a fine-grained token that
  may read this repository's administration and nothing else. Without the secret, or while the runner is
  offline, the job goes to `macos-latest`.
- **A runner that goes offline after the plan** leaves its job waiting. Cancel the run and start it again.

The maintainer's pull requests also carry evidence from Boat sandboxes (`.boat/`), a private tool; outside
contributions do not need it.

## Releasing

1. Set the version in `packages/core/src/version.ts` (`VERSION`) and the three `package.json` files, and add a
   section for it to `CHANGELOG.md`.
2. Merge. The Release workflow sees the new version on `master`, tags the commit `v<version>`, and builds and
   tests the archives. A `v<version>` tag pushed by hand releases the same way.
3. Approve the `publish` job when GitHub asks (Actions, the run, "Review deployments"). It adds the SHA-256
   sums and their signature and publishes the GitHub release, with the changelog section as notes, and then
   puts the release in the apt repository.

If a build fails after the tag is made, run the failed jobs again. A fix that needs a new commit needs the tag
and the draft release deleted first, or a new version.

### The key releases are signed with

An update installs a release only if `SHA256SUMS.sig` is the signature, by the key pinned in
`packages/core/src/release-key.ts`, of the release's version and its `SHA256SUMS` (`signedBytes` in
`update.ts`). The private half is the secret `RELEASE_SIGNING_KEY` of the repository's `release` environment
(PEM, PKCS #8, Ed25519). That environment needs the maintainer's approval and is open to `master` and `v*`
tags only, so no other branch or pull request can read the key. `sign-release.ts` signs, and fails the
release if the key is not the pinned one's other half.

Keep a copy of the private key somewhere safe outside GitHub: a secret cannot be read back. If it is lost, no
Trove in use installs another update by itself, since a new key is not the one they pin; they would have to be
installed again by hand. To change the key, `bun packages/cli/scripts/sign-release.ts --new <file>` makes a pair
and prints the public half for `release-key.ts`; releases must be signed with the old key until every Trove
in use has a build that pins the new one.

### The apt repository

The Debian packages write `https://apt.oksomu.com` into the sources of the systems they are installed on, so
that address does not move. It is a Cloudflare Pages project, `trove-apt`, with that domain, and holds only
what `build-apt-repo.sh` makes of a release: the index of its two packages (`dists/stable`), signed, the
public key (`trove.asc`), and `_redirects`, which sends `apt` to the GitHub release for each package, as they
are larger than Pages serves. The `publish` job deploys it after the release is published, with these secrets
of the `release` environment, and stops before publishing if one is missing:

| Secret | What it is |
| --- | --- |
| `APT_SIGNING_KEY` | The private half, armoured, of the OpenPGP key in `packages/cli/scripts/apt-key.asc` |
| `CLOUDFLARE_API_TOKEN` | A token that may edit Cloudflare Pages on the account |
| `CLOUDFLARE_ACCOUNT_ID` | That account |

The public half goes into every package as `/usr/share/keyrings/trove-archive-keyring.gpg`, and
`build-apt-repo.sh` fails the release if the index is not signed with it. Keep a copy of the private key
outside GitHub. If it is lost, a new key reaches no system that has the old one: each would have to install a
package by hand once more. The index names the latest release only.

To set the project up once: `bunx wrangler pages project create trove-apt --production-branch main`, then add
the domain to it in the Cloudflare dashboard (Workers & Pages, the project, Custom domains).

### The Homebrew tap

[somus/homebrew-trove](https://github.com/somus/homebrew-trove) holds one cask, `Casks/trove.rb`, which installs
the disk image of a release and links the `trove` command. It is marked `auto_updates`, because the app updates
itself. The `publish` job writes the new version and the image's SHA-256 into it after the release is published
(`packages/cli/scripts/update-homebrew-tap.sh`). Without the secret, or for a release with no disk image, the
cask stays as it is and the release goes out.

| Secret | What it is |
| --- | --- |
| `HOMEBREW_TAP_TOKEN` | A fine-grained token with read and write access to the contents of `somus/homebrew-trove` alone, in the `release` environment |

### Signing the Mac app

With these repository secrets the Release workflow signs the Mac app with a Developer ID, has Apple notarise
it (`apps/desktop/scripts/notarize.sh`), and adds a disk image, `Trove-macos-arm64.dmg`, to the release. The
zip stays: it is what an update downloads. Without `MACOS_CERTIFICATE` the app is signed ad hoc and there is
no disk image.

The notary is waited on for an hour for the app and again for the image (`TROVE_NOTARY_WAIT`). A new team's
first submissions can take hours: the step then fails and names the submission, which goes on at Apple. Run the
release again once `xcrun notarytool info <id>` says it is accepted.

| Secret | Holds |
|---|---|
| `MACOS_CERTIFICATE` | the Developer ID Application certificate with its private key, exported from Keychain Access as a `.p12` file, in base64 (`base64 -i certificate.p12`) |
| `MACOS_CERTIFICATE_PASSWORD` | the password given when it was exported |
| `APPLE_API_KEY` | an App Store Connect API key for the notary: the text of the `.p8` file |
| `APPLE_API_KEY_ID` | the key ID of that key |
| `APPLE_API_ISSUER` | the issuer ID shown above the keys in App Store Connect |

### Signing the Windows programs

With these repository secrets the Release workflow signs `trove.exe` and `trove-app.exe` with the Certum
certificate held in SimplySign (`packages/cli/scripts/sign-windows.sh`, through
[jsign](https://ebourg.github.io/jsign/)), and checks that Windows takes the signatures. Without
`CERTUM_OTP_SEED` the archive is built unsigned. The addons beside the programs are other projects' builds and
are not signed.

The seed stands in for the phone that approves a SimplySign login: whoever holds it and the email can sign as
the maintainer. If it leaks, have Certum issue a new SimplySign QR code, which ends the old seed.

| Secret | Holds |
|---|---|
| `CERTUM_EMAIL` | the email of the Certum account |
| `CERTUM_OTP_SEED` | the `secret` value of the `otpauth://` link SimplySign was set up with |
