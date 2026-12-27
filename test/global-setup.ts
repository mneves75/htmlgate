// Starts the real Worker under `wrangler dev` with a fresh local D1, and a stand-in for the
// Access team's certs endpoint, so the Worker's JWT check runs exactly as deployed.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPair, exportJWK } from "jose";
import type { TestProject } from "vitest/node";

export const AUD = "test-aud-0123456789abcdef";
export const AUTHOR = "author@example.com";
export const VIEWER = "viewer@example.com";
export const STORAGE_LIMIT = 64 * 1024 * 1024;
/** The test Instances' ticket key (a Worker secret in a real Instance). Tests seal their own tickets with it. */
export const TICKET_KEY = "arx_oqk_HfZgIDMwWmF-0MNZrk_azyzkLwZL6MlJO3A";

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

export interface Instance {
  base: string;
  /** The local D1 directory, for the Operator's token command. */
  state: string;
  stop: () => Promise<void>;
}

const WRANGLER = join(process.cwd(), "node_modules/.bin/wrangler");
const cleanState = (state: string) => rmSync(state, { recursive: true, force: true, maxRetries: 3 });

let processD1Template: { dir: string; manifest: string } | undefined;

function migrationsManifest(): string {
  const dir = join(process.cwd(), "migrations");
  return readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort()
    .map((f) => `${f}\0${readFileSync(join(dir, f), "utf8")}`)
    .join("\0");
}

function copyOrMigrateD1(state: string): void {
  const manifest = migrationsManifest();
  const externalTemplate = process.env.HTMLGATE_D1_TEMPLATE_DIR;
  if (externalTemplate && existsSync(join(externalTemplate, ".migrations-manifest"))) {
    if (readFileSync(join(externalTemplate, ".migrations-manifest"), "utf8") === manifest) {
      cpSync(externalTemplate, state, { recursive: true });
      return;
    }
  }
  if (!processD1Template || processD1Template.manifest !== manifest || !existsSync(processD1Template.dir)) {
    const tpl = mkdtempSync(join(tmpdir(), "htmlgate-d1-tpl-"));
    try {
      execFileSync(WRANGLER, ["d1", "migrations", "apply", "htmlgate-dev", "--local", "--persist-to", tpl], {
        stdio: "pipe",
        env: { ...process.env, CI: "1" },
      });
      writeFileSync(join(tpl, ".migrations-manifest"), manifest);
    } catch (e) {
      cleanState(tpl);
      throw e;
    }
    processD1Template = { dir: tpl, manifest };
    process.once("exit", () => cleanState(tpl));
  }
  cpSync(processD1Template.dir, state, { recursive: true });
}

/** Runs the real Worker under `wrangler dev` with its own fresh local D1 and the given settings. */
export async function startInstance(vars: Record<string, string>): Promise<Instance> {
  const state = mkdtempSync(join(tmpdir(), "htmlgate-test-"));
  try {
    copyOrMigrateD1(state);
    const extra = Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
    // --test-scheduled: tests run the hourly cleanup on demand at /__scheduled (local dev only).
    return await wranglerDev(["--test-scheduled", ...extra], state);
  } catch (e) {
    cleanState(state);
    throw e;
  }
}

/** Runs the public landing (site/) under `wrangler dev`. It is not an Instance and has no settings. */
export async function startSite(): Promise<{ base: string; state: string; stop: () => Promise<void> }> {
  const state = mkdtempSync(join(tmpdir(), "htmlgate-site-"));
  try {
    return await wranglerDev(["-c", "site/wrangler.jsonc"], state);
  } catch (e) {
    cleanState(state);
    throw e;
  }
}

