#!/usr/bin/env bash
# Does a Trove that learns of a newer release install it by itself? Builds this checkout once more as version 0.0.1,
# installs that the way a user would, and gives it this checkout's own archive as the latest release (through
# serve-release.ts, which stands in for GitHub). It passes when the daemon runs again as this checkout's version
# without a command having been given. On macOS a panel opened by hand runs meanwhile and must come back as the new
# one. On Windows and Linux, where an open panel holds an update back, the panel is opened for an update that is asked
# for after.
#   test-update.sh        after build-linux.sh (x64 or arm64, glibc), build-windows.sh, or `bun run package` on macOS
# It installs over the Trove of the user it runs as and removes it at the end, so it only runs where CI is set.
# Linux needs the systemd of a user session: the daemon is its service there, which is what an update has to survive.
# Where the build has the panel (x64, glibc) it also needs a display, which xvfb-run gives a machine without a desktop.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
[ -n "${CI:-}" ] || { echo "this replaces and then removes the Trove installed for this user: run it in CI, or with CI=1 on a machine without one" >&2; exit 2; }
version=$(sed -n "s/^export const VERSION = '\(.*\)'$/\1/p" "$repo/packages/core/src/version.ts")
arch=$([ "$(uname -m)" = x86_64 ] && echo x64 || echo arm64)
case "$(uname -s)" in
Darwin) os=mac asset=Trove-macos-arm64.zip ;;
Linux) os=linux asset=trove-linux-$arch.tar.gz ;;
MINGW*) os=windows asset=trove-windows-x64.zip ;;
*) echo "no update test for $(uname -s)" >&2; exit 2 ;;
esac
# A short path: the daemon's socket is in the data folder on macOS, and a socket's path is at most 104 bytes.
work=$(mktemp -d /tmp/trove-up.XXXXXX)
# As the system names it: /tmp is a link on macOS, and a running program is listed by where it really is.
work=$(cd "$work" && pwd -P)
mkdir "$work/new" "$work/old"

# The archive as the release workflow names it. On macOS that is the app, zipped.
archive() {
  if [ $os = mac ]; then ditto -c -k --keepParent "$repo/apps/desktop/dist/Trove.app" "$1/$asset"; else cp "$repo/dist/$asset" "$1/$asset"; fi
}
build() {
  case $os in
  mac) (cd "$repo/apps/desktop" && TROVE_SIGN_IDENTITY=${TROVE_SIGN_IDENTITY:--} bun run package) ;;
  linux) bash "$repo/packages/cli/scripts/build-linux.sh" "$arch" gnu ;;
  windows) bash "$repo/packages/cli/scripts/build-windows.sh" ;;
  esac
}
[ -e "$repo/dist/$asset" ] || [ -d "$repo/apps/desktop/dist/Trove.app" ] || { echo "nothing is built: build this checkout first" >&2; exit 2; }
archive "$work/new"
# The same code under an older version. The build of this checkout is put back after, for what runs next.
cp "$repo/packages/core/src/version.ts" "$work/version.ts"
sed "s/^export const VERSION = .*/export const VERSION = '0.0.1'/" "$work/version.ts" > "$repo/packages/core/src/version.ts"
build >/dev/null 2>&1 || { cp "$work/version.ts" "$repo/packages/core/src/version.ts"; echo "the build as 0.0.1 failed" >&2; exit 1; }
cp "$work/version.ts" "$repo/packages/core/src/version.ts"
archive "$work/old"
if [ $os = mac ]; then rm -rf "$repo/apps/desktop/dist/Trove.app" && ditto -x -k "$work/new/$asset" "$repo/apps/desktop/dist"; else cp "$work/new/$asset" "$repo/dist/$asset"; fi

# The stand-in signs its release with a key made here, which the Troves under test are told to trust beside its address.
TROVE_RELEASE_KEY=$(bun "$repo/packages/cli/scripts/sign-release.ts" --new "$work/key.pem")
export TROVE_RELEASE_KEY
bun "$repo/packages/cli/scripts/serve-release.ts" "$work/new" "$version" "$work/key.pem" > "$work/address" &
server=$!
for _ in $(seq 1 50); do [ -s "$work/address" ] && break; sleep 0.2; done
url=$(cat "$work/address")
[ -n "$url" ] || { echo "the stand-in for the release did not start" >&2; exit 1; }

