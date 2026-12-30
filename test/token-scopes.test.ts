import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { sha256Hex } from "../src/ids";
import { AUTHOR, PAGE, startInstance, stopAccess, type Instance } from "./reviewer-beta10-harness";

let inst: Instance;
beforeAll(async () => {
  inst = await startInstance({ EXPIRY_DAYS: "0" });
});
afterAll(stopAccess);

async function mintScopedToken(opts: {
  name: string;
  role: "full" | "publisher" | "slug_writer";
  shareSlug?: string;
  expiresAt?: number | null;
  maxExpiryDays?: number | null;
  allowPublicWrite?: boolean;
}) {
  const token = "hg_" + opts.name.replace(/[^A-Za-z0-9]/g, "x").padEnd(40, "0").slice(0, 40);
  const id = (await sha256Hex(token)).slice(0, 12);
  const now = Date.now();
  await inst.store.createToken(id, AUTHOR, opts.name, await sha256Hex(token), now, now, undefined, {
    role: opts.role,
    shareSlug: opts.shareSlug ?? null,
    expiresAt: opts.expiresAt ?? null,
    maxExpiryDays: opts.maxExpiryDays ?? null,
    allowPublicWrite: opts.allowPublicWrite,
  });
  return { id, token };
}

describe("scoped publisher and slug_writer tokens", () => {
  test("full role vs publisher vs slug_writer route matrix and 404 anti-probing", async () => {
    const fullShare = (await inst.api("POST", "/api/shares", { html: PAGE, title: "full owned" })).json.slug as string;
    const pub = await mintScopedToken({ name: "pub-a", role: "publisher" });
    const pubApi = (m: string, p: string, b?: unknown) =>
      inst.call(p, { method: m, headers: { authorization: `Bearer ${pub.token}`, ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined });

    const pubCreate = await pubApi("POST", "/api/shares", { html: PAGE, title: "pub owned" });
    expect(pubCreate.status).toBe(201);
    const pubShare = ((await pubCreate.json()) as { slug: string }).slug;

    // publisher sees ONLY its own Share in listShares (both total count and rows)
    const pubList = (await (await pubApi("GET", "/api/shares")).json()) as { data: { slug: string }[]; pagination: { total: number } };
    expect(pubList.pagination.total).toBe(1);
    expect(pubList.data.map((d) => d.slug)).toEqual([pubShare]);

    // publisher can update/patch/settings(tags) on its own Share, with recipient emails hidden
    expect((await pubApi("PUT", `/api/shares/${pubShare}`, { html: "<p>v2</p>" })).status).toBe(200);
    expect((await pubApi("PATCH", `/api/shares/${pubShare}`, { title: "pub updated" })).status).toBe(200);
    expect((await pubApi("PATCH", `/api/shares/${pubShare}/settings`, { tags: { env: "ci" } })).status).toBe(200);
    const settingsRes = await pubApi("GET", `/api/shares/${pubShare}/settings`);
    expect(settingsRes.status).toBe(200);
    expect(((await settingsRes.json()) as { emails: string[] }).emails).toEqual([]);

    // publisher denied visibility, recipient settings, delete, and token management (403)
    expect((await pubApi("POST", `/api/shares/${pubShare}/visibility`, { public: true })).status).toBe(403);
    expect((await pubApi("PATCH", `/api/shares/${pubShare}/settings`, { visibility: "public" })).status).toBe(403);
    expect((await pubApi("PATCH", `/api/shares/${pubShare}/settings`, { emails: ["a@example.com"] })).status).toBe(403);
    expect((await pubApi("DELETE", `/api/shares/${pubShare}`)).status).toBe(403);
    expect((await pubApi("GET", "/api/tokens")).status).toBe(403);

    // publisher cannot access or mutate another token's Share (404, no existence oracle)
    expect((await pubApi("GET", `/api/shares/${fullShare}`)).status).toBe(404);
    expect((await pubApi("PUT", `/api/shares/${fullShare}`, { html: "<p>x</p>" })).status).toBe(404);
    expect((await pubApi("PATCH", `/api/shares/${fullShare}`, { title: "hijack" })).status).toBe(404);
    expect((await pubApi("PATCH", `/api/shares/${fullShare}/settings`, { tags: { x: "1" } })).status).toBe(404);
    expect((await pubApi("GET", `/api/shares/${fullShare}/versions`)).status).toBe(404);

    // slug_writer pinned to pubShare
    const sw = await mintScopedToken({ name: "sw-a", role: "slug_writer", shareSlug: pubShare });
    const swApi = (m: string, p: string, b?: unknown) =>
      inst.call(p, { method: m, headers: { authorization: `Bearer ${sw.token}`, ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined });

    expect((await swApi("POST", "/api/shares", { html: PAGE, title: "denied" })).status).toBe(403);
    const swList = (await (await swApi("GET", "/api/shares")).json()) as { data: { slug: string }[]; pagination: { total: number } };
    expect(swList.pagination.total).toBe(1);
    expect(swList.data.map((d) => d.slug)).toEqual([pubShare]);

    expect((await swApi("GET", `/api/shares/${pubShare}`)).status).toBe(200);
    expect((await swApi("PUT", `/api/shares/${pubShare}`, { html: "<p>v3</p>" })).status).toBe(200);
    expect((await swApi("PATCH", `/api/shares/${pubShare}`, { title: "sw updated" })).status).toBe(200);
    expect((await swApi("DELETE", `/api/shares/${pubShare}`)).status).toBe(403);
    expect((await swApi("POST", `/api/shares/${pubShare}/visibility`, { public: true })).status).toBe(403);

    // slug_writer gets 404 (not 403!) for out-of-scope slugs, matching missing slugs identically
    for (const target of [fullShare, "NoSuchSlug01"]) {
      expect((await swApi("GET", `/api/shares/${target}`)).status).toBe(404);
      expect((await swApi("PUT", `/api/shares/${target}`, { html: "<p>x</p>" })).status).toBe(404);
      expect((await swApi("DELETE", `/api/shares/${target}`)).status).toBe(404);
      expect((await swApi("POST", `/api/shares/${target}/visibility`, { public: true })).status).toBe(404);
    }
  });

  test("commit-time fence blocks updating an already-Public Share or one made Public mid-upload unless allowPublicWrite is set", async () => {
    const targetSlug = (await inst.api("POST", "/api/shares", { html: PAGE, title: "public-fence" })).json.slug as string;
    const swDenied = await mintScopedToken({ name: "sw-nopub", role: "slug_writer", shareSlug: targetSlug, allowPublicWrite: false });
    const swAllowed = await mintScopedToken({ name: "sw-pub", role: "slug_writer", shareSlug: targetSlug, allowPublicWrite: true });

    // Start held PUT while Share is still Gated; make Share Public before body finishes streaming
    const payload = new TextEncoder().encode(JSON.stringify({ html: "<p>race-public</p>" }));
    let started!: () => void;
    const reading = new Promise<void>((r) => (started = r));
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        started();
        await released;
        c.enqueue(payload);
        c.close();
      },
    }, { highWaterMark: 0 });
    const pending = inst.call(`/api/shares/${targetSlug}`, {
      method: "PUT",
      body: stream,
      duplex: "half",
      headers: { authorization: `Bearer ${swDenied.token}`, "content-type": "application/json" },
    } as RequestInit);
    await reading;
    expect((await inst.api("POST", `/api/shares/${targetSlug}/visibility`, { public: true })).status).toBe(200);
    release();
    const res = await pending;
    expect(res.status).toBe(403);
    expect((await inst.api("GET", `/api/shares/${targetSlug}`)).json.latest_version).toBe(1);

    // Subsequent PUT and metadata/settings PATCHes while already public also return 403
    const directDenied = await inst.call(`/api/shares/${targetSlug}`, {
      method: "PUT",
      body: JSON.stringify({ html: "<p>still-denied</p>" }),
      headers: { authorization: `Bearer ${swDenied.token}`, "content-type": "application/json" },
    });
    expect(directDenied.status).toBe(403);
    expect((await inst.call(`/api/shares/${targetSlug}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "denied-title" }),
      headers: { authorization: `Bearer ${swDenied.token}`, "content-type": "application/json" },
    })).status).toBe(403);
    expect((await inst.call(`/api/shares/${targetSlug}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ tags: { blocked: "yes" } }),
      headers: { authorization: `Bearer ${swDenied.token}`, "content-type": "application/json" },
    })).status).toBe(403);
    expect((await inst.api("GET", `/api/shares/${targetSlug}`)).json.title).toBe("public-fence");

    // Explicitly opted-in token CAN update both versions and metadata/settings on the public Share
    const allowedRes = await inst.call(`/api/shares/${targetSlug}`, {
      method: "PUT",
      body: JSON.stringify({ html: "<p>allowed-pub</p>" }),
      headers: { authorization: `Bearer ${swAllowed.token}`, "content-type": "application/json" },
    });
    expect(allowedRes.status).toBe(200);
    expect(((await allowedRes.json()) as { latest_version: number }).latest_version).toBe(2);
    expect((await inst.call(`/api/shares/${targetSlug}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "allowed-title" }),
      headers: { authorization: `Bearer ${swAllowed.token}`, "content-type": "application/json" },
    })).status).toBe(200);
    expect((await inst.call(`/api/shares/${targetSlug}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ tags: { env: "pub" } }),
      headers: { authorization: `Bearer ${swAllowed.token}`, "content-type": "application/json" },
    })).status).toBe(200);
  });

  test("expires_at refuses reads and writes with 401 and max_expiry_days clamps default and explicit expiries", async () => {
    const expired = await mintScopedToken({ name: "expired-tok", role: "full", expiresAt: Date.now() - 10_000 });
    expect(await inst.store.useToken(await sha256Hex(expired.token), Date.now())).toBeNull();
    expect((await inst.call("/api/shares", { headers: { authorization: `Bearer ${expired.token}` } })).status).toBe(401);
    expect((await inst.call("/api/shares/Missing00001", {
      method: "PATCH",
      body: JSON.stringify({ title: "nope" }),
      headers: { authorization: `Bearer ${expired.token}`, "content-type": "application/json" },
    })).status).toBe(401);

    // Token expiring mid-request answers 401 and cannot commit against an existing Share
    const targetSlug = (await inst.api("POST", "/api/shares", { html: PAGE, title: "stay-unchanged" })).json.slug as string;
    const shortLived = await mintScopedToken({ name: "short-tok", role: "full", expiresAt: Date.now() + 60_000 });
    const body = new TextEncoder().encode(JSON.stringify({ title: "mutated-after-expiry" }));
    let started!: () => void;
    const reading = new Promise<void>((r) => (started = r));
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        started();
        await released;
        c.enqueue(body);
        c.close();
      },
    }, { highWaterMark: 0 });
    const race = inst.call(`/api/shares/${targetSlug}`, {
      method: "PATCH",
      body: stream,
      duplex: "half",
      headers: { authorization: `Bearer ${shortLived.token}`, "content-type": "application/json" },
    } as RequestInit);
    await reading;
    inst.fake.sqlite.prepare("UPDATE tokens SET expires_at = ? WHERE id = ?").run(Date.now() - 1, shortLived.id);
    release();
    expect((await race).status).toBe(401);
    expect((await inst.api("GET", `/api/shares/${targetSlug}`)).json.title).toBe("stay-unchanged");

    // Token max_expiry_days = 5 clamps shares even when Instance default is 0 (never)
    const bounded = await mintScopedToken({ name: "max-5d", role: "publisher", maxExpiryDays: 5 });
    const before = Date.now();
    const created = await inst.call("/api/shares", {
      method: "POST",
      body: JSON.stringify({ html: PAGE, title: "bounded" }),
      headers: { authorization: `Bearer ${bounded.token}`, "content-type": "application/json" },
    });
    expect(created.status).toBe(201);
    const d = (await created.json()) as { slug: string; expires_at: number | null };
    expect(d.expires_at).not.toBeNull();
    expect(d.expires_at!).toBeLessThanOrEqual(before + 5 * 86_400_000 + 5_000);

    expect((await inst.call("/api/shares", {
      method: "POST",
      body: JSON.stringify({ html: PAGE, title: "never-denied", expires_at: null }),
      headers: { authorization: `Bearer ${bounded.token}`, "content-type": "application/json" },
    })).status).toBe(400);

    expect((await inst.call("/api/shares", {
      method: "POST",
      body: JSON.stringify({ html: PAGE, title: "10d-denied", expires_at: Date.now() + 10 * 86_400_000 }),
      headers: { authorization: `Bearer ${bounded.token}`, "content-type": "application/json" },
    })).status).toBe(400);
  });

  test("HG-01 & HG-02: scoped tokens isolate legacy digest lookups and explicit UI/form allow_public_write=0 blocks Public PATCH/PUT", async () => {
    const legacyLookup = async (raw: string) =>
      inst.fake.db.prepare("SELECT id FROM tokens WHERE digest = ? AND revoked_at IS NULL").bind(await sha256Hex(raw)).first<{ id: string }>();

    // Unrestricted full token matches both v0.6 and legacy lookup
    const fullTok = await mintScopedToken({ name: "unrestricted-full", role: "full" });
    expect(await legacyLookup(fullTok.token)).not.toBeNull();

    // Scoped, expiring, max-expiry-bounded, and allowPublicWrite=false ordinary tokens store scoped: digests
    const targetSlug = (await inst.api("POST", "/api/shares", { html: PAGE, title: "domain-sep" })).json.slug as string;
    const pubScoped = await mintScopedToken({ name: "scoped-pub", role: "publisher" });
    const swScoped = await mintScopedToken({ name: "scoped-sw", role: "slug_writer", shareSlug: targetSlug });
    const ttlFull = await mintScopedToken({ name: "ttl-full", role: "full", expiresAt: Date.now() + 60_000 });
    const maxFull = await mintScopedToken({ name: "max-full", role: "full", maxExpiryDays: 5 });
    for (const tok of [pubScoped.token, swScoped.token, ttlFull.token, maxFull.token]) {
      expect(await legacyLookup(tok), tok).toBeNull();
      expect((await inst.call("/api/shares", { headers: { authorization: `Bearer ${tok}` } })).status).toBe(200);
    }

    // /tokens UI exposes explicit auto/1/0 select and POST /tokens respects allow_public_write=0 for full role
    const pageHtml = await (await inst.call("/tokens", { as: AUTHOR })).text();
    expect(pageHtml).toContain('name="allow_public_write"');
    expect(pageHtml).toContain('value="0"');
    const createdForm = await inst.call("/tokens", {
      as: AUTHOR,
      method: "POST",
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "full-no-pub", role: "full", allow_public_write: "0" }).toString(),
    });
    expect(createdForm.status).toBe(200);
    const fullNoPubTok = /<code id="new-token">(hg_[A-Za-z0-9]{40})<\/code>/.exec(await createdForm.text())?.[1];
    expect(fullNoPubTok).toBeTruthy();
    expect(await legacyLookup(fullNoPubTok!)).toBeNull();

    // full token with allow_public_write=0 cannot PUT or PATCH an already-Public Share, but can re-gate it
    expect((await inst.api("POST", `/api/shares/${targetSlug}/visibility`, { public: true })).status).toBe(200);
    expect((await inst.call(`/api/shares/${targetSlug}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${fullNoPubTok}`, "content-type": "application/json" },
      body: JSON.stringify({ html: "<p>blocked</p>" }),
    })).status).toBe(403);
    expect((await inst.call(`/api/shares/${targetSlug}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${fullNoPubTok}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "blocked" }),
    })).status).toBe(403);
    expect((await inst.call(`/api/shares/${targetSlug}/settings`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${fullNoPubTok}`, "content-type": "application/json" },
      body: JSON.stringify({ tags: { k: "v" } }),
    })).status).toBe(403);
    expect((await inst.call(`/api/shares/${targetSlug}/settings`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${fullNoPubTok}`, "content-type": "application/json" },
      body: JSON.stringify({ visibility: "gated" }),
    })).status).toBe(200);

    // Nor can it open one: it would only have to gate a Public Share, replace what it shows, and open it again.
    for (const [method, path, body] of [["POST", "visibility", { public: true }], ["PATCH", "settings", { visibility: "public" }]] as const) {
      const opened = await inst.call(`/api/shares/${targetSlug}/${path}`, { method, headers: { authorization: `Bearer ${fullNoPubTok}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      expect([path, opened.status]).toEqual([path, 403]);
    }
    expect((await inst.api("GET", `/api/shares/${targetSlug}`)).json.public).toBe(false);
  });
});
