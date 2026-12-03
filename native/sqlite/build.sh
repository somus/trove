#!/usr/bin/env bash
# Builds native/bin/libsqlite3-trove.dylib: the app-private SQLite that bun:sqlite loads through
# Database.setCustomSQLite(). SQLite 3.54.1 amalgamation with FTS5. No sqlite-vec: vectors live in plain
# BLOB tables, the Hamming scan runs in native/kernel and the int8 rescore runs in TypeScript.
#
# Source: the official amalgamation, cached in .vendor/dl (or $TROVE_VENDOR_DIR/dl) and checksum-verified.
# ARCHS="arm64 x86_64" builds a universal dylib; the default is the host architecture.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

VERSION=3540100
URL="https://www.sqlite.org/2026/sqlite-amalgamation-$VERSION.zip"
# sqlite.org publishes SHA3-256 92281c86e2957f9b9305890f9ac04204caa7b677cc868dc326d942689df28e30
# for this file; this is the SHA-256 of the same bytes, checkable with the stock shasum.
SHA256=0a9c8e34352dad46006aa82836d5383bff9dc6bc9ce5a60553c05aa30e6ad1f9

DL="${TROVE_VENDOR_DIR:-$ROOT/.vendor}/dl"
OUT="$ROOT/native/bin"
ZIP="$DL/sqlite-amalgamation-$VERSION.zip"
mkdir -p "$DL" "$OUT"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [[ ! -f "$ZIP" ]]; then
  curl -fsSL --retry 3 -o "$WORK/src.zip" "$URL"
  echo "$SHA256  $WORK/src.zip" | shasum -a 256 -c - >/dev/null
  mv "$WORK/src.zip" "$ZIP"
fi
echo "$SHA256  $ZIP" | shasum -a 256 -c - >/dev/null || { echo "checksum mismatch: $ZIP" >&2; exit 1; }
unzip -q "$ZIP" -d "$WORK"
SRC="$WORK/sqlite-amalgamation-$VERSION"

ARCH_FLAGS=()
for a in ${ARCHS:-$(uname -m)}; do ARCH_FLAGS+=(-arch "$a"); done

clang -dynamiclib -O2 "${ARCH_FLAGS[@]}" -mmacosx-version-min=12.0 \
  -DSQLITE_ENABLE_FTS5 \
  -DSQLITE_DQS=0 \
  -DSQLITE_THREADSAFE=1 \
  -DSQLITE_DEFAULT_MEMSTATUS=0 \
  -DSQLITE_DEFAULT_WAL_SYNCHRONOUS=1 \
  -DSQLITE_LIKE_DOESNT_MATCH_BLOBS \
  -DSQLITE_ENABLE_MATH_FUNCTIONS \
  -DSQLITE_ENABLE_COLUMN_METADATA \
  -DSQLITE_ENABLE_DBSTAT_VTAB \
  -DSQLITE_MAX_EXPR_DEPTH=0 \
  -I"$SRC" "$SRC/sqlite3.c" \
  -install_name @rpath/libsqlite3-trove.dylib -o "$OUT/libsqlite3-trove.dylib"

echo "built $OUT/libsqlite3-trove.dylib"
