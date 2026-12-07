#!/usr/bin/env bash
# Builds native/bin/ocr-helper (Apple Vision OCR of PDF pages). Needs swiftc from Command Line Tools.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../bin"
mkdir -p "$out"
swiftc -O "$here/main.swift" -o "$out/ocr-helper"
# The system keeps the models it makes ready for reading text under the name the helper is signed with, and makes
# them again, which takes minutes, for a helper signed with another. Left to the linker or to codesign the name
# differs from build to build, so two builds on one machine each threw out the other's (apps/desktop/scripts/package.sh
# signs with the same name).
codesign --force --sign - --identifier dev.trove.ocr-helper "$out/ocr-helper"
echo "built $out/ocr-helper"
