#!/usr/bin/env bash
# Which jobs a change needs, from the files it touches, read one per line from standard input. Prints
# `linux=`, `mac=` and `desktop=` lines, each true or false.
#
# - Markdown, docs/ and the pictures of the app need nothing run.
# - apps/desktop alone needs the app's tests alone: nothing in the engine reads it.
# - Anything else may change what the engine does, which the app's tests run on too, so everything runs.
set -euo pipefail

linux=false mac=false desktop=false
while IFS= read -r file; do
  [ -n "$file" ] || continue
  case "$file" in
    *.md | docs/* | LICENSE | apps/desktop/screenshots/*) ;;
    apps/desktop/*) desktop=true ;;
    *) linux=true mac=true desktop=true ;;
  esac
done
printf 'linux=%s\nmac=%s\ndesktop=%s\n' "$linux" "$mac" "$desktop"
