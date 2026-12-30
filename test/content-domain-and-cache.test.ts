import { describe, expect, inject, test, vi } from "vitest";
import worker, { BodyCache } from "../src/index";
import { readConfig, type Env } from "../src/config";
import { importTicketKey, sealTicket } from "../src/ticket";
import { writeZip } from "../packages/cli/src/zip";
import { fakeEnv, windowLimit } from "./fake-env";
import { AUTHOR, AUD, VIEWER } from "./instance";
import { accessJwt } from "./helpers";

function ticketSecret(): string {
  return Buffer.alloc(32, 7).toString("base64url");
}

function makeEnv(teamUrl: string, over: Partial<Env> = {}) {
  const f = fakeEnv();
  const env: Env = {
    DB: f.db,
    BODIES: f.bucket,
    WRITE_LIMIT: windowLimit(100) as unknown as RateLimit,
    VIEW_LIMIT: windowLimit(100) as unknown as RateLimit,
    ACCESS_TEAM_URL: teamUrl,
    ACCESS_AUD: AUD,
    ACCESS_GUEST_AUD: "htmlgate-test-guests",
    AUTHOR_EMAIL: AUTHOR,
    ALLOWLIST: `${AUTHOR},${VIEWER}`,
    TICKET_KEY: ticketSecret(),
    LANGUAGE: "en",
    BODY_CACHE_ENABLED: "1",
    PRIMARY_DOMAIN: "app.example.com",
    CONTENT_DOMAIN: "content.example.com",
    ...over,
  };
  return { ...f, env };
}

function makeCtx(env: Env, opts: {
  enableBodyCache?: boolean;
  failCacheFetch?: boolean;
  trackPurges?: string[][];
  trackGatewayPurges?: string[][];
} = {}) {
  const waits: Promise<unknown>[] = [];
  const bcCtx = {
    waitUntil() {},
    cache: {
      async invalidate() { throw new Error("Unexpected cache invalidation"); },
      async purge(arg: { tags?: string[] }) {
        opts.trackPurges?.push(arg.tags ?? []);
        return { success: true, errors: [] };
      },
    },
  } as unknown as ExecutionContext;
  const bodyCache = new BodyCache(bcCtx, env);
  const exportsCalls: Request[] = [];
  const ctx: ExecutionContext = {
    waitUntil(p: Promise<unknown>) {
      waits.push(Promise.resolve(p));
    },
    passThroughOnException() {},
    props: {},
    exports: (opts.enableBodyCache ?? true)
      ? ({
          BodyCache: {
            async fetch(req: Request) {
              exportsCalls.push(req);
              if (opts.failCacheFetch) throw new Error("cache rpc down");
              return bodyCache.fetch(req);
            },
            async purgeShare(slugs: string[]) {
              return bodyCache.purgeShare(slugs);
            },
          },
        } as unknown as Cloudflare.Exports)
      : ({} as Cloudflare.Exports),
    cache: {
      async invalidate() { throw new Error("Unexpected cache invalidation"); },
      async purge(arg: { tags?: string[] }) {
        opts.trackGatewayPurges?.push(arg.tags ?? []);
        return { success: true, errors: [] };
      },
    },
    tracing: {} as Tracing,
    abort() {},
    mapVirtualHost() { throw new Error("Unexpected virtual host mapping"); },
  };
  return {
    ctx,
    bodyCache,
    exportsCalls,
    async settle() {
      await Promise.allSettled(waits);
    },
  };
}

async function seedApiToken(sqlite: ReturnType<typeof fakeEnv>["sqlite"], id = "tokphase30001") {
  const raw = "hg_" + "T".repeat(40);
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))).toString("hex");
  sqlite.prepare("INSERT INTO tokens (id, author, name, digest, created_at, role, allow_public_write) VALUES (?, ?, ?, ?, ?, 'full', 1)").run(id, AUTHOR, "phase3-tok", digest, 1000);
  return { id, raw };
}

