import { request } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, inject } from "vitest";
import { importJWK, SignJWT } from "jose";
import { AUD, AUTHOR, settings, startInstance } from "./instance";

/** This file's own Instance. */
export const instance = await startInstance(settings(inject("teamUrl")));
export const base = instance.base;
export const localSql = instance.sql;
export const localObjects = instance.objects;
afterAll(() => instance.stop());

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
  return (keyPromise ??= importJWK(JSON.parse(inject("privateJwk")), "RS256"));
}

/** A signed Access application token, as Cloudflare Access would put in Cf-Access-Jwt-Assertion. */
export async function accessJwt(email: string, over: { aud?: string; iss?: string; exp?: number; key?: CryptoKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email, type: "app" })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(over.iss ?? inject("teamUrl"))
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

/** The browser of a person who signed in: every request has what Access adds. */
export const signedIn = async (email: string) => ({ extraHTTPHeaders: { "cf-access-jwt-assertion": await accessJwt(email) } });

/** Creates a token through the Author's token page, the way a person does. `at` is the Instance. */
export async function mintToken(name = "test", at = base): Promise<string> {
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

export function api(token: string | null, at = base) {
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

/** NODE_OPTIONS that make a child's deadlines and sleeps short and recorded (see the file). */
export const FAST_WAITS = `--import=${pathToFileURL(join(process.cwd(), "test/fast-waits.mjs")).href}`;

export { CLI, htmlgate, runCli, type CliResult } from "./run-cli";
