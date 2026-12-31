// Access.tla against the real Worker: signed Access tokens, real D1 writes, the real cron and /erase, a sealed
// ticket taken from the viewer page. After every step each kind of reader asks for the Share, naming the object that holds
// it as a frame does, and the answers must be the model's (formal/trace.ts): the name opens nothing.
import { importJWK, SignJWT } from "jose";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { conforms, type World } from "../formal/trace";
import type { Env } from "../src/config";
import worker from "../src/index";
import { AUD, AUTHOR, settings, startCerts, VIEWER } from "./access";
import { aPage, full, storeEnv } from "./model-world";

const SLUG = "aaaaaaaaaaaa";
const GUEST = "guest@example.net";
const APP = "https://app.example.com";

let certs: Awaited<ReturnType<typeof startCerts>>;
let jwt: Record<"author" | "member" | "guest", string>;

beforeAll(async () => {
  certs = await startCerts();
  const key = await importJWK(certs.priv, "RS256");
  const sign = (email: string, audience: string) =>
    new SignJWT({ email, type: "app" }).setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(certs.teamUrl)
      .setAudience(audience).setIssuedAt().setExpirationTime("30d").sign(key);
  jwt = { author: await sign(AUTHOR, AUD), member: await sign(VIEWER, AUD), guest: await sign(GUEST, "htmlgate-test-guests") };
});

afterAll(async () => {
  vi.restoreAllMocks();
  await certs.close();
});

async function accessWorld(): Promise<World> {
  const fake = storeEnv();
  const { store, sqlite } = fake;
  const vars = settings(certs.teamUrl, { PRIMARY_DOMAIN: "app.example.com", CONTENT_DOMAIN: "content.example.com" });
  let env = { ...vars, DB: fake.db, BODIES: fake.bucket } as unknown as Env;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const settle = async () => {
    while (pending.length) await pending.shift();
  };

  const get = async (url: string, who?: keyof typeof jwt) => {
    const res = await worker.fetch(new Request(url, who ? { headers: { "cf-access-jwt-assertion": jwt[who] } } : {}), env, ctx);
    const text = await res.text();
    await settle();
    return { status: res.status, text };
  };
  /** The Version a reader is served, 0 for none. */
  const read = async (url: string, who?: keyof typeof jwt) => {
    const { status, text } = await get(url, who);
    return status === 200 ? Number(/<p>(\d)/.exec(text)![1]) : 0;
  };

  await store.createShare({ ...aPage(SLUG, { body: "<p>1" }), title: "t" });
  let ticket = "", object = "";
  const newest = sqlite.prepare("SELECT body_key FROM versions WHERE slug = ? ORDER BY n DESC LIMIT 1");
  const patch = (change: Parameters<typeof store.updateSettings>[2]) => store.updateSettings(AUTHOR, SLUG, change, full(), Date.now());
  const share = sqlite.prepare("SELECT public, read_scope, recipient_emails, latest_version, deleted_at FROM shares WHERE slug = ?");

  const act: World["act"] = {
    Publish: () => (share.get(SLUG) as { latest_version: number } | undefined)?.latest_version === 1 && store.addVersion(aPage(SLUG, { body: "<p>2" })),
    Age: () => {
      if (!ticket) return false;
      fake.advance(2 * 60 * 60 * 1000);
    },
    Disallow: () => void (env = { ...env, ALLOWLIST: AUTHOR }),
    Expire: () => sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ? AND deleted_at IS NULL AND expires_at IS NULL").run(SLUG).changes > 0,
    Delete: () => store.deleteShare(AUTHOR, SLUG, full(), Date.now()),
    Cron: async () => {
      await worker.scheduled({} as ScheduledController, env);
    },
    Erase: async () => {
      const req = new Request(`${APP}/erase`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": jwt.author, origin: APP, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ share: SLUG, confirm: "1" }).toString(),
      });
      await worker.fetch(req, env, ctx);
      await settle();
    },
  };
  for (const vis of ["private", "restricted", "gated", "public"] as const) act[`SetVis("${vis}")`] = () => patch({ visibility: vis });
  act["List(TRUE)"] = () => patch({ emails: [GUEST, VIEWER] });
  act["List(FALSE)"] = () => patch({ emails: [] });
  for (const who of ["member", "guest"] as const) {
    act[`Open("${who}")`] = async () => {
      const sealed = /content\.example\.com(\/c\/[A-Za-z0-9_-]+\/raw\?o=[0-9a-f]{32})"/.exec((await get(`${APP}/s/${SLUG}`, who)).text)?.[1];
      if (sealed) ticket = sealed;
    };
  }

  fake.tick(act);
  return {
    act,
    see: async () => {
      object = (newest.get(SLUG) as { body_key: string } | undefined)?.body_key.split("/")[2] ?? object;
      return {
        member: await read(`${APP}/s/${SLUG}/raw?o=${object}`, "member"),
        guest: await read(`${APP}/s/${SLUG}/raw?o=${object}`, "guest"),
        anon: await read(`${APP}/p/${SLUG}/raw?o=${object}`),
        ticket: ticket ? await read(`https://content.example.com${ticket}`) : 0,
      };
    },
  };
}

test("Access: readers, visibility, recipients, Versions, tickets, Allowlist, expiry and erase", async () => {
  expect((await conforms("Access", accessWorld)).states).toBeGreaterThan(400);
}, 180_000);
