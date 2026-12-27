import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "-r",
  "--reporter",
  "-t",
  "--testNamePattern",
  "--exclude",
  "--project",
  "--outputFile",
]);

function requestedTestFiles(argv: string[]): string[] {
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("-")) {
      if (VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    if (arg.endsWith(".test.ts")) files.push(arg);
  }
  return files;
}

const WORKER_TESTS = [
  "test/api.test.ts",
  "test/browser.test.ts",
  "test/capability-tokens.test.ts",
  "test/cas-blobs.test.ts",
  "test/cli-safety.test.ts",
  "test/cli.test.ts",
  "test/content-domain-and-cache.test.ts",
  "test/expiry.test.ts",
  "test/harness.test.ts",
  "test/home.test.ts",
  "test/language.test.ts",
  "test/limits.test.ts",
  "test/metrics.test.ts",
  "test/named-keys-and-etag.test.ts",
  "test/operator.test.ts",
  "test/redteam.test.ts",
  "test/reviewer-beta10-worker.test.ts",
  "test/reviewer-cli-fork.test.ts",
  "test/reviewer-cli-path.test.ts",
  "test/reviewer-cli-redesign.test.ts",
  "test/reviewer-cli.test.ts",
  "test/reviewer-gate.test.ts",
  "test/reviewer-identity.test.ts",
  "test/reviewer-ledger.test.ts",
  "test/reviewer-page-metrics.test.ts",
  "test/reviewer-redesign-home.test.ts",
  "test/reviewer-tokens.test.ts",
  "test/security-28point.test.ts",
  "test/share-settings.test.ts",
  "test/site.test.ts",
  "test/sites.test.ts",
  "test/social.test.ts",
  "test/storage.test.ts",
  "test/transport.test.ts",
  "test/ui-app.test.ts",
  "test/viewer.test.ts",
];

const WORKER_SET = new Set(WORKER_TESTS);
const requested = requestedTestFiles(process.argv.slice(2));
const requestedWorker = requested.filter((f) => WORKER_SET.has(f.replace(/^\.\//, ""))).length;
const shim = resolve(dirname(fileURLToPath(import.meta.url)), "test/cloudflare-workers-shim.ts");
const cpus = availableParallelism();

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": shim,
    },
  },
  test: {
    // Each test in `worker` drives the real Worker under wrangler dev. On a shared host whose load swings
    // sharply, single requests can take seconds with no assertion failing. Timing is pnpm run bench's job.
    testTimeout: 90_000,
    hookTimeout: 120_000,
    projects: [
      {
        extends: true,
        test: {
          name: "worker",
          include: WORKER_TESTS,
          globalSetup: ["test/global-setup.ts"],
          // Each concurrent slot owns a Worker, D1 and R2. A single mutation needs only one.
          maxWorkers: Math.min(cpus, requestedWorker || Infinity, 4),
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "inproc",
          include: ["test/**/*.test.ts"],
          exclude: WORKER_TESTS,
          globalSetup: ["test/inproc-setup.ts"],
          maxWorkers: Math.min(cpus, requested.length || Infinity, 8),
          sequence: { groupOrder: 0 },
        },
      },
    ],
  },
});
