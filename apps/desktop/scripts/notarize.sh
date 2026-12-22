#!/usr/bin/env bash
# Has Apple's notary pass dist/Trove.app, as package.sh signed it with a Developer ID, and makes the disk image a
# release offers: dist/Trove-macos-arm64.dmg. The app is passed first and carries its ticket, so the copy an update
# unpacks from the zip opens without asking Apple; the image is made from that app, then passed and given its own.
#   TROVE_SIGN_IDENTITY   the "Developer ID Application: ..." identity the app was signed with
#   APPLE_API_KEY_PATH    an App Store Connect API key, as the .p8 file Apple gave
#   APPLE_API_KEY_ID      its key ID
#   APPLE_API_ISSUER      the issuer ID of the team
set -euo pipefail
desktop="$(cd "$(dirname "$0")/.." && pwd)"
app="$desktop/dist/Trove.app"
dmg="$desktop/dist/Trove-macos-arm64.dmg"
: "${TROVE_SIGN_IDENTITY:?}" "${APPLE_API_KEY_PATH:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Waits for the notary's answer. One that is not "Accepted" prints what the notary found and stops.
notarize() {
  local id
  xcrun notarytool submit "$1" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait --output-format json > "$work/answer.json" || true
  cat "$work/answer.json"
  id="$(plutil -extract id raw -o - "$work/answer.json")"
  if [ "$(plutil -extract status raw -o - "$work/answer.json")" != Accepted ]; then
    xcrun notarytool log "$id" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" >&2 || true
    echo "the notary did not accept $(basename "$1")" >&2
    exit 1
  fi
}

# The notary takes an archive, not a folder. A ticket is attached to the app itself: a zip can carry none.
ditto -c -k --keepParent "$app" "$work/Trove.zip"
notarize "$work/Trove.zip"
xcrun stapler staple "$app"

# The image holds the app and a link to Applications to drag it onto.
mkdir "$work/image"
ditto "$app" "$work/image/Trove.app"
ln -s /Applications "$work/image/Applications"
rm -f "$dmg"
hdiutil create -volname Trove -srcfolder "$work/image" -fs HFS+ -format UDZO -ov "$dmg"
codesign --force --timestamp --sign "$TROVE_SIGN_IDENTITY" "$dmg"
notarize "$dmg"
xcrun stapler staple "$dmg"

# What a Mac that downloads them will decide.
xcrun stapler validate "$app"
xcrun stapler validate "$dmg"
spctl --assess --type execute --verbose=2 "$app"
spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
