// Erasing a Share for good: the one hard delete, for a request to erase someone's data. Only the Author, signed in,
// from this Instance's own page; every Version, the Share's record and its bodies in R2 go, and the hourly cleanup
// finishes the bodies if R2 fails at the time. Runs the real Worker in-process (test/reviewer-beta10-harness.ts).
import { afterAll, describe, expect, test } from "vitest";
import { writeZip } from "../packages/cli/src/zip";
import { AUTHOR, PAGE, startInstance, stopAccess, VIEWER, type Instance } from "./reviewer-beta10-harness";

afterAll(stopAccess);

const FORM = { "content-type": "application/x-www-form-urlencoded" };

async function publish(i: Instance, versions = 1, title = "Report on someone"): Promise<string> {
  const r = await i.api("POST", "/api/shares", { html: PAGE, title });
  expect(r.status).toBe(201);
  for (let n = 2; n <= versions; n++) {
    expect((await i.api("PUT", `/api/shares/${r.json.slug}`, { html: PAGE + n, title })).status).toBe(200);
  }
  return r.json.slug;
}

/** What the Instance holds for a Share: its row, its Versions, its ledgered bodies and its bodies in R2. */
function held(i: Instance, slug: string, keys: string[]) {
  return {
    share: i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM shares WHERE slug = ?", slug).n,
    versions: i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM versions WHERE slug = ?", slug).n,
    trash: keys.filter((k) => i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM trash WHERE body_key = ?", k).n > 0).length,
    objects: keys.filter((k) => i.fake.objects.has(k)).length,
  };
}
const keysOf = (i: Instance, slug: string) => i.fake.rows<{ body_key: string }>("SELECT body_key FROM versions WHERE slug = ?", slug).map((r) => r.body_key);

/** An erase as the Share page's question sends it (confirmed); `confirm: false` is the home's first step. */
const erase = (i: Instance, share: string, init: { as?: string; headers?: Record<string, string>; confirm?: boolean } = {}) =>
  i.call("/erase", { method: "POST", as: init.as ?? AUTHOR, headers: init.headers ?? { ...FORM, origin: i.HOST },
    body: new URLSearchParams(init.confirm === false ? { share } : { share, confirm: "1" }).toString() });

describe("the Author erases a Share for good", () => {
  test("from the Share's page: every Version, the record and the bodies go, and its links answer like a Share that never existed", async () => {
    const i = await startInstance();
    const slug = await publish(i, 2);
    const keys = keysOf(i, slug);
    expect(held(i, slug, keys)).toEqual({ share: 1, versions: 2, trash: 0, objects: 2 });

    const page = await (await i.call(`/s/${slug}`, { as: AUTHOR })).text();
    expect(page).toContain('<form method="post" action="/erase">');
    expect(page).toContain(`<input type="hidden" name="share" value="${slug}"><input type="hidden" name="confirm" value="1">`);

    const r = await erase(i, slug);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`/?erased=${slug}`);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(held(i, slug, keys)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });

    const gone = await i.call(`/s/${slug}`, { as: AUTHOR });
    const never = await i.call("/s/AAAAAAAAAAAA", { as: AUTHOR });
    expect(gone.status).toBe(404);
    expect(await gone.text()).toBe(await never.text());
    const api = await i.api("GET", `/api/shares/${slug}`);
    expect(api.status).toBe(404);
    expect(api.json.error.code).toBe("not_found");

    const home = await i.call(`/?erased=${slug}`, { as: AUTHOR });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain(`<code>${slug}</code> is no longer available. Erasure removes the Share and its Version records immediately. Stored files are deleted separately`);
  });

  test("a link naming a live Share never makes the home say it was erased, and reflects nothing off-shape", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    for (const [query, reflected] of [[`erased=${slug}`, ""], ["erased=//evil.com", "evil.com"], ["erased=%3Cimg%3E", "<img"], ["erased=https://evil.com", "evil.com"], ["next=//evil.com", ""], ["redirect=//evil.com", ""]] as const) {
      const r = await i.call(`/?${query}`, { as: AUTHOR });
      const body = await r.text();
      expect([r.status, r.headers.get("location")], query).toEqual([200, null]);
      expect(body, query).not.toContain("is no longer available");
      if (reflected) expect(body, query).not.toContain(reflected);
    }
    expect(await (await i.call(`/?erased=${slug}`, { as: VIEWER })).text()).not.toContain("is no longer available");
  });

  test("a Share already deleted, from the home's form, by its link", async () => {
    const i = await startInstance();
    const home = await (await i.call("/", { as: AUTHOR })).text();
    expect(home).toContain('<form method="post" action="/erase"');
    expect(home).toContain('name="share"');
    // A Share's link from either path, its raw link, or the slug alone.
    const forms = [(s: string) => `${i.HOST}/s/${s}`, (s: string) => `${i.HOST}/p/${s}/raw?v=1`, (s: string) => ` ${s} `];
    for (const form of forms) {
      const slug = await publish(i);
      const keys = keysOf(i, slug);
      expect((await i.api("DELETE", `/api/shares/${slug}`)).status).toBe(204);
      // A soft delete keeps the record and the bodies.
      expect(held(i, slug, keys)).toEqual({ share: 1, versions: 1, trash: 0, objects: 1 });
      const r = await erase(i, form(slug));
      expect(r.status, form(slug)).toBe(303);
      expect(held(i, slug, keys)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
    }
  });

  test("from the home, the Author first sees which Share a link names, and nothing is erased until they confirm", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    const keys = keysOf(i, slug);
    const ask = await erase(i, `${i.HOST}/s/${slug}`, { confirm: false });
    expect(ask.status).toBe(200);
    const body = await ask.text();
    expect(body).toContain("Erase this Share?");
    expect(body).toContain("<strong>Report on someone</strong>");
    expect(body).toContain(`<input type="hidden" name="share" value="${slug}"><input type="hidden" name="confirm" value="1">`);
    // Only confirm=1 confirms.
    for (const confirm of ["0", "", "true", "11"]) {
      const r = await i.call("/erase", { method: "POST", as: AUTHOR, headers: { ...FORM, origin: i.HOST }, body: `share=${slug}&confirm=${confirm}` });
      expect(r.status, confirm).toBe(200);
    }
    expect(held(i, slug, keys)).toEqual({ share: 1, versions: 1, trash: 0, objects: 1 });
    expect((await erase(i, slug)).status).toBe(303);
    expect(held(i, slug, keys)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
  });

  test("a Share's title is escaped in the Share page's question and the home's", async () => {
    const i = await startInstance();
    const slug = await publish(i, 1, `<img src=x onerror=alert(1)> & "quote"`);
    for (const r of [await i.call(`/s/${slug}`, { as: AUTHOR }), await erase(i, slug, { confirm: false })]) {
      const body = await r.text();
      expect(body).not.toContain("<img src=x");
      expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;");
    }
    expect(await (await i.call(`/s/${slug}`, { as: AUTHOR })).text()).not.toMatch(/<details[^>]*\sopen/);
  });

  test("an expired Share, purged or not, and one whose purge met an R2 outage, can still be erased", async () => {
    const i = await startInstance();
    const expire = (slug: string) => i.fake.sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(slug);
    // Expired and not yet purged: it answers as missing, and its Author erases it by link.
    const a = await publish(i, 2);
    const keysA = keysOf(i, a);
    expire(a);
    expect((await i.call(`/s/${a}`, { as: AUTHOR })).status).toBe(404);
    expect((await erase(i, a)).status).toBe(303);
    expect(held(i, a, keysA)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
    // Purged: only the record, marked deleted, remains.
    const b = await publish(i);
    expire(b);
    await i.cron();
    expect((await erase(i, b)).status).toBe(303);
    expect(held(i, b, [])).toMatchObject({ share: 0 });
    // Purged while R2 was down: ledgered bodies that no Version points at.
    const c = await publish(i, 2);
    const keysC = keysOf(i, c);
    expire(c);
    i.fake.hooks.failBucketDelete = true;
    await i.cron().catch(() => undefined);
    i.fake.hooks.failBucketDelete = false;
    expect(held(i, c, keysC)).toMatchObject({ versions: 0, trash: 2, objects: 2 });
    expect((await erase(i, c)).status).toBe(303);
    expect(held(i, c, keysC)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
  });

  test("an R2 listing in several pages: every page of the Share's prefix is deleted", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    const other = await publish(i);
    for (let n = 0; n < 5; n++) await i.fake.bucket.put(`bodies/${slug}/orphan${n}`, "late");
    let pages = 0;
    (i.fake.bucket as unknown as { list: (o?: { prefix?: string; cursor?: string }) => Promise<unknown> }).list = async (o = {}) => {
      pages++;
      const all = [...i.fake.objects.keys()].filter((k) => k.startsWith(o.prefix ?? "") && (o.cursor === undefined || k > o.cursor)).sort();
      const some = all.slice(0, 2);
      return { objects: some.map((key) => ({ key, size: i.fake.objects.get(key)!.length })), truncated: all.length > 2, cursor: some.at(-1) };
    };
    expect((await erase(i, slug)).status).toBe(303);
    expect(pages).toBeGreaterThanOrEqual(3);
    expect([...i.fake.objects.keys()].filter((k) => k.startsWith(`bodies/${slug}/`))).toEqual([]);
    expect(held(i, other, keysOf(i, other))).toMatchObject({ share: 1, objects: 1 });
  });

  test.each(["after the upload", "before the upload"])("an erase that lands %s of a publish: the publish fails and nothing is left", async (when) => {
    const i = await startInstance();
    const slug = await publish(i);
    const bucket = i.fake.bucket as unknown as { put: (k: string, v: string | Uint8Array, o?: unknown) => Promise<void> };
    const put = bucket.put.bind(bucket);
    bucket.put = async (k, v, o) => {
      bucket.put = put;
      if (when === "after the upload") await put(k, v, o);
      expect((await erase(i, slug)).status).toBe(303);
      if (when === "before the upload") await put(k, v, o);
    };
    expect((await i.api("PUT", `/api/shares/${slug}`, { html: PAGE + "racing" })).status).toBe(404);
    await i.cron();
    expect(held(i, slug, [])).toMatchObject({ share: 0, versions: 0 });
    expect([...i.fake.objects.keys()].filter((k) => k.startsWith(`bodies/${slug}/`))).toEqual([]);
    expect(i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM trash").n).toBe(0);
  });

  test("the erased Share's bodies go at once even behind a backlog of other due bodies", async () => {
    const i = await startInstance();
    const slug = await publish(i, 2);
    const keys = keysOf(i, slug);
    // 600 older due bodies, more than a whole cleanup run takes.
    const insert = i.fake.sqlite.prepare("INSERT INTO trash (body_key, size, due_at) VALUES (?, 1, 1)");
    for (let n = 0; n < 600; n++) insert.run(`backlog-${n}`);
    expect((await erase(i, slug)).status).toBe(303);
    expect(held(i, slug, keys)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
  });

  test("an upload never ledgered under the Share's prefix goes too, and nothing under another Share's", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    const other = await publish(i);
    const keys = keysOf(i, slug);
    await i.fake.bucket.put(`bodies/${slug}/orphan`, "late upload");
    expect((await erase(i, slug)).status).toBe(303);
    expect(held(i, slug, [...keys, `bodies/${slug}/orphan`])).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
    expect(held(i, other, keysOf(i, other))).toEqual({ share: 1, versions: 1, trash: 0, objects: 1 });
  });

  test("the bodies of an Instance older than 0.1.0-beta.2 go too, and erasing works once the Operator dropped that table", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    i.fake.sqlite.prepare("INSERT INTO versions_d1_legacy (slug, n, body, size, created_at, token_id) VALUES (?, 1, 'old body', 8, 1, 'x')").run(slug);
    i.fake.sqlite.prepare("INSERT INTO versions_d1_legacy (slug, n, body, size, created_at, token_id) VALUES ('KEEPKEEPKEEP', 1, 'other', 5, 1, 'x')").run();
    expect((await erase(i, slug)).status).toBe(303);
    expect(i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM versions_d1_legacy WHERE slug = ?", slug).n).toBe(0);
    expect(i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM versions_d1_legacy").n).toBe(1);
    i.fake.sqlite.exec("DROP TABLE versions_d1_legacy");
    const next = await publish(i);
    expect((await erase(i, next)).status).toBe(303);
    expect(held(i, next, [])).toMatchObject({ share: 0, versions: 0 });
  });

  test("a site Share's zip goes too", async () => {
    const i = await startInstance();
    const zip = writeZip([{ path: "index.html", data: new TextEncoder().encode(PAGE) }]);
    const r = await i.api("POST", "/api/shares?title=Site", zip, i.zipHeaders);
    expect(r.status).toBe(201);
    const keys = keysOf(i, r.json.slug);
    expect(held(i, r.json.slug, keys).objects).toBe(1);
    expect((await erase(i, r.json.slug)).status).toBe(303);
    expect(held(i, r.json.slug, keys)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
  });

  test("with R2 down, the record still goes at once and the hourly cleanup deletes the bodies", async () => {
    const i = await startInstance();
    const slug = await publish(i, 2);
    const keys = keysOf(i, slug);
    await i.fake.bucket.put(`bodies/${slug}/orphan`, "never ledgered");
    i.fake.hooks.failBucketDelete = true;
    expect((await erase(i, slug)).status).toBe(303);
    expect(held(i, slug, keys)).toEqual({ share: 0, versions: 0, trash: 2, objects: 2 });
    i.fake.hooks.failBucketDelete = false;
    await i.cron();
    expect(i.fake.objects.has(`bodies/${slug}/orphan`)).toBe(false);
    expect(held(i, slug, keys)).toEqual({ share: 0, versions: 0, trash: 0, objects: 0 });
  });

  test("in pt-BR the control and the home's form speak Portuguese", async () => {
    const i = await startInstance({ LANGUAGE: "pt-BR" });
    const slug = await publish(i);
    expect(await (await i.call(`/s/${slug}`, { as: AUTHOR })).text()).toContain("Eliminar de vez");
    expect(await (await i.call("/", { as: AUTHOR })).text()).toContain("Eliminar um Share de vez");
    expect((await erase(i, slug)).status).toBe(303);
    expect(await (await i.call(`/?erased=${slug}`, { as: AUTHOR })).text()).toContain(`<code>${slug}</code> não está mais disponível. A eliminação remove imediatamente o Share e os registros das Versões. A exclusão dos arquivos armazenados ocorre separadamente`);
  });
});

describe("nobody else erases, and nothing else is erased", () => {
  test("a Viewer, someone signed out and a request from another site erase nothing", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    const keys = keysOf(i, slug);
    const intact = { share: 1, versions: 1, trash: 0, objects: 1 };

    // A Viewer gets the same not-found as for any path they cannot use; nobody signed in, the same as anywhere.
    const viewer = await erase(i, slug, { as: VIEWER });
    expect(viewer.status).toBe(404);
    expect(await viewer.text()).toBe(await (await i.call("/nothing-here", { as: VIEWER })).text());
    const anon = await i.call("/erase", { method: "POST", headers: { ...FORM, origin: i.HOST }, body: `share=${slug}` });
    expect(anon.status).toBe(404);
    expect(held(i, slug, keys)).toEqual(intact);

    for (const headers of [
      { ...FORM, "sec-fetch-site": "cross-site", origin: i.HOST },
      { ...FORM, "sec-fetch-site": "same-site" },
      { ...FORM, origin: "https://evil.example" },
      { ...FORM },
      { ...FORM, origin: "null" },
      { ...FORM, "sec-fetch-site": "none" },
      { ...FORM, origin: `${i.HOST}.evil.example` },
    ]) {
      const r = await erase(i, slug, { headers });
      expect(r.status, JSON.stringify(headers)).toBe(403);
      expect(await r.text()).toContain("did not come from this Instance");
      expect(held(i, slug, keys)).toEqual(intact);
    }

    expect((await i.call("/erase", { as: AUTHOR })).status).toBe(404);
    for (const [method, path] of [["PUT", "/erase"], ["DELETE", "/erase"], ["POST", "/erase/"], ["POST", "/Erase"], ["POST", "/erase/x"]] as const) {
      const r = await i.call(path, { method, as: AUTHOR, headers: { ...FORM, origin: i.HOST }, body: `share=${slug}&confirm=1` });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect(held(i, slug, keys)).toEqual(intact);
    // A Publisher's token is never a sign-in: with it alone, /erase is the same not-found.
    const token = await i.call("/erase", { method: "POST", headers: { ...FORM, origin: i.HOST, authorization: `Bearer ${i.token}` }, body: `share=${slug}&confirm=1` });
    expect(token.status).toBe(404);
    expect(held(i, slug, keys)).toEqual(intact);
  });

  test("only the Author's own pages show the control", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
    expect(await (await i.call(`/s/${slug}`, { as: VIEWER })).text()).not.toContain('action="/erase"');
    expect(await (await i.call(`/p/${slug}`)).text()).not.toContain('action="/erase"');
    expect(await (await i.call(`/p/${slug}`, { as: AUTHOR })).text()).not.toContain('action="/erase"');
    expect(await (await i.call("/", { as: VIEWER })).text()).not.toContain('action="/erase"');
  });

  test("an unknown, malformed or oversized request erases nothing and says why", async () => {
    const i = await startInstance();
    const slug = await publish(i);
    const keys = keysOf(i, slug);
    const intact = { share: 1, versions: 1, trash: 0, objects: 1 };
    for (const [share, status, says] of [
      ["", 400, "12-character slug"],
      ["not a slug", 400, "12-character slug"],
      [`${slug}x`, 400, "12-character slug"],
      [`${i.HOST}/tokens`, 400, "12-character slug"],
      [`/s/${slug}/extra`, 400, "12-character slug"],
      [`javascript:/s/${slug}`, 400, "12-character slug"],
      [`https://x/s/${slug} and more`, 400, "12-character slug"],
      ["a".repeat(3000), 400, "12-character slug"],
      ["AAAAAAAAAAAA", 404, "No Share with that link or slug"],
    ] as const) {
      const r = await erase(i, share);
      expect(r.status, share).toBe(status);
      expect(await r.text(), share).toContain(says);
      expect(held(i, slug, keys)).toEqual(intact);
    }
    const big = await i.call("/erase", { method: "POST", as: AUTHOR, headers: { ...FORM, origin: i.HOST }, body: `share=${slug}&pad=${"x".repeat(5000)}` });
    expect(big.status).toBe(413);
    expect(held(i, slug, keys)).toEqual(intact);
  });

  test("another Author's Share on the same database is never erased", async () => {
    const i = await startInstance();
    const mine = await publish(i);
    i.fake.sqlite.exec(`INSERT INTO shares (slug, author, title, tags, public, latest_version, created_at, updated_at, changed_by, changed_at)
      VALUES ('FOREIGN00001', 'someone@else.example', 'theirs', '{}', 0, 1, 1, 1, 'x', 1)`);
    i.fake.sqlite.exec(`INSERT INTO versions (slug, n, body_key, size, created_at, token_id) VALUES ('FOREIGN00001', 1, 'foreign-key', 4, 1, 'x')`);
    await i.fake.bucket.put("foreign-key", "body");
    const r = await erase(i, "FOREIGN00001", { confirm: false });
    expect(r.status).toBe(404);
    expect(await r.text()).not.toContain("theirs");
    expect((await erase(i, "FOREIGN00001")).status).toBe(404);
    expect(held(i, "FOREIGN00001", ["foreign-key"])).toEqual({ share: 1, versions: 1, trash: 0, objects: 1 });
    // And erasing one Share leaves the others alone.
    const other = await publish(i);
    expect((await erase(i, mine)).status).toBe(303);
    expect(held(i, other, keysOf(i, other))).toEqual({ share: 1, versions: 1, trash: 0, objects: 1 });
    expect(held(i, "FOREIGN00001", ["foreign-key"])).toEqual({ share: 1, versions: 1, trash: 0, objects: 1 });
    // Each layer holds on its own: the lookup and the erase both refuse another Author's Share.
    expect((await i.store.eraseTarget(AUTHOR, "FOREIGN00001", Date.now(), 1, "2026-01-01")).target).toBeNull();
    expect(await i.store.eraseShare(AUTHOR, "FOREIGN00001", Date.now())).toBe("not-found");
    expect(held(i, "FOREIGN00001", ["foreign-key"])).toEqual({ share: 1, versions: 1, trash: 0, objects: 1 });
  });

  test("a sign-in from before revoke-all cannot erase a Share; a fresh sign-in after revoke-all can", async () => {
    const i = await startInstance();
    const slug = await publish(i, 2);
    const keys = keysOf(i, slug);
    const now = Date.now();
    // Simulate revoke-all recording its revocation marker at now + 60_000 (after the current Access JWT's iat).
    i.fake.sqlite.prepare("INSERT INTO revocations (id, at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run(now + 60_000);

    const stale = await erase(i, slug);
    expect(stale.status).toBe(403);
    expect(await stale.text()).toContain("revoked after you signed in");
    expect(held(i, slug, keys)).toEqual({ share: 1, versions: 2, trash: 0, objects: 2 });
    // A sign-in time that is not a real instant is stale: on erase, on minting a token and on revoking one.
    for (const at of [0, -1, now, Infinity, -Infinity, NaN]) {
      expect((await i.store.eraseTarget(AUTHOR, slug, at, 1, "2026-01-01")).stale, String(at)).toBe(true);
      expect(await i.store.updateSettingsAtomic(AUTHOR, slug, { tags: {} }, at, now + 120_000), String(at)).toEqual({ status: "stale" });
      expect(await i.store.createToken("fencedtoken1", AUTHOR, "t", "digest", now + 120_000, at), String(at)).toBe(false);
      expect(await i.store.revokeTokenFromSignIn(AUTHOR, "fencedtoken1", now + 120_000, at), String(at)).toBe("stale-sign-in");
      expect(await i.store.eraseShare(AUTHOR, slug, at), String(at)).toBe("stale-sign-in");
    }
    expect(held(i, slug, keys)).toEqual({ share: 1, versions: 2, trash: 0, objects: 2 });
    expect(i.fake.rows<{ slug: string }>("SELECT slug FROM erase_sweeps WHERE slug = ?", slug)).toEqual([]);

    // A sign-in issued after the revocation marker succeeds.
    expect(await i.store.eraseShare(AUTHOR, slug, now + 60_001)).toBe("erased");
    expect(held(i, slug, keys)).toEqual({ share: 0, versions: 0, trash: 2, objects: 2 });
    // Erase also persists an erase_sweeps record so scheduled cleanup retries untracked R2 objects if waitUntil fails.
    expect(i.fake.rows<{ slug: string }>("SELECT slug FROM erase_sweeps WHERE slug = ?", slug)).toEqual([{ slug }]);
    await i.fake.bucket.put(`bodies/${slug}/untracked-orphan`, "orphan");
    expect(await i.store.drainEraseSweeps()).toBe(1);
    expect(i.fake.objects.has(`bodies/${slug}/untracked-orphan`)).toBe(false);
    expect(i.fake.rows<{ slug: string }>("SELECT slug FROM erase_sweeps WHERE slug = ?", slug)).toEqual([]);
  });
});
