// The people side: the gate, the viewer, raw HTML isolation and the token page. Decisions: #12, #13, #16.
import { beforeAll, describe, expect, inject, test, vi } from "vitest";
import { createServer } from "node:http";
import { base64url, exportJWK, generateKeyPair, SignJWT } from "jose";
import { person } from "../src/access";
import { readConfig, type Env } from "../src/config";
import { AUD, AUTHOR, close, listen, settings, startInstance, VIEWER } from "./instance";
import { accessJwt, api, asPerson, base, mintToken, openPost, page } from "./helpers";

const SANDBOX = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'";
let call: ReturnType<typeof api>;

beforeAll(async () => {
  call = api(await mintToken("viewer-tests"));
});

async function newShare(html = page("hello"), title = "Hello") {
  return (await call("POST", "/api/shares", { html, title })).json as { slug: string; url: string };
}

async function get(path: string, init: RequestInit = {}) {
  const res = await fetch(base + path, { redirect: "manual", ...init });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

const as = async (email: string, path: string, init: RequestInit = {}) => get(path, await asPerson(email, init));

/** The parts of a response a person could compare to tell two refusals apart. */
const shape = (r: { status: number; headers: Headers; body: string }) => ({
  status: r.status,
  body: r.body,
  type: r.headers.get("content-type"),
  csp: r.headers.get("content-security-policy"),
  cache: r.headers.get("cache-control"),
});

describe("the gate verifies the Access token itself", () => {
  test("an allowlisted person opens a Gated Share; emails compare without case", async () => {
    const d = await newShare();
    const r = await as(VIEWER, `/s/${d.slug}`);
    expect(r.status).toBe(200);
    expect(r.body).toContain("Hello");
  });

  test("no token, a forged or wrongly claimed one, or an email off the Allowlist all get the same not-found page", async () => {
    const d = await newShare(page("SECRET-BODY-MARK"), "Secret title mark");
    const teamUrl = inject("teamUrl");
    const privateJwk = JSON.parse(inject("privateJwk")) as { kty: string; n: string; e: string };
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o: unknown) => base64url.encode(new TextEncoder().encode(JSON.stringify(o)));
    const claims = (over: object = {}) => ({ email: VIEWER, type: "app", iss: teamUrl, aud: [AUD], iat: now, nbf: now - 5, exp: now + 3600, sub: "sub", ...over });
    const header = { alg: "RS256", kid: "test-key" };
    const { privateKey: stranger, publicKey: strangerPublic } = await generateKeyPair("RS256");
    const sign = (c: object, key?: CryptoKey, extra: object = {}) =>
      key ? new SignJWT(c as never).setProtectedHeader({ ...header, ...extra }).sign(key) : accessKey.then((k) => new SignJWT(c as never).setProtectedHeader(header).sign(k));
    const accessKey = import("jose").then((jose) => jose.importJWK(privateJwk, "RS256") as Promise<CryptoKey>);
    const without = (name: string) => Object.fromEntries(Object.entries(claims()).filter(([k]) => k !== name));
    const hs = (secret: string) => new SignJWT(claims()).setProtectedHeader({ alg: "HS256", kid: "test-key" }).sign(new TextEncoder().encode(secret));
    const publicJwk = { kty: privateJwk.kty, n: privateJwk.n, e: privateJwk.e, kid: "test-key" };
    const valid = await sign(claims());
    const [h, p, sig] = valid.split(".") as [string, string, string];
    const [, outsiderPayload, outsiderSig] = (await sign(claims({ email: "outsider@example.com" }))).split(".") as [string, string, string];

    const bad: (string | undefined)[] = [
      undefined, "", "not.a.jwt", `${valid}, ${valid}`, `Bearer ${valid}`,
      `${b64({ alg: "none", typ: "JWT" })}.${b64(claims())}.`, `${b64({ alg: "none", kid: "test-key" })}.${b64(claims())}.${sig}`,
      await hs(privateJwk.n), await hs(JSON.stringify(publicJwk)),
      await sign(claims(), stranger), await sign(claims(), stranger, { jwk: await exportJWK(strangerPublic) }),
      `${h}.${b64(claims())}.${outsiderSig}`, `${h}.${outsiderPayload}.${sig}`, `${h}.${p}.${sig.slice(0, -8)}`, `${h}.${p}.${sig.slice(0, -4)}AAAA`,
    ];
    const claimed: object[] = [
      without("exp"), claims({ exp: now - 1 }), claims({ nbf: now + 600 }), without("email"),
      without("aud"), claims({ aud: ["another-app"] }), claims({ aud: ["a", "b"] }),
      without("iss"), claims({ iss: teamUrl + "/x" }), claims({ iss: "https://someone-else.cloudflareaccess.com" }),
      // Not the one address: another type, two people, a longer or shorter one, and look-alikes. RFC 6532 makes every
      // non-ASCII code point legal in an address, so each padded or folded spelling names a different mailbox.
      ...[[VIEWER], 7, "outsider@example.com", `${VIEWER},${AUTHOR}`, `x${VIEWER}`, `${VIEWER}.evil`, "viewer@example.co", "v\u0130ewer@example.com",
        ...["\u00a0", "\u3000", "\u2028", "\ufeff", "\u2003", "\u200b", "\n", "\u000b", "\f"].flatMap((c) => [c + VIEWER, VIEWER + c]),
      ].map((email) => claims({ email })),
    ];
    for (const c of claimed) bad.push(await sign(c));

    const routes = (slug: string) => [`/s/${slug}`, `/s/${slug}/raw`, `/s/${slug}?v=1`, `/s/${slug}/raw?v=1`, "/", "/tokens"];
    const control = shape(await get("/s/AAAAAAAAAAAA"));
    expect(control.status).toBe(404);
    for (const [n, jwt] of bad.entries()) {
      const headers: Record<string, string> = jwt === undefined ? {} : { "cf-access-jwt-assertion": jwt };
      for (const route of routes(d.slug)) expect(shape(await get(route, { headers })), `${route} with token ${n}`).toEqual(control);
    }
    // Controls: our audience in a list, another case of the address and ASCII padding are accepted.
    for (const c of [claims({ aud: ["other", AUD] }), claims({ email: VIEWER.toUpperCase() }), claims({ email: ` \t${VIEWER} ` })]) {
      expect((await get(`/s/${d.slug}`, { headers: { "cf-access-jwt-assertion": await sign(c) } })).status).toBe(200);
    }
    // Each request is judged on its own: interleaved good, bad and anonymous ones never bleed into each other.
    const mixed = await Promise.all(Array.from({ length: 30 }, (_, i) => get(`/s/${d.slug}/raw`, { headers: i % 3 === 0 ? {} : { "cf-access-jwt-assertion": i % 3 === 1 ? valid : `${h}.${outsiderPayload}.${sig}` } })));
    expect(mixed.map((r) => r.status)).toEqual(Array.from({ length: 30 }, (_, i) => (i % 3 === 1 ? 200 : 404)));
    // A guest application's token opens none of the Instance's own pages.
    expect((await get("/", { headers: { "cf-access-jwt-assertion": await accessJwt(AUTHOR, { aud: "htmlgate-test-guests" }) } })).status).toBe(404);
  });

  test("identity is never read from a cookie, a query string, a Bearer credential or a forwarding header", async () => {
    const d = await newShare();
    const jwt = await accessJwt(VIEWER);
    const channels: Record<string, string>[] = [
      { cookie: `CF_Authorization=${jwt}` }, { authorization: `Bearer ${jwt}` }, { "x-access-jwt": jwt, "cf-access-token": jwt },
      { "cf-access-authenticated-user-email": AUTHOR, "x-forwarded-email": AUTHOR, "x-forwarded-user": AUTHOR, "x-auth-request-email": AUTHOR },
      { "cf-access-client-id": "abc.access", "cf-access-client-secret": "x".repeat(64) },
    ];
    for (const route of [`/s/${d.slug}`, `/s/${d.slug}/raw`, "/", "/tokens"]) {
      const anonymous = shape(await get(route));
      for (const headers of channels) expect(shape(await get(route, { headers })), route).toEqual(anonymous);
      expect((await get(`${route}?cf-access-jwt-assertion=${jwt}&CF_Authorization=${jwt}`)).status).toBe(anonymous.status);
    }
  });

  test("an empty ALLOWLIST admits the Author only, never everyone", async () => {
    const inst = await startInstance(settings(inject("teamUrl"), { ALLOWLIST: "" }));
    try {
      const token = await mintToken("empty-allowlist", inst.base);
      const slug = (await api(token, inst.base)("POST", "/api/shares", { html: page("x"), title: "t" })).json.slug as string;
      const open = async (email: string) => (await fetch(`${inst.base}/s/${slug}/raw`, await asPerson(email))).status;
      expect([await open(AUTHOR), await open(VIEWER), await open("outsider@example.com"), await open("")]).toEqual([200, 404, 404, 404]);
    } finally {
      await inst.stop();
    }
  });

  // Anyone can send a forged header, so a refusal of the token itself must not fill the logs, and no log holds a token.
  test("a forged token logs nothing and does not refetch the certs each time; an unreachable certs endpoint is logged without it", async () => {
    let fetched = 0;
    const certs = createServer((_req, res) => { fetched++; res.writeHead(200, { "content-type": "application/json" }).end('{"keys":[]}'); });
    const url = await listen(certs);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const env = { ...settings(url), DB: {}, BODIES: {} } as unknown as Env;
      const request = (token: string) => new Request("https://gate.example.com/", { headers: { "cf-access-jwt-assertion": token } });
      const { privateKey } = await generateKeyPair("RS256");
      const forged = (protectedHeader: object) => new SignJWT({ email: AUTHOR }).setProtectedHeader(protectedHeader as never).setExpirationTime("1h").sign(privateKey);
      for (const protectedHeader of [{ alg: "RS256" }, { alg: "RS256", kid: "k".repeat(4000) }, { alg: "RS256", kid: { a: 1 } }]) {
        expect(await person(request(await forged(protectedHeader)), readConfig(env)!)).toBeNull();
      }
      for (let n = 0; n < 10; n++) expect(await person(request(await forged({ alg: "RS256", kid: `k${n}` })), readConfig(env)!)).toBeNull();
      expect(await person(request("not-a-jwt"), readConfig(env)!)).toBeNull();
      expect(fetched).toBeLessThanOrEqual(3);
      expect(errors).not.toHaveBeenCalled();
      const token = await accessJwt(AUTHOR);
      expect(await person(request(token), readConfig({ ...env, ACCESS_TEAM_URL: "http://127.0.0.1:9" })!)).toBeNull();
      expect(errors.mock.calls.map((c) => c[0])).toEqual(["access"]);
      const logged = errors.mock.calls.flat().map((a) => String(a)).join(" ");
      for (const secret of [...token.split("."), AUTHOR]) expect(logged).not.toContain(secret);
    } finally {
      errors.mockRestore();
      await close(certs);
    }
  });
});