fail=0
ok() { echo "ok    $1"; }
bad() { echo "FAIL  $1"; fail=1; }
# The version the daemon says it is, or nothing when none answers. `status` starts no daemon.
running() { "$trove" status 2>/dev/null | sed -n '1s/^trove \([0-9][^ ]*\) .*/\1/p' | tr -d '\r'; }
# Waits for a daemon of this version.
becomes() {
  for _ in $(seq 1 "${2:-90}"); do [ "$(running)" = "$1" ] && return 0; sleep 2; done
  return 1
}
cleanup() { :; }
log() { :; }
data="$work/data"
trap 's=$?; [ $s = 0 ] && [ $fail = 0 ] || log; cleanup; kill $server 2>/dev/null && wait $server 2>/dev/null || true; rm -rf "$work"; exit $(( s ? s : fail ))' EXIT

case $os in
linux)
  export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
  # A runner's user has no session until it is told to keep one.
  systemctl --user show-environment >/dev/null 2>&1 || { sudo loginctl enable-linger "$(id -un)"; for _ in $(seq 1 30); do systemctl --user show-environment >/dev/null 2>&1 && break; sleep 1; done; }
  systemctl --user show-environment >/dev/null 2>&1 || { echo "no systemd user session here" >&2; exit 2; }
  trove="$HOME/.local/lib/trove/trove"
  data="${XDG_DATA_HOME:-$HOME/.local/share}/trove"
  log() { journalctl --user -u trove.service --no-pager -n 40 2>/dev/null || true; }
  server2=
  cleanup() { [ -z "$server2" ] || { kill "$server2" 2>/dev/null && wait "$server2" 2>/dev/null || true; }; pkill -f "^$HOME/.local/lib/trove/trove-app( |\$)" || true; "$work/old/linux-$arch/install.sh" --remove >/dev/null 2>&1 || true; systemctl --user unset-environment TROVE_RELEASE_URL TROVE_RELEASE_KEY || true; }
  # The service is given the address: it has the environment of the user's systemd, not of this shell.
  systemctl --user set-environment TROVE_RELEASE_URL="$url" TROVE_RELEASE_KEY="$TROVE_RELEASE_KEY"
  tar -xzf "$work/old/$asset" -C "$work/old"
  "$work/old/linux-$arch/install.sh" >/dev/null
  becomes 0.0.1 30 || bad "the daemon of 0.0.1 did not start"
  before=$(systemctl --user show -p MainPID --value trove.service)
  # More than an update writes while all goes well: a failed update is told of by the last line of this file.
  { printf 'trove: %0500d\n' 0; echo "trove: what an earlier update said"; } > "$data/update.log"
  "$trove" update --check | head -1
  if becomes "$version"; then ok "the daemon runs as $version"; else bad "the daemon does not run as $version (it says: $(running))"; fi
  grep -q "an earlier update" "$data/update.log" && bad "update.log still has what an earlier update said" || ok "update.log starts empty"
  [ "$(systemctl --user is-active trove.service)" = active ] && ok "the service is active" || bad "the service is $(systemctl --user is-active trove.service || true)"
  now=$(systemctl --user show -p MainPID --value trove.service)
  [ "$now" != 0 ] && [ "$now" != "$before" ] && ok "it is a new daemon" || bad "the service's daemon is ${now/#0/none}, and was $before"
  # Starting at sign-in, turned off, stays off through an install over it, which starts the daemon that ran.
  enabled() { systemctl --user is-enabled trove.service 2>/dev/null || true; }
  "$trove" config set startAtLogin off >/dev/null
  [ "$(enabled)" = disabled ] && ok "trove config set startAtLogin off turns the service off" || bad "the service is $(enabled) after it was turned off"
  mkdir "$work/again" && tar -xzf "$work/new/$asset" -C "$work/again"
  "$work/again/linux-$arch/install.sh" >/dev/null
  [ "$(enabled)" = disabled ] && ok "an install over it leaves the service off" || bad "the service is $(enabled) after an install over one turned off"
  [ "$(systemctl --user is-active trove.service || true)" = active ] && ok "and starts the daemon that ran" || bad "no daemon runs after an install over a service turned off"
  "$trove" config set startAtLogin on >/dev/null
  [ "$(enabled)" = enabled ] && ok "trove config set startAtLogin on turns it on" || bad "the service is $(enabled) after it was turned on"
  # The panel, where the build has one, is as on Windows a window that is there only while it is on screen, and an
  # update waits for it to go. So it is opened for an update that is asked for, which closes it and must open the new
  # one. The same archive is the release again, under a later version, and nothing installs itself meanwhile.
  panel="$HOME/.local/lib/trove/trove-app"
  if [ -x "$panel" ]; then
    [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || bad "no display for the panel: run this under xvfb-run where there is no desktop"
    panels() { pgrep -f "^$panel( |\$)" || true; }
    "$trove" update auto off >/dev/null
    bun "$repo/packages/cli/scripts/serve-release.ts" "$work/new" 99.0.0 "$work/key.pem" > "$work/address2" &
    server2=$!
    for _ in $(seq 1 50); do [ -s "$work/address2" ] && break; sleep 0.2; done
    "$panel" > "$work/panel.log" 2>&1 &
    before=
    for _ in $(seq 1 15); do before=$(panels); [ -n "$before" ] && break; sleep 2; done
    # One that cannot draw its window is gone again within seconds, and there is then no panel to bring back.
    sleep 5
    [ -n "$before" ] && [ "$(panels)" = "$before" ] || bad "the panel did not open, or did not stay open: $(tail -5 "$work/panel.log" 2>/dev/null)"
    TROVE_RELEASE_URL=$(cat "$work/address2") "$trove" update >/dev/null || bad "trove update failed"
    after=
    for _ in $(seq 1 60); do after=$(panels); [ -n "$after" ] && [ "$after" != "$before" ] && break; sleep 2; done
    if [ -z "$after" ]; then bad "no panel runs after the update that was asked for"; elif [ "$after" = "$before" ]; then bad "the panel from before the update is still the one running"; else ok "the panel was opened again"; fi
    sleep 10
    [ -n "$after" ] && [ "$(panels)" = "$after" ] && ok "the panel stays open" || bad "the panel that was opened is gone"
    [ "$(running)" = "$version" ] && ok "the daemon runs again" || bad "no daemon runs after the update that was asked for (it says: $(running))"
    [ "$(systemctl --user is-active trove.service || true)" = active ] && ok "as the service" || bad "the service is $(systemctl --user is-active trove.service || true) after the update that was asked for"
  fi
  ;;
mac)
  export TROVE_DATA_DIR="$data"
  app="$work/app/Trove.app"
  trove="$app/Contents/MacOS/trove"
  log() { tail -40 "$data/trove.log" 2>/dev/null || true; cat "$data/update.log" 2>/dev/null || true; }
  panels() { pgrep -f "^$app/Contents/MacOS/trove-app( |\$)" || true; }
  cleanup() { pkill -f "^$app/Contents/MacOS/trove-app( |\$)" || true; "$trove" stop >/dev/null 2>&1 || true; launchctl unsetenv TROVE_RELEASE_URL; launchctl unsetenv TROVE_RELEASE_KEY; launchctl unsetenv TROVE_DATA_DIR; }
  # An app that `open` starts has the environment of the user's session, not of this shell: the panel, and the one
  # the installer opens after.
  launchctl setenv TROVE_RELEASE_URL "$url"
  launchctl setenv TROVE_RELEASE_KEY "$TROVE_RELEASE_KEY"
  export TROVE_RELEASE_URL="$url"
  launchctl setenv TROVE_DATA_DIR "$TROVE_DATA_DIR"
  mkdir "$work/app" && ditto -x -k "$work/old/$asset" "$work/app"
  # The daemon is started by the command, not by the panel: the installer it starts, and the panel that one opens,
  # then have the command's environment, which names the addon of the daemon and not the panel's.
  "$trove" sources >/dev/null
  becomes 0.0.1 30 || bad "the daemon of 0.0.1 did not start"
  # The panel is opened as by hand, and put away after: the installer must find it, close it and open the new one.
  open "$app"
  for _ in $(seq 1 15); do [ -n "$(panels)" ] && break; sleep 2; done
  before=$(panels)
  [ -n "$before" ] || bad "the panel of 0.0.1 is not running"
  # Shown, it would hold the update back: the hotkey, which this signal stands in for, puts it away.
  sleep 3
  kill -USR1 $before
  sleep 3
  # More than an update writes while all goes well: a failed update is told of by the last line of this file.
  { printf 'trove: %0500d\n' 0; echo "trove: what an earlier update said"; } > "$data/update.log"
  "$trove" update --check | head -1
  if becomes "$version"; then ok "the daemon runs as $version"; else bad "the daemon does not run as $version (it says: $(running))"; fi
  grep -q "an earlier update" "$data/update.log" && bad "update.log still has what an earlier update said" || ok "update.log starts empty"
  for _ in $(seq 1 15); do after=$(panels); [ -n "$after" ] && [ "$after" != "$before" ] && break; sleep 2; done
  if [ -z "$after" ]; then bad "no panel runs after the update"; elif [ "$after" = "$before" ]; then bad "the panel of 0.0.1 is still the one running"; else ok "the panel was opened again"; fi
  # A panel that cannot start is gone within a second, and takes with it the daemon it was to start.
  sleep 10
  [ "$(panels)" = "$after" ] && [ -n "$after" ] && ok "the panel stays open" || bad "the panel that was opened is gone"
  [ "$(running)" = "$version" ] && ok "the daemon still runs" || bad "the daemon stopped (it says: $(running))"
  ;;
