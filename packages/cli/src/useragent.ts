import { readFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { join } from "node:path";

export const VERSION = (JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")) as { version: string }).version;

let agentName: string | null = null;

export function setAgent(name: string | null): void {
  agentName = name;
}

export function userAgent(): string {
  const base = `@htmlgate/cli/${VERSION} (node ${process.version}; ${platform()} ${arch()})`;
  return agentName ? base.replace(/\)$/, `; agent ${agentName})`) : base;
}
