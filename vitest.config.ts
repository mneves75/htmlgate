import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const requested = process.argv.filter((arg) => arg.endsWith(".test.ts")).length;

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": resolve(dirname(fileURLToPath(import.meta.url)), "test/cloudflare-workers-shim.ts"),
    },
  },
  test: {
    globalSetup: ["test/global-setup.ts"],
    include: ["test/**/*.test.ts"],
    // Each concurrent slot owns a Worker, D1 and R2. A single mutation needs only one.
    maxWorkers: Math.min(availableParallelism(), requested || Infinity, 4),
    // Every test drives the real Worker under wrangler dev. On a shared host whose load swings from under 10
    // to over 900 (2026-10-09), single requests took seconds and plain tests hit 30 s with no assertion
    // failing. Timing is the benchmark's job (pnpm run bench); here a timeout should mean a hang.
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
});
