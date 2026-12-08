#!/usr/bin/env bash
set -euo pipefail
cd apps/wake
npm ci --ignore-scripts --no-audit --no-fund
# On CI, retry a failing test once (Vitest per-test retry), not the whole group.
retry=0
[[ "${CI:-}" == true ]] && retry=1
npm exec -- vitest run --maxWorkers=1 --retry="$retry"
npm run check
