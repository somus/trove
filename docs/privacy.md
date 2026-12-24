# Privacy

trove has no telemetry, no analytics, no crash reporting and no account of its own. File contents, file names
and queries never leave your own devices: with device sharing off, which is how it starts, they stay on
the machine they are on. With it on, the devices you allowed into your group can search and copy what is
in the folders you share with them, and nothing else. See [What is and is not protected](#what-is-and-is-not-protected).

- The embedding server (llama-server) opens no network port. It listens on a Unix socket,
  `llama.sock` in the data directory, which only your user can enter, and it also requires a random
  key that changes with every launch.
- Documents are parsed by Xberg in a separate extractor process. Xberg includes a Hugging Face model
  client and download code that trove does not use. On macOS that process runs under a `sandbox-exec`
  profile that denies all network access and all writing outside temporary folders, with
  `HF_HUB_OFFLINE=1` set. The system's readers of pictures, PDF pages, sound and video, and ffmpeg,
  run under the same profile, which also lets them write the cache the system keeps for them. A reader
  taken over by a crafted file can therefore neither send what it reads nor change your files or the
  app; it can still read them, which is its job. The profile of the parser and ffmpeg refuses whatever
  it does not name, so they can ask nothing of the system's services either; the system's readers use
  Apple's frameworks, which need those services, and run in a profile that refuses only what it names. The parser is stopped if one file takes more than 60
  seconds or 4 GB of memory. On Linux the parser and ffmpeg run in bubblewrap where it is installed and
  may be used: no network, no new socket, no other process in sight, and no writing outside temporary
  folders. Where it is not, `trove status` and Settings say that files are read without a sandbox. On
  Windows there is no sandbox; ffmpeg is held to files and pipes on every system, so a media file cannot
  make it connect anywhere.
- iCloud Drive files that are stored only in the cloud ("Optimize Mac Storage") are not opened, so
  indexing never downloads them. See [Known limitations](limitations.md).
- The data directory is set to mode 0700 every time the daemon starts, and the files it creates are
  readable only by your user.

A mail account you add is read from its own server, over an encrypted connection, and indexed on this
device: its messages go nowhere else. Its password is kept in the system keychain, not in the index or
`settings.json` ([usage.md](usage.md#mail) says where it is kept without a keychain). Trove connects to
that server for as long as the account is added, and to nothing else on its behalf.

With device sharing off (the default) and no account added, the only outbound connections are the daily check for a new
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
and the app's Install button then download that release's archive, its `SHA256SUMS` and their signature from `github.com`, and the archive replaces
nothing unless the sums are signed with the key this Trove was built with and the archive's size and SHA-256 match them. `trove update auto off`, or `"autoUpdate": false`, leaves the
download to be asked for. A daemon run from source never asks.

Building from source additionally downloads the SQLite amalgamation from `www.sqlite.org`, and
`bun install` fetches packages from the npm registry.

## What is and is not protected

| Against | Protected by | Not covered |
| --- | --- | --- |
| Someone reading traffic between your devices, or a relay that carries it | Every connection is encrypted end to end by the two devices' keys (QUIC with TLS 1.3, through [iroh](https://www.iroh.computer/)). A relay sees ciphertext. | A relay and the discovery server see which device keys talk, from which IP addresses, when and how much, and that the program is trove. `"relay": false` uses neither. |
| A device you did not add | An invite lets nobody in by itself: the device that made it shows the same six digits as the one asking, and you allow it there. Every device is told when one joins. | A device you allowed is trusted for everything in the folders you share with the group. |
| A device of yours that was lost or stolen | Remove it from any other device; with a recovery code it cannot remove the others first. The removal lists the devices it let in, to send out with it. | What it already copied or kept stays on it, and it can search and copy what is shared until you remove it. |
| A file copied from another device that is not what it says | It is saved under the name your device listed, marked for macOS and Windows as having come from elsewhere, and not opened for you if it is a kind that runs. | Linux has no such mark. A document can still carry something that harms the program that opens it. |
| A crafted file among your own, read during indexing | On macOS, and on Linux with bubblewrap, every reader runs in a sandbox with no network and no writing outside temporary folders. ffmpeg reads files and pipes only, on every system. | Windows has no sandbox yet, nor does Linux without bubblewrap. A sandboxed reader can still read your files. |
| Another user of the same machine | The data folder is entered by your user only (mode 0700), and the daemon listens on a Unix socket inside it. | A program running as you can read everything trove can. |
| A machine that is off, lost or sold, or a copied disk | The disk's own encryption: FileVault, BitLocker or LUKS. trove says in Settings > General and in `trove status` when it is off. The device key is in the system's store of secrets where trove can use one. | trove does not encrypt its index. Without disk encryption, whoever has the disk reads the names and text of your files, and the text kept for other devices. |
| A backup | On macOS the index, models, thumbnails and log stay out of Time Machine. | The settings are backed up. Other backup tools, and other systems, copy the whole data folder unless you exclude it. |
| A release that is not ours | An update installs a release only if its checksums are signed with the key built into the Trove that is running, for that version, and the archive matches them. Files changed on the releases page, or an older release offered as a newer one, are refused. | The key is a secret of the GitHub repository, used by a release the maintainer approves: whoever takes over the maintainer's account could sign. The first download is checked by you, against the release's checksums, not by a Trove. The builds themselves are not yet signed ([ROADMAP](ROADMAP.md)). |

