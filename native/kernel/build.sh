#!/usr/bin/env bash
# Builds native/bin/libtrove-kernel.dylib: the Hamming scan used by the in-memory binary index (bun:ffi).
# ARCHS="arm64 x86_64" builds a universal dylib; the default is the host architecture.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(cd "$HERE/../.." && pwd)/native/bin"
mkdir -p "$OUT"

ARCH_FLAGS=()
for a in ${ARCHS:-$(uname -m)}; do ARCH_FLAGS+=(-arch "$a"); done

clang -dynamiclib -O3 "${ARCH_FLAGS[@]}" -mmacosx-version-min=12.0 "$HERE/kernel.c" \
  -install_name @rpath/libtrove-kernel.dylib -o "$OUT/libtrove-kernel.dylib"

echo "built $OUT/libtrove-kernel.dylib"
