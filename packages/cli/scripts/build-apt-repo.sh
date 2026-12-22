#!/usr/bin/env bash
# Makes the apt repository of one release: the signed index of its packages, for a host of static files.
#   build-apt-repo.sh <out> <deb>...
# The packages themselves are too large for such a host and stay with the GitHub release: _redirects, which
# Cloudflare Pages reads, sends apt there for each. So the index is made of the very files the release holds.
# Signed with TROVE_APT_SIGNING_KEY (an armoured private key), and it fails here if the key packages ship
# (apt-key.asc, or TROVE_APT_KEY for the stand-in of a test) does not accept the signature.
# Needs apt-ftparchive (apt-utils), dpkg-deb and gpg.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: build-apt-repo.sh <out> <deb>..." >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
out=$1
shift
[ -n "${TROVE_APT_SIGNING_KEY:-}" ] || { echo "TROVE_APT_SIGNING_KEY is not set" >&2; exit 1; }
public=${TROVE_APT_KEY:-$here/apt-key.asc}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GNUPGHOME="$work/gnupg"
mkdir -m 700 "$GNUPGHOME"
printf '%s\n' "$TROVE_APT_SIGNING_KEY" | gpg --batch --quiet --import

pool=pool/main/t/trove
mkdir -p "$work/repo/$pool" "$out"
: > "$work/_redirects"
for deb in "$@"; do
  name=$(basename "$deb")
  version=$(dpkg-deb -f "$deb" Version)
  ln -s "$(realpath "$deb")" "$work/repo/$pool/$name"
  echo "/$pool/$name https://github.com/somus/trove/releases/download/v$version/$name 302" >> "$work/_redirects"
done
cd "$work/repo"
for arch in amd64 arm64; do
  mkdir -p "dists/stable/main/binary-$arch"
  apt-ftparchive --arch "$arch" packages pool > "dists/stable/main/binary-$arch/Packages"
  gzip -9nk "dists/stable/main/binary-$arch/Packages"
done
apt-ftparchive \
  -o APT::FTPArchive::Release::Origin=Trove -o APT::FTPArchive::Release::Label=Trove \
  -o APT::FTPArchive::Release::Suite=stable -o APT::FTPArchive::Release::Codename=stable \
  -o APT::FTPArchive::Release::Architectures='amd64 arm64' -o APT::FTPArchive::Release::Components=main \
  release dists/stable > "$work/Release"
mv "$work/Release" dists/stable/Release
gpg --batch --yes --clearsign -o dists/stable/InRelease dists/stable/Release
gpg --batch --yes --armor --detach-sign -o dists/stable/Release.gpg dists/stable/Release
# The key in the packages is the one apt checks with.
gpg --batch --quiet --no-default-keyring --keyring "$work/shipped.gpg" --import "$public"
gpgv --quiet --keyring "$work/shipped.gpg" dists/stable/InRelease 2> /dev/null ||
  { echo "the index is not signed with the key in $public" >&2; exit 1; }
cd - > /dev/null
rm -rf "$out/dists"
cp -R "$work/repo/dists" "$out/dists"
cp "$work/_redirects" "$out/_redirects"
cp "$public" "$out/trove.asc"
find "$out" -type f | sort
