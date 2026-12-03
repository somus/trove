#!/bin/sh
# Builds the Swift hotkey helper with the Command Line Tools swiftc (no Xcode project).
# Output: native/bin/trove-hotkey-helper, found at run time through nativePath().
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
out="$(dirname "$here")/bin"
mkdir -p "$out"
swiftc -O -swift-version 5 \
  -target arm64-apple-macos13.0 \
  -framework AppKit -framework Carbon \
  "$here/main.swift" -o "$out/trove-hotkey-helper"
echo "built $out/trove-hotkey-helper"
