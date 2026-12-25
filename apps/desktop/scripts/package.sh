#!/bin/sh
# Builds the native artifacts, the compiled UI binary and the compiled `trove` CLI/daemon, then assembles
# apps/desktop/dist/Trove.app by hand (no Xcode). Unsigned apart from the linker's ad-hoc signatures, unless
# TROVE_SIGN_IDENTITY names a code signing identity (see `security find-identity -v -p codesigning`). A
# "Developer ID Application" identity signs for notarisation, which scripts/notarize.sh then asks for: with the
# hardened runtime, a timestamp, and the entitlements of scripts/entitlements.plist on the two Bun programs.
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
# So does iroh's, and the toolkit's for the UI: an addon built into a binary is written to the folder for temporary
# files before it is loaded, and a notarised program may only load libraries signed as it is.
(cd "$repo/packages/cli" && bun build --compile --minify src/compiled.ts --external @xberg-io/xberg-darwin-arm64 --external '@number0/iroh-*' --outfile "$desktop/dist/trove")

# Package directories of the native addons, resolved the way the runtime resolves them.
resolve_pkg() {
  (cd "$repo/packages/${3:-core}" && bun -e "
    const from = require.resolve('$1/package.json')
    console.log(require('path').dirname(require.resolve('$2/package.json', { paths: [from] })))")
}
xberg="$(resolve_pkg @xberg-io/xberg @xberg-io/xberg-darwin-arm64)"
watcher="$(resolve_pkg @parcel/watcher @parcel/watcher-darwin-arm64 source-folder)"
iroh="$(resolve_pkg @number0/iroh @number0/iroh-darwin-arm64)"
gpuix="$(cd "$desktop" && bun -e "console.log(require('path').dirname(require.resolve('@gpuix/native-darwin-arm64/package.json')))")"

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
# Named as packages/core/src/p2p/node.ts and src/entry.ts look for them.
cp "$iroh"/*.node "$macos/native/iroh.node"
cp "$gpuix"/*.node "$macos/native/gpuix-native.node"
for f in xberg-node.darwin-arm64.node libonnxruntime.1.dylib libheif.1.dylib libde265.0.dylib libaom.3.dylib; do
  cp "$xberg/$f" "$macos/native/$f"
done
# libheif and libde265 are LGPL-3.0 and ship as separate, replaceable dylibs with their licence texts.
cp "$xberg/LICENSE" "$app/Contents/Resources/licenses/xberg-LICENSE"
cp "$xberg/THIRD_PARTY_LICENSES.md" "$app/Contents/Resources/licenses/xberg-THIRD_PARTY_LICENSES.md"
cp "$repo/LICENSE" "$app/Contents/Resources/licenses/trove-LICENSE"
echo "Icons in the app: Solar icon set (https://solar-icons.dev) by 480 Design, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)." > "$app/Contents/Resources/licenses/solar-icons-NOTICE"
cp "$desktop/assets/Trove.icns" "$app/Contents/Resources/Trove.icns"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Trove</string>
  <key>CFBundleDisplayName</key><string>Trove</string>
  <key>CFBundleIdentifier</key><string>dev.trove.desktop</string>
  <key>CFBundleExecutable</key><string>trove-app</string>
  <key>CFBundleIconFile</key><string>Trove</string>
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
  # What Apple's notary asks of every program and library in the app. Only an identity Apple gave can sign so:
  # under the hardened runtime a program loads the libraries of its own team alone, and a signature made for
  # nobody, or with a certificate made on this Mac, names no team.
  hardened=(--timestamp=none)
  case "$TROVE_SIGN_IDENTITY" in "Developer ID Application:"*) hardened=(--timestamp --options runtime) ;; esac
  # Inside out: the helpers and libraries, then the CLI, then the bundle, which signs trove-app and seals the rest.
  for f in "$macos"/native/* "$macos/trove"; do
    # ONNX Runtime comes signed by its maker, with a timestamp codesign rejects when it signs over it.
    codesign --remove-signature "$f" 2>/dev/null || true
    more=()
    # The helper keeps the name native/ocr-helper/build.sh signs it with: the system keeps its models under it.
    [ "$(basename "$f")" = ocr-helper ] && more=(--identifier dev.trove.ocr-helper)
    # Bun makes machine code as it runs, which the hardened runtime refuses a program that does not ask for it.
    [ "$f" = "$macos/trove" ] && [ "${hardened[0]}" = --timestamp ] && more=(--entitlements "$desktop/scripts/entitlements.plist")
    codesign --force "${hardened[@]}" --sign "$TROVE_SIGN_IDENTITY" ${more[@]+"${more[@]}"} "$f"
  done
  # The bundle's signature is that of its main program, trove-app, which is the other Bun program.
  more=(); [ "${hardened[0]}" = --timestamp ] && more=(--entitlements "$desktop/scripts/entitlements.plist")
  codesign --force "${hardened[@]}" --sign "$TROVE_SIGN_IDENTITY" ${more[@]+"${more[@]}"} "$app"
  codesign --verify --strict --deep "$app"
fi
du -sh "$app" "$macos/trove-app" "$macos/trove" "$macos/native"
