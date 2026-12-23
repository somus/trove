#!/usr/bin/env bash
# Signs Windows executables with the code signing certificate Certum holds in SimplySign, and timestamps them so the
# signature outlasts the certificate. Usage: sign-windows.sh <file>...
#
# TROVE_CERTUM_EMAIL is the Certum account and TROVE_CERTUM_OTP_SEED the secret of the otpauth:// link SimplySign was
# set up with. Whoever holds both can sign as the maintainer. Needs Java 17 or later.
set -euo pipefail
: "${TROVE_CERTUM_EMAIL:?no TROVE_CERTUM_EMAIL}" "${TROVE_CERTUM_OTP_SEED:?no TROVE_CERTUM_OTP_SEED}"
version=7.7
sha256=61045bff112a523422fc0a8aa90b45c3606666608ad07b180809adc25dea4db1
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/jsign.jar" "https://github.com/ebourg/jsign/releases/download/$version/jsign-$version.jar"
echo "$sha256  $tmp/jsign.jar" | sha256sum -c - >/dev/null
# Certum takes a one-time password once, so every file is signed in one run, under one login. The password is read from
# the environment, where no other process sees it.
TROVE_CERTUM_STOREPASS="$TROVE_CERTUM_EMAIL|$TROVE_CERTUM_OTP_SEED" java -jar "$tmp/jsign.jar" \
  --storetype CERTUMCLOUD --storepass env:TROVE_CERTUM_STOREPASS \
  --tsaurl http://time.certum.pl --tsmode RFC3161 "$@"
