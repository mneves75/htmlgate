// One property per class of bug htmlgate has fixed, on the real Worker, Store and parsers. Each was seen to fail with
// its bug planted back, and scripts/mutate.mjs plants it again. The commit ids name fixes of that class.
// The credential lock's property is test/cli-lock.test.ts: its file system mock would cover this whole file.
import * as fc from "fast-check";
import { importJWK, SignJWT } from "jose";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { writeZip } from "../packages/cli/src/zip";
import { parseSettings } from "../src/api";
import { attenuateCapability, mintCapabilityRoot, parseCapabilityHeader, verifyCapabilityChain, type TokenRole, type TokenScope } from "../src/capability";
import { readConfig, type Env } from "../src/config";
import { contentTypeFor, readCapped, readCappedBytes, readStreamText } from "../src/http";
import { sha256Hex } from "../src/ids";
import worker from "../src/index";
import { readShareSettingsForm, type ShareSettings } from "../src/share-settings";
import type { ShareVisibility } from "../src/share-visibility";
import { importTicketKey, isTicketKey, openTicket, sealTicket } from "../src/ticket";
import { UI_ASSETS } from "../src/ui/generated-assets";
import { decodeEntry, encodeIndex, entryStream, listIndex, readSite, SiteError, siteRequestPath } from "../src/zip";
import { AUD, AUTHOR, settings, startCerts, VIEWER } from "./access";
import { BY, storeEnv } from "./model-world";
import { htmlgate } from "./run-cli";

/** Runs of a property; one that builds an Instance or a process per run takes a fraction. The seed is fixed, so a failure repeats. */
const RUNS = 60;
fc.configureGlobal({ seed: 1, numRuns: RUNS });

const APP = "https://app.example.com";
const TOKEN = `hg_${"a".repeat(40)}`;
const DAY = 86_400_000;
let certs: Awaited<ReturnType<typeof startCerts>>;
let sign: (email: string) => Promise<string>;

beforeAll(async () => {
  certs = await startCerts();
  const key = await importJWK(certs.priv, "RS256");
  sign = (email) => new SignJWT({ email, type: "app" }).setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(certs.teamUrl).setAudience(AUD).setIssuedAt().setExpirationTime("1h").sign(key);
});
afterAll(() => certs.close());

const publish = (store: ReturnType<typeof storeEnv>["store"], slug: string, over: object = {}) =>
  store.createShare({ slug, author: AUTHOR, title: slug, description: null, tags: "{}", body: "<p>", kind: "page", files: null, size: 3, tokenId: BY, now: Date.now(), limit: 1 << 30, expiry: { at: null, set: false }, ...over });

/** The Worker over a fresh database. `before` runs ahead of every call it makes to D1. */
async function instance(vars: Record<string, string> = {}, before: () => void = () => {}) {
  const fake = storeEnv();
  let batching = false;
  const hook = () => void (batching || before());
  const wrap = (s: D1PreparedStatement): D1PreparedStatement =>
    ({ ...s, bind: (...args: unknown[]) => wrap(s.bind(...args)), first: async (column?: string) => (hook(), s.first(column as string)), all: async () => (hook(), s.all()), run: async () => (hook(), s.run()) }) as D1PreparedStatement;
  const db = {
    ...fake.db,
    prepare: (sql: string) => wrap(fake.db.prepare(sql)),
    batch: (statements: D1PreparedStatement[]) => (hook(), (batching = true), fake.db.batch(statements).finally(() => (batching = false))),
  } as D1Database;
  const env = { ...settings(certs.teamUrl, vars), DB: db, BODIES: fake.bucket, WRITE_LIMIT: { limit: async () => ({ success: true }) } } as unknown as Env;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await worker.fetch!(new Request(APP + path, init) as never, env, ctx);
    while (pending.length) await pending.shift();
    return res;
  };
  await fake.store.createToken("aaaaaaaaaaaa", AUTHOR, "cli", await sha256Hex(TOKEN), Date.now(), Date.now());
  return { ...fake, env, ctx, call };
}

