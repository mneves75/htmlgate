// The one way the tests run the htmlgate CLI: as a child, with only the environment given.
import { execFile } from "node:child_process";
import { join } from "node:path";

/** The htmlgate CLI, built from packages/cli by the global setup. REVIEWER_CLI points the tests at another build. */
export const CLI = process.env.REVIEWER_CLI ?? join(process.cwd(), "packages/cli/dist/bin.js");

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

export interface CliOptions {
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
