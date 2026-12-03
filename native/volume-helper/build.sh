#!/usr/bin/env bash
# Builds native/bin/volume-helper (volume identity and mount events). Needs swiftc from Command Line Tools.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../bin"
mkdir -p "$out"
swiftc -O "$here/main.swift" -o "$out/volume-helper"
echo "built $out/volume-helper"
