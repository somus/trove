#!/usr/bin/env bash
# On Windows (Git Bash): installs dist/trove-windows-x64.zip with its installer, indexes the fictional corpus of the
# evals, and checks a search by word, three by meaning, a scanned page read by OCR and the MCP tool list, as
# test-linux.sh does in a container.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(mktemp -d)
# The tar that comes with Windows reads zips. Git Bash has no unzip of its own, and the runners stopped having one.
(cd "$work" && /c/Windows/System32/tar.exe -xf "$(cygpath -w "$repo/dist/trove-windows-x64.zip")")
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$work/windows-x64/install.ps1")"
trove="$(cygpath "$LOCALAPPDATA")/Programs/trove/trove.exe"
export TROVE_DATA_DIR="$(cygpath -w "$work/data")"
# Models, llama.cpp and ffmpeg fetched earlier in CI (and cached) are put where the daemon looks: linked, or copied
# where the two folders are on different drives.
if [ -n "${TROVE_CI_MODELS:-}" ] && [ -d "$TROVE_CI_MODELS" ]; then
  mkdir -p "$work/data"
  models=$(cygpath -u "$TROVE_CI_MODELS")
  cp -rl "$models" "$work/data/models" 2>/dev/null || { rm -rf "$work/data/models"; cp -r "$models" "$work/data/models"; }
fi
# Whatever fails, the daemon's log says why.
trap 's=$?; [ $s = 0 ] || tail -40 "$work/data/trove.log" 2>/dev/null || true' EXIT
"$trove" add "$(cygpath -w "$repo/packages/core/evals/corpus/ngo")" --name NGO
for _ in $(seq 1 300); do
  s=$("$trove" status 2>&1 || true)
  if echo "$s" | grep -q "(ready)" && echo "$s" | grep -q "queued 0" && echo "$s" | grep -q "indexed 28 "; then break; fi
  sleep 2
done
"$trove" status | head -2
"$trove" sources
fail=0
# Both programs carry the icon: the largest picture in trove.ico is in each of them, byte for byte.
for exe in trove.exe trove-app.exe; do
  if ICO="$(cygpath -w "$repo/apps/desktop/assets/trove.ico")" EXE="$(cygpath -w "$(dirname "$trove")/$exe")" bun -e '
    const fs = require("fs"), ico = fs.readFileSync(process.env.ICO), last = 6 + (ico.readUInt16LE(4) - 1) * 16
    const at = ico.readUInt32LE(last + 12)
    process.exit(fs.readFileSync(process.env.EXE).includes(ico.subarray(at, at + ico.readUInt32LE(last + 8))) ? 0 : 1)'
  then echo "ok    $exe has the icon"; else echo "FAIL  $exe has no icon"; fail=1; fi
done
check() {
  got=$("$trove" search "$1" --limit 1 2>&1 | grep -E '^1\. ' | cut -c4- | tr -d '\r' || true)
  if [ "$got" = "$2" ]; then echo "ok    $1"; else echo "FAIL  $1: got '${got:-nothing}', wanted $2"; fail=1; fi
}
check "volunteer onboarding" volunteer-onboarding-checklist.md
check "literacy survey outcome halfway through the year" reading-assessment-oct-2026.md
check "newsletter to backers mid year" quarterly-update-q2.md
check "paying helpers back for out of pocket costs" scan_0164.txt
# A scanned page has no text of its own: it is found by what OCR read in it.
mkdir "$work/scan" && cp "$repo/packages/core/test-fixtures/sample-scan.pdf" "$work/scan/"
"$trove" add "$(cygpath -w "$work/scan")" --name Scans >/dev/null
for _ in $(seq 1 90); do "$trove" status 2>&1 | grep -q "indexed 29 .*queued 0" && break; sleep 2; done
check "neither genius nor taste" sample-scan.pdf
# Pictures, recordings and videos, with what is said written down: what each needs is fetched (or was put in place
# above), then a picture is found by the text in it, another and a film by what they show, and a recording and the
# film by what is said.
for kind in pictures audio video transcripts; do "$trove" config set $kind on >/dev/null || { echo "FAIL  config set $kind on"; fail=1; }; done
mkdir "$work/clips"
cp "$repo/packages/core/test-fixtures/"{sample-picture.jpg,sample-photo.jpg,sample-speech.m4a,sample-film.mp4} "$work/clips/"
"$trove" add "$(cygpath -w "$work/clips")" --name Clips >/dev/null || { echo "FAIL  add Clips"; fail=1; }
for _ in $(seq 1 450); do
  s=$("$trove" status 2>&1 || true)
  echo "$s" | grep -q "indexed 33 .*queued 0" && ! echo "$s" | grep -q "Downloading" && break
  sleep 2
