// Once per run: the stand-in for Access's certs.
import { writeFileSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { startCerts } from "./access";

export default async function setup(project: TestProject) {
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
