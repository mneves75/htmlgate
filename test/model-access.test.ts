// Access.tla against the real Worker: signed Access tokens, real D1 writes, the real cron and /erase, a sealed
// ticket taken from the viewer page, and the real BodyCache entrypoint behind a stand-in edge cache. After every
// step each kind of reader asks for the Share and the answers must be the model's (formal/trace.ts).
import { importJWK, SignJWT } from "jose";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { conforms, type World } from "../formal/trace";
import type { Env } from "../src/config";
import worker, { BodyCache } from "../src/index";
import { AUD, AUTHOR, settings, startCerts, VIEWER } from "./access";
import { BY, storeEnv } from "./model-world";

const SLUG = "aaaaaaaaaaaa";
const GUEST = "guest@example.net";
const APP = "https://app.example.com";

let certs: Awaited<ReturnType<typeof startCerts>>;
let jwt: Record<"author" | "member" | "guest", string>;
let later = 0;

beforeAll(async () => {
  certs = await startCerts();
  const key = await importJWK(certs.priv, "RS256");
  const sign = (email: string, audience: string) =>
    new SignJWT({ email, type: "app" }).setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(certs.teamUrl)
      .setAudience(audience).setIssuedAt().setExpirationTime("30d").sign(key);
  jwt = { author: await sign(AUTHOR, AUD), member: await sign(VIEWER, AUD), guest: await sign(GUEST, "htmlgate-test-guests") };
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => now() + later);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await certs.close();
});

async function accessWorld(): Promise<World> {
  const fake = storeEnv();
  const { store, sqlite } = fake;
  const vars = settings(certs.teamUrl, { PRIMARY_DOMAIN: "app.example.com", CONTENT_DOMAIN: "content.example.com", BODY_CACHE_ENABLED: "1" });
  let env = { ...vars, DB: fake.db, BODIES: fake.bucket } as unknown as Env;
  const edge = new Map<string, { body: ArrayBuffer; tag: string }>();
  const pending: Promise<unknown>[] = [];
  const context = (exports: unknown) => ({ waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, exports }) as unknown as ExecutionContext;
  const purge = async ({ tags }: { tags: string[] }) => {
    for (const [url, entry] of edge) if (tags.includes(entry.tag)) edge.delete(url);
    return { success: true };
  };
  const BodyCacheStub = {
    fetch: async (req: Request) => {
      const hit = edge.get(req.url);
      if (hit) return new Response(hit.body);
      const res = await new BodyCache(context(undefined), env).fetch(req);
      if (res.status !== 200) return res;
      const body = await res.arrayBuffer();
      edge.set(req.url, { body, tag: res.headers.get("cache-tag")! });
      return new Response(body);
    },
    purgeShare: (slugs: string[]) => new BodyCache({ cache: { purge } } as unknown as ExecutionContext, env).purgeShare(slugs),
  };
  const ctx = context({ BodyCache: BodyCacheStub });
  const settle = async () => {
    while (pending.length) await pending.shift();
  };

  const get = async (url: string, who?: keyof typeof jwt) => {
    const res = await worker.fetch!(new Request(url, who ? { headers: { "cf-access-jwt-assertion": jwt[who] } } : {}) as never, env, ctx);
    const text = await res.text();
    await settle();
    return { status: res.status, text };
  };
  /** The Version a reader is served, 0 for none. */
  const read = async (url: string, who?: keyof typeof jwt) => {
    const { status, text } = await get(url, who);
    return status === 200 ? Number(/<p>(\d)/.exec(text)![1]) : 0;
  };

  const input = { author: AUTHOR, slug: SLUG, tokenId: BY, limit: 1 << 30, kind: "page" as const, files: null, size: 4, expiry: { at: null, set: false } };
  await store.createShare({ ...input, body: "<p>1", title: "t", description: null, tags: "{}", now: Date.now() });
  let ticket = "";
  const patch = (change: Parameters<typeof store.updateSettings>[2]) => store.updateSettings(AUTHOR, SLUG, change, { kind: "token", id: BY }, Date.now());
  const share = sqlite.prepare("SELECT public, read_scope, recipient_emails, latest_version, deleted_at FROM shares WHERE slug = ?");

  const act: World["act"] = {
    Publish: () => (share.get(SLUG) as { latest_version: number } | undefined)?.latest_version === 1 && store.addVersion({ ...input, body: "<p>2", now: Date.now() }),
    Age: () => {
      if (!ticket) return false;
      later += 2 * 60 * 60 * 1000;
    },
    Disallow: () => void (env = { ...env, ALLOWLIST: AUTHOR }),
    Expire: () => sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ? AND deleted_at IS NULL AND expires_at IS NULL").run(SLUG).changes > 0,
    Delete: () => store.deleteShare(AUTHOR, SLUG, BY, Date.now()),
    Cron: async () => {
      await worker.scheduled({} as ScheduledController, env, ctx);
      await settle();
    },
    Erase: async () => {
      const req = new Request(`${APP}/erase`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": jwt.author, origin: APP, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ share: SLUG, confirm: "1" }).toString(),
      });
      await worker.fetch!(req as never, env, ctx);
      await settle();
    },
  };
  for (const vis of ["private", "restricted", "gated", "public"] as const) act[`SetVis("${vis}")`] = () => patch({ visibility: vis });
  act["List(TRUE)"] = () => patch({ emails: [GUEST, VIEWER] });
  act["List(FALSE)"] = () => patch({ emails: [] });
  for (const who of ["member", "guest"] as const) {
    act[`Open("${who}")`] = async () => {
      const sealed = /content\.example\.com\/c\/([A-Za-z0-9_-]+)\/raw/.exec((await get(`${APP}/s/${SLUG}`, who)).text)?.[1];
      if (sealed) ticket = sealed;
    };
  }

  return {
    act,
    see: async () => ({
      member: await read(`${APP}/s/${SLUG}/raw`, "member"),
      guest: await read(`${APP}/s/${SLUG}/raw`, "guest"),
      anon: await read(`${APP}/p/${SLUG}/raw`),
      ticket: ticket ? await read(`https://content.example.com/c/${ticket}/raw`) : 0,
      cached: edge.size > 0,
    }),
  };
}

test("Access: readers, visibility, recipients, Versions, tickets, Allowlist, expiry, erase and the edge cache", async () => {
  expect((await conforms("Access", accessWorld)).states).toBeGreaterThan(400);
}, 180_000);
