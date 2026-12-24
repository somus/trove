#!/usr/bin/env bash
# Where a macOS job runs: for each label given, that self-hosted runner if this is the owner's work and the runner
# is online, and one of GitHub's machines otherwise (docs/development.md, "Where the macOS jobs run").
#   OWN=true|false GH_TOKEN=<may read the runners> own-runner.sh <label>...   prints one runner per label
set -euo pipefail
online=''
if [ "${OWN:-}" = true ] && [ -n "${GH_TOKEN:-}" ]; then
  online=$(gh api "repos/$GITHUB_REPOSITORY/actions/runners" --jq '.runners[] | select(.status == "online") | .labels[].name' || true)
fi
for label in "$@"; do
  if [ -n "$label" ] && grep -qxF -- "$label" <<<"$online"; then echo "$label"; else echo macos-latest; fi
done
