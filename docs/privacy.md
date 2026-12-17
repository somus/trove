# Privacy

trove has no telemetry, no analytics, no crash reporting and no account. File contents, file names
and queries never leave the Mac.

- The embedding server (llama-server) opens no network port. It listens on a Unix socket,
  `llama.sock` in the data directory, which only your user can enter, and it also requires a random
  key that changes with every launch.
- Documents are parsed by Xberg in a separate extractor process. Xberg includes a Hugging Face model
  client and download code that trove does not use. On macOS that process runs under a `sandbox-exec`
  profile that denies all network access and all writing outside temporary folders, with
  `HF_HUB_OFFLINE=1` set. The system's readers of pictures, PDF pages, sound and video, and ffmpeg,
  run under the same profile, which also lets them write the cache the system keeps for them. A reader
  taken over by a crafted file can therefore neither send what it reads nor change your files or the
  app; it can still read them, which is its job. The parser is stopped if one file takes more than 60
  seconds or 4 GB of memory. On Linux and Windows there is no sandbox; ffmpeg is held to files and
  pipes there, so a media file cannot make it connect anywhere.
- iCloud Drive files that are stored only in the cloud ("Optimize Mac Storage") are not opened, so
  indexing never downloads them. See [Known limitations](limitations.md).
- The data directory is set to mode 0700 every time the daemon starts, and the files it creates are
  readable only by your user.

With device sharing off (the default), the only outbound connections are the daily check for a new
release, described below, and the one-time downloads that start with the first folder, both pinned to an exact version and
verified by size and SHA-256:

- the model `embeddinggemma-2-Q8_0.gguf` (about 310 MB) from `huggingface.co`, which redirects to
  its CDN (`us.aws.cdn.hf.co` when this was written; the `*.hf.co` host can differ by region)
- the llama.cpp release `llama-b12681-bin-macos-arm64.tar.gz` (about 17 MB) from `github.com`,
  which redirects to `release-assets.githubusercontent.com`

A build also asks `api.github.com` once a day for the latest release of trove, a minute after the daemon
starts and every 24 hours after. The request names no machine and no file: it carries the address it comes
from, as any request does, and the words `trove` as its client. Turn it off with `trove update off` or in the
app's Settings; `"checkUpdates": false` in `settings.json` does the same. A release that is found, `trove update`
and the app's Install button then download that release's archive and its `SHA256SUMS` from `github.com`, and the archive replaces
nothing unless its size and SHA-256 match. `trove update auto off`, or `"autoUpdate": false`, leaves the
download to be asked for. A daemon run from source never asks.

Building from source additionally downloads the SQLite amalgamation from `www.sqlite.org`, and
`bun install` fetches packages from the npm registry.

