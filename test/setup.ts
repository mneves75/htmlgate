// Once per run: builds the CLI as its source stands now (mutations included) and starts the stand-in for Access's certs.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { startCerts } from "./access";

export default async function setup(project: TestProject) {
  // `pnpm typecheck` owns unused locals; a mutant that leaves one behind must still build.
  execFileSync("node_modules/.bin/tsc", ["-p", "packages/cli", "--noUnusedLocals", "false"], { stdio: "pipe" });
  const certs = await startCerts();
  project.provide("teamUrl", certs.teamUrl);
  project.provide("privateJwk", JSON.stringify(certs.priv));
  return async () => {
    await certs.close();
    if (process.env.HTMLGATE_MUTATION_TEARDOWN) writeFileSync(process.env.HTMLGATE_MUTATION_TEARDOWN, "complete");
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    teamUrl: string;
    privateJwk: string;
  }
}
