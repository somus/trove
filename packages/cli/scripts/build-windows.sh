#!/usr/bin/env bash
# Builds `trove.exe` and the panel `trove-app.exe` for Windows (x64) into dist/windows-x64 and a zip of it. Runs on any machine: the addons for
# Windows are fetched from the npm registry and shipped beside the binary in native/, as build-linux.sh does.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
name=windows-x64
out="$repo/dist/$name"
# The second argument is the package that depends on it, core unless given.
version() { (cd "$repo/packages/${2:-core}" && bun -e "console.log(require('$1/package.json').version)"); }
rm -rf "$out" "$repo/dist/trove-$name.zip"
mkdir -p "$out/native" "$out/licenses"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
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

# Bun writes an icon into a program only when it compiles on Windows, which is where a release is built. The Start
# menu shortcut shows the icon of the program it opens.
icon=()
case "$(uname -s)" in MINGW* | MSYS* | CYGWIN*) icon=(--windows-icon="$(cygpath -w "$repo/apps/desktop/assets/trove.ico")") ;; esac
# No addon goes into the binary: see build-linux.sh.
(cd "$repo/packages/cli" && bun build --compile --minify --target=bun-windows-x64 ${icon[@]+"${icon[@]}"} src/compiled.ts \
  --external '@xberg-io/xberg-*' --external '@number0/iroh-*' --external '@parcel/watcher-*' --outfile "$out/trove.exe")
fetch iroh "@number0/iroh-win32-x64-msvc@$(version @number0/iroh)"
cp "$tmp"/iroh/*.node "$out/native/iroh.node"
fetch xberg "@xberg-io/xberg-win32-x64-msvc@$(version @xberg-io/xberg)"
cp "$tmp"/xberg/*.node "$out/native/"
cp "$tmp"/xberg/*.dll "$out/native/" 2>/dev/null || true
cp "$tmp/xberg/LICENSE" "$out/licenses/xberg-LICENSE"
cp "$tmp/xberg/THIRD_PARTY_LICENSES.md" "$out/licenses/xberg-THIRD_PARTY_LICENSES.md"
echo "Icons in the app: Solar icon set (https://solar-icons.dev) by 480 Design, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)." > "$out/licenses/solar-icons-NOTICE"
# The models scanned pages are read with (PaddleOCR through Xberg), so nothing is fetched on the user's machine.
bash "$repo/packages/cli/scripts/fetch-ocr-models.sh" "$out/native/ocr-models"
echo "native/ocr-models: PaddleOCR PP-OCRv6 and PP-OCRv5 models from https://huggingface.co/xberg-io/paddleocr-onnx-models, Apache-2.0." > "$out/licenses/paddleocr-models-NOTICE"
fetch watcher "@parcel/watcher-win32-x64@$(version @parcel/watcher source-folder)"
cp "$tmp/watcher/watcher.node" "$out/native/watcher.node"
# The panel, with no console window of its own.
(cd "$repo/apps/desktop" && bun build --compile --minify --target=bun-windows-x64 --windows-hide-console ${icon[@]+"${icon[@]}"} src/entry-window.ts --outfile "$out/trove-app.exe")
fetch gpuix "@gpuix/native-win32-x64-msvc@$(cd "$repo/apps/desktop" && bun -e "console.log(require('@gpuix/native/package.json').version)")"
cp "$tmp"/gpuix/*.node "$out/native/gpuix-native.node"
# Trove's own two programs, when the build has the certificate: the addons are other projects' and stay as they came.
if [ -n "${TROVE_CERTUM_OTP_SEED:-}" ]; then bash "$repo/packages/cli/scripts/sign-windows.sh" "$out/trove.exe" "$out/trove-app.exe"; fi
cp "$repo/LICENSE" "$out/LICENSE"
cp "$repo/packages/cli/scripts/install-windows.ps1" "$out/install.ps1"
if command -v zip >/dev/null; then (cd "$repo/dist" && zip -qr "trove-$name.zip" "$name")
# Git Bash has no zip, and its tar writes no zips: the tar that comes with Windows does.
else (cd "$repo/dist" && "$(cygpath "$SYSTEMROOT")/System32/tar.exe" -a -cf "trove-$name.zip" "$name"); fi
du -sh "$out/trove.exe" "$out/trove-app.exe" "$out/native" "$repo/dist/trove-$name.zip"
