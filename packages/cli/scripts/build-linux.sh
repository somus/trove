#!/usr/bin/env bash
# Builds `trove`, and for x64 glibc the panel `trove-app`, for Linux into dist/linux-<arch>[-musl] and a tarball of it.
#   build-linux.sh [x64|arm64] [gnu|musl]        default: x64 gnu
# Every build indexes folders as the macOS one does, without OCR. The musl one carries its own llama-server.
# The addons for Linux are not among this machine's packages, so they are fetched from the npm registry and shipped
# beside the binary in native/. Nearly all of the binary's size is Bun's runtime.
set -euo pipefail
arch=${1:-x64}
libc=${2:-gnu}
case "$arch-$libc" in x64-gnu | arm64-gnu | x64-musl | arm64-musl) ;; *) echo "usage: build-linux.sh [x64|arm64] [gnu|musl]" >&2; exit 2 ;; esac
repo=$(cd "$(dirname "$0")/../../.." && pwd)
name="linux-$arch$([ "$libc" = musl ] && echo -musl || true)"
out="$repo/dist/$name"
# The second argument is the package that depends on it, core unless given.
version() { (cd "$repo/packages/${2:-core}" && bun -e "console.log(require('$1/package.json').version)"); }
rm -rf "$out"
mkdir -p "$out/native"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Unpacks one npm package into $tmp/<label>.
fetch() {
  mkdir "$tmp/$1"
  (cd "$tmp/$1" && npm pack --silent "$2" >/dev/null)
  # bun.lock names the hash of every platform's addon, this machine's or not: what is fetched here must be that one.
  want=$(grep -F "\"$2\"" "$repo/bun.lock" | grep -o 'sha512-[A-Za-z0-9+/=]*' | head -1)
  got="sha512-$(openssl dgst -sha512 -binary "$tmp/$1"/*.tgz | base64 | tr -d '\n')"
  if [ -z "$want" ] || [ "$want" != "$got" ]; then
    echo "$2 is not the package bun.lock names (${want:-no hash there}, fetched $got)" >&2
    exit 1
  fi
  (cd "$tmp/$1" && tar -xzf ./*.tgz --strip-components 1)
}

fetch iroh "@number0/iroh-linux-$arch-$libc@$(version @number0/iroh)"
cp "$tmp"/iroh/*.node "$out/native/iroh.node"
# The addons are loaded from native/ (see src/compiled.ts), so none goes into the binary. They are named with a
# wildcard: on a Linux machine the addons of that machine are among its packages, and the compiler would put those
# in (116 MB of Xberg for the wrong C library, in a musl build made on glibc).
(cd "$repo/packages/cli" && bun build --compile --minify --target="bun-$name" src/compiled.ts \
  --external '@xberg-io/xberg-*' --external '@number0/iroh-*' --external '@parcel/watcher-*' --outfile "$out/trove")
fetch xberg "@xberg-io/xberg-linux-$arch-$libc@$(version @xberg-io/xberg)"
cp "$tmp"/xberg/*.node "$out/native/"
cp "$tmp"/xberg/*.so.* "$out/native/" 2>/dev/null || true
mkdir -p "$out/licenses"
cp "$tmp/xberg/LICENSE" "$out/licenses/xberg-LICENSE"
cp "$tmp/xberg/THIRD_PARTY_LICENSES.md" "$out/licenses/xberg-THIRD_PARTY_LICENSES.md"
echo "Icons in the app: Solar icon set (https://solar-icons.dev) by 480 Design, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)." > "$out/licenses/solar-icons-NOTICE"
# The models scanned pages are read with (PaddleOCR through Xberg), so nothing is fetched on the user's machine.
bash "$repo/packages/cli/scripts/fetch-ocr-models.sh" "$out/native/ocr-models"
echo "native/ocr-models: PaddleOCR PP-OCRv6 and PP-OCRv5 models from https://huggingface.co/xberg-io/paddleocr-onnx-models, Apache-2.0." > "$out/licenses/paddleocr-models-NOTICE"
fetch watcher "@parcel/watcher-linux-$arch-$([ "$libc" = gnu ] && echo glibc || echo musl)@$(version @parcel/watcher source-folder)"
cp "$tmp/watcher/watcher.node" "$out/native/watcher.node"
# The panel. Its toolkit is built for x64 with glibc only.
if [ "$arch-$libc" = x64-gnu ]; then
  (cd "$repo/apps/desktop" && bun build --compile --minify --target="bun-$name" src/entry-window.ts --outfile "$out/trove-app")
  fetch gpuix "@gpuix/native-linux-x64-gnu@$(cd "$repo/apps/desktop" && bun -e "console.log(require('@gpuix/native/package.json').version)")"
  cp "$tmp"/gpuix/*.node "$out/native/gpuix-native.node"
  mkdir "$out/icons"
  cp "$repo"/apps/desktop/assets/trove-*.png "$out/icons/"
fi
# llama.cpp publishes its server for glibc, which the daemon downloads when first asked to embed. For musl there is
# none, so one is built here in an Alpine container (or taken from TROVE_LLAMA_MUSL, a folder made by
# build-llama-musl.sh) and shipped in native/.
if [ "$libc" = musl ]; then
  tag=$(cd "$repo/packages/core" && bun -e "console.log((await import('./src/embed/model.ts')).LLAMA_TAG)")
  if [ -z "${TROVE_LLAMA_MUSL:-}" ]; then
    mkdir "$tmp/llama"
    docker run --rm --platform "linux/$([ "$arch" = x64 ] && echo amd64 || echo arm64)" -e OWNER="$(id -u):$(id -g)" -v "$tmp/llama:/out" \
      -v "$repo/packages/cli/scripts/build-llama-musl.sh:/build.sh:ro" alpine:3.22 sh /build.sh "$tag" >/dev/null
    TROVE_LLAMA_MUSL="$tmp/llama/llama-$tag"
  fi
  cp -a "$TROVE_LLAMA_MUSL" "$out/native/llama-$tag"
  cp "$out/native/llama-$tag/LICENSE" "$out/licenses/llama.cpp-LICENSE"
fi
cp "$repo/LICENSE" "$out/LICENSE"
cp "$repo/packages/cli/scripts/install-linux.sh" "$out/install.sh"
tar -czf "$repo/dist/trove-$name.tar.gz" -C "$repo/dist" "$name"
du -sh "$out"/trove* "$out/native" "$repo/dist/trove-$name.tar.gz"
