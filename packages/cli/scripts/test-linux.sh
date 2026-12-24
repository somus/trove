#!/usr/bin/env bash
# Runs a Linux archive made by build-linux.sh in a clean container: installs it, indexes the fictional corpus of the
# evals, and checks a search by word, three by meaning, a scanned page read by OCR, pictures, a recording and a film,
# and the MCP tool list. Needs Docker.
#   test-linux.sh [x64|arm64] [gnu|musl]        default: this machine's architecture, gnu
# Debian stands for glibc and Alpine for musl. The model and llama.cpp (about 320 MB), the encoders (555 MB), the
# speech model (1.0 GB) and ffmpeg (50 MB) are downloaded once into dist/.models.
set -euo pipefail
arch=${1:-$([ "$(uname -m)" = x86_64 ] && echo x64 || echo arm64)}
libc=${2:-gnu}
repo=$(cd "$(dirname "$0")/../../.." && pwd)
name="linux-$arch$([ "$libc" = musl ] && echo -musl || true)"
[ -f "$repo/dist/trove-$name.tar.gz" ] || { echo "no dist/trove-$name.tar.gz: run build-linux.sh $arch $libc first" >&2; exit 2; }
mkdir -p "$repo/dist/.models"
docker run --rm -i --platform "linux/$([ "$arch" = x64 ] && echo amd64 || echo arm64)" -e NAME="$name" \
  -v "$repo/dist:/dist:ro" -v "$repo/dist/.models:/models" -v "$repo/packages/core/evals/corpus/ngo:/corpus:ro" -v "$repo/packages/core/test-fixtures/sample-scan.pdf:/scan/sample-scan.pdf:ro" \
  $(for f in sample-picture.jpg sample-photo.jpg sample-speech.m4a sample-film.mp4; do echo "-v $repo/packages/core/test-fixtures/$f:/clips/$f:ro"; done) \
  "$([ "$libc" = musl ] && echo alpine:3.22 || echo debian:stable-slim)" sh -s <<'IN'
set -eu
# ffmpeg for glibc comes as a .tar.xz, which tar unpacks with xz.
if command -v apk >/dev/null; then apk add --no-cache libstdc++ libgcc findmnt >/dev/null
else apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq libgomp1 ca-certificates xz-utils >/dev/null 2>&1; fi
cd /tmp && tar -xzf "/dist/trove-$NAME.tar.gz" && "./$NAME/install.sh" >/dev/null
export PATH="$HOME/.local/bin:$PATH"
mkdir -p "$HOME/.local/share/trove" && ln -s /models "$HOME/.local/share/trove/models"
# Whatever fails, the daemon's log says why.
trap 's=$?; [ $s = 0 ] || tail -40 "$HOME/.local/share/trove/trove.log" 2>/dev/null || true' EXIT
trove add /corpus --name NGO >/dev/null
for _ in $(seq 1 300); do
  s=$(trove status 2>&1)
  if echo "$s" | grep -q "(ready)" && echo "$s" | grep -q "queued 0" && echo "$s" | grep -q "indexed 28 "; then break; fi
  sleep 2
done
trove status | head -2
fail=0
# The build with the panel puts it in the launcher, under Trove's icon.
if [ -f "/tmp/$NAME/trove-app" ]; then
  if grep -qx 'Icon=trove' "$HOME/.local/share/applications/trove.desktop" && [ -s "$HOME/.local/share/icons/hicolor/48x48/apps/trove.png" ]; then echo "ok    the launcher entry has its icon"
  else echo "FAIL  the launcher entry has no icon"; fail=1; fi
fi
# A query and the file that must come first.
check() {
  got=$(trove search "$1" --limit 1 2>&1 | grep -E '^1\. ' | cut -c4- || true)
  if [ "$got" = "$2" ]; then echo "ok    $1"; else echo "FAIL  $1: got '${got:-nothing}', wanted $2"; fail=1; fi
}
check "volunteer onboarding" volunteer-onboarding-checklist.md
check "literacy survey outcome halfway through the year" reading-assessment-oct-2026.md
check "newsletter to backers mid year" quarterly-update-q2.md
check "paying helpers back for out of pocket costs" scan_0164.txt
# A scanned page has no text of its own: it is found by what OCR read in it.
trove add /scan --name Scans >/dev/null
for _ in $(seq 1 90); do trove status 2>&1 | grep -q "indexed 29 .*queued 0" && break; sleep 2; done
check "neither genius nor taste" sample-scan.pdf
# Pictures, recordings and videos, with what is said written down: what each needs is fetched, then a picture is found
# by the text in it, another and a film by what they show, and a recording and the film by what is said.
for kind in pictures audio video transcripts; do trove config set $kind on >/dev/null || { echo "FAIL  config set $kind on"; fail=1; }; done
trove add /clips --name Clips >/dev/null || { echo "FAIL  add Clips"; fail=1; }
for _ in $(seq 1 450); do
  s=$(trove status 2>&1 || true)
  echo "$s" | grep -q "indexed 33 .*queued 0" && ! echo "$s" | grep -q "Downloading" && break
  sleep 2
done
trove status | head -4 || true
# Transcripts are written after the file is read: wait for the words said to be found by keyword alone.
for _ in $(seq 1 150); do trove search "Netherfield in Clips" --keyword --limit 3 2>&1 | grep -q "sample-speech.m4a" && break; sleep 2; done
check "neither genius nor taste in Clips" sample-picture.jpg
top() { trove search "$1" --limit "$2" 2>&1 | grep -E '^ ?[0-9]+\. ' | sed -E 's/^ ?[0-9]+\. //'; }
among() {
  q=$1 n=$2
  shift 2
  got=$(top "$q" "$n" || true)
  for want; do
    if echo "$got" | grep -qx "$want"; then echo "ok    $q: $want"; else echo "FAIL  $q: $want not in the first $n ($(echo $got))"; fail=1; fi
  done
}
# What a picture shows: a drawing of a sailboat at sunset is at 0.77 to these words against a floor of 0.68, and the
# other pictures and frames at most 0.56.
check "a sailboat at sunset in Clips" sample-photo.jpg
# What a frame shows: the film's first six seconds show a printed page, at 0.71 to these words against a floor of
# 0.68. The picture, two paragraphs at the top of a white page, is found by its text, above.
check "a page of printed text in Clips" sample-film.mp4
# What is said, by its sound and by the words written down.
among "caught in the rain on her way to Netherfield in Clips" 3 sample-speech.m4a sample-film.mp4
among "Netherfield in Clips" 3 sample-speech.m4a sample-film.mp4
# A film is found at a moment.
if trove search "caught in the rain in Clips" --json 2>&1 | grep -q '"second":'; then echo "ok    a moment of a film or recording"; else echo "FAIL  no hit carries a second"; fail=1; fi
trove mcp enable >/dev/null
tools=$(printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}' '{"jsonrpc":"2.0","method":"notifications/initialized"}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | timeout 5 trove mcp 2>/dev/null | tail -1 || true)
if echo "$tools" | grep -q '"name":"search"'; then echo "ok    mcp lists its tools"; else echo "FAIL  mcp did not list its tools"; fail=1; fi
trove stop >/dev/null
exit $fail
IN
