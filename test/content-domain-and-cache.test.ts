import { afterAll, beforeAll, describe, expect, inject, test, vi } from "vitest";
import worker, { BodyCache } from "../src/index";
import { readConfig, type Env } from "../src/config";
import { importTicketKey, sealTicket } from "../src/ticket";
import { writeStoreZip } from "../src/zip";
import { fakeEnv, windowLimit } from "./fake-env";
import { AUTHOR, AUD, VIEWER, settings, startInstance, type Instance } from "./global-setup";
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
  purgeResponse?: { ok?: boolean; success?: boolean; errors?: unknown[] };
} = {}) {
  const waits: Promise<unknown>[] = [];
  const bcCtx = {
    waitUntil() {},
    cache: {
      async invalidate() { throw new Error("Unexpected cache invalidation"); },
      async purge(arg: { tags?: string[] }) {
        opts.trackPurges?.push(arg.tags ?? []);
        return opts.purgeResponse ?? { success: true, errors: [] };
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

  test("BodyCache validates keys/methods and returns immutable Cache-Tag headers on valid blobs", async () => {
    const { env, bucket } = makeEnv(teamUrl());
    await bucket.put("bodies/AAAAAAAAAAAA/deadbeef", "<p>hello</p>");
    const bc = new BodyCache({ waitUntil: () => {} } as unknown as ExecutionContext, env);

    expect((await bc.fetch(new Request("https://body-cache.internal/wrong?slug=AAAAAAAAAAAA&key=bodies/AAAAAAAAAAAA/deadbeef"))).status).toBe(404);
    expect((await bc.fetch(new Request("https://body-cache.internal/v1/body?slug=bad&key=bodies/bad/x"))).status).toBe(400);
    expect((await bc.fetch(new Request("https://body-cache.internal/v1/body?slug=AAAAAAAAAAAA&key=bodies/BBBBBBBBBBBB/x"))).status).toBe(400);
    expect((await bc.fetch(new Request("https://body-cache.internal/v1/body?slug=AAAAAAAAAAAA&key=bodies/AAAAAAAAAAAA/missing"))).status).toBe(404);

    const ok = await bc.fetch(new Request("https://body-cache.internal/v1/body?slug=AAAAAAAAAAAA&key=bodies/AAAAAAAAAAAA/deadbeef&ct=text%2Fhtml%3B%20charset%3Dutf-8"));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(ok.headers.get("cache-tag")).toBe("share-AAAAAAAAAAAA");
    expect(await ok.text()).toBe("<p>hello</p>");
  });

  test("gateway checks D1 auth before BodyCache, strips Cookie/Auth, isolates contentDomain, and purges cache on writes/erase/expiry", async () => {
    const { env, sqlite } = makeEnv(teamUrl());
    const { raw: bearer } = await seedApiToken(sqlite);
    const purges: string[][] = [];
    const gatewayPurges: string[][] = [];
    const { ctx, exportsCalls, settle } = makeCtx(env, { enableBodyCache: true, trackPurges: purges, trackGatewayPurges: gatewayPurges });

    const authorHeaders = async () => ({
      "cf-access-jwt-assertion": await accessJwt(AUTHOR),
      cookie: "CF_Authorization=sensitive-session-cookie",
      authorization: "Bearer top-secret",
    });

    // Publish single-page Share and multi-file site Share
    const createPage = await worker.fetch(
      new Request("https://app.example.com/api/shares", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ title: "Page P3", html: "<!doctype html><h1>Cached Page</h1>" }),
      }),
      env,
      ctx,
    );
    expect(createPage.status).toBe(201);
    const pageMeta = (await createPage.json()) as { slug: string };

    const siteZip = writeStoreZip([{ path: "index.html", data: new TextEncoder().encode("<p>Site P3</p>") }]);
    const createSite = await worker.fetch(
      new Request("https://app.example.com/api/shares?title=Site%20P3", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/zip" },
        body: new Uint8Array(siteZip),
      }),
      env,
      ctx,
    );
    expect(createSite.status).toBe(201);
    const siteMeta = (await createSite.json()) as { slug: string };

    // Viewer renders frame-src 'self' https://content.example.com and embeds /c/<ticket>/raw and /f/<ticket>/
    const viewPage = await worker.fetch(new Request(`https://app.example.com/s/${pageMeta.slug}`, { headers: await authorHeaders() }), env, ctx);
    expect(viewPage.status).toBe(200);
    expect(viewPage.headers.get("content-security-policy")).toContain("frame-src 'self' https://content.example.com");
    const viewPageHtml = await viewPage.text();
    const rawTicketMatch = /src="https:\/\/content\.example\.com(\/c\/[A-Za-z0-9_-]+\/raw)"/.exec(viewPageHtml);
    expect(rawTicketMatch).not.toBeNull();
    expect(viewPageHtml).toContain('sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"');
    expect(viewPageHtml).not.toContain("allow-same-origin");

    const viewSite = await worker.fetch(new Request(`https://app.example.com/s/${siteMeta.slug}`, { headers: await authorHeaders() }), env, ctx);
    expect(viewSite.status).toBe(200);
    const viewSiteHtml = await viewSite.text();
    const siteTicketMatch = /src="https:\/\/content\.example\.com(\/f\/[A-Za-z0-9_-]+\/)"/.exec(viewSiteHtml);
    expect(siteTicketMatch).not.toBeNull();

    // Denied/revoked viewer never calls BodyCache
    exportsCalls.length = 0;
    const unauthed = await worker.fetch(new Request(`https://app.example.com/s/${pageMeta.slug}/raw`), env, ctx);
    expect(unauthed.status).toBe(404);
    expect(exportsCalls).toHaveLength(0);

    // Fetch via contentDomain: serves /c/<ticket>/raw & /f/<ticket>/ via BodyCache WITHOUT forwarding cookies/auth
    const rawRes = await worker.fetch(
      new Request(`https://content.example.com${rawTicketMatch![1]}`, { headers: { cookie: "CF_Authorization=leak", authorization: "Bearer leak" } }),
      env,
      ctx,
    );
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("cache-control")).toBe("no-store");
    expect(rawRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(rawRes.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' https://app.example.com`);
    expect(rawRes.headers.get("content-security-policy")).toContain("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox");
    expect(await rawRes.text()).toContain("Cached Page");
    expect(exportsCalls).toHaveLength(1);
    expect(exportsCalls[0]!.headers.get("cookie")).toBeNull();
    expect(exportsCalls[0]!.headers.get("authorization")).toBeNull();

    const siteFileRes = await worker.fetch(new Request(`https://content.example.com${siteTicketMatch![1]}index.html`), env, ctx);
    expect(siteFileRes.status).toBe(200);
    expect(siteFileRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(siteFileRes.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' https://app.example.com`);
    expect(await siteFileRes.text()).toContain("Site P3");
    expect(exportsCalls).toHaveLength(2);

    // contentDomain blocks every management/landing/viewer/export path even with Author JWT + Cookie
    for (const badPath of ["/", `/s/${pageMeta.slug}`, `/s/${pageMeta.slug}/raw`, `/p/${pageMeta.slug}`, `/p/${pageMeta.slug}/pdf`, `/p/${pageMeta.slug}/card.jpg`, "/tokens", "/metrics", "/api/shares", "/ui/api/shares", `/shares/${pageMeta.slug}/settings`]) {
      const blocked = await worker.fetch(new Request(`https://content.example.com${badPath}`, { headers: await authorHeaders() }), env, ctx);
      expect(blocked.status, `contentDomain ${badPath}`).toBe(404);
    }
    const contentRobots = await worker.fetch(new Request("https://content.example.com/robots.txt"), env, ctx);
    expect(contentRobots.status).toBe(200);
    expect(await contentRobots.text()).toBe("User-agent: *\nDisallow: /\n");

    // Public Share on contentDomain serves /p/<slug>/raw and /p/<slug>/<n>/*, and purges cache on visibility change, update, erase, and scheduled expiry
    purges.length = 0;
    const pubRes = await worker.fetch(
      new Request(`https://app.example.com/api/shares/${pageMeta.slug}/visibility`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ public: true }),
      }),
      env,
      ctx,
    );
    expect(pubRes.status).toBe(200);
    await settle();
    expect(purges).toContainEqual([`share-${pageMeta.slug}`]);

    const pubRaw = await worker.fetch(new Request(`https://content.example.com/p/${pageMeta.slug}/raw`), env, ctx);
    expect(pubRaw.status).toBe(200);
    expect(await pubRaw.text()).toContain("Cached Page");

    // Disabled BODY_CACHE_ENABLED never calls ctx.exports.BodyCache fetch or purgeShare
    exportsCalls.length = 0;
    purges.length = 0;
    const offEnv: Env = { ...env, BODY_CACHE_ENABLED: "0" };
    const directRes = await worker.fetch(new Request(`https://content.example.com/p/${pageMeta.slug}/raw`), offEnv, ctx);
    expect(directRes.status).toBe(200);
    expect(exportsCalls).toHaveLength(0);
    const offUpd = await worker.fetch(
      new Request(`https://app.example.com/api/shares/${pageMeta.slug}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ html: "<!doctype html><h1>Off Page</h1>" }),
      }),
      offEnv,
      ctx,
    );
    expect(offUpd.status).toBe(200);
    await settle();
    expect(purges).toHaveLength(0);

    // PUT update + /erase trigger cache purge
    purges.length = 0;
    const upd = await worker.fetch(
      new Request(`https://app.example.com/api/shares/${pageMeta.slug}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ html: "<!doctype html><h1>Updated Page</h1>" }),
      }),
      env,
      ctx,
    );
    expect(upd.status).toBe(200);
    await settle();
    expect(purges).toContainEqual([`share-${pageMeta.slug}`]);

    purges.length = 0;
    const eraseRes = await worker.fetch(
      new Request("https://app.example.com/erase", {
        method: "POST",
        headers: {
          ...(await authorHeaders()),
          "sec-fetch-site": "same-origin",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ share: pageMeta.slug, confirm: "1" }).toString(),
      }),
      env,
      ctx,
    );
    expect(eraseRes.status).toBe(303);
    await settle();
    expect(purges).toContainEqual([`share-${pageMeta.slug}`]);

    // Scheduled expiry also purges cache for expired Shares, and zero gateway cache.purge calls occurred
    purges.length = 0;
    sqlite.prepare("UPDATE shares SET expires_at = 100 WHERE slug = ?").run(siteMeta.slug);
    await worker.scheduled!({} as ScheduledController, env, ctx);
    await settle();
    expect(purges).toContainEqual([`share-${siteMeta.slug}`]);
    expect(gatewayPurges).toEqual([]);

    // BodyCache.purgeShare logs and returns { ok: false } if cache.purge resolves { ok: false }
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failBc = makeCtx(env, { purgeResponse: { ok: false, errors: ["purge failed"] } }).bodyCache;
      const purgeOutcome = await failBc.purgeShare(["AbCdEfGhIjKl"]);
      expect(purgeOutcome.ok).toBe(false);
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }

    // Real AES-GCM sealed tickets via sealTicket(): live ticket -> 200 control, expired ticket -> 404 fail closed
    const liveTicketShareRes = await worker.fetch(
      new Request("https://app.example.com/api/shares", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ title: "Ticket Share", html: "<!doctype html><h1>Ticket Body</h1>" }),
      }),
      env,
      ctx,
    );
    expect(liveTicketShareRes.status).toBe(201);
    const liveTicketSlug = ((await liveTicketShareRes.json()) as { slug: string }).slug;
    const tkKey = await importTicketKey(ticketSecret());
    expect(tkKey).not.toBeNull();
    const validTicket = await sealTicket(tkKey!, AUD, { slug: liveTicketSlug, n: 1, email: AUTHOR, exp: Date.now() + 60_000 });
    const validRaw = await worker.fetch(new Request(`https://content.example.com/c/${validTicket}/raw`), env, ctx);
    expect(validRaw.status).toBe(200);
    expect(await validRaw.text()).toContain("Ticket Body");

    // Rejecting BodyCache.fetch falls back cleanly to direct R2 without 500
    const errFallbackSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failFetchCtx = makeCtx(env, { failCacheFetch: true }).ctx;
      const fallbackRaw = await worker.fetch(new Request(`https://content.example.com/c/${validTicket}/raw`), env, failFetchCtx);
      expect(fallbackRaw.status).toBe(200);
      expect(await fallbackRaw.text()).toContain("Ticket Body");
      expect(errFallbackSpy).toHaveBeenCalledWith("cache read", expect.any(Error));
    } finally {
      errFallbackSpy.mockRestore();
    }

    const expiredTicket = await sealTicket(tkKey!, AUD, { slug: liveTicketSlug, n: 1, email: AUTHOR, exp: Date.now() - 1000 });
    const expiredRaw = await worker.fetch(new Request(`https://content.example.com/c/${expiredTicket}/raw`), env, ctx);
    expect(expiredRaw.status).toBe(404);
  });

  describe("real workerd deployment with contentDomain and BodyCache vars", () => {
    let inst: Instance;

    beforeAll(async () => {
      inst = await startInstance({
        ...settings(inject("teamUrl")),
        BODY_CACHE_ENABLED: "1",
        PRIMARY_DOMAIN: "app.example.com",
        CONTENT_DOMAIN: "content.example.com",
      });
    }, 120_000);

    afterAll(() => inst?.stop());

    test("workerd boots cleanly with BodyCache WorkerEntrypoint exported and frames viewer via contentDomain", async () => {
      const tokRes = await fetch(`${inst.base}/tokens`, {
        method: "POST",
        headers: {
          "cf-access-jwt-assertion": await accessJwt(AUTHOR),
          origin: inst.base,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ name: "workerd-p3" }).toString(),
      });
      const tok = /<code id="new-token">(hg_[A-Za-z0-9]+)<\/code>/.exec(await tokRes.text())![1]!;
      const created = (await (await fetch(`${inst.base}/api/shares`, {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: JSON.stringify({ title: "Workerd Phase3", html: "<!doctype html><p>ok</p>" }),
      })).json()) as { slug: string };

      const view = await fetch(`${inst.base}/s/${created.slug}`, {
        headers: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) },
      });
      expect(view.status).toBe(200);
      expect(view.headers.get("content-security-policy")).toContain("frame-src 'self' https://content.example.com");
      const html = await view.text();
      expect(html).toMatch(/src="https:\/\/content\.example\.com\/c\/[A-Za-z0-9_-]+\/raw"/);
    });
  });
});