async function wranglerDev(extra: string[], state: string): Promise<{ base: string; state: string; stop: () => Promise<void> }> {
  const port = await freePort();
  const args = ["dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(await freePort()),
    "--persist-to", state, "--show-interactive-dev-session=false", "--log-level", "warn", ...extra];
  let log = "";
  // Its own process group, so stop() also ends the workerd children Wrangler starts.
  const worker: ChildProcess = spawn(WRANGLER, args, { env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  worker.stdout!.on("data", (d) => (log += d));
  worker.stderr!.on("data", (d) => (log += d));
  let startError: Error | undefined;
  worker.once("error", (e) => { startError = e; });
  // A run that ends without stop(), such as a timed-out hook, would leave Wrangler and workerd running.
  const reap = () => {
    if (worker.pid === undefined) return;
    try {
      process.kill(-worker.pid!, "SIGKILL");
    } catch {}
  };
  process.once("exit", reap);
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      await fetch(`${base}/robots.txt`, { signal: AbortSignal.timeout(1000) });
      break;
    } catch {}
    if (startError || Date.now() > deadline || worker.exitCode !== null) {
      process.off("exit", reap);
      reap();
      throw startError ?? new Error(`wrangler dev did not start:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  // The state is throwaway: left behind, a day of test and mutation runs filled the disk (8,000+ folders, 13 GiB).
  const clean = () => cleanState(state);
  /** Stops the Worker and removes its state; resolves when both are done, so callers await it. */
  const stop = (): Promise<void> => {
    process.off("exit", reap);
    if (worker.exitCode !== null || worker.signalCode !== null) return Promise.resolve(clean());
    const exited = new Promise<void>((r) => worker.once("exit", () => r()));
    // SIGKILL to the whole group: wrangler dev does not always exit on SIGTERM (orphans were found hours later), a
    // later fallback timer dies with the test worker, and a throwaway test Worker needs no graceful shutdown.
    try {
      process.kill(-worker.pid!, "SIGKILL");
    } catch {}
    return exited.then(clean);
  };
  return { base, state, stop };
}

/** A stand-in for the Access team's certs endpoint. */
export async function startCerts() {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const pub = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  const priv = { ...(await exportJWK(privateKey)), kid: "test-key", alg: "RS256" };
  const server: Server = createServer((req, res) => {
    if (req.url === "/cdn-cgi/access/certs") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [pub] }));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const teamUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { teamUrl, priv, close: () => new Promise<void>((r) => server.close(() => r())) };
}

export const settings = (teamUrl: string, over: Record<string, string> = {}): Record<string, string> => ({
  ACCESS_TEAM_URL: teamUrl,
  ACCESS_AUD: AUD,
  ACCESS_GUEST_AUD: "htmlgate-test-guests",
  AUTHOR_EMAIL: AUTHOR,
  ALLOWLIST: `${AUTHOR}, ${VIEWER.toUpperCase()}`,
  STORAGE_LIMIT_BYTES: String(STORAGE_LIMIT),
  TICKET_KEY,
  ...over,
});

const CLI_ONLY_HELPER_EXPORTS = new Set(["CLI", "htmlgate", "page", "CliResult"]);

function helperNeeds(src: string): { cli: boolean; instance: boolean } {
  const withoutNamed = src.replace(/import\s+(?:type\s+)?\{[^}]*\}\s+from\s+["']\.\/helpers["']/gs, "");
  if (/\bfrom\s+["']\.\/helpers["']/.test(withoutNamed) || /import\(\s*["']\.\/helpers["']\s*\)/.test(src)) {
    return { cli: true, instance: true };
  }
  const matches = [...src.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+["']\.\/helpers["']/gs)];
  if (matches.length === 0) return { cli: false, instance: false };
  let cli = false;
  let instance = false;
  for (const m of matches) {
    if (m[1]) continue;
    for (const rawPart of m[2]!.split(",")) {
      const part = rawPart.trim();
      if (!part || part.startsWith("type ")) continue;
      const name = part.split(/\s+as\s+/)[0]!.trim();
      if (name === "CLI" || name === "htmlgate") cli = true;
      if (!CLI_ONLY_HELPER_EXPORTS.has(name)) instance = true;
    }
  }
  return { cli, instance };
}

function requestedTestNeeds(): { cli: boolean; certs: boolean; instance: boolean } {
  const args = process.argv.slice(2);
  if (args.some((a) => a === "--exclude" || a.startsWith("--exclude="))) return { cli: true, certs: true, instance: true };
  const explicit: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("-")) {
      if (a === "-c" || a === "--config" || a === "-r" || a === "--reporter" || a === "-t" || a === "--testNamePattern" || a === "--exclude" || a === "--project" || a === "--outputFile") i++;
      continue;
    }
    if (explicit.length === 0 && (a === "run" || a === "watch" || a === "list")) continue;
    if (!/\.test\.ts$/.test(a) || !existsSync(a)) return { cli: true, certs: true, instance: true };
    explicit.push(a);
  }
  if (explicit.length === 0) return { cli: true, certs: true, instance: true };
  let cli = false;
  let certs = false;
  let instance = false;
  for (const file of explicit) {
    if (!existsSync(file)) return { cli: true, certs: true, instance: true };
    const src = readFileSync(file, "utf8");
    const usesReviewerHelpers = /from\s+["']\.\/reviewer-helpers["']/.test(src);
    const helpers = helperNeeds(src);
    if (usesReviewerHelpers || helpers.instance || /inject\(\s*["']instances["']\s*\)/.test(src)) instance = true;
    if (instance || /inject\(\s*["'](?:teamUrl|privateJwk)["']\s*\)/.test(src)) certs = true;
    if (helpers.cli || /packages\/cli\/dist|cli-(?:brew|release-tags|site|metadata|config)|reviewer-beta10-cli/.test(src) || /cli/.test(file)) cli = true;
  }
  return { cli, certs, instance };
}

export default async function setup(project: TestProject) {
  const needs = requestedTestNeeds();
  // Every run that exercises the CLI tests it as the source stands now, mutations included.
  if (needs.cli) {
    execFileSync(join(process.cwd(), "node_modules/.bin/tsc"), ["-p", "packages/cli"], { stdio: "pipe" });
  }
  const certs = needs.certs ? await startCerts() : null;
  const instances: Instance[] = [];
  async function stop() {
    try { await Promise.all(instances.map((instance) => instance.stop())); }
    finally { await certs?.close(); }
  }
  if (certs) {
    project.provide("teamUrl", certs.teamUrl);
    project.provide("privateJwk", JSON.stringify(certs.priv));
    if (needs.instance) {
      // Pool slots run one file at a time. Separate stores prevent cross-file races.
      const vars = settings(certs.teamUrl);
      const starts = await Promise.allSettled(Array.from({ length: project.config.maxWorkers }, () => startInstance(vars)));
      for (const result of starts) if (result.status === "fulfilled") instances.push(result.value);
      const failed = starts.find((result) => result.status === "rejected");
      if (failed) {
        await stop();
        throw failed.reason;
      }
      // Only the pristine template is shared. Every extra Instance checks the migration manifest and copies it.
      if (processD1Template) project.config.env = { ...project.config.env, HTMLGATE_D1_TEMPLATE_DIR: processD1Template.dir };
    }
  }
  project.provide("instances", instances.map(({ base, state }) => ({ base, state })));
  return async () => {
    await stop();
    if (process.env.HTMLGATE_MUTATION_TEARDOWN) writeFileSync(process.env.HTMLGATE_MUTATION_TEARDOWN, "complete");
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    instances: Pick<Instance, "base" | "state">[];
    teamUrl: string;
    privateJwk: string;
  }
}
