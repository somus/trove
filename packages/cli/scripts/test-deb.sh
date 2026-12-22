#!/usr/bin/env bash
# Installs the package build-deb.sh made from an apt repository as a user's system would, in a clean Debian container:
# a repository of it is made that is signed with a key of this test's own, and is served from this machine,
# which sends apt on to the package as the real one sends it to the GitHub release. Checks that apt takes the index
# under that key and the package through the redirect, that a user's trove then adds a folder and finds a file, that
# the package names the repository to the system, that an upgrade ends the daemon that runs, and that removing it
# leaves nothing running. Then the release that is out is installed from the real repository and apt upgrades it to
# this build. Needs Docker, gpg, apt-ftparchive and dpkg-deb.
#   test-deb.sh [x64|arm64]        default: this machine's architecture
set -euo pipefail
arch=${1:-$([ "$(uname -m)" = x86_64 ] && echo x64 || echo arm64)}
repo=$(cd "$(dirname "$0")/../../.." && pwd)
here="$repo/packages/cli/scripts"
work=$(mktemp -d)
server=
trap '[ -z "$server" ] || kill "$server" 2> /dev/null || true; rm -rf "$work"' EXIT

(
  export GNUPGHOME="$work/gnupg"
  mkdir -m 700 "$GNUPGHOME"
  gpg --batch --quiet --passphrase '' --quick-generate-key 'Trove test repository' ed25519 sign never
  gpg --batch --armor --export > "$work/key.asc"
  gpg --batch --armor --export-secret-keys > "$work/secret.asc"
)
deb=$(ls "$repo"/dist/trove_*_"$([ "$arch" = x64 ] && echo amd64 || echo arm64)".deb 2> /dev/null || true)
[ -f "$deb" ] || { echo "no package in dist: run build-deb.sh $arch first" >&2; exit 2; }
TROVE_APT_KEY="$work/key.asc" TROVE_APT_SIGNING_KEY=$(cat "$work/secret.asc") bash "$here/build-apt-repo.sh" "$work/site" "$deb" > /dev/null
bun "$here/serve-apt-repo.ts" "$work/site" "$repo/dist" > "$work/port" &
server=$!
for _ in $(seq 50); do [ -s "$work/port" ] && break; sleep 0.1; done
port=$(cat "$work/port")

docker run --rm -i --network host --platform "linux/$([ "$arch" = x64 ] && echo amd64 || echo arm64)" -e PORT="$port" \
  -v "$work/key.asc:/key.asc:ro" -v "$repo/packages/core/evals/corpus/ngo:/corpus:ro" debian:stable-slim sh -s <<'IN'
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq > /dev/null 2>&1 && apt-get install -y -qq gpg ca-certificates procps > /dev/null 2>&1
gpg --dearmor < /key.asc > /usr/share/keyrings/test.gpg
echo "deb [signed-by=/usr/share/keyrings/test.gpg] http://127.0.0.1:$PORT stable main" > /etc/apt/sources.list.d/test.list
apt-get update -qq 2>&1 | grep -v '^$' && { echo "FAIL  apt update said something"; exit 1; }
apt-get install -y -qq trove > /tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; echo "FAIL  apt install trove"; exit 1; }
rm /etc/apt/sources.list.d/test.list
echo "ok    apt installed trove $(dpkg-query -W -f '${Version}' trove) from the repository"
grep -q '^URIs: https://' /etc/apt/sources.list.d/trove.sources && gpg --show-keys /usr/share/keyrings/trove-archive-keyring.gpg > /dev/null 2>&1 ||
  { echo "FAIL  the package does not name its repository and key"; exit 1; }
echo "ok    the package names its repository and key"
useradd -m u
su u -c 'trove add /corpus --name NGO > /dev/null; for _ in $(seq 90); do trove search budget --keyword 2> /dev/null | grep -q "^1\. budget-2025-26.md" && exit 0; sleep 2; done; trove status; trove search budget --keyword; exit 1' ||
  { echo "FAIL  a file was not found by its name"; exit 1; }
