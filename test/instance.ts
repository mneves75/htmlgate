// An Instance for tests: the real Worker (src/index.ts) on loopback http inside the test process, with real SQLite
// holding every migration and an in-memory bucket (fake-env.ts). test/workerd.test.ts covers what only workerd can show.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import worker from "../src/index";
import type { Env } from "../src/config";
import { close, listen } from "./access";
import { fakeEnv, windowLimit } from "./fake-env";

export * from "./access";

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
  const pending = new Set<Promise<unknown>>();
  const ctx = {
    waitUntil(p: Promise<unknown>) { const done = p.catch(() => {}).finally(() => pending.delete(done)); pending.add(done); },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  const server = createServer((req, out) => {
    void (async () => {
      if (req.url!.startsWith("/__scheduled")) {
        await worker.scheduled({ cron: "17 * * * *", scheduledTime: Date.now(), noRetry() {} }, env, ctx);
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
    settled: () => Promise.all(pending),
    stop: async () => {
      await close(server);
      await Promise.all(pending);
      if (fake.sqlite.isOpen) fake.sqlite.close();
    },
  };
}
