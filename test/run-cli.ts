// The one way the tests run the htmlgate CLI: as a child, with only the environment given. And what it runs against:
// folders that go when the file's tests end, and a server in place of an Instance.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

export const CLI = join(process.cwd(), "packages/cli/src/bin.ts");
export const TOKEN = "hg_" + "T".repeat(40);
export const OTHER = "hg_" + "S".repeat(40);

export interface CliResult {
  code: number;
  /** Stdout parsed as JSON, when it is JSON. */
  out: any;
  /** The error object of stderr's first line, when it has one. */
  err: { code?: string; message?: string } | undefined;
  stdout: string;
  stderr: string;
  /** The run was ended at `timeout`. */
  killed: boolean;
}

interface CliOptions {
  input?: string;
  /** `--output json` comes before the arguments unless this is false. */
  json?: boolean;
  umask0?: boolean;
  timeout?: number;
}

export function runCli(cwd: string, env: Record<string, string>, args: string[], opts: CliOptions = {}): Promise<CliResult> {
  const argv = [CLI, ...(opts.json === false ? [] : ["--output", "json"]), ...args];
  const [file, fileArgs] = opts.umask0 ? ["/bin/sh", ["-c", 'umask 0; exec "$@"', "sh", process.execPath, ...argv]] : [process.execPath, argv];
  return new Promise((resolve) => {
    const child = execFile(file, fileArgs, { cwd, env: { PATH: process.env.PATH!, NO_COLOR: "1", ...env }, timeout: opts.timeout ?? 60_000 }, (e, stdout, stderr) => {
      let out: any;
      let err: CliResult["err"];
      try { out = stdout.trim() ? JSON.parse(stdout) : undefined; } catch {}
      try { err = JSON.parse(stderr.trim().split("\n")[0]!).error; } catch {}
      const code = e ? (typeof e.code === "number" ? e.code : 1) : 0;
      resolve({ code, out, err, stdout, stderr, killed: e?.killed ?? false });
    });
    // A CLI run that exits before reading stdin closes the pipe; its result still comes from the callback above.
    child.stdin!.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; });
    child.stdin!.end(opts.input ?? "");
  });
}

/** `runCli` with JSON output and, for a command that reads one, its stdin. */
export const htmlgate = (cwd: string, env: Record<string, string>, args: string[], input?: string) => runCli(cwd, env, args, { input });

const folders: string[] = [];
const servers: Server[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => { s.closeAllConnections(); return new Promise((r) => s.close(r)); }));
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

export function tempDir(name: string, parent = tmpdir()): string {
  const folder = mkdtempSync(join(parent, `htmlgate-cli-${name}-`));
  folders.push(folder);
  return folder;
}

export const answerJson = (res: ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

/** A server in place of an Instance. `hits` is what it was asked. */
export async function standIn(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const hits: IncomingMessage[] = [];
  const server = createServer((req, res) => { hits.push(req); handler(req, res); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

/**
 * Where the real `cf` runs with a stand-in for Cloudflare's API: a made-up token, and no settings of this computer. A
 * stand-in for `cf` itself prints what its author expects, and two commands that never worked passed every test with one.
 */
export const cfEnv = (url: string) => ({
  PATH: process.env.PATH!, HOME: tempDir("cf"), DO_NOT_TRACK: "1",
  CLOUDFLARE_API_BASE_URL: `${url}/client/v4`, CLOUDFLARE_API_TOKEN: "made-up", CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
});

/** One that has no Shares. */
export const emptyInstance = () => standIn((req, res) => { req.resume(); answerJson(res, 200, { data: [], pagination: { page: 1, page_size: 200, total: 0, total_pages: 1 } }); });
