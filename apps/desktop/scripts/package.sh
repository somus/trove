#!/bin/sh
# Builds the native artifacts, the compiled UI binary and the compiled `trove` CLI/daemon, then assembles
# apps/desktop/dist/Trove.app by hand (no Xcode). Unsigned apart from the linker's ad-hoc signatures, unless
# TROVE_SIGN_IDENTITY names a code signing identity (see `security find-identity -v -p codesigning`).
# The embedding model and llama-server are not bundled: the daemon downloads them on first run.
# Layout: see apps/desktop/README.md.
set -eu
desktop="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$desktop/../.." && pwd)"
app="$desktop/dist/Trove.app"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$desktop/package.json")"

bash "$repo/native/build.sh"
mkdir -p "$desktop/dist"
(cd "$desktop" && bun build --compile --minify src/entry.ts --outfile dist/trove-app)
# Xberg's addon needs its sibling dylibs, so it stays external and ships in native/ (see packages/cli/src/compiled.ts).
(cd "$repo/packages/cli" && bun build --compile --minify src/compiled.ts --external @xberg-io/xberg-darwin-arm64 --outfile "$desktop/dist/trove")

# Package directories of the native addons, resolved the way the runtime resolves them.
resolve_pkg() {
  (cd "$repo/packages/core" && bun -e "
    const from = require.resolve('$1/package.json')
    console.log(require('path').dirname(require.resolve('$2/package.json', { paths: [from] })))")
}
xberg="$(resolve_pkg @xberg-io/xberg @xberg-io/xberg-darwin-arm64)"
watcher="$(resolve_pkg @parcel/watcher @parcel/watcher-darwin-arm64)"

rm -rf "$app"
macos="$app/Contents/MacOS"
mkdir -p "$macos/native" "$app/Contents/Resources/licenses"
cp "$desktop/dist/trove-app" "$macos/trove-app"
cp "$desktop/dist/trove" "$macos/trove"
# nativeDir() in @trove/core resolves `native/` next to the executable; both binaries share it.
for f in libsqlite3-trove.dylib libtrove-kernel.dylib ocr-helper volume-helper trove-hotkey-helper; do
  cp "$repo/native/bin/$f" "$macos/native/$f"
done
cp "$watcher/watcher.node" "$macos/native/watcher.node"
for f in xberg-node.darwin-arm64.node libonnxruntime.1.dylib libheif.1.dylib libde265.0.dylib libaom.3.dylib; do
  cp "$xberg/$f" "$macos/native/$f"
done
# libheif and libde265 are LGPL-3.0 and ship as separate, replaceable dylibs with their licence texts.
cp "$xberg/LICENSE" "$app/Contents/Resources/licenses/xberg-LICENSE"
cp "$xberg/THIRD_PARTY_LICENSES.md" "$app/Contents/Resources/licenses/xberg-THIRD_PARTY_LICENSES.md"
cp "$repo/LICENSE" "$app/Contents/Resources/licenses/trove-LICENSE"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Trove</string>
  <key>CFBundleDisplayName</key><string>Trove</string>
  <key>CFBundleIdentifier</key><string>dev.trove.desktop</string>
  <key>CFBundleExecutable</key><string>trove-app</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppleEventsUsageDescription</key><string>Trove asks QuickTime Player to open a recording at the moment that matched your search.</string>
</dict>
</plist>
PLIST

plutil -lint "$app/Contents/Info.plist"

if [ -n "${TROVE_SIGN_IDENTITY:-}" ]; then
  # Inside out: the helpers and libraries, then the CLI, then the bundle, which seals the rest.
  for f in "$macos"/native/* "$macos/trove"; do
    # ONNX Runtime comes signed by its maker, with a timestamp codesign rejects when it signs over it.
    codesign --remove-signature "$f" 2>/dev/null || true
    # The helper keeps the name native/ocr-helper/build.sh signs it with: the system keeps its models under it.
    id=(); [ "$(basename "$f")" = ocr-helper ] && id=(--identifier dev.trove.ocr-helper)
    codesign --force --timestamp=none --sign "$TROVE_SIGN_IDENTITY" ${id[@]+"${id[@]}"} "$f"
  done
  codesign --force --timestamp=none --sign "$TROVE_SIGN_IDENTITY" "$app"
  codesign --verify --strict "$app"
fi
du -sh "$app" "$macos/trove-app" "$macos/trove" "$macos/native"