const api = (method: string, body?: object): RequestInit => ({ method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

// e76024d, f9127d9, 16f6c76, 51738d2, 36b3be3, cd6a57e, dc3ada7, ddcf5e4, 3c2519c, 17a60d6, e747fbf, fa76afb, c5e4d21
test("a revoked or expired token changes nothing, whenever in its request that happens, and learns nothing else", async () => {
  const [mine, missing] = ["/api/shares/Share0000001", "/api/shares/Missing00001"];
  // Each with its status while the token lives, so that no request can pass by being malformed.
  const requests = fc.constantFrom<[number, string, string, object?]>(
    [201, "POST", "/api/shares", { html: "<p>new", title: "n" }],
    [200, "PUT", mine, { html: "<p>2" }],
    [404, "PUT", missing, { html: "<p>2" }],
    [200, "PATCH", mine, { title: "renamed" }],
    [200, "PATCH", `${mine}/settings`, { visibility: "private" }],
    [200, "POST", `${mine}/visibility`, { public: true }],
    [204, "DELETE", mine],
    [204, "DELETE", "/api/tokens/bbbbbbbbbbbb"],
  );
  await fc.assert(
    fc.property(requests, fc.nat(9), fc.constantFrom("revoked_at = 1", "expires_at = 1"), async ([ok, method, path, body], at, end) => {
      let calls = 0;
      let armed = false;
      let atEnd = "";
      const world = await instance({}, () => {
        if (armed && calls++ === at) {
          world.sqlite.exec(`UPDATE tokens SET ${end} WHERE id = 'aaaaaaaaaaaa'`);
          atEnd = state();
        }
      });
      const state = () => JSON.stringify([world.rows("SELECT slug, title, public, read_scope, recipient_emails, tags, expires_at, latest_version, deleted_at FROM shares ORDER BY slug"), world.rows("SELECT slug, n FROM versions ORDER BY slug, n"), world.rows("SELECT id, revoked_at IS NULL AS live FROM tokens WHERE id != 'aaaaaaaaaaaa' ORDER BY id")]);
      await publish(world.store, "Share0000001", { tokenId: "aaaaaaaaaaaa" });
      await world.store.createToken("bbbbbbbbbbbb", AUTHOR, "other", "other", Date.now(), Date.now());
      const start = state();
      armed = true;
      const { status } = await world.call(path, api(method, body));
      if (!atEnd) return void expect(status).toBe(ok);
      expect(state(), "a change after the token ended").toBe(atEnd);
      if (atEnd === start) expect(status).toBe(401);
    }),
    { numRuns: RUNS * 2 },
  );
});

// 2d247ef, 2aa7818
test("no chain of attenuations gains power over, or outlives, the link before it", async () => {
  const NOW = 1_700_000_000_000;
  const root: TokenScope = { role: "full", expiresAt: null, shareSlug: null, maxExpiryDays: null, allowPublicWrite: true, ownerTokenOnly: false };
  const rank = { slug_writer: 0, publisher: 1, full: 2 };
  const caveat = fc.record({ role: fc.constantFrom<TokenRole>("full", "publisher", "slug_writer"), slug: fc.constantFrom("Share0000001", "Share0000002"), exp: fc.constantFrom(NOW - 1, NOW + 1000, NOW + 2000), maxExpiryDays: fc.integer({ min: 1, max: 3 }), allowPublicWrite: fc.boolean() }, { requiredKeys: [] });
  const minted = await mintCapabilityRoot("aaaaaaaaaaaa");
  await fc.assert(
    fc.property(fc.array(caveat, { minLength: 1, maxLength: 4 }), async (caveats) => {
      let token = minted.token;
      let parent = root;
      for (const c of caveats) {
        const parsed = parseCapabilityHeader(await attenuateCapability(token, { ...c, bearer: true }), NOW);
        const child = parsed.ok && (await verifyCapabilityChain(parsed.value, minted.publicKey, root, "GET", "/", NOW));
        if (!child) return;
        expect(rank[child.role]).toBeLessThanOrEqual(rank[parent.role]);
        if (parent.shareSlug !== null) expect(child.shareSlug).toBe(parent.shareSlug);
        expect(child.expiresAt ?? Infinity).toBeLessThanOrEqual(parent.expiresAt ?? Infinity);
        expect(child.expiresAt ?? Infinity).toBeGreaterThan(NOW);
        expect(child.maxExpiryDays ?? Infinity).toBeLessThanOrEqual(parent.maxExpiryDays ?? Infinity);
        expect([child.allowPublicWrite && !parent.allowPublicWrite, parent.ownerTokenOnly && !child.ownerTokenOnly]).toEqual([false, false]);
        parent = child;
        token = await attenuateCapability(token, c);
      }
    }),
  );
});

// e15c1d7, 1a933a1, 17a60d6, e747fbf
test("the stored bytes never exceed the cap, however publishes overlap", async () => {
  const KiB = 1024;
  await fc.assert(
    fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 60 }), fc.boolean()), { minLength: 2, maxLength: 6 }), fc.integer({ min: 40, max: 120 }), async (writes, cap) => {
      const { store, bucket, objects } = storeEnv();
      const put = bucket.put.bind(bucket);
      let most = 0;
      bucket.put = (async (key: string, value: Uint8Array) => {
        await new Promise(setImmediate);
        await put(key, value);
        most = Math.max(most, [...objects.values()].reduce((n, o) => n + (o as { byteLength?: number }).byteLength!, 0));
      }) as unknown as R2Bucket["put"];
      const limit = cap * KiB;
      await publish(store, "Share0000001", { limit });
      await Promise.all(
        writes.map(([size, anew], i) => {
          const body = "x".repeat(size * KiB);
          return anew ? publish(store, `New00000000${i}`, { body, size: body.length, limit }) : store.addVersion({ author: AUTHOR, slug: "Share0000001", body, size: body.length, kind: "page", files: null, tokenId: BY, now: Date.now(), limit, expiry: { at: null, set: false } });
        }),
      );
      expect(most).toBeLessThanOrEqual(limit);
    }),
  );
});

