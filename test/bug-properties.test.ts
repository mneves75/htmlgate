// Deterministic generative regressions. See docs/model-coverage.md for scope.
import { createHash } from "node:crypto";
import { afterAll, describe, expect, test } from "vitest";
import { readConfig, type Env } from "../src/config";
import { foldEmail } from "../src/email";
import { readCapped, readCappedBytes } from "../src/http";
import { TOKEN } from "../src/ids";
import { homePage, metricsPage, notFoundPage, SHARE_SANDBOX, tokensPage, viewerPage } from "../src/pages";
import { Store } from "../src/store";
import { importTicketKey, openTicket, sealTicket } from "../src/ticket";
import { entryStream, readSite, SiteError, siteRequestPath } from "../src/zip";
import { checkToken, instanceOrigin } from "../packages/cli/src/config";
import { parseExpires, parseMetadata } from "../packages/cli/src/files";
import { writeZip } from "../packages/cli/src/zip";
import { fakeEnv } from "./fake-env";
import { AUTHOR, PAGE, startInstance, stopAccess } from "./reviewer-beta10-harness";
import { UI_ASSETS } from "../src/ui/generated-assets";

/** Deterministic PRNG (xorshift32) so failures are 100% reproducible with seed. */
function prng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!;
  const str = (alphabet: string, min: number, max: number) => {
    const len = int(min, max);
    let out = "";
    for (let i = 0; i < len; i++) out += alphabet[int(0, alphabet.length - 1)]!;
    return out;
  };
  const bytes = (len: number) => {
    const u = new Uint8Array(len);
    for (let i = 0; i < len; i++) u[i] = int(0, 255);
    return u;
  };
  return { next, int, pick, str, bytes };
}

const VALID_TICKET_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const BASE_ENV = (overrides: Partial<Env> = {}): Env => ({
  DB: {} as D1Database,
  BODIES: {} as R2Bucket,
  AUTHOR_EMAIL: "author@example.com",
  ALLOWLIST: "author@example.com,viewer@example.com",
  ACCESS_TEAM_URL: "https://team.cloudflareaccess.com",
  ACCESS_AUD: "aud-12345",
  TICKET_KEY: VALID_TICKET_KEY,
  ...overrides,
});

