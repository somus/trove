#!/usr/bin/env bash
# Builds every native artifact into native/bin/ by running each component's build.sh.
# Safe to re-run: each step rebuilds its output in place. Stops at the first failure.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

for part in sqlite kernel ocr-helper volume-helper hotkey-helper; do
  script="$here/$part/build.sh"
  if [[ ! -f "$script" ]]; then
    echo "native/build.sh: missing $script" >&2
    exit 1
  fi
  echo "== $part"
  bash "$script" || { echo "native/build.sh: $part failed" >&2; exit 1; }
done

for f in libsqlite3-trove.dylib libtrove-kernel.dylib ocr-helper volume-helper trove-hotkey-helper; do
  [[ -x "$here/bin/$f" || -f "$here/bin/$f" ]] || { echo "native/build.sh: $f was not produced" >&2; exit 1; }
done
echo "native artifacts in $here/bin"
