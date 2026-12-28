// Lightweight globalSetup for in-process / pure Vitest tests (no wrangler dev Instances).
// Preserves CLI build when needed and the HTMLGATE_MUTATION_TEARDOWN contract for scripts/mutate.mjs.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requestedTestFiles } from "./vitest-args.ts";

function needsCliBuild(): boolean {
  const explicit = requestedTestFiles(process.argv.slice(2));
  if (!explicit || explicit.length === 0) return true;
  return explicit.some((file) => {
    if (/cli/.test(file)) return true;
    const src = readFileSync(file, "utf8");
    return /packages\/cli\/dist|cli-(?:brew|release-tags|site|metadata|config)|reviewer-beta10-cli/.test(src);
  });
}

export default async function setup() {
  if (needsCliBuild()) {
    execFileSync(join(process.cwd(), "node_modules/.bin/tsc"), ["-p", "packages/cli"], { stdio: "pipe" });
  }
  return async () => {
    if (process.env.HTMLGATE_MUTATION_TEARDOWN) writeFileSync(process.env.HTMLGATE_MUTATION_TEARDOWN, "complete");
  };
}