echo "ok    a user's trove found a file"
su u -c 'trove update auto on' | grep -q 'installed as a package' || { echo "FAIL  trove does not leave updates to apt"; exit 1; }
echo "ok    updates are left to apt"
IN
# An upgrade and a removal, with the package file: apt would fetch the same one again.
docker run --rm -i --platform "linux/$([ "$arch" = x64 ] && echo amd64 || echo arm64)" -v "$deb:/trove.deb:ro" -v "$repo/packages/core/evals/corpus/ngo:/corpus:ro" debian:stable-slim sh -s <<'IN'
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq > /dev/null 2>&1 && apt-get install -y -qq procps /trove.deb > /dev/null 2>&1
useradd -m u
daemon() { pgrep -f '^/usr/lib/trove/trove daemon' > /dev/null; }
gone() { for _ in $(seq 30); do daemon || return 0; sleep 1; done; return 1; }
su u -c 'trove add /corpus --name NGO > /dev/null'
daemon || { echo "FAIL  no daemon runs"; exit 1; }
dpkg -i /trove.deb > /dev/null 2>&1
gone || { echo "FAIL  the daemon of the version before still runs after an upgrade"; exit 1; }
su u -c 'for _ in $(seq 30); do trove search budget --keyword 2> /dev/null | grep -q budget-2025-26 && exit 0; sleep 2; done; exit 1' || { echo "FAIL  no search after the upgrade"; exit 1; }
echo "ok    an upgrade ended the daemon, and the next command started the new one"
apt-get remove -y -qq trove > /dev/null 2>&1
gone || { echo "FAIL  a daemon still runs after removal"; exit 1; }
[ ! -e /usr/lib/trove ] && [ -d /home/u/.local/share/trove ] || { echo "FAIL  removal left the programs or took the data"; exit 1; }
echo "ok    removal left nothing running, and the user's data in place"
IN

# An upgrade as a user's system does it: the release that is out, from the real repository, then `apt upgrade` with
# this build in a repository as the next version. So the scripts of the package people have run against the new one.
# This build may be that same version, so it is given a later one; no "+" in it, which apt would escape in the path.
debarch=$([ "$arch" = x64 ] && echo amd64 || echo arm64)
next="$(dpkg-deb -f "$deb" Version).1"
mkdir "$work/next"
dpkg-deb -R "$deb" "$work/unpacked"
sed -i "s/^Version: .*/Version: $next/" "$work/unpacked/DEBIAN/control"
dpkg-deb --root-owner-group -Zgzip -z1 --build "$work/unpacked" "$work/next/trove_${next}_$debarch.deb" > /dev/null
rm -rf "$work/unpacked"
TROVE_APT_KEY="$work/key.asc" TROVE_APT_SIGNING_KEY=$(cat "$work/secret.asc") bash "$here/build-apt-repo.sh" "$work/site-next" "$work/next/trove_${next}_$debarch.deb" > /dev/null
kill "$server"
: > "$work/port"
bun "$here/serve-apt-repo.ts" "$work/site-next" "$work/next" > "$work/port" &
server=$!
for _ in $(seq 50); do [ -s "$work/port" ] && break; sleep 0.1; done
port=$(cat "$work/port")

docker run --rm -i --network host --platform "linux/$debarch" -e PORT="$port" -e NEXT="$next" \
  -v "$work/key.asc:/key.asc:ro" -v "$here/apt-key.asc:/released.asc:ro" -v "$repo/packages/core/evals/corpus/ngo:/corpus:ro" debian:stable-slim sh -s <<'IN'
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq > /dev/null 2>&1 && apt-get install -y -qq gpg ca-certificates procps > /dev/null 2>&1
gpg --dearmor < /released.asc > /usr/share/keyrings/released.gpg
echo "deb [signed-by=/usr/share/keyrings/released.gpg] https://apt.oksomu.com stable main" > /etc/apt/sources.list.d/released.list
apt-get update -qq > /dev/null 2>&1 && apt-get install -y -qq trove > /tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; echo "FAIL  apt install trove from the real repository"; exit 1; }
# The package named the repository itself.
rm /etc/apt/sources.list.d/released.list
before=$(dpkg-query -W -f '${Version}' trove)
useradd -m u
daemon() { pgrep -f '^/usr/lib/trove/trove daemon' > /dev/null; }
gone() { for _ in $(seq 30); do daemon || return 0; sleep 1; done; return 1; }
su u -c 'trove add /corpus --name NGO > /dev/null'
daemon || { echo "FAIL  no daemon of the release that is out runs"; exit 1; }
gpg --dearmor < /key.asc > /usr/share/keyrings/test.gpg
echo "deb [signed-by=/usr/share/keyrings/test.gpg] http://127.0.0.1:$PORT stable main" > /etc/apt/sources.list.d/test.list
apt-get update -qq > /tmp/apt.log 2>&1 && apt-get upgrade -y -qq >> /tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; echo "FAIL  apt upgrade"; exit 1; }
[ "$(dpkg-query -W -f '${Version}' trove)" = "$NEXT" ] || { tail -20 /tmp/apt.log; echo "FAIL  apt upgrade left trove $(dpkg-query -W -f '${Version}' trove)"; exit 1; }
gone || { echo "FAIL  the daemon of the release that is out still runs after apt upgrade"; exit 1; }
su u -c 'for _ in $(seq 30); do trove search budget --keyword 2> /dev/null | grep -q budget-2025-26 && exit 0; sleep 2; done; exit 1' || { echo "FAIL  no search after apt upgrade"; exit 1; }
grep -q '^URIs: https://' /etc/apt/sources.list.d/trove.sources || { echo "FAIL  apt upgrade took the repository from the sources"; exit 1; }
echo "ok    apt upgraded trove $before from the real repository to this build, and the next command started the new daemon"
IN