describe("property tests for historical htmlgate bug classes", () => {
  afterAll(stopAccess);

  test("UiAssetDelivery (1bd3d39): only an entire validator can suppress a GET or HEAD", async () => {
    const { call } = await startInstance();
    const rng = prng(0x51a0_0009);
    const assets = Object.entries(UI_ASSETS);
    expect(assets.length).toBeGreaterThan(0);
    for (const method of ["GET", "HEAD"]) {
      // Exhaust the model's 22 inputs per method, then vary longer lists and whitespace.
      const members = ["strong", "weak", "other", "quoted-star"];
      const lists = [[], ["*"], ...members.map(a => [a]), ...members.flatMap(a => members.map(b => [a, b]))];
      for (let i = 0; i < 20; i++) lists.push(Array.from({ length: rng.int(3, 12) }, () => rng.pick(members)));
      for (const list of lists) {
        const [path, asset] = rng.pick(assets);
        const validators = list.map(tag => {
          if (tag === "*") return "*";
          if (tag === "strong") return asset.etag;
          if (tag === "weak") return `W/${asset.etag}`;
          const opaque = tag === "quoted-star" ? "previous,*,version" : rng.str("abc,01234", 0, 9);
          return `${rng.pick(["", "W/"])}"${opaque}"`;
        });
        const header = validators.join(rng.pick([",", ", ", " \t,\t", ",,"]));
        const res = await call(path, { as: AUTHOR, method, headers: header ? { "if-none-match": header } : {} });
        const match = list.some(tag => tag === "*" || tag === "strong" || tag === "weak");
        expect(res.status, header).toBe(match ? 304 : 200);
        expect(res.headers.get("etag")).toBe(asset.etag);
        expect(await res.text(), header).toBe(match || method === "HEAD" ? "" : asset.body);
      }
    }
  });

  test("legacy explicit expiries (b70d49d): an omitted date can shorten but never extend a deadline", async () => {
    const rng = prng(0x51a0_000a);
    const day = 86_400_000;
    const inst = await startInstance({ MAX_EXPIRY_DAYS: "1" });
    const created = await inst.api("POST", "/api/shares", { html: PAGE, title: "Expiry" });
    expect(created.status).toBe(201);
    const { slug } = created.json;
    const setExpiry = inst.fake.sqlite.prepare("UPDATE shares SET expires_at = ?, expiry_set = 1 WHERE slug = ?");
    for (const method of ["PUT", "PATCH"]) {
      for (const cap of [1, rng.int(2, 90), 3650]) {
        // The harness reads this same object on every request: change it, do not replace it.
        Object.assign(inst.env, { MAX_EXPIRY_DAYS: String(cap) });
        for (const offset of [null, -rng.int(1, day - 1), -1, 0, 1, rng.int(2, day)]) {
          const before = Date.now() + cap * day;
          const previous = offset === null ? null : before + offset;
          setExpiry.run(previous, slug);
          const res = await inst.api(method, `/api/shares/${slug}`, method === "PUT" ? { html: PAGE } : { title: "Edit" });
          expect(res.status).toBe(200);
          expect(res.json.expires_at).toBeGreaterThanOrEqual(Math.min(previous ?? Infinity, before));
          expect(res.json.expires_at).toBeLessThanOrEqual(Math.min(previous ?? Infinity, Date.now() + cap * day));
        }
      }
    }
  });
  test("email folding (834271a, 2515131, d14c69f): ASCII case folds identically; non-ASCII confusables never match ASCII", () => {
    const rng = prng(0x51a0_0001);
    const letters = "abcdefghijklmnopqrstuvwxyz";
    const confusables: [string, string][] = [
      ["k", "\u212a"], // Kelvin sign K
      ["i", "\u0130"], // Latin capital I with dot above
      ["s", "\u017f"], // Latin small long s
    ];
    for (let trial = 0; trial < 200; trial++) {
      const local = rng.str(letters, 3, 10);
      const domain = `${rng.str(letters, 3, 8)}.example`;
      const base = `${local}@${domain}`;
      // Random ASCII case toggling must always fold to the exact same canonical email.
      const mixed = [...base].map((c) => (rng.next() < 0.5 ? c.toUpperCase() : c)).join("");
      const cfg = readConfig(BASE_ENV({ AUTHOR_EMAIL: mixed, ALLOWLIST: `${mixed}, ${base.toUpperCase()}` }));
      expect(cfg).not.toBeNull();
      expect(cfg!.author).toBe(base);
      expect(cfg!.allowlist.has(foldEmail(base))).toBe(true);

      // Replacing an ASCII letter with a Unicode confusable must NEVER fold to the ASCII address.
      const [asciiChar, uniChar] = rng.pick(confusables);
      const target = `${local}${asciiChar}@${domain}`;
      const spoof = `${local}${uniChar}@${domain}`;
      const cfg2 = readConfig(BASE_ENV({ AUTHOR_EMAIL: target, ALLOWLIST: target }));
      expect(cfg2).not.toBeNull();
      expect(cfg2!.allowlist.has(foldEmail(spoof))).toBe(false);
      // Embedded NBSP inside an email must never pass validation.
      const nbspCfg = readConfig(BASE_ENV({ AUTHOR_EMAIL: `${local}\u00a0@${domain}` }));
      expect(nbspCfg).toBeNull();
    }
  });

  test("ZIP round-trip & parser security invariants (zip polyglots, path traversal, corruption, CRCs)", async () => {
    const rng = prng(0x51a0_0002);
    const enc = new TextEncoder();
    const segChars = "abcdefghijklmnopqrstuvwxyz0123456789-_";

    // 1. Valid multi-file sites round-trip with exact bytes, sizes, and paths.
    for (let trial = 0; trial < 60; trial++) {
      const nFiles = rng.int(1, 10);
      const seen = new Set<string>(["index.html"]);
      const files: { path: string; data: Uint8Array }[] = [
        { path: "index.html", data: enc.encode(`<!doctype html><title>T${trial}</title><p>${rng.str(segChars, 0, 200)}</p>`) },
      ];
      for (let i = 0; i < nFiles; i++) {
        const depth = rng.int(0, 3);
        const segs = Array.from({ length: depth }, () => rng.str(segChars, 1, 8));
        const ext = rng.pick([".css", ".js", ".txt", ".json", ".svg", ".bin"]);
        const path = [...segs, `${rng.str(segChars, 1, 8)}${ext}`].join("/");
        if (seen.has(path.toLowerCase())) continue;
        seen.add(path.toLowerCase());
        files.push({ path, data: rng.bytes(rng.int(0, 512)) });
      }
      const zip = writeZip(files);
      const entries = await readSite(zip);
      expect(entries.length).toBe(files.length);
      for (const f of files) {
        const entry = entries.find((e) => e.path === f.path);
        expect(entry, `missing ${f.path} on trial ${trial}`).toBeDefined();
        expect(entry!.size).toBe(f.data.byteLength);
        const slice = zip.subarray(entry!.offset, entry!.offset + entry!.csize);
        const stream = entryStream(new ReadableStream({
          start(c) { c.enqueue(slice); c.close(); },
        }), entry!);
        const out = new Uint8Array(await new Response(stream).arrayBuffer());
        expect(out).toEqual(f.data);
      }

      // Single-byte mutation inside payload, header, or prefix/suffix polyglot must be rejected.
      if (trial < 25) {
        const prefix = new Uint8Array(zip.byteLength + 1);
        prefix[0] = 0x20;
        prefix.set(zip, 1);
        await expect(readSite(prefix)).rejects.toThrow(SiteError);

        const suffix = new Uint8Array(zip.byteLength + 1);
        suffix.set(zip, 0);
        suffix[zip.byteLength] = 0x20;
        await expect(readSite(suffix)).rejects.toThrow(SiteError);

        const flipped = zip.slice();
        const pos = rng.int(0, flipped.byteLength - 1);
        flipped[pos] = flipped[pos]! ^ 0xff;
        // Almost any flip breaks signatures, CRC, offsets, or sizes.
        try {
          const parsed = await readSite(flipped);
          // Only valid if the flipped byte happened to land in an unvalidated benign field (e.g. mtime/mdate).
          // Even then, all paths must still be valid and index.html present.
          expect(parsed.some((e) => e.path === "index.html")).toBe(true);
        } catch (err) {
          expect(err).toBeInstanceOf(SiteError);
        }
      }
    }

    // 2. Adversarial paths must ALWAYS be rejected by readSite.
    const badPaths = [
      "../secret.txt",
      "a/../../secret.txt",
      "/etc/passwd",
      "a\\b.html",
      "a//b.html",
      "./index.html",
      "bad\0name.html",
    ];
    for (const bad of badPaths) {
      const z = writeZip([
        { path: "index.html", data: enc.encode("<p>ok</p>") },
        { path: bad, data: enc.encode("x") },
      ]);
      await expect(readSite(z), `expected rejection for ${JSON.stringify(bad)}`).rejects.toThrow(SiteError);
    }

    // macOS metadata entries must be silently stripped and never exposed in the site index.
    const macZip = writeZip([
      { path: "index.html", data: enc.encode("<p>ok</p>") },
      { path: "__MACOSX/._index.html", data: enc.encode("meta") },
      { path: ".DS_Store", data: enc.encode("ds") },
      { path: "a/.DS_Store", data: enc.encode("ds2") },
    ]);
    const macEntries = await readSite(macZip);
    expect(macEntries.map((e) => e.path)).toEqual(["index.html"]);

    // 3. Duplicate paths must ALWAYS be rejected.
    const dupZip = writeZip([
      { path: "index.html", data: enc.encode("<p>ok</p>") },
      { path: "app.css", data: enc.encode("a{}") },
      { path: "app.css", data: enc.encode("b{}") },
    ]);
    await expect(readSite(dupZip)).rejects.toThrow(SiteError);
  });

  test("siteRequestPath never emits traversal, leading slash, backslash, NUL, or empty segments", () => {
    const rng = prng(0x51a0_0003);
    const tokens = ["", ".", "..", "%2e", "%2e%2e", "%2f", "%5c", "\\", "/", "\0", "%00", "index.html", "a", "b.css", "%20", "foo%2Fbar"];
    for (let i = 0; i < 500; i++) {
      const len = rng.int(0, 6);
      const raw = Array.from({ length: len }, () => rng.pick(tokens)).join(rng.pick(["/", "", "//"]));
      const out = siteRequestPath(raw);
      if (out !== null) {
        expect(out.startsWith("/")).toBe(false);
        expect(out.includes("\\")).toBe(false);
        expect(out.includes("\0")).toBe(false);
        expect(out.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..")).toBe(true);
      }
    }
  });

  test("tickets (AES-256-GCM + AAD + canonical base64url): valid round-trips; any tamper, wrong aud, or non-canonical encoding fails", async () => {
    const rng = prng(0x51a0_0004);
    const key1 = (await importTicketKey(VALID_TICKET_KEY))!;
    const key2 = (await importTicketKey("BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"))!;
    const alnum = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

    for (let trial = 0; trial < 80; trial++) {
      const slug = rng.str(alnum, 12, 12);
      const aud = `aud-${rng.str(alnum, 6, 16)}`;
      const ticket = {
        slug,
        n: rng.int(1, 20),
        email: `${rng.str("abcdef", 3, 8)}@example.com`,
        exp: Date.now() + rng.int(1000, 3_600_000),
      };
      const sealed = await sealTicket(key1, aud, ticket);
      expect(await openTicket(key1, aud, sealed)).toEqual(ticket);
      expect(await openTicket(key1, aud + "x", sealed)).toBeNull();
      expect(await openTicket(key2, aud, sealed)).toBeNull();

      // Non-canonical encodings (padding, whitespace, flipped char) must always return null.
      expect(await openTicket(key1, aud, sealed + "=")).toBeNull();
      expect(await openTicket(key1, aud, " " + sealed)).toBeNull();
      const idx = rng.int(0, sealed.length - 1);
      const chars = [...sealed];
      chars[idx] = chars[idx] === "A" ? "B" : "A";
      expect(await openTicket(key1, aud, chars.join(""))).toBeNull();
    }
  });

  test("readCapped & readCappedBytes enforce exact byte ceilings across chunked streams", async () => {
    const rng = prng(0x51a0_0005);
    for (let trial = 0; trial < 100; trial++) {
      const max = rng.int(0, 256);
      const total = rng.int(0, 400);
      const payload = rng.bytes(total);
      const makeReq = () => new Request("https://x.test/", {
        method: "POST",
        duplex: "half",
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            let offset = 0;
            while (offset < payload.byteLength) {
              const step = rng.int(1, 37);
              controller.enqueue(payload.subarray(offset, Math.min(payload.byteLength, offset + step)));
              offset += step;
            }
            controller.close();
          },
        }),
      } as RequestInit);
      const outBytes = await readCappedBytes(makeReq(), max);
      if (total > max) {
        expect(outBytes).toBeNull();
        expect(await readCapped(makeReq(), max)).toBeNull();
      } else {
        expect(outBytes).toEqual(payload);
      }
    }
  });

  test("CLI validators (instanceOrigin, checkToken, parseExpires, parseMetadata): reject hostile URLs, tokens, durations, and prototype keys", () => {
    const rng = prng(0x51a0_0006);
    const badUrls = [
      "http://app.example.com",
      "http://app.example.com:8080",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>",
      "//evil.example.com",
      "https://user:pass@app.example.com",
      "https://user@app.example.com",
      "https://app.example.com/path?q=1",
      "",
      "not a url",
    ];
    for (const u of badUrls) {
      expect(() => instanceOrigin(u), `expected throw for ${u}`).toThrow();
    }
    expect(instanceOrigin("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(instanceOrigin("http://localhost:8787")).toBe("http://localhost:8787");

    // Token format: ONLY hg_[A-Za-z0-9]{40}
    const alnum = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (let i = 0; i < 100; i++) {
      const good = "hg_" + rng.str(alnum, 40, 40);
      expect(TOKEN.test(good)).toBe(true);
      expect(checkToken(good)).toBe(good);
      const badLen = "hg_" + rng.str(alnum, rng.pick([0, 10, 39, 41, 60]), rng.pick([0, 10, 39, 41, 60]));
      if (badLen.length !== 43) expect(() => checkToken(badLen)).toThrow();
    }

    // parseExpires
    const now = 1_800_000_000_000;
    expect(parseExpires("never", now)).toBeNull();
    for (const unit of ["h", "d"] as const) {
      const n = rng.int(1, 30);
      const ts = parseExpires(`${n}${unit}`, now);
      expect(ts).not.toBeNull();
      expect(ts!).toBeGreaterThan(now);
    }
    for (const bad of ["", "0d", "-1d", "1s", "999999999999d", "abc", "1 m", "NaNd"]) {
      expect(() => parseExpires(bad, now), `expected throw for ${JSON.stringify(bad)}`).toThrow();
    }

    // parseMetadata prototype-pollution safety
    const protoKeys = ["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"];
    for (const k of protoKeys) {
      const parsed = parseMetadata([`${k}=val`]);
      expect(Object.getPrototypeOf(parsed)).toBeNull();
      expect(({} as Record<string, unknown>)[k]).not.toBe("val");
      expect(Object.prototype.hasOwnProperty.call(parsed, k)).toBe(true);
      expect(parsed[k]).toBe("val");
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("HTML pages (pages.ts): adversarial inputs never break escaping, CSP style hash, or opaque sandbox", async () => {
    const rng = prng(0x51a0_0007);
    const payloads = [
      `</style><script>alert(1)</script>`,
      `"><img src=x onerror=alert(1)>`,
      `' onmouseover='alert(1)`,
      `&<>"'`,
      `\u202ereversed\u202c`,
      `</title><svg onload=alert(1)>`,
      `javascript:alert(1)`,
    ];
    for (let i = 0; i < 40; i++) {
      const evil = rng.pick(payloads) + rng.str("abc<>\"'&", 0, 12);
      const visitor = { email: "a@example.com", isAuthor: true, origin: "https://app.example.com", lang: rng.pick(["en", "pt-BR"] as const) };
      const pages = await Promise.all([
        homePage(visitor, {
          total: 1,
          publicTotal: 0,
          shares: [{
            slug: "AbCdEf012345",
            title: evil,
            public: 0,
            latest_version: 1,
            updated_at: Date.now(),
            changed_by_name: evil,
          }],
        }, undefined, undefined, true),
        viewerPage(
          visitor.lang,
          { slug: "AbCdEf012345", title: evil, description: evil, public: 0, updated_at: Date.now(), expires_at: null },
          "s",
          1,
          [1],
          1,
          "/s/AbCdEf012345/raw",
          true,
          "https://app.example.com",
        ),
        tokensPage(visitor, [{ id: "0123456789ab", name: evil, created_at: Date.now(), last_used_at: null, revoked_at: null }]),
        metricsPage(visitor, [{ slug: "AbCdEf012345", title: evil, public: 0, latest_version: 1, updated_at: Date.now(), changed_by_name: null }], new Map()),
        notFoundPage(visitor.lang, { home: "author" }),
      ]);

      for (const [idx, p] of pages.entries()) {
        if (idx === 0) {
          const scripts = [...p.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
          expect(scripts.length).toBe(2);
          for (const [, attrs, inner] of scripts) {
            if (attrs?.includes('type="application/json"')) {
              expect(inner).not.toContain("<");
              expect(() => JSON.parse(inner ?? "")).not.toThrow();
            } else {
              expect(attrs).toMatch(/type="module" src="\/assets\/app\.[0-9a-f]{12}\.js"/);
              expect(inner).toBe("");
            }
          }
          expect(p.csp).toContain("script-src 'self'");
          expect(p.csp).not.toMatch(/unsafe-inline|unsafe-eval/);
        } else {
          expect(p.body).not.toContain("<script");
          expect(p.csp).not.toContain("script-src");
        }
        expect(p.body).not.toContain("allow-same-origin");
        const styleMatches = [...p.body.matchAll(/<style>([\s\S]*?)<\/style>/g)];
        expect(styleMatches.length).toBe(1);
        const digest = createHash("sha256").update(styleMatches[0]![1]!).digest("base64");
        expect(p.csp).toContain(`'sha256-${digest}'`);
        expect(p.csp).toContain("default-src 'none'");
      }
      expect(pages[1]!.body).toContain(`sandbox="${SHARE_SANDBOX}"`);
      expect(pages[1]!.body).toContain('<meta name="color-scheme" content="light dark">');
    }
  });

  test("randomized Store operation sequences on real SQLite preserve all 6 lifecycle + containment invariants", async () => {
    const rng = prng(0x51a0_0008);
    const env = fakeEnv();
    const store = new Store(env.db, env.bucket);
    const author = "author@example.com";
    let now = 1_800_000_000_000;
    const slugs = ["PropSlug0001", "PropSlug0002", "PropSlug0003", "PropSlug0004"];
    const tokens: { id: string; alive: boolean }[] = [];

    const mkToken = async (n: number) => {
      const id = n.toString(16).padStart(12, "0");
      const ok = await store.createToken(id, author, `tok-${n}`, `digest-${n}`, now, now);
      if (ok) tokens.push({ id, alive: true });
      return id;
    };
    await mkToken(1);
    await mkToken(2);

    const assertInvariants = () => {
      // 1. No dangling version body: every version's body_key exists in R2.
      const verRows = env.rows<{ slug: string; n: number; body_key: string }>("SELECT slug, n, body_key FROM versions");
      for (const v of verRows) {
        expect(env.objects.has(v.body_key), `dangling body ${v.body_key}`).toBe(true);
      }
      // 2. Share/version consistency: every version belongs to an existing share with n <= latest_version.
      const shareRows = env.rows<{ slug: string; latest_version: number; deleted_at: number | null; expires_at: number | null }>(
        "SELECT slug, latest_version, deleted_at, expires_at FROM shares",
      );
      const shareMap = new Map(shareRows.map((s) => [s.slug, s]));
      for (const v of verRows) {
        const s = shareMap.get(v.slug);
        expect(s, `orphan version for ${v.slug}`).toBeDefined();
        expect(v.n).toBeLessThanOrEqual(s!.latest_version);
      }
      // 3. No orphan share_views for non-existent shares.
      const viewRows = env.rows<{ slug: string }>("SELECT slug FROM share_views");
      for (const vw of viewRows) {
        expect(shareMap.has(vw.slug), `orphan view for ${vw.slug}`).toBe(true);
      }
      // 4. Every R2 object is referenced by either versions or trash.
      const trashRows = env.rows<{ body_key: string }>("SELECT body_key FROM trash");
      const tracked = new Set([...verRows.map((v) => v.body_key), ...trashRows.map((t) => t.body_key)]);
      for (const key of env.objects.keys()) {
        expect(tracked.has(key), `untracked R2 object ${key}`).toBe(true);
      }
    };

    let deadTokenAttempts = 0;
    let revocationChecked = false;
    for (let step = 0; step < 120; step++) {
      now += rng.int(10, 5000);
      if (step === 50 && tokens[0]!.alive) {
        expect(await store.revokeToken(author, tokens[0]!.id, now)).toBe(true);
        tokens[0]!.alive = false;
      }
      if (step === 80) {
        // Trigger a revocation marker mid-run unconditionally and prove pre-revocation mint & erase are fenced.
        env.sqlite.prepare("INSERT INTO revocations (id, at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run(now);
        expect(await store.createToken("ffffffffffff", author, "stale", "d", now, now - 1)).toBe(false);
        expect(await store.eraseShare(author, slugs[0]!, now - 1)).toBe("stale-sign-in");
        revocationChecked = true;
      }
      const s = rng.pick(slugs);
      const tok = rng.pick(tokens);
      const op = rng.int(0, 8);
      if (op === 0) {
        const exists = env.rows<{ slug: string }>("SELECT slug FROM shares WHERE slug = ?", s).length > 0;
        if (!exists) {
          const res = await store.createShare({
            slug: s, author, title: `T${step}`, description: null, tags: "{}",
            body: `<p>${step}</p>`, kind: "page", files: null, size: 12,
            tokenId: tok.id, now, limit: 10_000_000,
            expiry: rng.next() < 0.4 ? { at: now + 3000, set: true } : { at: null, set: false },
          });
          if (!tok.alive) { expect(res).toBe("gone"); deadTokenAttempts++; }
        }
      } else if (op === 1) {
        const res = await store.addVersion({
          slug: s, author, title: `V${step}`, description: null, tags: "{}",
          body: `<p>v${step}</p>`, kind: "page", files: null, size: 14,
          tokenId: tok.id, now, limit: 10_000_000, expiry: { at: null, set: false },
        });
        if (!tok.alive) { expect(res).toBe("gone"); deadTokenAttempts++; }
      } else if (op === 2) {
        const ok = await store.updateFields(author, s, { title: `U${step}` }, tok.id, now);
        if (!tok.alive) { expect(ok).toBe(false); deadTokenAttempts++; }
      } else if (op === 3) {
        const ok = await store.setPublic(author, s, rng.next() < 0.5, tok.id, now);
        if (!tok.alive) { expect(ok).toBe(false); deadTokenAttempts++; }
      } else if (op === 4) {
        const ok = await store.deleteShare(author, s, tok.id, now);
        if (!tok.alive) { expect(ok).toBe(false); deadTokenAttempts++; }
      } else if (op === 5) {
        await store.countView(s, "2026-11-29");
      } else if (op === 6) {
        await store.expire(now);
      } else if (op === 7) {
        await store.emptyTrash();
      } else if (op === 8) {
        const res = await store.eraseShare(author, s, now);
        if (res === "erased") await store.eraseBodies(s, []);
      }
      assertInvariants();
    }
    expect(deadTokenAttempts).toBeGreaterThan(0);
    expect(revocationChecked).toBe(true);
  });
});