// b46fab1, d792a48, c739524, add0338, 5278866, 1a933a1
test("an erased or expired Share leaves no object, row or count once cleanup succeeds, however often it failed", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 0, max: 3 }), fc.constantFrom("erase", "expire"), fc.integer({ min: 0, max: 3 }), async (versions, end, failures) => {
      vi.spyOn(console, "error").mockImplementation(() => {}); // The failing bucket logs every sweep.
      const world = await instance();
      const [gone, kept] = ["Gone00000001", "Kept00000001"];
      for (const slug of [gone, kept]) await publish(world.store, slug);
      for (let i = 0; i < versions; i++) await world.store.addVersion({ author: AUTHOR, slug: gone, body: "<p>2", size: 4, kind: "page", files: null, tokenId: BY, now: Date.now(), limit: 1 << 30, expiry: { at: null, set: false } });
      for (const slug of [gone, kept]) await world.store.countView(slug, "2026-11-21");
      if (end === "erase") await world.store.eraseShare(AUTHOR, gone, Date.now());
      else world.sqlite.exec(`UPDATE shares SET expires_at = 1 WHERE slug = '${gone}'`);
      for (let run = 0; run < failures + 3; run++) {
        world.hooks.failBucketDelete = run < failures;
        await worker.scheduled({} as ScheduledController, world.env, world.ctx).catch(() => {});
        // An hour passes: what backed off is due again.
        world.sqlite.exec("UPDATE erase_sweeps SET due_at = 0; UPDATE trash SET due_at = 0");
      }
      expect([...world.objects.keys()].filter((key) => key.includes(gone))).toEqual([]);
      expect([...world.objects.keys()].filter((key) => key.includes(kept))).toHaveLength(1);
      for (const table of ["versions", "share_views", "erase_sweeps"]) expect(world.rows(`SELECT slug FROM ${table} WHERE slug = '${gone}'`), table).toEqual([]);
      expect(world.rows(`SELECT body_key FROM trash WHERE body_key LIKE '%${gone}%'`)).toEqual([]);
    }),
    { numRuns: RUNS / 3 },
  );
});

// 886815a, abe5b2b, 0ed0673, a9e5dc7, be3b779, ae3b6c3, d6794f6
test("no answer to a visitor who is not signed in holds anything of a Share that is not Public", async () => {
  await fc.assert(
    fc.property(fc.constantFrom<ShareVisibility>("private", "restricted", "gated"), fc.constantFrom("/p/S", "/p/S/raw", "/p/S/pdf", "/p/S/1", "/s/S", "/s/S/raw", "/s/S/pdf", "/p/S/card.jpg", "/api/shares/S", "/"), async (visibility, route) => {
      const world = await instance();
      await publish(world.store, "Share0000001", { title: "SECRET-TITLE", body: "<p>SECRET-BODY" });
      await world.store.updateSettingsAtomic(AUTHOR, "Share0000001", { visibility, emails: [VIEWER] }, Date.now(), Date.now(), (world.rows("SELECT changed_at FROM shares")[0] as { changed_at: number }).changed_at);
      const res = await world.call(route.replace("S", "Share0000001"));
      expect(await res.text()).not.toMatch(/SECRET/);
    }),
  );
});

