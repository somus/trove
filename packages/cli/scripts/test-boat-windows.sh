#!/usr/bin/env bash
# Runs every Windows check, as the Windows workflow does, in Windows Server 2025 on a Boat machine: the unit tests
# with ffmpeg and OCR, the tests against the real models, then build-windows.sh and test-windows.sh.
#   test-boat-windows.sh        from a checkout: sends it to a new machine made from the saved snapshot, runs there, deletes it
# Boat has Linux machines only, so Windows runs in a virtual machine (QEMU with KVM, in the container `windows`)
# kept switched off in the snapshot `trove-windows` with the models, ffmpeg, the OCR models and the dependencies.
# make-boat-windows.sh makes that snapshot.
set -uo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
case "$(uname -s)" in
MINGW*) ;;
Linux)
  win() { ssh -i ~/.ssh/winvm -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=5 Docker@127.0.0.1 "$@"; }
  bash "$repo/packages/cli/scripts/make-boat-windows.sh" start || exit
  t=$SECONDS
  until win true 2>/dev/null; do [ $((SECONDS - t)) -lt 600 ] || { echo "Windows did not answer in ten minutes" >&2; docker logs windows 2>&1 | tail -5; exit 1; }; sleep 3; done
  echo "Windows answered after $((SECONDS - t)) s"
  # Only what was installed and built stays from the last run: a file since deleted from the checkout must not.
  win 'mkdir -p /c/trove && cd /c/trove && find . -mindepth 1 -maxdepth 1 ! -name node_modules ! -name dist -exec rm -rf {} +'
  tar -czf - -C "$repo" --exclude ./node_modules --exclude ./dist . | win 'tar -xzf - -C /c/trove'
  win 'bash /c/trove/packages/cli/scripts/test-boat-windows.sh'
  exit
  ;;
*) exec boat run --from trove-windows --type large --push "$repo" -- bash packages/cli/scripts/test-boat-windows.sh ;;
esac
cd "$repo"
failed=
step() { echo; echo "=== $1"; t=$SECONDS; }
check() { [ "$2" = 0 ] || failed="$failed $1"; echo "$1 exit $2 in $((SECONDS - t)) s"; }
echo "bun $(bun --version), $(nproc) cores, $(uname -s)"
bun install --frozen-lockfile 2>&1 | tail -1
export TROVE_DATA_DIR='C:\trove-data' TROVE_OCR_MODELS='C:\ocr-models' PATH="/c/ffmpeg-bin:$PATH"
bun packages/cli/scripts/fetch-media-models.ts 'C:\ffmpeg-bin' 2>&1 | tail -1
bash packages/cli/scripts/fetch-ocr-models.sh /c/ocr-models 2>&1 | tail -1
step "unit tests"
bun test packages 2>&1 | grep -E "^\(fail\)|^ *[0-9]+ (pass|fail|skip)|^Ran |error:"; check unit "${PIPESTATUS[0]}"
step "which program opens a file"
bun test apps/desktop/src/moments.test.ts 2>&1 | grep -E "^\(fail\)|^ *[0-9]+ (pass|fail|skip)|^Ran |error:"; check moments "${PIPESTATUS[0]}"
step "real-model tests"
TROVE_REAL_EMBEDDER=1 bun test packages/core/src/embed/embedder.real.test.ts packages/core/src/embed/server.real.test.ts 2>&1 |
  grep -E "^\((pass|fail)\)|^ *[0-9]+ (pass|fail|skip)|^Ran |error:"; check real "${PIPESTATUS[0]}"
step "build"
bash packages/cli/scripts/build-windows.sh 2>&1 | tail -4; check build "${PIPESTATUS[0]}"
step "installed archive"
TROVE_CI_MODELS='C:\trove-data\models' bash packages/cli/scripts/test-windows.sh 2>&1 | tail -45; check archive "${PIPESTATUS[0]}"
step "$([ -z "$failed" ] && echo "all passed" || echo "failed:$failed")"
[ -z "$failed" ]
