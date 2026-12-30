import { beforeAll, describe, expect, test } from "vitest";
import { attenuateCapability } from "../packages/cli/src/capability";
import { mintCapabilityRoot } from "../src/capability";
import { sha256Hex } from "../src/ids";
import { AUTHOR, inProcess, type InProcess, PAGE } from "./instance";

let inst: InProcess;
beforeAll(async () => {
  inst = await inProcess({ EXPIRY_DAYS: "0" });
});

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
  await inst.store.createToken(id, AUTHOR, opts.name, await sha256Hex(token), now, now, {
    role: opts.role,
    shareSlug: opts.shareSlug ?? null,
    expiresAt: opts.expiresAt ?? null,
    maxExpiryDays: opts.maxExpiryDays ?? null,
    allowPublicWrite: opts.allowPublicWrite,
  });
  return { id, token };
}

/** The Publisher API with this token instead of the Author's full one. */
const as = (token: string) => (method: string, path: string, body?: unknown) => inst.api(method, path, body, { authorization: `Bearer ${token}` });
const publish = async (title: string) => (await inst.api("POST", "/api/shares", { html: PAGE, title })).json.slug as string;

/** A request whose body arrives only after `release()`: what changes in between, the write must still see. */
async function held(token: string, method: string, path: string, body: unknown) {
  let started!: () => void;
  const reading = new Promise<void>((r) => (started = r));
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const stream = new ReadableStream<Uint8Array>({
    async pull(c) {
      started();
      await released;
      c.enqueue(new TextEncoder().encode(JSON.stringify(body)));
      c.close();
    },
  }, { highWaterMark: 0 });
  const response = inst.call(path, { method, body: stream, duplex: "half", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } } as RequestInit);
  await reading;
  return { release, response };
}

