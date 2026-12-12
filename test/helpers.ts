import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { inject } from "vitest";
import { importJWK, SignJWT } from "jose";
import { AUD, AUTHOR } from "./global-setup";

const instances = inject("instances");
const instance = instances[Number(process.env.VITEST_POOL_ID) - 1];
if (instances.length && !instance) throw new Error(`No test Instance for pool slot ${process.env.VITEST_POOL_ID}`);

function requireInject(key: "base" | "state" | "teamUrl" | "privateJwk"): string {
  const value = key === "base" || key === "state" ? instance?.[key] : inject(key);
  if (value === undefined) throw new Error(`Missing Vitest context "${key}" (global-setup skipped starting the test Instance/certs).`);
  return value;
}

export const base = instance?.base as string;

/** A late refusal after EOF must be distinguishable from a transport failure. */
export function openPost(path: string, headers: HeadersInit, prefix: Buffer) {
  return new Promise<{ status: number | undefined; body: string; beforeEnd: boolean }>((resolve, reject) => {
    const req = request(base + path, {
      method: "POST", agent: false, signal: AbortSignal.timeout(30_000),
      headers: Object.fromEntries(new Headers(headers)),
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("error", reject);
      res.on("end", () => {
        resolve({ status: res.statusCode, body, beforeEnd: !req.writableEnded });
        req.destroy();
      });
    });
    const deadline = setTimeout(() => req.end(), 15_000);
    req.on("close", () => clearTimeout(deadline));
    req.on("error", reject);
    req.write(prefix);
  });
}

let keyPromise: ReturnType<typeof importJWK> | undefined;
function signingKey() {
  return (keyPromise ??= importJWK(JSON.parse(requireInject("privateJwk")), "RS256"));
}

/** A signed Access application token, as Cloudflare Access would put in Cf-Access-Jwt-Assertion. */
export async function accessJwt(email: string, over: { aud?: string; iss?: string; exp?: number; key?: CryptoKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email, type: "app" })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(over.iss ?? requireInject("teamUrl"))
    .setAudience([over.aud ?? AUD])
    .setIssuedAt(now)
    .setNotBefore(now - 5)
    .setExpirationTime(over.exp ?? now + 3600)
    .setSubject("sub-" + email)
    .sign(over.key ?? (await signingKey()));
}

export async function asPerson(email: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cf-access-jwt-assertion", await accessJwt(email));
  return { ...init, headers };
}

/** Creates a token through the Author's token page, the way a person does. `at` is the Instance. */
export async function mintToken(name = "test", at = base ?? requireInject("base")): Promise<string> {
  const res = await fetch(`${at}/tokens`, await asPerson(AUTHOR, {
    method: "POST",
    headers: { origin: at, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name }).toString(),
  }));
  const html = await res.text();
  const m = /<code id="new-token">(hg_[A-Za-z0-9]+)<\/code>/.exec(html);
  if (res.status !== 200 || !m) throw new Error(`could not mint a token: ${res.status} ${html.slice(0, 300)}`);
  return m[1]!;
}

export function api(token: string | null, at = base ?? requireInject("base")) {
  return async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "user-agent": "htmlgate-tests" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${at}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: any = undefined;
    try { json = text ? JSON.parse(text) : undefined; } catch {}
    return { status: res.status, json, headers: res.headers, text };
  };
}

export const page = (html: string) => `<!doctype html><title>t</title><p>${html}</p>`;

const WRANGLER = join(process.cwd(), "node_modules/.bin/wrangler");

/** Runs SQL on the shared Instance's local D1, as the Operator could with `wrangler d1 execute`, and returns the rows. */
export async function localSql(command: string): Promise<Record<string, unknown>[]> {
  const { stdout } = await promisify(execFile)(WRANGLER, ["d1", "execute", "htmlgate-dev", "--local", "--persist-to", requireInject("state"), "--json", "--command", command],
    { env: { ...process.env, CI: "1" } });
  return JSON.parse(stdout)[0].results;
}

/** How many objects the shared Instance's local R2 holds. */
export function localObjects(): number {
  const r2 = join(requireInject("state"), "v3", "r2");
  if (!existsSync(r2)) return 0;
  let n = 0;
  for (const bucket of readdirSync(r2)) {
    const blobs = join(r2, bucket, "blobs");
    if (existsSync(blobs)) n += readdirSync(blobs).length;
  }
  return n;
}

/** The htmlgate CLI, built from packages/cli by the global setup. */
export const CLI = join(process.cwd(), "packages/cli/dist/bin.js");

export interface CliResult { code: number; out: any; stdout: string; stderr: string }

/** Runs the CLI with `--output json` in `cwd`, with only the environment given (HOME isolates the global config). */
export async function htmlgate(cwd: string, env: Record<string, string>, args: string[], input?: string): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, "--output", "json", ...args], { cwd, env: { PATH: process.env.PATH!, NO_COLOR: "1", ...env } },
      (err, stdout, stderr) => {
        let out: any = undefined;
        try { out = stdout.trim() ? JSON.parse(stdout) : undefined; } catch {}
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
        resolve({ code, out, stdout, stderr });
      });
    // A CLI run that exits before reading stdin closes the pipe; its result still comes from the callback above.
    child.stdin!.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; });
    child.stdin!.end(input ?? "");
  });
}
