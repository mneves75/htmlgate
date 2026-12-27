#!/usr/bin/env bash
set -euo pipefail

cmd="${1:-check}"
shift || true

case "$cmd" in
  setup)
    pnpm install --frozen-lockfile
    pnpm run build:ui
    pnpm run build:cli
    ;;
  check)
    pnpm run check "$@"
    ;;
  test)
    pnpm test "$@"
    ;;
  test:fast)
    pnpm exec vitest run --project pure "$@"
    ;;
  lint)
    pnpm run lint "$@"
    ;;
  model)
    pnpm run verify:model "$@"
    ;;
  bench)
    pnpm run bench "$@"
    ;;
  bench:cold)
    pnpm run bench --cold "$@"
    ;;
  bench:extra)
    pnpm run bench --cold --extra "$@"
    ;;
  cccc)
    cccc --no-cache --min 0 src packages/cli/src site/src "$@"
    ;;
  mutate)
    pnpm run mutate "$@"
    ;;
  aot)
    pnpm run build:cli:aot "$@"
    ;;
  clean)
    rm -rf .scratch/mem-bench* .scratch/cccc-*.json dist
    ;;
  *)
    echo "Usage: ./init.sh {setup|check|test|test:fast|lint|model|bench|bench:cold|bench:extra|cccc|mutate|aot|clean}" >&2
    exit 2
    ;;
esac