describe("scoped publisher and slug_writer tokens", () => {
  test("full role vs publisher vs slug_writer route matrix and 404 anti-probing", async () => {
    const fullShare = await publish("full owned");
    const pub = as((await mintScopedToken({ name: "pub-a", role: "publisher" })).token);

    const pubCreate = await pub("POST", "/api/shares", { html: PAGE, title: "pub owned" });
    expect(pubCreate.status).toBe(201);
    const pubShare = pubCreate.json.slug as string;

    // publisher sees ONLY its own Share in listShares (both total count and rows)
    const pubList = (await pub("GET", "/api/shares")).json;
    expect(pubList.pagination.total).toBe(1);
    expect(pubList.data.map((d: any) => d.slug)).toEqual([pubShare]);

    // publisher can update/patch/settings(tags) on its own Share, with recipient emails hidden
    expect((await pub("PUT", `/api/shares/${pubShare}`, { html: "<p>v2</p>" })).status).toBe(200);
    expect((await pub("PATCH", `/api/shares/${pubShare}`, { title: "pub updated" })).status).toBe(200);
    expect((await pub("PATCH", `/api/shares/${pubShare}/settings`, { tags: { env: "ci" } })).status).toBe(200);
    const settings = await pub("GET", `/api/shares/${pubShare}/settings`);
    expect(settings.status).toBe(200);
    expect(settings.json.emails).toEqual([]);

    // publisher denied visibility, recipient settings, delete, and token management (403)
    expect((await pub("POST", `/api/shares/${pubShare}/visibility`, { public: true })).status).toBe(403);
    expect((await pub("PATCH", `/api/shares/${pubShare}/settings`, { visibility: "public" })).status).toBe(403);
    expect((await pub("PATCH", `/api/shares/${pubShare}/settings`, { emails: ["a@example.com"] })).status).toBe(403);
    expect((await pub("DELETE", `/api/shares/${pubShare}`)).status).toBe(403);
    expect((await pub("GET", "/api/tokens")).status).toBe(403);

    // publisher cannot access or mutate another token's Share (404, no existence oracle)
    expect((await pub("GET", `/api/shares/${fullShare}`)).status).toBe(404);
    expect((await pub("PUT", `/api/shares/${fullShare}`, { html: "<p>x</p>" })).status).toBe(404);
    expect((await pub("PATCH", `/api/shares/${fullShare}`, { title: "hijack" })).status).toBe(404);
    expect((await pub("PATCH", `/api/shares/${fullShare}/settings`, { tags: { x: "1" } })).status).toBe(404);
    expect((await pub("GET", `/api/shares/${fullShare}/versions`)).status).toBe(404);

    // slug_writer pinned to pubShare
    const sw = as((await mintScopedToken({ name: "sw-a", role: "slug_writer", shareSlug: pubShare })).token);
    expect((await sw("POST", "/api/shares", { html: PAGE, title: "denied" })).status).toBe(403);
    const swList = (await sw("GET", "/api/shares")).json;
    expect(swList.pagination.total).toBe(1);
    expect(swList.data.map((d: any) => d.slug)).toEqual([pubShare]);

    expect((await sw("GET", `/api/shares/${pubShare}`)).status).toBe(200);
    expect((await sw("PUT", `/api/shares/${pubShare}`, { html: "<p>v3</p>" })).status).toBe(200);
    expect((await sw("PATCH", `/api/shares/${pubShare}`, { title: "sw updated" })).status).toBe(200);
    expect((await sw("DELETE", `/api/shares/${pubShare}`)).status).toBe(403);
    expect((await sw("POST", `/api/shares/${pubShare}/visibility`, { public: true })).status).toBe(403);

    // slug_writer gets 404 (not 403!) for out-of-scope slugs, matching missing slugs identically
    for (const target of [fullShare, "NoSuchSlug01"]) {
      expect((await sw("GET", `/api/shares/${target}`)).status).toBe(404);
      expect((await sw("PUT", `/api/shares/${target}`, { html: "<p>x</p>" })).status).toBe(404);
      expect((await sw("DELETE", `/api/shares/${target}`)).status).toBe(404);
      expect((await sw("POST", `/api/shares/${target}/visibility`, { public: true })).status).toBe(404);
    }
  });

  test("commit-time fence blocks updating an already-Public Share or one made Public mid-upload unless allowPublicWrite is set", async () => {
    const slug = await publish("public-fence");
    const denied = await mintScopedToken({ name: "sw-nopub", role: "slug_writer", shareSlug: slug, allowPublicWrite: false });
    const allowed = as((await mintScopedToken({ name: "sw-pub", role: "slug_writer", shareSlug: slug, allowPublicWrite: true })).token);

    // Start held PUT while Share is still Gated; make Share Public before body finishes streaming
    const put = await held(denied.token, "PUT", `/api/shares/${slug}`, { html: "<p>race-public</p>" });
    expect((await inst.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
    put.release();
    expect((await put.response).status).toBe(403);
    expect((await inst.api("GET", `/api/shares/${slug}`)).json.latest_version).toBe(1);

    // Subsequent PUT and metadata/settings PATCHes while already public also return 403
    const sw = as(denied.token);
    expect((await sw("PUT", `/api/shares/${slug}`, { html: "<p>still-denied</p>" })).status).toBe(403);
    expect((await sw("PATCH", `/api/shares/${slug}`, { title: "denied-title" })).status).toBe(403);
    expect((await sw("PATCH", `/api/shares/${slug}/settings`, { tags: { blocked: "yes" } })).status).toBe(403);
    expect((await inst.api("GET", `/api/shares/${slug}`)).json.title).toBe("public-fence");

    // Explicitly opted-in token CAN update both versions and metadata/settings on the public Share
    const version = await allowed("PUT", `/api/shares/${slug}`, { html: "<p>allowed-pub</p>" });
    expect(version.status).toBe(200);
    expect(version.json.latest_version).toBe(2);
    expect((await allowed("PATCH", `/api/shares/${slug}`, { title: "allowed-title" })).status).toBe(200);
    expect((await allowed("PATCH", `/api/shares/${slug}/settings`, { tags: { env: "pub" } })).status).toBe(200);
  });

  test("a capability reads what it may write, also when only its root names the Share", async () => {
    const slug = await publish("pinned");
    const root = await mintCapabilityRoot("feed0000cafe");
    await inst.store.createToken("feed0000cafe", AUTHOR, "pinned root", root.digest, Date.now(), Date.now(), { role: "slug_writer", shareSlug: slug, publicKey: root.publicKey });
    const narrowed = as(await attenuateCapability(root.token, { maxExpiryDays: 1, bearer: true }));
    expect((await narrowed("PATCH", `/api/shares/${slug}`, { title: "written" })).status).toBe(200);
    expect((await narrowed("GET", `/api/shares/${slug}`)).json).toMatchObject({ slug, title: "written" });
  });

  test("expires_at refuses reads and writes with 401 and max_expiry_days clamps default and explicit expiries", async () => {
    const expired = await mintScopedToken({ name: "expired-tok", role: "full", expiresAt: Date.now() - 10_000 });
    expect(await inst.store.useToken({ digest: await sha256Hex(expired.token) }, Date.now())).toBeNull();
    expect((await as(expired.token)("GET", "/api/shares")).status).toBe(401);
    expect((await as(expired.token)("PATCH", "/api/shares/Missing00001", { title: "nope" })).status).toBe(401);

    // Token expiring mid-request answers 401 and cannot commit against an existing Share
    const slug = await publish("stay-unchanged");
    const shortLived = await mintScopedToken({ name: "short-tok", role: "full", expiresAt: Date.now() + 60_000 });
    const patch = await held(shortLived.token, "PATCH", `/api/shares/${slug}`, { title: "mutated-after-expiry" });
    inst.fake.sqlite.prepare("UPDATE tokens SET expires_at = ? WHERE id = ?").run(Date.now() - 1, shortLived.id);
    patch.release();
    expect((await patch.response).status).toBe(401);
    expect((await inst.api("GET", `/api/shares/${slug}`)).json.title).toBe("stay-unchanged");

    // Token max_expiry_days = 5 clamps shares even when Instance default is 0 (never)
    const bounded = as((await mintScopedToken({ name: "max-5d", role: "publisher", maxExpiryDays: 5 })).token);
    const before = Date.now();
    const created = await bounded("POST", "/api/shares", { html: PAGE, title: "bounded" });
    expect(created.status).toBe(201);
    expect(created.json.expires_at).not.toBeNull();
    expect(created.json.expires_at).toBeLessThanOrEqual(before + 5 * 86_400_000 + 5_000);
    expect((await bounded("POST", "/api/shares", { html: PAGE, title: "never-denied", expires_at: null })).status).toBe(400);
    expect((await bounded("POST", "/api/shares", { html: PAGE, title: "10d-denied", expires_at: Date.now() + 10 * 86_400_000 })).status).toBe(400);
  });

  test("HG-01 & HG-02: scoped tokens isolate legacy digest lookups and explicit UI/form allow_public_write=0 blocks Public PATCH/PUT", async () => {
    const legacyLookup = async (raw: string) =>
      inst.fake.db.prepare("SELECT id FROM tokens WHERE digest = ? AND revoked_at IS NULL").bind(await sha256Hex(raw)).first<{ id: string }>();

    // Unrestricted full token matches both v0.6 and legacy lookup
    const fullTok = await mintScopedToken({ name: "unrestricted-full", role: "full" });
    expect(await legacyLookup(fullTok.token)).not.toBeNull();

    // Scoped, expiring, max-expiry-bounded, and allowPublicWrite=false ordinary tokens store scoped: digests
    const slug = await publish("domain-sep");
    const pubScoped = await mintScopedToken({ name: "scoped-pub", role: "publisher" });
    const swScoped = await mintScopedToken({ name: "scoped-sw", role: "slug_writer", shareSlug: slug });
    const ttlFull = await mintScopedToken({ name: "ttl-full", role: "full", expiresAt: Date.now() + 60_000 });
    const maxFull = await mintScopedToken({ name: "max-full", role: "full", maxExpiryDays: 5 });
    for (const tok of [pubScoped.token, swScoped.token, ttlFull.token, maxFull.token]) {
      expect(await legacyLookup(tok), tok).toBeNull();
      expect((await as(tok)("GET", "/api/shares")).status).toBe(200);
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
    expect((await inst.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
    const noPub = as(fullNoPubTok!);
    expect((await noPub("PUT", `/api/shares/${slug}`, { html: "<p>blocked</p>" })).status).toBe(403);
    expect((await noPub("PATCH", `/api/shares/${slug}`, { title: "blocked" })).status).toBe(403);
    expect((await noPub("PATCH", `/api/shares/${slug}/settings`, { tags: { k: "v" } })).status).toBe(403);
    expect((await noPub("PATCH", `/api/shares/${slug}/settings`, { visibility: "gated" })).status).toBe(200);

    // Nor can it open one: it would only have to gate a Public Share, replace what it shows, and open it again.
    expect((await noPub("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(403);
    expect((await noPub("PATCH", `/api/shares/${slug}/settings`, { visibility: "public" })).status).toBe(403);
    expect((await inst.api("GET", `/api/shares/${slug}`)).json.public).toBe(false);
  });

  test("a refused form comes back as it was filled, so that sending it again never asks for a wider token", async () => {
    const asked = { name: 'ci "main"', role: "publisher", share_slug: "", expires_in: "7days", max_expiry_days: "5", allow_public_write: "0", attenuatable: "1" };
    const res = await inst.call("/tokens", {
      as: AUTHOR, method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(asked).toString(),
    });
    expect(res.status).toBe(400);
    const form = /<form method="post" action="\/tokens"[^]*?<\/form>/.exec(await res.text())![0];
    const again: Record<string, string> = {};
    for (const [input] of form.matchAll(/<input [^>]*>/g)) {
      const of = (attribute: string) => new RegExp(` ${attribute}="([^"]*)"`).exec(input)?.[1];
      if (of("type") !== "checkbox" || / checked/.test(input)) again[of("name")!] = (of("value") ?? "").replaceAll("&quot;", '"');
    }
    for (const [, name, options] of form.matchAll(/<select [^>]*name="(\w+)"[^>]*>([^]*?)<\/select>/g)) {
      again[name!] = (/value="(\w+)" selected/.exec(options!) ?? /value="(\w+)"/.exec(options!))![1]!;
    }
    expect(again).toEqual(asked);
    expect(form).toContain('<details class="token-scope" open>');
  });
});
