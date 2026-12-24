#!/usr/bin/env bash
# Makes a Debian package of the glibc build that build-linux.sh left in dist/linux-<arch>.
#   build-deb.sh [x64|arm64]        default: x64; writes dist/trove_<version>_<amd64|arm64>.deb
# The package installs for the whole machine, where the archive's install.sh installs for one user: the programs in
# /usr/lib/trove, `trove` (and the panel, `trove-app`) on the PATH, and a systemd user service that every user gets.
# Each user's index stays their own, in ~/.local/share/trove. It also names Trove's apt repository to the system, with
# the key that repository is signed with (apt-key.asc, or TROVE_APT_KEY for the stand-in of a test), so that the
# system's updates bring the next release. Needs dpkg-deb and gpg.
set -euo pipefail
arch=${1:-x64}
case "$arch" in x64) deb=amd64 ;; arm64) deb=arm64 ;; *) echo "usage: build-deb.sh [x64|arm64]" >&2; exit 2 ;; esac
repo=$(cd "$(dirname "$0")/../../.." && pwd)
# Where the repository is. It is in every installed package's sources, so it does not move.
apt_url=https://apt.oksomu.com
key=${TROVE_APT_KEY:-$repo/packages/cli/scripts/apt-key.asc}
[ -f "$key" ] || { echo "no $key: the key the apt repository is signed with" >&2; exit 2; }
from="$repo/dist/linux-$arch"
[ -x "$from/trove" ] || { echo "no dist/linux-$arch: run build-linux.sh $arch gnu first" >&2; exit 2; }
version=$(sed -n "s/^export const VERSION = '\(.*\)'$/\1/p" "$repo/packages/core/src/version.ts")
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
chmod 755 "$root"
lib="$root/usr/lib/trove"
mkdir -p "$lib" "$root/usr/bin" "$root/usr/lib/systemd/user" "$root/usr/share/doc/trove" "$root/DEBIAN"
install -m 755 "$from/trove" "$lib/trove"
cp -R "$from/native" "$lib/native"
ln -s ../lib/trove/trove "$root/usr/bin/trove"
cp -R "$from/licenses" "$root/usr/share/doc/trove/licenses"
{
  echo 'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/'
  echo 'Upstream-Name: trove'
  echo 'Source: https://github.com/somus/trove'
  echo
  echo 'Files: *'
  echo 'Copyright: the Trove authors'
  echo 'License: MIT'
  sed -e 's/^$/./' -e 's/^/ /' "$repo/LICENSE"
  echo
  echo 'Comment: what the programs carry of others is under the licenses in /usr/share/doc/trove/licenses.'
} > "$root/usr/share/doc/trove/copyright"
cat > "$root/usr/lib/systemd/user/trove.service" <<'UNIT'
[Unit]
Description=trove search daemon
After=network-online.target

[Service]
ExecStart=/usr/lib/trove/trove daemon
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
mkdir -p "$root/usr/share/keyrings" "$root/etc/apt/sources.list.d"
gpg --batch --yes --dearmor -o "$root/usr/share/keyrings/trove-archive-keyring.gpg" < "$key"
cat > "$root/etc/apt/sources.list.d/trove.sources" <<SOURCES
Types: deb
URIs: $apt_url
Suites: stable
Components: main
Signed-By: /usr/share/keyrings/trove-archive-keyring.gpg
SOURCES
echo /etc/apt/sources.list.d/trove.sources > "$root/DEBIAN/conffiles"
# What the daemon needs: the C++ runtime for Bun and the addons, OpenMP for the embedding model's server, findmnt to
# tell volumes apart. The panel draws with Vulkan in a window of X11 or Wayland.
depends='libc6, libstdc++6, libgcc-s1, libgomp1, util-linux'
suggests='xclip | wl-clipboard, zenity | kdialog'
if [ -f "$from/trove-app" ]; then
  install -m 755 "$from/trove-app" "$lib/trove-app"
  ln -s ../lib/trove/trove-app "$root/usr/bin/trove-app"
  for f in "$from"/icons/trove-*.png; do
    px=${f##*-}
    px=${px%.png}
    install -D -m 644 "$f" "$root/usr/share/icons/hicolor/${px}x$px/apps/trove.png"
  done
  mkdir -p "$root/usr/share/applications"
  cat > "$root/usr/share/applications/trove.desktop" <<'ENTRY'
[Desktop Entry]
Type=Application
Name=Trove
Comment=Search your files by name and by what they say
Exec=/usr/lib/trove/trove-app
Icon=trove
Terminal=false
Categories=Utility;
StartupWMClass=trove
ENTRY
  depends="$depends, libxcb1, libxkbcommon0, libxkbcommon-x11-0, libvulkan1"
fi
find "$root" -type d -exec chmod 755 {} +
find "$root" -type f ! -perm -100 -exec chmod 644 {} +
cat > "$root/DEBIAN/control" <<CONTROL
Package: trove
Version: $version
Architecture: $deb
Maintainer: Trove <https://github.com/somus/trove/issues>
Installed-Size: $(du -sk "$root/usr" "$root/etc" | awk '{ n += $1 } END { print n }')
Depends: $depends
Recommends: bubblewrap
Suggests: $suggests
Section: utils
Priority: optional
Homepage: https://github.com/somus/trove
Description: Search your files by name and by what they say
 Trove indexes the folders you add and finds files by their names, by the
 words in them and by what they mean, on this machine and on your other
 devices. The index is kept on this machine.
CONTROL
# The service is turned on for every user, and starts when each next signs in; until then the daemon starts with the
# first trove command. An upgrade restarts the daemons that run, which are still the version they were started as.
cat > "$root/DEBIAN/postinst" <<'POSTINST'
#!/bin/sh
set -e
[ "$1" = configure ] || exit 0
systemd=
if command -v systemctl >/dev/null; then systemd=1; fi
[ -z "$systemd" ] || systemctl --global enable trove.service >/dev/null 2>&1 || true
[ -n "$2" ] || exit 0
old=$(pgrep -f '^/usr/lib/trove/trove daemon' || true)
if [ -n "$systemd" ]; then
  for user in $(loginctl list-users --no-legend 2>/dev/null | awk '{print $2}'); do
    systemctl --user --machine="$user@" daemon-reload >/dev/null 2>&1 || true
    systemctl --user --machine="$user@" try-restart trove.service >/dev/null 2>&1 || true
  done
fi
# One started by a trove command, outside the service: it ends, and the next command starts the new one.
for pid in $old; do kill "$pid" 2>/dev/null || true; done
POSTINST
cat > "$root/DEBIAN/prerm" <<'PRERM'
#!/bin/sh
set -e
[ "$1" = remove ] || exit 0
command -v systemctl >/dev/null && systemctl --global disable trove.service >/dev/null 2>&1 || true
pkill -f '^/usr/lib/trove/trove daemon' 2>/dev/null || true
PRERM
chmod 755 "$root/DEBIAN/postinst" "$root/DEBIAN/prerm"
out="$repo/dist/trove_${version}_$deb.deb"
dpkg-deb --root-owner-group -Zxz --build "$root" "$out" >/dev/null
du -h "$out"
