#!/usr/bin/env bash
# Builds native/bin/ocr-helper (Apple Vision OCR of PDF pages). Needs swiftc from Command Line Tools.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../bin"
mkdir -p "$out"
swiftc -O "$here/main.swift" -o "$out/ocr-helper"
echo "built $out/ocr-helper"
