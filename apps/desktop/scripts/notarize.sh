#!/usr/bin/env bash
# Has Apple's notary pass dist/Trove.app, as package.sh signed it with a Developer ID, and makes the disk image a
# release offers: dist/Trove-macos-arm64.dmg. The app is passed first and carries its ticket, so the copy an update
# unpacks from the zip opens without asking Apple; the image is made from that app, then passed and given its own.
#   TROVE_SIGN_IDENTITY   the "Developer ID Application: ..." identity the app was signed with
#   APPLE_API_KEY_PATH    an App Store Connect API key, as the .p8 file Apple gave
#   APPLE_API_KEY_ID      its key ID
#   APPLE_API_ISSUER      the issuer ID of the team
#   TROVE_NOTARY_WAIT     how long to wait for the notary's answer to each of the two; default 60m
set -euo pipefail
desktop="$(cd "$(dirname "$0")/.." && pwd)"
app="$desktop/dist/Trove.app"
dmg="$desktop/dist/Trove-macos-arm64.dmg"
: "${TROVE_SIGN_IDENTITY:?}" "${APPLE_API_KEY_PATH:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Waits for the notary's answer, for as long as TROVE_NOTARY_WAIT (an hour). A team's first submissions can stay
# with Apple for hours; the job would hold a runner until it was ended, and say nothing of which submission it was.
# One that is not "Accepted" prints what the notary found and stops.
notary=(--key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
limit="${TROVE_NOTARY_WAIT:-60m}"
notarize() {
  local id status
  xcrun notarytool submit "$1" "${notary[@]}" --output-format json > "$work/answer.json"
  id="$(plutil -extract id raw -o - "$work/answer.json")"
  echo "$(basename "$1") is submission $id"
  xcrun notarytool wait "$id" "${notary[@]}" --timeout "$limit" > /dev/null || true
  xcrun notarytool info "$id" "${notary[@]}" --output-format json > "$work/answer.json"
  cat "$work/answer.json"
  status="$(plutil -extract status raw -o - "$work/answer.json")"
  case "$status" in
    Accepted) ;;
    Invalid | Rejected)
      xcrun notarytool log "$id" "${notary[@]}" >&2 || true
      echo "the notary did not accept $(basename "$1")" >&2
      exit 1
      ;;
    *)
      echo "the notary has not answered for $(basename "$1") in $limit. Submission $id goes on at Apple: see it with 'xcrun notarytool info $id', and run the release again once it is accepted" >&2
      exit 1
      ;;
  esac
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
