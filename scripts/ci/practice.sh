#!/usr/bin/env bash
set -euo pipefail
cd apps/practice
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
# On CI, retry a failing test once (Vitest per-test retry), not the whole group.
retry=0
[[ "${CI:-}" == true ]] && retry=1
npm exec -- vitest run --maxWorkers=1 --retry="$retry"
npm run build
npm run check:synthetic
npm run check:scanner-canary
npm run check:security