// 834271a, 2515131, 665282e, d14c69f
test("two spellings of an email are one reader only when they differ in ASCII case", async () => {
  const letter = (c: string) => fc.constantFrom(c, c.toUpperCase(), ...(c === "k" ? ["\u212A"] : []), ...(c === "i" ? ["\u0130"] : []));
  await fc.assert(
    fc.property(fc.tuple(...[..."kim"].map(letter)).map((l) => `${l.join("")}@example.com`), async (email) => {
      const world = await instance({ ALLOWLIST: `${AUTHOR}, Kim@Example.com` });
      await publish(world.store, "Share0000001");
      const res = await world.call("/s/Share0000001/raw", { headers: { "cf-access-jwt-assertion": await sign(email) } });
      expect(res.status === 200).toBe(/^[\x20-\x7e]+$/.test(email));
    }),
    { numRuns: RUNS / 3 },
  );
});

// b70d49d
test("a blank or unreadable policy setting stops the Instance instead of being ignored", async () => {
  await fc.assert(
    fc.property(fc.constantFrom("MAX_EXPIRY_DAYS", "DEFAULT_VISIBILITY"), fc.constantFrom("", " ", "\t", "0x", "-1", "public"), async (name, value) => {
      expect(readConfig({ ...settings(certs.teamUrl), [name]: value } as unknown as Env)).toBeNull();
    }),
  );
});

// b70d49d
test("a write under a lifetime policy brings an older Share's expiry inside it, and never lengthens one", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 30 }), fc.option(fc.integer({ min: 1, max: 60 })), fc.constantFrom<[string, object]>(["PUT", { html: "<p>2" }], ["PATCH", { title: "t" }]), async (max, had, [method, body]) => {
      const world = await instance({ MAX_EXPIRY_DAYS: String(max) });
      const at = had === null ? null : Date.now() + had * DAY;
      await publish(world.store, "Share0000001", { tokenId: "aaaaaaaaaaaa", expiry: { at, set: at !== null } });
      expect((await world.call("/api/shares/Share0000001", api(method, body))).status).toBeLessThan(300);
      const got = (world.rows("SELECT expires_at FROM shares")[0] as { expires_at: number }).expires_at;
      expect(got).toBeLessThanOrEqual(Math.min(at ?? Infinity, Date.now() + max * DAY));
      expect(got).toBeGreaterThan(Date.now() + Math.min(had ?? max, max) * DAY - 60_000);
    }),
    { numRuns: RUNS / 3 },
  );
});

const visibility = fc.constantFrom<ShareVisibility>("private", "restricted", "gated", "public");

// f044238, 2982c6d
test("accepted emails are trimmed, folded in ASCII only and unique; controls, empty edits and deep JSON are refused", async () => {
  const email = fc.constantFrom("Alice@Example.COM", "  alice@example.com\t", "Bob+Tag@Example.org", "AlKice@Example.com");
  await fc.assert(
    fc.property(visibility, fc.array(email, { maxLength: 4 }), async (v, emails) => {
      const folded = emails.map((e) => e.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase()));
      expect(parseSettings({ visibility: v, emails })).toEqual({ visibility: v, emails: [...new Set(folded)] });
    }),
  );
  for (const code of [0x85, 0x9b, 0x202a, 0x202e, 0x2066, 0x2069]) expect(() => parseSettings({ emails: [`a@example.com${String.fromCharCode(code)}`] })).toThrow();
  expect(() => parseSettings({ visibility: undefined })).toThrow();
  const nested = '{"a":'.repeat(20) + "1" + "}".repeat(20);
  const form = new Request(`${APP}/shares/aaaaaaaaaaaa/settings`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `visibility=gated&emails=&tags=${encodeURIComponent(nested)}&revision=1` });
  expect(await readShareSettingsForm(form)).toBe(400);
});

