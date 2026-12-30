// An Instance for tests: the real Worker (src/index.ts) inside the test process, with real SQLite holding every migration
// and an in-memory bucket (fake-env.ts). On loopback http, or called directly. test/workerd.test.ts covers what only workerd can show.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import { importJWK, SignJWT } from "jose";
import { inject } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/config";
import { newToken, randomHex, sha256Hex } from "../src/ids";
import { Store } from "../src/store";
import { AUD, AUTHOR, close, listen, TICKET_KEY, VIEWER } from "./access";
import { fakeEnv, windowLimit } from "./fake-env";

export * from "./access";

let signingKey: ReturnType<typeof importJWK> | undefined;

/** A signed Access application token, as Cloudflare Access would put in Cf-Access-Jwt-Assertion. `iat: null` leaves out when it was signed. */
export async function accessJwt(email: string, over: { aud?: string; iss?: string; iat?: number | null; exp?: number; key?: CryptoKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT({ email, type: "app" })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(over.iss ?? inject("teamUrl"))
    .setAudience([over.aud ?? AUD])
    .setNotBefore(now - 5)
    .setExpirationTime(over.exp ?? now + 3600)
    .setSubject("sub-" + email);
  return (over.iat === null ? jwt : jwt.setIssuedAt(over.iat ?? now)).sign(over.key ?? (await (signingKey ??= importJWK(JSON.parse(inject("privateJwk")), "RS256"))));
}

/** A small page that says `html`. */
export const page = (html: string) => `<!doctype html><title>t</title><p>${html}</p>`;

/** What an Instance keeps doing after it answered (waitUntil), and a way to wait for it. */
function background() {
  const pending = new Set<Promise<unknown>>();
  const ctx = {
    waitUntil(p: Promise<unknown>) { const done = p.catch(() => {}).finally(() => pending.delete(done)); pending.add(done); },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return { ctx, settled: async () => { while (pending.size) await Promise.all(pending); } };
}
const cleanup = (env: Env) => worker.scheduled({ cron: "17 * * * *", scheduledTime: Date.now(), noRetry() {} }, env);

/** The request body as it arrives. A Worker that stops reading leaves the connection open for its answer. */
function requestBody(req: IncomingMessage): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      req.on("data", (chunk: Buffer) => { c.enqueue(new Uint8Array(chunk)); if ((c.desiredSize ?? 0) <= 0) req.pause(); });
      req.on("end", () => c.close());
      req.on("error", (e) => c.error(e));
    },
    pull: () => void req.resume(),
    cancel: () => void req.removeAllListeners("data").removeAllListeners("end").resume(),
  });
}

async function answer(res: Response, out: ServerResponse): Promise<void> {
  out.statusCode = res.status;
  for (const [name, value] of res.headers) if (name !== "set-cookie") out.setHeader(name, value);
  if (res.headers.getSetCookie().length) out.setHeader("set-cookie", res.headers.getSetCookie());
  if (!res.body) return void out.end();
  // As workerd does: an answer that names an encoding is compressed on its way out, Brotli at this quality.
  const coding = res.headers.get("content-encoding");
  if (coding) {
    const zip = coding === "br" ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) : createGzip();
    return pipeline(Readable.fromWeb(res.body as never), zip, out).catch(() => {});
  }
  const reader = res.body.getReader();
  out.once("close", () => void reader.cancel().catch(() => {}));
  // Also as workerd does, one whole body carries its length and a stream does not.
  let { value: held } = await reader.read();
  for (;;) {
    const next = await reader.read();
    if (next.done) return void out.end(held ?? "");
    out.write(held);
    held = next.value;
  }
}

export interface Instance {
  base: string;
  fake: ReturnType<typeof fakeEnv>;
  /** Runs SQL as the Operator could, and returns the rows. */
  sql: (command: string) => Promise<Record<string, unknown>[]>;
  /** How many objects the bucket holds. */
  objects: () => number;
  /** Waits for the work the Worker left running after its answers (waitUntil). */
  settled: () => Promise<unknown>;
  stop: () => Promise<void>;
}