done
"$trove" status | head -4 || true
# Transcripts are written after the file is read: wait for the words said to be found by keyword alone.
for _ in $(seq 1 150); do "$trove" search "Netherfield in Clips" --keyword --limit 3 2>&1 | grep -q "sample-speech.m4a" && break; sleep 2; done
check "neither genius nor taste in Clips" sample-picture.jpg
top() { "$trove" search "$1" --limit "$2" 2>&1 | grep -E '^ ?[0-9]+\. ' | sed -E 's/^ ?[0-9]+\. //' | tr -d '\r'; }
among() {
  got=$(top "$1" "$2" || true)
  for want in "${@:3}"; do
    if echo "$got" | grep -qx "$want"; then echo "ok    $1: $want"; else echo "FAIL  $1: $want not in the first $2 ($(echo $got))"; fail=1; fi
  done
}
# What a picture shows: a drawing of a sailboat at sunset is at 0.77 to these words against a floor of 0.68, decoded by
# ffmpeg or by the Mac's helper, and the other pictures and frames at most 0.56.
check "a sailboat at sunset in Clips" sample-photo.jpg
# What a frame shows: the film's first six seconds show a printed page, at 0.71 to these words against a floor of
# 0.68 (macOS and Linux alike). The picture, two paragraphs at the top of a white page, is at 0.62 to them and at
# most 0.65 to twelve other descriptions of it: it is found by its text, above.
check "a page of printed text in Clips" sample-film.mp4
# What is said, by its sound and by the words written down.
among "caught in the rain on her way to Netherfield in Clips" 3 sample-speech.m4a sample-film.mp4
among "Netherfield in Clips" 3 sample-speech.m4a sample-film.mp4
# A film is found at a moment.
if "$trove" search "caught in the rain in Clips" --json 2>&1 | grep -q '"second":'; then echo "ok    a moment of a film or recording"; else echo "FAIL  no hit carries a second"; fail=1; fi
"$trove" mcp enable >/dev/null
tools=$(printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}' '{"jsonrpc":"2.0","method":"notifications/initialized"}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | timeout 10 "$trove" mcp 2>/dev/null | tail -1 || true)
if echo "$tools" | grep -q '"name":"search"'; then echo "ok    mcp lists its tools"; else echo "FAIL  mcp did not list its tools"; fail=1; fi
"$trove" stop >/dev/null || true
# Starting at sign-in: on after a first install, turned off by a command, left off by an update, and turned on again.
starts() { if reg.exe query 'HKCU\Software\Microsoft\Windows\CurrentVersion\Run' //v trove >/dev/null 2>&1; then echo on; else echo off; fi; }
said() { if [ "$(starts)" = "$2" ]; then echo "ok    $1"; else echo "FAIL  $1: starting at sign-in is $(starts)"; fail=1; fi; }
said "a first install starts the daemon at sign-in" on
"$trove" config set startAtLogin off >/dev/null
said "trove config set startAtLogin off turns it off" off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$work/windows-x64/install.ps1")" >/dev/null
said "an update leaves it off" off
"$trove" config set startAtLogin on >/dev/null
said "trove config set startAtLogin on turns it on" on
"$trove" stop >/dev/null 2>&1 || true
exit $fail