// f044238, 9263641, a9e5dc7, 2982c6d
test("an edit keeps what it does not name, moves updated_at for tags only, and needs the revision it saw", async () => {
  const emails = fc.uniqueArray(fc.constantFrom("alice@example.com", "bob@example.com"), { maxLength: 2 });
  const tags = fc.dictionary(fc.constantFrom("env", "note"), fc.constantFrom("prod", 'say "hi" \\ test', ""), { maxKeys: 2 });
  const edit = fc.record({ visibility, emails, tags }, { requiredKeys: [] }).filter((e) => Object.keys(e).length > 0);
  await fc.assert(
    fc.property(fc.array(edit, { minLength: 1, maxLength: 5 }), async (edits) => {
      const { store } = storeEnv();
      const NOW = 1_700_000_000_000;
      await publish(store, "Share0000001", { now: NOW });
      const want: ShareSettings = { visibility: "gated", emails: [], tags: {} };
      let updated = NOW;
      let revision = NOW;
      const save = (patch: Partial<ShareSettings>, at: number, saw: number | undefined) => store.updateSettingsAtomic(AUTHOR, "Share0000001", patch, NOW, at, saw);
      for (const [i, patch] of edits.entries()) {
        const at = NOW + (i + 1) * 1000;
        Object.assign(want, patch);
        if (want.visibility === "public") want.emails = [];
        if (patch.tags) updated = at;
        if (patch.visibility || patch.emails) {
          for (const saw of [revision - 1, undefined]) expect((await save(patch, at, saw)).status).toBe("conflict");
        }
        const result = await save(patch, at, revision);
        expect(result).toMatchObject({ status: "saved", settings: want });
        revision = Number((result as { revision: string }).revision);
        expect((await store.share(AUTHOR, "Share0000001"))!.updated_at).toBe(updated);
      }
    }),
    { numRuns: RUNS / 2 },
  );
});

// 2982c6d
test("the board finds exactly the live Shares of its Author whose title, slug, key name or tags hold the text", async () => {
  const env = storeEnv();
  env.sqlite.prepare("INSERT INTO tokens (id, author, name, digest, created_at) VALUES ('t2', 'other@example.com', 'other', 'd2', 0)").run();
  const listed = [
    { slug: "aaaaaaaaaaaa", title: "Plain Report", tags: {}, key: "cli" },
    { slug: "bbbbbbbbbbbb", title: "Design Spec", tags: { note: 'say "hi" \\ test', env: "prod" }, key: "cli" },
    { slug: "cccccccccccc", title: "Draft", tags: { env: "dev" }, key: "cli" },
  ];
  for (const [i, s] of listed.entries()) await publish(env.store, s.slug, { title: s.title, tags: JSON.stringify(s.tags), now: 1000 * (i + 1) });
  const prod = JSON.stringify({ env: "prod" });
  await publish(env.store, "dddddddddddd", { tags: prod, expiry: { at: 1, set: true } });
  await publish(env.store, "eeeeeeeeeeee", { tags: prod });
  await env.store.deleteShare(AUTHOR, "eeeeeeeeeeee", BY, 5001);
  await publish(env.store, "ffffffffffff", { tags: prod, author: "other@example.com", tokenId: "t2" });
  await fc.assert(
    fc.property(fc.constantFrom("", "{", "}", "{}", ":", '":"', 'say "hi"', "\\ test", "plain", "spec", "prod", "cli"), fc.integer({ min: -1, max: 2 }), fc.constantFrom(1, 2, 10), async (q, page, pageSize) => {
      const found = [...listed].reverse().filter((s) => [s.title, s.slug, s.key, ...Object.entries(s.tags).flat()].some((text) => String(text).toLowerCase().includes(q)));
      const res = await env.store.uiSharesPage(AUTHOR, { page, pageSize, q, visibility: "all", tags: [], sortBy: "updated_at", sortDir: "desc", sinceDay: "2020-01-01" });
      const start = (Math.max(1, page) - 1) * pageSize;
      expect([res.filteredTotal, res.shares.map((s) => s.slug)]).toEqual([found.length, found.slice(start, start + pageSize).map((s) => s.slug)]);
    }),
  );
});

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const key = fc.uint8Array({ minLength: 32, maxLength: 32 }).map(b64url);
const email = fc.tuple(fc.constantFrom("a", "é", "中", "😀"), fc.integer({ min: 1, max: 249 })).map(([c, n]) => `${c.repeat(Math.max(1, Math.floor(n / c.length)))}@x.co`);
const ticket = fc.record({ slug: fc.constant("aaaaaaaaaaaa"), n: fc.integer({ min: 1, max: 1000 }), email, exp: fc.integer({ min: 1, max: 2_000_000_000_000 }) });

