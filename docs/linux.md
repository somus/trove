# Linux

On Linux (x64 or arm64, glibc) the daemon and the CLI do what they do on a Mac. They index folders,
share them with the group, search the other devices and copy files from them.

Scanned PDF pages are read by PaddleOCR, whose models (54 MB) come in the archive, so nothing is
fetched for it. The x64 build also has the search panel, `trove-app`.

## Debian and Ubuntu

Download `trove_<version>_amd64.deb` (or `_arm64`) from the
[releases page](https://github.com/somus/trove/releases) and install it:

```bash
sudo apt install ./trove_*_amd64.deb
```

### Updates

The package names Trove's apt repository to the system (`/etc/apt/sources.list.d/trove.sources`). The
next release then comes with the system's other updates, or at once with
`sudo apt update && sudo apt install trove`. Trove says when one is out and installs nothing itself.

The index the repository serves is signed with the key in the package. The packages are the files of
the GitHub release, which the repository sends `apt` to.

### What the package installs

The package installs for every user of the machine:

- the programs in `/usr/lib/trove`
- `trove` and `trove-app` on the `PATH`
- the panel in the launcher
- the systemd user service `trove`, which starts each user's own daemon when they next sign in. Until
  then the daemon starts with the first `trove` command.

Each user's index is their own, in `~/.local/share/trove`, and `sudo apt remove trove` leaves it there.
`trove config set startAtLogin off` turns the service off for the user who says it.

## Any other system

Download the archive for your machine from the
[releases page](https://github.com/somus/trove/releases) (`trove-linux-x64.tar.gz`, `-arm64`, and `-musl` variants
for Alpine), or build it yourself, and unpack it:

```bash
tar -xzf trove-linux-x64.tar.gz
./linux-x64/install.sh                          # ~/.local/bin/trove and a systemd user service for the daemon
trove add ~/documents                           # optional: index a folder of its own
trove peer join <invite>                        # shows six digits; allow it on the device that made the invite
trove peer keep-text on                         # optional, for a server: search the others' text while they are away
trove search <query>
trove get <ref> --to <folder>
```

The service starts the daemon when you sign in. `trove config set startAtLogin off` turns that off, and
the daemon then starts with the first `trove` command.

### The panel on a desktop

On a desktop, the panel is in the launcher as Trove. Nothing of it runs between uses: it is a window
that closes when dismissed, and the daemon holds the index.

To summon it with a key, add a custom shortcut in the desktop's keyboard settings that runs
`trove-app --toggle`. Setup and Settings have a Copy Command button for it, with the full path. The
command closes the open panel or opens one, on X11 and Wayland alike.

The panel's shortcuts use Ctrl where the Mac app uses Command. Copying a path needs `xclip` (X11) or
`wl-clipboard` (Wayland), and Add Folder uses the desktop's dialog (`zenity` or `kdialog`).

### Data, the model and removal

`install.sh --remove` takes Trove out again. Its data (the index, the group, the other devices' file
names and any kept text, copies in progress) is in `~/.local/share/trove`.

The daemon downloads the embedding model (about 320 MB) when the first folder is added. Its
llama-server needs the system's OpenMP library (`sudo apt install libgomp1`), and without it files are
still found by their names and words.

Add a folder with `trove add <folder>` and share it with `trove peer share <sourceId>`.

### The sandbox for reading files

Files are read in a sandbox when bubblewrap is installed (`sudo apt install bubblewrap`,
`apk add bubblewrap`). The parser and ffmpeg then have no network and write nowhere but temporary
folders. Flatpak brings it along, so most desktops have it.

Without it, `trove status` and Settings say that files are read without a sandbox. They say the same
where the system keeps a user from making namespaces: in a container, or on Ubuntu 24.04 without an
AppArmor profile for `bwrap`. Restart the daemon after installing it.

### Alpine

The musl build (Alpine) does the same. llama.cpp publishes no server for musl, so the build compiles one
(`packages/cli/scripts/build-llama-musl.sh`, in an Alpine container) and ships it in the archive. A bare
Alpine needs `apk add libstdc++ libgcc findmnt`.

### Filesystems with no UUID

A filesystem with no UUID, such as a folder mounted into a container or a network share, is known by where
it is mounted. Mounted at another path, it is a different volume, and its sources are offline until added
again.

## Building the archive

```bash
bash packages/cli/scripts/build-linux.sh [x64|arm64] [gnu|musl]   # writes dist/trove-linux-<arch>[-musl].tar.gz; musl needs Docker
bash packages/cli/scripts/test-linux.sh [x64|arm64] [gnu|musl]    # installs it in a clean container, indexes the test corpus and searches it
bash packages/cli/scripts/build-deb.sh [x64|arm64]                # the Debian package of the glibc build: dist/trove_<version>_<arch>.deb
bash packages/cli/scripts/test-deb.sh [x64|arm64]                 # installs it with apt from a repository served here, upgrades and removes it
```

The build runs on a Mac or on Linux. The release workflow builds and tests all four.