describe("BodyCache WorkerEntrypoint, cache purging, and cookie-free contentDomain", () => {
  const teamUrl = () => inject("teamUrl");

  test("readConfig fails closed on malformed BODY_CACHE_ENABLED, CONTENT_DOMAIN, or PRIMARY_DOMAIN", () => {
    const { env } = makeEnv(teamUrl());
    expect(readConfig(env)).toMatchObject({
      bodyCacheEnabled: true,
      primaryDomain: "app.example.com",
      contentDomain: "content.example.com",
    });

    expect(readConfig({ ...env, BODY_CACHE_ENABLED: "true" })).toBeNull();
    expect(readConfig({ ...env, BODY_CACHE_ENABLED: "2" })).toBeNull();
    expect(readConfig({ ...env, BODY_CACHE_ENABLED: "0" })?.bodyCacheEnabled).toBe(false);
    expect(readConfig({ ...env, CONTENT_DOMAIN: "content.example.com", PRIMARY_DOMAIN: undefined })).toBeNull();
    expect(readConfig({ ...env, CONTENT_DOMAIN: "app.example.com", PRIMARY_DOMAIN: "app.example.com" })).toBeNull();
    expect(readConfig({ ...env, CONTENT_DOMAIN: "https://content.example.com" })).toBeNull();
    expect(readConfig({ ...env, PRIMARY_DOMAIN: "bad_host" })).toBeNull();
  });

  test("BodyCache answers a body for Cloudflare to keep under its Share's tag, and never keeps a missing one", async () => {
    const { env, bucket } = makeEnv(teamUrl());
    await bucket.put("bodies/AAAAAAAAAAAA/deadbeef", "<p>hello</p>");
    const { bodyCache } = makeCtx(env);
    const ask = (key: string) => bodyCache.fetch(new Request(`https://body-cache.internal/${encodeURIComponent(JSON.stringify({ slug: "AAAAAAAAAAAA", contentType: "text/html; charset=utf-8", key }))}`));
    expect((await ask("bodies/AAAAAAAAAAAA/missing")).headers.get("cache-control")).toBe("no-store");
    const ok = await ask("bodies/AAAAAAAAAAAA/deadbeef");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(ok.headers.get("cache-tag")).toBe("share-AAAAAAAAAAAA");
    expect(ok.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await ok.text()).toBe("<p>hello</p>");
  });

  test("gateway checks D1 auth before BodyCache, strips Cookie/Auth, isolates contentDomain, and purges cache on writes/erase/expiry", async () => {
    const { env, sqlite } = makeEnv(teamUrl());
    const { raw: bearer } = await seedApiToken(sqlite);
    const purges: string[][] = [];
    const gatewayPurges: string[][] = [];
    const { ctx, exportsCalls, settle } = makeCtx(env, { enableBodyCache: true, trackPurges: purges, trackGatewayPurges: gatewayPurges });
    const app = "https://app.example.com";
    const content = "https://content.example.com";
    const hit = (url: string, init: RequestInit = {}, e: Env = env, c: ExecutionContext = ctx) => worker.fetch(new Request(url, init), e, c);
    const write = (method: string, path: string, body: string | Uint8Array<ArrayBuffer> | object, e: Env = env, type = "application/json") =>
      hit(app + path, { method, headers: { authorization: `Bearer ${bearer}`, "content-type": type }, body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body) }, e);
    const publish = async (path: string, body: object | Uint8Array<ArrayBuffer>, type?: string) => {
      const r = await write("POST", path, body, env, type);
      expect(r.status).toBe(201);
      return ((await r.json()) as { slug: string }).slug;
    };
    const author = async () => ({
      "cf-access-jwt-assertion": await accessJwt(AUTHOR), cookie: "CF_Authorization=sensitive-session-cookie", authorization: "Bearer top-secret",
    });

    const page = await publish("/api/shares", { title: "Page P3", html: "<!doctype html><h1>Cached Page</h1>" });
    const site = await publish("/api/shares?title=Site%20P3", new Uint8Array(writeZip([{ path: "index.html", data: new TextEncoder().encode("<p>Site P3</p>") }])), "application/zip");

    // The viewer frames /c/<ticket>/raw and /f/<ticket>/ from the content domain.
    const viewPage = await hit(`${app}/s/${page}`, { headers: await author() });
    expect(viewPage.status).toBe(200);
    expect(viewPage.headers.get("content-security-policy")).toContain(`frame-src 'self' ${content}`);
    const viewPageHtml = await viewPage.text();
    const rawPath = /src="https:\/\/content\.example\.com(\/c\/[A-Za-z0-9_-]+\/raw)"/.exec(viewPageHtml)?.[1];
    expect(rawPath).toBeTruthy();
    expect(viewPageHtml).toContain('sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"');
    expect(viewPageHtml).not.toContain("allow-same-origin");
    const viewSite = await hit(`${app}/s/${site}`, { headers: await author() });
    expect(viewSite.status).toBe(200);
    const sitePath = /src="https:\/\/content\.example\.com(\/f\/[A-Za-z0-9_-]+\/)"/.exec(await viewSite.text())?.[1];
    expect(sitePath).toBeTruthy();

    // A denied viewer never reaches BodyCache.
    exportsCalls.length = 0;
    expect((await hit(`${app}/s/${page}/raw`)).status).toBe(404);
    expect(exportsCalls).toHaveLength(0);

    // The content domain serves through BodyCache without forwarding cookies or authorization.
    const rawRes = await hit(content + rawPath, { headers: { cookie: "CF_Authorization=leak", authorization: "Bearer leak" } });
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("cache-control")).toBe("no-store");
    expect(rawRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(rawRes.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' ${app}`);
    expect(rawRes.headers.get("content-security-policy")).toContain("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox");
    expect(await rawRes.text()).toContain("Cached Page");
    expect(exportsCalls).toHaveLength(1);
    expect([exportsCalls[0]!.headers.get("cookie"), exportsCalls[0]!.headers.get("authorization")]).toEqual([null, null]);
    const siteFile = await hit(`${content}${sitePath}index.html`);
    expect(siteFile.status).toBe(200);
    expect(siteFile.headers.get("referrer-policy")).toBe("no-referrer");
    expect(siteFile.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' ${app}`);
    expect(await siteFile.text()).toContain("Site P3");
    expect(exportsCalls).toHaveLength(2);

    // It serves no management, viewer or export path, even with the Author's sign-in.
    for (const path of ["/", `/s/${page}`, `/s/${page}/raw`, `/p/${page}`, `/p/${page}/pdf`, `/p/${page}/card.jpg`, "/tokens", "/metrics", "/api/shares", "/ui/api/shares", `/shares/${page}/settings`]) {
      expect((await hit(content + path, { headers: await author() })).status, path).toBe(404);
    }
    const robots = await hit(`${content}/robots.txt`);
    expect([robots.status, await robots.text()]).toEqual([200, "User-agent: *\nDisallow: /\n"]);

    // A visibility change purges the Share's tag, and a Public Share then opens on the content domain.
    const tag = [`share-${page}`];
    purges.length = 0;
    expect((await write("POST", `/api/shares/${page}/visibility`, { public: true })).status).toBe(200);
    await settle();
    expect(purges).toContainEqual(tag);
    const pubRaw = await hit(`${content}/p/${page}/raw`);
    expect(pubRaw.status).toBe(200);
    expect(await pubRaw.text()).toContain("Cached Page");

    // With BODY_CACHE_ENABLED off, BodyCache is neither asked nor purged.
    exportsCalls.length = 0;
    purges.length = 0;
    const offEnv: Env = { ...env, BODY_CACHE_ENABLED: "0" };
    expect((await hit(`${content}/p/${page}/raw`, {}, offEnv)).status).toBe(200);
    expect(exportsCalls).toHaveLength(0);
    expect((await write("PUT", `/api/shares/${page}`, { html: "<!doctype html><h1>Off Page</h1>" }, offEnv)).status).toBe(200);
    await settle();
    expect(purges).toHaveLength(0);

    // A new Version, an erase and the scheduled expiry each purge; the gateway's own cache is never purged.
    expect((await write("PUT", `/api/shares/${page}`, { html: "<!doctype html><h1>Updated Page</h1>" })).status).toBe(200);
    await settle();
    expect(purges).toContainEqual(tag);
    purges.length = 0;
    const erased = await hit(`${app}/erase`, {
      method: "POST",
      headers: { ...(await author()), "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ share: page, confirm: "1" }).toString(),
    });
    expect(erased.status).toBe(303);
    await settle();
    expect(purges).toContainEqual(tag);
    purges.length = 0;
    sqlite.prepare("UPDATE shares SET expires_at = 100 WHERE slug = ?").run(site);
    await worker.scheduled!({} as ScheduledController, env, ctx);
    await settle();
    expect(purges).toContainEqual([`share-${site}`]);
    expect(gatewayPurges).toEqual([]);

    // Sealed tickets: a live one opens, an expired one is missing, and a failing BodyCache falls back to R2.
    const ticketed = await publish("/api/shares", { title: "Ticket Share", html: "<!doctype html><h1>Ticket Body</h1>" });
    const key = await importTicketKey(ticketSecret());
    const ticket = (exp: number) => sealTicket(key!, AUD, { slug: ticketed, n: 1, email: AUTHOR, exp });
    const live = `${content}/c/${await ticket(Date.now() + 60_000)}/raw`;
    const liveRes = await hit(live);
    expect(liveRes.status).toBe(200);
    expect(await liveRes.text()).toContain("Ticket Body");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const fallback = await hit(live, {}, env, makeCtx(env, { failCacheFetch: true }).ctx);
      expect(fallback.status).toBe(200);
      expect(await fallback.text()).toContain("Ticket Body");
      expect(log).toHaveBeenCalledWith("cache read", expect.any(Error), expect.anything());
    } finally {
      log.mockRestore();
    }
    expect((await hit(`${content}/c/${await ticket(Date.now() - 1000)}/raw`)).status).toBe(404);
  });
});

test("BodyCache purges 100 tags to a call, and a failed call does not stop the rest", async () => {
  const slugs = Array.from({ length: 201 }, (_, i) => String(i).padStart(12, "0"));
  const calls: string[][] = [];
  const purge = async ({ tags }: { tags: string[] }) => {
    calls.push(tags);
    if (calls.length === 1) return { success: false, errors: ["refused once"] };
    if (calls.length === 2) throw new Error("thrown once");
    return { success: true };
  };
  const cache = new BodyCache({ cache: { purge } } as unknown as ExecutionContext, {} as Env);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await cache.purgeShare(slugs);
    expect(log.mock.calls.map(([, wrong]) => String(wrong))).toEqual(["refused once", "Error: thrown once"]);
  } finally {
    log.mockRestore();
  }
  expect(calls.map((tags) => tags.length)).toEqual([100, 100, 1]);
  expect(calls.flat()).toEqual(slugs.map((slug) => `share-${slug}`));
});