// 2982c6d: an email of multi-byte characters seals to over 1,024 characters.
test("open returns what was sealed, and nothing for a changed ticket, audience, key or a dead expiry", async () => {
  await fc.assert(
    fc.property(key, key, ticket, fc.nat(), fc.nat(63), fc.integer({ min: -5, max: 0 }), async (k, other, t, at, by, dead) => {
      const imported = (await importTicketKey(k))!;
      const sealed = await sealTicket(imported, "aud", t);
      expect(await openTicket(imported, "aud", sealed)).toEqual(t);
      const i = at % sealed.length;
      fc.pre(k !== other && B64[by] !== sealed[i]);
      for (const forged of [sealed.slice(0, i) + B64[by]! + sealed.slice(i + 1), sealed.slice(0, -1), "A".repeat(41), await sealTicket(imported, "aud", { ...t, exp: dead }), await sealTicket(imported, "aud", { ...t, n: 0 }), await sealTicket(imported, "aud", { ...t, slug: "bad" }), await sealTicket(imported, "aud", { ...t, email: "not-an-email" })]) {
        expect(await openTicket(imported, "aud", forged)).toBeNull();
      }
      expect(await openTicket(imported, "aud-2", sealed)).toBeNull();
      expect(await openTicket((await importTicketKey(other))!, "aud", sealed)).toBeNull();
    }),
    { examples: [[b64url(new Uint8Array(32)), b64url(new Uint8Array(32).fill(1)), { slug: "aaaaaaaaaaaa", n: 1, email: `${"中".repeat(234)}@x.co`, exp: 1 }, 0, 0, 0]] },
  );
});

// The last character of 32 bytes carries two unused bits: a key that sets one decodes to the same bytes.
test("only the canonical spelling of a 32-byte key is a key", async () => {
  await fc.assert(
    fc.property(key, async (k) => {
      const loose = k.slice(0, 42) + B64[B64.indexOf(k[42]!) ^ 1]!;
      expect([isTicketKey(k), isTicketKey(loose), await importTicketKey(loose)]).toEqual([true, false, null]);
    }),
  );
});

// e8bee77, 5017a9e, 9e6df7a, 531d7cd
test("what the CLI prints holds no control characters, and a server's text cannot forge a line or a column", async () => {
  let title = "t";
  const server = createServer((_req, res) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ slug: "Share0000001", title, url: "/s/1", public: false, metadata: {}, updated_at: 1, latest_version: 1 }], pagination: { page: 1, page_size: 200, total: 1, total_pages: 1 } })));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "htmlgate-past-"));
  const env = { HOME: dir, HTMLGATE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, HTMLGATE_TOKEN: TOKEN };
  const list = async () => (await htmlgate(dir, env, ["list", "--output", "text"])).stdout.trimEnd();
  try {
    const columns = (await list()).split("\t").length;
    const text = fc.string({ unit: fc.constantFrom("a", " ", "\n", "\t", "\u001b", "\u0007", "\u009b", "\u202e", "\u2066", "\u00e9"), minLength: 1, maxLength: 12 });
    await fc.assert(
      fc.property(text, async (sent) => {
        title = sent;
        const printed = await list();
        expect([printed.split("\n").length, printed.split("\t").length]).toEqual([1, columns]);
        expect(printed.replaceAll("\t", "")).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
      }),
      { numRuns: RUNS / 6, examples: [["a\n\tb\u001b\u202e"]] },
    );
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// 70bddeb
test("capped readers return the whole body exactly when it, and any declared length, fits the cap", async () => {
  const stream = (bytes: Uint8Array, size: number) =>
    new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.subarray(i, i + size)); c.close(); } });
  await fc.assert(
    fc.property(fc.string({ unit: "binary", maxLength: 40 }), fc.integer({ min: 1, max: 8 }), fc.integer({ min: 0, max: 60 }), fc.constantFrom("none", "true", "over", "zero"), async (text, size, max, declared) => {
      const bytes = new TextEncoder().encode(text);
      const length = { none: null, true: bytes.length, over: max + 10, zero: 0 }[declared]!;
      const request = () => new Request(APP, { method: "POST", headers: length === null ? {} : { "content-length": String(length) }, body: stream(bytes, size), duplex: "half" } as RequestInit);
      const fits = bytes.length <= max;
      const decoded = new TextDecoder().decode(bytes);
      expect((await readCappedBytes(request(), max))?.length ?? null).toBe(fits && declared !== "over" ? bytes.length : null);
      expect(await readCapped(request(), max)).toBe(fits && declared !== "over" ? decoded : null);
      expect(await readStreamText(stream(bytes, size), max)).toBe(fits ? decoded : null);
    }),
  );
});