/** Runs the real Worker with its own fresh database and the given settings. */
export async function startInstance(vars: Record<string, string>): Promise<Instance> {
  const fake = fakeEnv();
  // The rate limits are those of wrangler.jsonc: 60 writes a minute per token, one counted view a minute.
  const env = { DB: fake.db, BODIES: fake.bucket, WRITE_LIMIT: windowLimit(60), VIEW_LIMIT: windowLimit(1), ...vars } as unknown as Env;
  const { ctx, settled } = background();
  const server = createServer((req, out) => {
    void (async () => {
      if (req.url!.startsWith("/__scheduled")) {
        await cleanup(env);
        return void out.end("Ran scheduled event");
      }
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : requestBody(req);
      const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body, redirect: "manual", duplex: "half" } as RequestInit);
      await answer(await worker.fetch(request, env, ctx), out);
    })().catch((e: unknown) => {
      // workerd answers an uncaught exception with a 500 and logs it.
      console.error(e);
      if (!out.headersSent) out.statusCode = 500;
      out.end();
    });
  });
  const base = await listen(server);
  return {
    base,
    fake,
    sql: async (command) => (/;\s*\S/.test(command) ? (fake.sqlite.exec(command), []) : fake.rows(command)),
    objects: () => fake.objects.size,
    settled,
    stop: async () => {
      await close(server);
      await settled();
      if (fake.sqlite.isOpen) fake.sqlite.close();
    },
  };
}

/** The same Worker with no server in between: a test can change a setting, the clock or a row between two requests. */
export async function inProcess(vars: Partial<Env> = {}, options: Parameters<typeof fakeEnv>[0] = {}) {
  const fake = fakeEnv(options);
  const { ctx, settled } = background();
  const env: Env = {
    DB: fake.db, BODIES: fake.bucket, WRITE_LIMIT: { limit: async () => ({ success: true }) }, VIEW_LIMIT: windowLimit(1),
    ACCESS_TEAM_URL: inject("teamUrl"), ACCESS_AUD: AUD, AUTHOR_EMAIL: AUTHOR, ALLOWLIST: VIEWER, TICKET_KEY, ...vars,
  };
  const HOST = "https://gate.example.com";

  /** One request, at the Instance's own host unless the path names another. `as` signs it in as that person. */
  async function call(path: string, init: RequestInit & { as?: string } = {}): Promise<Response> {
    const { as, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (as) headers.set("cf-access-jwt-assertion", await accessJwt(as));
    const res = await worker.fetch(new Request(new URL(path, HOST), { ...rest, headers, redirect: "manual" }), { ...env }, ctx);
    await settled();
    return res;
  }

  const store = new Store(fake.db, fake.bucket);
  const token = newToken();
  await store.createToken(randomHex(6), AUTHOR, "test", await sha256Hex(token), Date.now(), Date.now());

  /** The Publisher API with the Author's token. */
  async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = body === undefined || body instanceof Uint8Array;
    const res = await call(path, {
      method, body: raw ? body as BodyInit | undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, ...(raw ? {} : { "content-type": "application/json" }), ...headers },
    });
    const text = await res.text();
    let json: any;
    try { json = text ? JSON.parse(text) : undefined; } catch { /* not JSON */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  return { env, fake, store, token, call, api, zipHeaders: { "content-type": "application/zip" }, cron: () => cleanup(env), HOST };
}
export type InProcess = Awaited<ReturnType<typeof inProcess>>;

/** The rest of a request whose body arrives only once the Worker has begun to read it and `meanwhile` is over: what that changed, the write must still see. */
export function held(body: unknown, meanwhile: () => Promise<unknown>): RequestInit {
  const stream = new ReadableStream<Uint8Array>({
    async pull(c) {
      await meanwhile();
      c.enqueue(new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body)));
      c.close();
    },
  }, { highWaterMark: 0 }); // so that nothing is pulled before the Worker reads
  return { body: stream, duplex: "half" } as RequestInit;
}

export const PAGE = "<!doctype html><title>t</title><p>hello</p>";
