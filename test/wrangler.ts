// The Worker and the landing under a real `wrangler dev` (workerd, local D1 and R2), for what only they can show.
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const WRANGLER = join(process.cwd(), "node_modules/.bin/wrangler");
const env = { ...process.env, CI: "1", WRANGLER_HIDE_BANNER: "true" };

export interface Workerd {
  base: string;
  /** Where the local D1 and R2 live. */
  state: string;
  stop: () => Promise<void>;
}

/** One `wrangler d1` command on a local state directory. */
export const d1 = (state: string, ...args: string[]) =>
  promisify(execFile)(WRANGLER, ["d1", ...args, "--local", "--persist-to", state], { env });

export async function startWorkerd(vars: Record<string, string>): Promise<Workerd> {
  const state = mkdtempSync(join(tmpdir(), "htmlgate-workerd-"));
  await d1(state, "migrations", "apply", "htmlgate-dev");
  // --test-scheduled runs the hourly cleanup on demand at /__scheduled.
  return dev(state, ["--test-scheduled", ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])]);
}

/** The public landing. It is not an Instance and has no settings. */
export const startSite = (): Promise<Workerd> => dev(mkdtempSync(join(tmpdir(), "htmlgate-site-")), ["-c", "site/wrangler.jsonc"]);

async function dev(state: string, extra: string[]): Promise<Workerd> {
  let log = "";
  // Port 0 is for the system to choose as it is bound: one that was free a moment ago can be taken by then.
  // Its own process group, so one signal also ends the workerd children Wrangler starts.
  const child = spawn(WRANGLER, ["dev", "--local", "--ip", "127.0.0.1", "--port", "0", "--inspector-port", "0",
    "--persist-to", state, "--show-interactive-dev-session=false", ...extra], { env: { ...env, TMPDIR: state }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const exited = new Promise<void>((r) => child.once("close", () => r()));
  // SIGKILL: wrangler dev does not always exit on SIGTERM, and a throwaway Worker needs no graceful end. What it has
  // in the temporary folder stays then, so that folder is the state, which goes with it.
  const kill = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} };
  process.once("exit", kill);
  const stop = async () => {
    process.off("exit", kill);
    kill();
    await exited;
    rmSync(state, { recursive: true, force: true, maxRetries: 3 });
  };
  for (const deadline = Date.now() + 90_000; ;) {
    const base = /Ready on (http:\/\/127\.0\.0\.1:\d+)/.exec(log)?.[1];
    if (base) return { base, state, stop };
    if (Date.now() > deadline || child.exitCode !== null) {
      await stop();
      throw new Error(`wrangler dev did not start:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}