windows)
  export TROVE_DATA_DIR
  TROVE_DATA_DIR=$(cygpath -w "$data")
  trove="$(cygpath "$LOCALAPPDATA")/Programs/trove/trove.exe"
  log() {
    tail -40 "$data/trove.log" 2>/dev/null || true
    cat "$data/update.log" 2>/dev/null || true
    echo "what the installer said:"
    cat "$data"/update/*/install.log 2>/dev/null | tr -d '\0' || true
    ls -la "$data"/update/* "$(dirname "$trove")" 2>/dev/null || true
    tasklist //FO CSV //NH 2>/dev/null | grep -iE '^"(trove|powershell|conhost)' || true
  }
  daemons() { tasklist //FO CSV //NH 2>/dev/null | grep -ci '^"trove.exe"' || true; }
  panels() { tasklist //FO CSV //NH 2>/dev/null | sed -n 's/^"trove-app.exe","\([0-9]*\)".*/\1/p' | tr -d '\r' || true; }
  server2=
  cleanup() { [ -z "$server2" ] || { kill "$server2" 2>/dev/null && wait "$server2" 2>/dev/null || true; }; taskkill //F //IM trove-app.exe >/dev/null 2>&1 || true; "$trove" stop >/dev/null 2>&1 || true; powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$work/old/windows-x64/install.ps1")" -Remove >/dev/null 2>&1 || true; }
  export TROVE_RELEASE_URL="$url"
  (cd "$work/old" && /c/Windows/System32/tar.exe -xf "$asset")
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$work/old/windows-x64/install.ps1")" >/dev/null
  # As at sign-in: a command that needs the daemon starts it.
  "$trove" sources >/dev/null
  becomes 0.0.1 30 || bad "the daemon of 0.0.1 did not start"
  "$trove" update --check | head -1
  if becomes "$version"; then ok "the daemon runs as $version"; else bad "the daemon does not run as $version (it says: $(running))"; fi
  [ "$(daemons)" = 1 ] && ok "one daemon runs" || bad "$(daemons) daemons run"
  # The panel here is a window that is there only while it is on screen, and an update waits for it to go. So the
  # panel is opened for an update that is asked for, which closes it and must open the new one. The same archive is
  # the release again, under a later version, and nothing installs itself meanwhile.
  "$trove" update auto off >/dev/null
  bun "$repo/packages/cli/scripts/serve-release.ts" "$work/new" 99.0.0 "$work/key.pem" > "$work/address2" &
  server2=$!
  for _ in $(seq 1 50); do [ -s "$work/address2" ] && break; sleep 0.2; done
  "$(dirname "$trove")/trove-app.exe" >/dev/null 2>&1 &
  before=
  for _ in $(seq 1 15); do before=$(panels); [ -n "$before" ] && break; sleep 2; done
  # One that cannot draw its window is gone again within seconds, and there is then no panel to bring back.
  sleep 5
  [ -n "$before" ] && [ "$(panels)" = "$before" ] || bad "the panel did not open, or did not stay open: this needs a desktop to draw on"
  TROVE_RELEASE_URL=$(cat "$work/address2") "$trove" update >/dev/null || bad "trove update failed"
  after=
  for _ in $(seq 1 60); do after=$(panels); [ -n "$after" ] && [ "$after" != "$before" ] && break; sleep 2; done
  if [ -z "$after" ]; then bad "no panel runs after the update that was asked for"; elif [ "$after" = "$before" ]; then bad "the panel from before the update is still the one running"; else ok "the panel was opened again"; fi
  sleep 10
  [ -n "$after" ] && [ "$(panels)" = "$after" ] && ok "the panel stays open" || bad "the panel that was opened is gone"
  [ "$(running)" = "$version" ] && ok "the daemon runs again" || bad "no daemon runs after the update that was asked for (it says: $(running))"
  ;;
esac
# Nothing of the download stays but, on Windows, what the installer said.
# The new daemon answers before the installer has cleared up after itself.
for _ in $(seq 1 30); do
  left=$(find "$data/update" -type f ! -name install.log ! -name install.run.ps1 2>/dev/null | head -3 || true)
  [ -z "$left" ] && break
  sleep 2
done
[ -z "$left" ] && ok "the download is gone" || bad "left behind: $left"
exit $fail