describe("raw Share HTML is isolated", () => {
  test("the raw route serves the exact HTML with the sandbox and no-store headers", async () => {
    const html = page("<script>document.title='x'</script>raw");
    const d = await newShare(html);
    const r = await as(VIEWER, `/s/${d.slug}/raw`);
    expect(r.status).toBe(200);
    expect(r.body).toBe(html);
    expect(r.headers.get("content-security-policy")).toBe(SANDBOX);
    expect(r.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  test("a kept Version opens by number, with the same headers; an unknown number is not found", async () => {
    const d = await newShare(page("one"));
    await call("PUT", `/api/shares/${d.slug}`, { html: page("two") });
    const v1 = await as(VIEWER, `/s/${d.slug}/raw?v=1`);
    expect(v1.body).toBe(page("one"));
    expect(v1.headers.get("content-security-policy")).toBe(SANDBOX);
    expect((await as(VIEWER, `/s/${d.slug}/raw`)).body).toBe(page("two"));
    expect((await as(VIEWER, `/s/${d.slug}/raw?v=9`)).status).toBe(404);
    expect((await as(VIEWER, `/s/${d.slug}/raw?v=abc`)).status).toBe(404);
  });

  test("the viewer frames the raw route in a sandboxed iframe, runs no script of its own, and escapes the title", async () => {
    const d = await newShare(page("x"), `<img src=x onerror=alert(1)> & "q"`);
    await call("PUT", `/api/shares/${d.slug}`, { html: page("y") });
    const r = await as(VIEWER, `/s/${d.slug}`);
    expect(r.body).toContain(`<iframe class="share" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="/s/${d.slug}/raw?v=2&amp;o=`);
    expect(r.body).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;");
    expect(r.body).not.toContain("<img src=x");
    expect(r.body).toContain(`href="/s/${d.slug}?v=1"`);
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("script-src");
    expect(r.headers.get("cache-control")).toBe("no-store, no-transform");
    const old = await as(VIEWER, `/s/${d.slug}?v=1`);
    expect(old.body).toContain(`src="/s/${d.slug}/raw?v=1&amp;o=`);
  });
});

describe("public Shares", () => {
  test("a Public Share opens on /p/ without sign-in, and the next request after gating it again is refused", async () => {
    const d = await newShare(page("shared"));
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    const v = await get(`/p/${d.slug}`);
    expect(v.status).toBe(200);
    expect(v.body).toContain(`src="/p/${d.slug}/raw?v=1&amp;o=`);
    const raw = await get(`/p/${d.slug}/raw`);
    expect(raw.body).toBe(page("shared"));
    expect(raw.headers.get("content-security-policy")).toBe(SANDBOX);
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: false });
    expect((await get(`/p/${d.slug}`)).status).toBe(404);
    expect((await get(`/p/${d.slug}/raw`)).status).toBe(404);
  });

  test("a browser that kept a Public page is sent it again only when it changed, and nothing once it is gated", async () => {
    const d = await newShare(page("one"));
    const visible = (to: boolean) => call("POST", `/api/shares/${d.slug}/visibility`, { public: to });
    const kept = { headers: { "if-none-match": '"1"' } };
    const raw = `/p/${d.slug}/raw`;
    await visible(true);
    const first = await get(raw);
    expect([first.headers.get("cache-control"), first.headers.get("etag")]).toEqual(["private, no-cache, no-transform", '"1"']);
    const same = await get(raw, kept);
    expect([same.status, same.body, same.headers.get("content-security-policy")]).toEqual([304, "", SANDBOX]);
    await call("PUT", `/api/shares/${d.slug}`, { html: page("two") });
    expect((await get(raw, kept)).body).toBe(page("two"));
    expect((await get(`${raw}?v=1`, kept)).status).toBe(304);
    await visible(false);
    expect((await get(`${raw}?v=1`, kept)).status).toBe(404);
    // No browser keeps a gated page, so an answer that relies on a kept one would be blank.
    const gated = await as(VIEWER, `/s/${d.slug}/raw?v=1`, kept);
    expect([gated.status, gated.body, gated.headers.get("cache-control"), gated.headers.get("etag")]).toEqual([200, page("one"), "no-store, no-transform", null]);
  });

  test("on /p/, a Gated Share, a deleted Share and a slug that never existed give identical answers", async () => {
    const gated = await newShare();
    const deleted = await newShare();
    await call("POST", `/api/shares/${deleted.slug}/visibility`, { public: true });
    await call("DELETE", `/api/shares/${deleted.slug}`);
    const missing = "ZZZZZZZZZZZZ";
    for (const suffix of ["", "/raw"]) {
      const a = await get(`/p/${gated.slug}${suffix}`);
      const b = await get(`/p/${deleted.slug}${suffix}`);
      const c = await get(`/p/${missing}${suffix}`);
      // The sign-in link names the slug that was asked for, so compare with it swapped out.
      const norm = (r: typeof a, slug: string) => ({ ...shape(r), body: r.body.replaceAll(slug, "SLUG") });
      expect(norm(a, gated.slug)).toEqual(norm(c, missing));
      expect(norm(b, deleted.slug)).toEqual(norm(c, missing));
      expect(a.status).toBe(404);
      // No sign-in of any kind opens a Gated Share on the public path.
      for (const email of [AUTHOR, VIEWER]) expect(shape(await as(email, `/p/${gated.slug}${suffix}`))).toEqual(shape(a));
    }
    // Control: a Public Share does answer differently.
    const open = await newShare();
    await call("POST", `/api/shares/${open.slug}/visibility`, { public: true });
    expect((await get(`/p/${open.slug}`)).status).toBe(200);
  });

  test("the not-found page on /p/ offers sign-in at the gated address", async () => {
    const r = await get("/p/ZZZZZZZZZZZZ");
    expect(r.body).toContain(`href="/s/ZZZZZZZZZZZZ"`);
  });

  test("paths are matched exactly: case, doubled or encoded slashes and extra segments are not found", async () => {
    const d = await newShare();
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    const control = await get(`/p/${d.slug}`);
    expect(control.status).toBe(200);
    for (const p of [`/P/${d.slug}`, `//p/${d.slug}`, `/p/${d.slug}/`, `/p/${d.slug}/raw/x`, `/p/..%2Fd/${d.slug}`, `/p/${d.slug}%2Fraw`, `/p/${d.slug.toLowerCase()}x`]) {
      expect((await get(p)).status, p).toBe(404);
    }
    const own = await asPerson(AUTHOR, { headers: { origin: base } });
    for (const p of ["/", "/tokens", "/erase", `/s/${d.slug}`, `/p/${d.slug}/raw`]) {
      for (const method of ["HEAD", "PUT", "POST", "PATCH", "DELETE", "OPTIONS"]) {
        // The two documented form posts, here naming neither a Share nor a token.
        const expected = method === "POST" && (p === "/erase" || p === "/tokens") ? 400 : 404;
        expect((await get(p, { ...own, method })).status, `${method} ${p}`).toBe(expected);
      }
    }
    for (const p of ["/admin", "/API/shares", "//api/shares", "/tokens;.json", "/metrics/", "/signup", "/billing", "/webhooks", `/s/${d.slug};.json`, `/s/${d.slug}/..%2fraw`]) {
      expect([401, 404], p).toContain((await get(p, own)).status);
    }
  });
});

describe("the redesigned pages", () => {
  test("the viewer shows whether the Share is gated or public; the Author can open the public link", async () => {
    const d = await newShare();
    const gated = await as(AUTHOR, `/s/${d.slug}`);
    expect(gated.body).toMatch(/<span class="state state-gated">Gated<\/span>/);
    expect(gated.body).not.toContain("Public link");
    await call("PUT", `/api/shares/${d.slug}`, { html: page("latest") });
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    const publicView = await get(`/p/${d.slug}`);
    expect(publicView.body).toMatch(/<span class="state state-public">Public<\/span>/);
    expect(publicView.body).not.toContain("Public link");
    const viewer = await as(VIEWER, `/s/${d.slug}`);
    expect(viewer.body).toMatch(/<span class="state state-public">Public<\/span>/);
    expect(viewer.body).not.toContain("Public link");
    expect((await as(AUTHOR, `/s/${d.slug}`)).body).toContain(`href="/p/${d.slug}">Public link</a>`);
    expect((await as(AUTHOR, `/s/${d.slug}?v=1`)).body).toContain(`href="/p/${d.slug}?v=1">Public link</a>`);
  });

  test("the Author's home shows the htmlgate CLI's sign-in line for this Instance; a Viewer's does not", async () => {
    const a = await as(AUTHOR, "/");
    expect(a.body).toContain(`htmlgate login ${base}`);
    expect(a.body).not.toContain("htmlbin");
    const v = await as(VIEWER, "/");
    expect(v.body).not.toContain("htmlgate login");
  });

  test("every page with a header starts with a skip link to its main content", async () => {
    const d = await newShare();
    for (const r of [await as(AUTHOR, "/"), await as(VIEWER, "/"), await as(AUTHOR, "/tokens")]) {
      expect(r.body).toContain('<a class="skip" href="#main">Skip to content</a>');
      expect(r.body).toContain('<main id="main"');
    }
    expect((await as(VIEWER, `/s/${d.slug}`)).body).toContain('<a class="skip" href="#share">Skip to the Share</a>');
  });

  test("updated times are machine-readable", async () => {
    const d = await newShare();
    expect((await as(VIEWER, `/s/${d.slug}`)).body).toMatch(/<time datetime="\d{4}-\d{2}-\d{2}T[^"]+Z">/);
  });

  test("an older Version says so and links to the latest; the latest does not", async () => {
    const d = await newShare();
    await call("PUT", `/api/shares/${d.slug}`, { html: page("two") });
    await call("PUT", `/api/shares/${d.slug}`, { html: page("three") });
    const old = await as(VIEWER, `/s/${d.slug}?v=1`);
    expect(old.body).toContain('<p class="older" role="status">');
    expect(old.body).toContain("You are viewing v1. The latest is v3.");
    expect(old.body).toMatch(new RegExp(`<a href="/s/${d.slug}">Show the latest</a>`));
    expect((await as(VIEWER, `/s/${d.slug}`)).body).not.toContain('class="older"');
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    // On a public link the notice points at the public latest, never into the gate.
    expect((await get(`/p/${d.slug}?v=2`)).body).toMatch(new RegExp(`<a href="/p/${d.slug}">Show the latest</a>`));
  });

  test("a Public Share's page tells an anonymous visitor nothing about the Instance's people or tokens", async () => {
    const d = await newShare(page("open"), "Open to all");
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    const r = await get(`/p/${d.slug}`);
    expect(r.status).toBe(200);
    for (const text of [AUTHOR, VIEWER, 'href="/tokens"', 'href="/"', "viewer-tests"]) expect(r.body, text).not.toContain(text);
    // Control: the gated view of the same Share links home.
    expect((await as(VIEWER, `/s/${d.slug}`)).body).toContain('href="/"');
  });
});

describe("pages for people", () => {
  test("home names the signed-in person and shows Tokens only to the Author", async () => {
    const v = await as(VIEWER, "/");
    expect(v.status).toBe(200);
    expect(v.body).toContain(VIEWER);
    expect(v.body).not.toContain('href="/tokens"');
    const a = await as(AUTHOR, "/");
    expect(a.body).toContain('href="/tokens"');
  });

  test("only the Author reaches the token page", async () => {
    expect((await as(VIEWER, "/tokens")).status).toBe(404);
    expect((await as(AUTHOR, "/tokens")).status).toBe(200);
  });

  test("creating a token from anywhere but the Instance's own page is refused", async () => {
    const form = { "content-type": "application/x-www-form-urlencoded" };
    const tries: [string, Record<string, string>][] = [
      ["no Origin", form],
      ["Origin null", { ...form, origin: "null" }],
      ["foreign Origin", { ...form, origin: "https://evil.example" }],
      ["cross-site fetch", { ...form, origin: base, "sec-fetch-site": "cross-site" }],
    ];
    for (const [label, headers] of tries) {
      const r = await as(AUTHOR, "/tokens", { method: "POST", headers, body: "name=sneaky" });
      expect(r.status, label).toBe(403);
      expect(r.body, label).not.toMatch(/hg_[A-Za-z0-9]{40}/);
    }
    // Only the Author's verified sign-in mints: not a token, a cookie, a Viewer or an outsider.
    const own = { ...form, origin: base };
    for (const init of [{ headers: { ...own, authorization: `Bearer ${await mintToken("no-mint")}` } }, { headers: { ...own, cookie: `CF_Authorization=${await accessJwt(AUTHOR)}` } },
      await asPerson(VIEWER, { headers: own }), await asPerson("outsider@example.com", { headers: own })]) {
      const r = await get("/tokens", { ...init, method: "POST", body: "name=sneaky" });
      expect(r.status).toBe(404);
      expect(r.body).not.toMatch(/hg_[A-Za-z0-9]{40}/);
    }
    // Control: the same request from the Instance's own page succeeds.
    const ok = await as(AUTHOR, "/tokens", { method: "POST", headers: { ...form, origin: base, "sec-fetch-site": "same-origin" }, body: "name=fine" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatch(/<code id="new-token">hg_[A-Za-z0-9]{40}<\/code>/);
    // The token alone is refused without $HTMLGATE_URL, so the hint names both.
    expect(ok.body).toContain("$HTMLGATE_URL");
  });

  test("the token form reads at most 4 KiB: a larger or endless form is refused at once and makes no token", async () => {
    // connection: close keeps the socket these refusals cut out of fetch's pool, where the next request would hit EPIPE.
    const headers = { "content-type": "application/x-www-form-urlencoded", origin: base, "sec-fetch-site": "same-origin", connection: "close" };
    const before = (await call("GET", "/api/tokens")).json.data.length;
    // The Worker answers 413 after 4 KiB; on a busy host it can close the connection while the rest of the
    // body is still being sent. Only that cut may stand in for the 413, and no token may come of it either way.
    let big: { status: number; body: string } | undefined;
    try {
      big = await as(AUTHOR, "/tokens", { method: "POST", headers, body: "name=" + "a".repeat(8 * 1024) });
    } catch (e) {
      expect(String((e as { cause?: { code?: unknown } }).cause?.code)).toMatch(/^(EPIPE|ECONNRESET)$/);
    }
    if (big) {
      expect(big.status).toBe(413);
      expect(big.body).not.toMatch(/hg_[A-Za-z0-9]{40}/);
    }
    const author = await asPerson(AUTHOR, { headers });
    const response = await openPost("/tokens", author.headers, Buffer.from("name=" + "a".repeat(4092)));
    expect(response.beforeEnd, "the Worker waited for the upload to end").toBe(true);
    expect(response.status).toBe(413);
    expect(response.body).not.toMatch(/hg_[A-Za-z0-9]{40}/);
    expect((await call("GET", "/api/tokens")).json.data.length).toBe(before);
  });

  test("a token name with control or bidi characters is refused; any other 1 to 64 characters work", async () => {
    const headers = { "content-type": "application/x-www-form-urlencoded", origin: base, "sec-fetch-site": "same-origin" };
    for (const bad of ["pub\u001b]52;c;UFdORUQ=\u0007", "a\nb", "x\u202Eexe.txt", "zero\u200Bwidth"]) {
      const r = await as(AUTHOR, "/tokens", { method: "POST", headers, body: new URLSearchParams({ name: bad }).toString() });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body).not.toMatch(/hg_[A-Za-z0-9]{40}/);
    }
    const ok = await as(AUTHOR, "/tokens", { method: "POST", headers, body: new URLSearchParams({ name: "Relatório 2 (CI)" }).toString() });
    expect(ok.status).toBe(200);
    // A zero-width joiner or non-joiner is part of ordinary names (emoji sequences, Persian).
    for (const name of ["family \u{1F468}\u200D\u{1F469}", "\u0645\u06CC\u200C\u062E"]) {
      expect((await as(AUTHOR, "/tokens", { method: "POST", headers, body: new URLSearchParams({ name }).toString() })).status, name).toBe(200);
    }
  });

  test("revoking from the page stops the token on its next request", async () => {
    const t = await mintToken("page-revoke");
    const list = (await call("GET", "/api/tokens")).json.data;
    const id = list.find((x: any) => x.name === "page-revoke").id;
    const r = await as(AUTHOR, `/tokens/${id}/revoke`, { method: "POST", headers: { origin: base } });
    expect(r.status).toBe(303);
    expect((await api(t)("GET", "/api/shares")).status).toBe(401);
    const refused = await as(AUTHOR, `/tokens/${id}/revoke`, { method: "POST", headers: { origin: "null" } });
    expect(refused.status).toBe(403);
    expect((await as(VIEWER, `/tokens/${id}/revoke`, { method: "POST", headers: { origin: base } })).status).toBe(404);
  });

  test("the not-found page is sandboxed and not stored, like raw Share HTML", async () => {
    const r = await get("/p/ZZZZZZZZZZZZ");
    const csp = r.headers.get("content-security-policy")!;
    expect(csp.split(";").map((s) => s.trim())).toContain("sandbox");
    expect(r.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("the redirect after revoking carries the same headers as every response", async () => {
    await mintToken("redirect-headers");
    const id = (await call("GET", "/api/tokens")).json.data.find((x: any) => x.name === "redirect-headers").id;
    const r = await as(AUTHOR, `/tokens/${id}/revoke`, { method: "POST", headers: { origin: base } });
    expect(r.status).toBe(303);
    expect(r.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
  });

  test("signed in, not-found offers a way home; for one visitor a deleted and a missing Share look the same", async () => {
    const author = await as(AUTHOR, "/s/ZZZZZZZZZZZZ");
    expect(author.status).toBe(404);
    expect(author.body).toContain('<a class="button" href="/">Back to your Shares');
    const viewer = await as(VIEWER, "/s/ZZZZZZZZZZZZ");
    expect(viewer.body).toContain('<a class="button" href="/">Go to the home page');
    // Behind the gate the page never tells anyone apart but the Author: no identity gets a Viewer's page too.
    expect(shape(await get("/s/ZZZZZZZZZZZZ"))).toEqual(shape(viewer));
    const d = await newShare();
    await call("DELETE", `/api/shares/${d.slug}`);
    expect(shape(await as(VIEWER, `/s/${d.slug}`))).toEqual(shape(viewer));
  });

  test("not-found pages are identical for any refused path, so they reveal nothing", async () => {
    const a = await get("/s/AAAAAAAAAAAA");
    const b = await get("/nothing-here");
    expect(shape(a)).toEqual(shape(b));
  });

  test("browser isolation headers (COOP, CORP, Permissions-Policy, X-Frame-Options) protect every route", async () => {
    const d = await newShare();
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    const home = await as(AUTHOR, "/");
    expect(home.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(home.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(home.headers.get("permissions-policy")).toContain("camera=()");
    expect(home.headers.get("x-frame-options")).toBe("DENY");

    const raw = await get(`/p/${d.slug}/raw`);
    expect(raw.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(raw.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(raw.headers.get("x-frame-options")).toBeNull();

    const card = await get(`/p/${d.slug}/card.jpg`);
    expect(card.status).toBe(200);
    expect(card.headers.get("cross-origin-resource-policy")).toBe("cross-origin");

    // Unmatched /p/* routes answer identical 404 without hitting Access JWT verification (even with an Author JWT).
    const pubBad = await get("/p/not-a-slug");
    const pubBadAsAuthor = await as(AUTHOR, "/p/not-a-slug");
    expect(pubBad.status).toBe(404);
    expect(pubBadAsAuthor.status).toBe(404);
    expect(pubBadAsAuthor.body).toBe(pubBad.body);
    expect((await get("/p")).status).toBe(404);
    // Oversized Access JWT is rejected before verification.
    const huge = await get("/", { headers: { "cf-access-jwt-assertion": "a".repeat(9000) } });
    expect(huge.status).toBe(404);
  });
});