// 2982c6d
test("a content type comes from a known extension after a file name, never from a folder, a dotfile or a prototype", async () => {
  const known: Record<string, string> = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", wasm: "application/wasm" };
  const ext = fc.constantFrom("html", "HTML", "css", "wasm", "zzz", "__proto__", "constructor", "");
  await fc.assert(
    fc.property(fc.constantFrom("", "dir/", "v1.0/", ".well/"), fc.constantFrom("", "a", "a.b"), ext, async (dir, stem, e) => {
      const want = stem && Object.hasOwn(known, e.toLowerCase()) ? known[e.toLowerCase()] : "application/octet-stream";
      expect(contentTypeFor(`${dir}${stem}.${e}`)).toBe(want);
    }),
  );
});

// 131ac6c, 1bd3d39
test("an asset is not sent again exactly when its entity tag is one of those the browser lists", async () => {
  const [path, asset] = Object.entries(UI_ASSETS)[0]!;
  const world = await instance();
  const auth = await sign(AUTHOR);
  const tag = fc.constantFrom('"a"', '"a,b"', '"*"', "*", "abc", asset.etag, `W/${asset.etag}`);
  await fc.assert(
    fc.property(fc.array(tag, { minLength: 1, maxLength: 3 }), async (tags) => {
      const list = tags.join(", ");
      const at = tags.findIndex((t) => t.replace(/^W\//, "") === asset.etag);
      const listed = list === "*" || (at >= 0 && tags.slice(0, at).every((t) => /^(W\/)?"/.test(t)));
      const res = await world.call(path, { headers: { "cf-access-jwt-assertion": auth, "if-none-match": list } });
      expect(res.status).toBe(listed ? 304 : 200);
    }),
  );
});

// e502b99, c1173be, 6d5b9ee
test("the print view puts its tag inside the page's own head, whatever looks like a head before or in it", async () => {
  const world = await instance();
  const auth = await sign(AUTHOR);
  const noise = fc.array(fc.constantFrom("<!-- <head> -->", '<html data-a="<head>">', '<meta content="<head>">', " ", '<a title=">" data-b="<head>">'), { maxLength: 3 }).map((n) => n.join(""));
  const attribute = fc.constantFrom("", ' data-a=">"', " data-b='<x>'");
  let made = 0;
  await fc.assert(
    fc.property(fc.constantFrom("", "<!doctype html>"), noise, attribute, async (doctype, before, a) => {
      const head = `${doctype}${before}<head${a}>`;
      const slug = `Print${String(made++).padStart(7, "0")}`;
      const body = `${head}</head><body><table><tr><td>1</table></body>`;
      await publish(world.store, slug, { body, size: body.length });
      const page = await (await world.call(`/s/${slug}/pdf`, { headers: { "cf-access-jwt-assertion": auth } })).text();
      expect(page.startsWith(`${head}<link rel="expect"`), page.slice(0, 200)).toBe(true);
    }),
    { numRuns: RUNS / 2 },
  );
});

const drain = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());
const path = fc.constantFrom("style.css", "sub/page.html", "sub/café.html", "sub/hello world.txt", "100%.html", 'a"b.html', "__proto__", "constructor", "empty.txt", `${"a".repeat(500)}.html`);
const zipOf = (...paths: string[]) => writeZip(paths.map((p) => ({ path: p, data: new TextEncoder().encode(p) })));
const rejected = (zip: Uint8Array) => expect(readSite(zip)).rejects.toBeInstanceOf(SiteError);

// 2982c6d, 5278866
test("every file of a zip, wrapped in a folder or not, comes back byte for byte at its own request path", async () => {
  await fc.assert(
    fc.property(fc.constantFrom("", "dist/", "site-wrapper/"), fc.uniqueArray(fc.tuple(path, fc.string({ unit: "binary", maxLength: 60 })), { maxLength: 5, selector: ([p]) => p }), async (wrap, extras) => {
      const files = new Map([["index.html", "<p>"], ...extras].map(([p, body]) => [p!, new TextEncoder().encode(body)]));
      const zip = writeZip([...files].map(([p, data]) => ({ path: wrap + p, data })));
      const entries = await readSite(zip);
      const index = JSON.parse(encodeIndex(entries)) as Record<string, unknown>;
      expect(listIndex(encodeIndex(entries))).toHaveLength(files.size);
      expect(entries.map((e) => e.path).sort()).toEqual([...files.keys()].sort());
      for (const e of entries) {
        expect(siteRequestPath(e.path.split("/").map(encodeURIComponent).join("/"))).toBe(e.path);
        const stored = decodeEntry(e.path, JSON.stringify(index[e.path]));
        const slice = zip.subarray(stored.offset, stored.offset + stored.csize);
        expect(stored.csize === 0 ? new Uint8Array(0) : await drain(entryStream(new Blob([slice]).stream(), stored))).toEqual(files.get(e.path));
      }
    }),
    { examples: [["site-wrapper/", [[`${"a".repeat(500)}.html`, "ok"]]]], numRuns: RUNS / 2 },
  );
});

/** A two-entry zip with `gap` bytes that nothing points at before part `where`: an entry, an entry, the directory, its end. */
function withGap(where: number, gap: number): Uint8Array {
  const base = zipOf("index.html", "a.txt");
  const view = new DataView(base.buffer);
  const directory = view.getUint32(base.length - 6, true);
  const next = directory + 46 + view.getUint16(directory + 28, true) + view.getUint16(directory + 30, true) + view.getUint16(directory + 32, true);
  const second = view.getUint32(next + 42, true);
  const cut = [0, second, directory, base.length - 22][where]!;
  const moved = (offset: number) => (offset >= cut ? offset + gap : offset);
  const out = new Uint8Array(base.length + gap).fill(0x58);
  out.set(base.subarray(0, cut));
  out.set(base.subarray(cut), cut + gap);
  for (const [at, offset] of [[directory + 42, 0], [next + 42, second], [base.length - 6, directory]] as const) new DataView(out.buffer).setUint32(moved(at), moved(offset), true);
  return out;
}

// 2982c6d, dcbf814, e8bee77
test("a zip is refused for bytes that belong to nothing, a bad checksum, a link, no index, a long path or a file that is a folder", async () => {
  await fc.assert(
    fc.property(fc.nat(3), fc.integer({ min: 1, max: 128 }), async (where, gap) => {
      await rejected(withGap(where, gap));
    }),
  );
  const base = zipOf("index.html", "a.txt");
  const directory = new DataView(base.buffer).getUint32(base.length - 6, true);
  const patched = (at: number[], value: number) => {
    const out = new Uint8Array(base);
    for (const offset of at) new DataView(out.buffer).setUint32(offset, value, true);
    return out;
  };
  await rejected(patched([14, directory + 16], 1));
  await rejected(patched([directory + 38], (0o120777 << 16) >>> 0));
  await rejected(zipOf("about.html"));
  await rejected(zipOf("index.html", `${"a".repeat(508)}.html`));
  await rejected(zipOf("index.html", "foo", "foo/bar.txt"));
});

// 5278866, e8bee77
test("a request path is its NFC file path, and anything that could leave the site is none", async () => {
  await fc.assert(
    fc.property(fc.constantFrom("docs", "caf\u00e9", "cafe\u0301", "a b", "100%25"), fc.constantFrom("/%2e%2e/secret.txt", "%2fsub.html", "%5cpage.html", "\u202e.html", "/%ZZ"), async (seg, unsafe) => {
      const name = decodeURIComponent(seg).normalize("NFC");
      expect([siteRequestPath(`${seg}/page.html`), siteRequestPath(`${seg}/`), siteRequestPath(seg + unsafe)]).toEqual([`${name}/page.html`, `${name}/index.html`, null]);
    }),
  );
});
