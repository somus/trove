#!/usr/bin/env bash
# Points the cask of the Homebrew tap (somus/homebrew-trove) at a release. Usage: update-homebrew-tap.sh <version>
# <disk image>. HOMEBREW_TAP_TOKEN is a token that may write to the tap and nothing else.
set -euo pipefail
version=$1
sha256=$(sha256sum "$2" | cut -d' ' -f1)
: "${HOMEBREW_TAP_TOKEN:?no HOMEBREW_TAP_TOKEN}"
tap=$(mktemp -d)
trap 'rm -rf "$tap"' EXIT
# The token goes in a header for this one command, so it is in no file of the clone.
auth="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$HOMEBREW_TAP_TOKEN" | base64 | tr -d '\n')"
git -c "http.extraheader=$auth" clone -q --depth 1 https://github.com/somus/homebrew-trove "$tap"
cask="$tap/Casks/trove.rb"
sed -i -E "s/^  version \".*\"/  version \"$version\"/; s/^  sha256 \".*\"/  sha256 \"$sha256\"/" "$cask"
grep -q "version \"$version\"" "$cask" && grep -q "sha256 \"$sha256\"" "$cask"
if git -C "$tap" diff --quiet; then echo "the cask is at $version already"; exit 0; fi
git -C "$tap" -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" commit -qam "Trove $version"
git -C "$tap" -c "http.extraheader=$auth" push -q
echo "the cask is now at $version"
