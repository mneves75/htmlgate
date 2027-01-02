// Sites end to end: publishing a zip, a Public site's files, a Gated site's files under tickets, and every way a ticket
// must fail. The requests for files carry no Access token, as a browser's do not.
import { request } from "node:http";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { writeZip } from "./fixtures/zip";
import { importTicketKey, sealTicket, TICKET_TTL_MS } from "../src/ticket";
import { AUD, AUTHOR, TICKET_KEY, VIEWER } from "./instance";
import { accessJwt, api, asPerson, base, instance, localSql, mintToken, page } from "./helpers";

const SITE = {
  "index.html": '<!doctype html><title>s</title><link rel="stylesheet" href="css/style.css"><p>site</p>',
  "css/style.css": "p { color: rgb(1, 2, 3); }",
  "docs/index.html": "<!doctype html><title>docs</title>",
  "img/dot.svg": '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
  "a b.txt": "spaced",
  "dir/$a.b'c-é.txt": "special-json-path",
  "dir/$a.b'c\"d-é.txt": "quoted-json-path",
  "empty.txt": "",
};
const zipOf = (files: Record<string, string>) => writeZip(Object.entries(files).map(([path, data]) => ({ path, data })));

let token: string;
let call: ReturnType<typeof api>;
beforeAll(async () => {
  token = await mintToken("sites");
  call = api(token);
});

const get = (path: string, init?: RequestInit) => fetch(base + path, { redirect: "manual", ...init });
const status = async (path: string, init?: RequestInit) => (await get(path, init)).status;
const text = async (path: string) => (await get(path)).text();

/** Publishes a zip: a new Share, or a new Version of the one named. */
async function publish(zip: Uint8Array = zipOf(SITE), query = "title=Site", slug?: string) {
  const res = await fetch(`${base}/api/shares${slug ? `/${slug}` : ""}?${query}`, { method: slug ? "PUT" : "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/zip" }, body: zip });
  return { status: res.status, json: (await res.json()) as any };
}
const site = async (files?: Record<string, string>) => (await publish(files && zipOf(files))).json.slug as string;
const zipBack = (slug: string) => get(`/api/shares/${slug}/versions/1/zip`, { headers: { authorization: `Bearer ${token}` } });

const HOUR = 60 * 60 * 1000;
const ticketFor = async (slug: string, { n = 1, email = AUTHOR, ends = TICKET_TTL_MS, aud = AUD } = {}) =>
  `/f/${await sealTicket((await importTicketKey(TICKET_KEY))!, aud, { slug, n, email, exp: Date.now() + ends })}/`;
/** The address in the frame of a Share's page. */
const framed = async (path: string, init: RequestInit) => /<iframe[^>]* src="(\/f\/[A-Za-z0-9_-]+\/)"/.exec(await (await get(path, init)).text())![1]!;

/** A page opened by a browser: fetch() would say Sec-Fetch-Mode: cors. */
const visit = (path: string) => new Promise<{ status?: number; location?: string; referrer?: string | string[] }>((resolve, reject) => {
  request(base + path, { headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } }, (res) => {
    res.resume();
    resolve({ status: res.statusCode, location: res.headers.location, referrer: res.headers["referrer-policy"] });
  }).on("error", reject).end();
});

function expectSiteHeaders(r: Response, cache: string) {
  expect(Object.fromEntries(["content-security-policy", "referrer-policy", "cache-control", "x-content-type-options", "cross-origin-resource-policy", "access-control-allow-origin"].map((h) => [h, r.headers.get(h)]))).toEqual({
    "content-security-policy": "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'",
    "referrer-policy": "no-referrer", "cache-control": cache, "x-content-type-options": "nosniff", "cross-origin-resource-policy": "cross-origin", "access-control-allow-origin": "*",
  });
}

describe("publishing a site", () => {
  test("a zip becomes a Version whose files and zip the API gives back, with its fields from the address", async () => {
    const zip = zipOf(SITE);
    // Tags that are names every object has, too, are only text.
    const r = await publish(zip, "title=My%20site&metadata.pr=7&metadata.__proto__=literal&metadata.constructor=word&expires_at=never");
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ title: "My site", public: false, expires_at: null });
    expect(JSON.stringify(r.json.metadata)).toBe('{"pr":"7","__proto__":"literal","constructor":"word"}');
    const slug = r.json.slug;
    expect((await call("GET", "/api/shares?metadata.__proto__=literal&metadata.constructor=word")).json.data.map((s: any) => s.slug)).toEqual([slug]);
    expect((await call("GET", `/api/shares/${slug}/versions`)).json.data[0]).toMatchObject({ n: 1, kind: "site", size: zip.length });
    const v = (await call("GET", `/api/shares/${slug}/versions/1`)).json;
    expect([v.kind, v.html, v.files.map((f: any) => f.path).sort()]).toEqual(["site", undefined, Object.keys(SITE).sort()]);
    const back = await zipBack(slug);
    expect(["content-type", "content-security-policy", "cache-control"].map((h) => back.headers.get(h))).toEqual(["application/zip", "default-src 'none'; frame-ancestors 'none'", "no-store, no-transform"]);
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(zip);
    const { json: single } = await call("POST", "/api/shares", { html: page("p"), title: "A page has no zip" });
    expect((await zipBack(single.slug)).status).toBe(404);
  });

  test("a bad zip or field is refused with what is wrong, and nothing is kept", async () => {
    const slug = await site();
    const total = async () => (await call("GET", "/api/shares?pageSize=1")).json.pagination.total;
    const before = await total();
    for (const [zip, query, code, says] of [
      [zipOf({ "index.html": "x", "../evil.html": "x" }), "title=x", "site_invalid", "evil.html"],
      [new TextEncoder().encode("not a zip"), "title=x", "site_invalid", "zip"],
      [new Uint8Array(10 * 1024 * 1024 + 1), "title=x", "site_too_large", "10485760"],
      [zipOf(SITE), "title=x&html=y", "invalid_arg", "not html"],
      [zipOf(SITE), "title=x&__proto__=y", "invalid_arg", "Unknown field '__proto__'."],
      [zipOf(SITE), "title=x&expires_at=never&expires_at=never", "invalid_arg", "given twice"],
    ] as const) {
      for (const share of [undefined, slug]) {
        const r = await publish(zip, query, share);
        expect([r.status, r.json.error?.code, r.json.error?.message]).toEqual([code === "site_too_large" ? 413 : 400, code, expect.stringContaining(says)]);
      }
    }
    expect([await total(), (await call("GET", `/api/shares/${slug}`)).json]).toMatchObject([before, { title: "Site", latest_version: 1 }]);
  });

  test("a zip download whose body the bucket lost is 404 and logged, without the token or the Author", async () => {
    const slug = await site();
    const [row] = await localSql(`SELECT body_key FROM versions WHERE slug = '${slug}'`);
    instance.fake.objects.delete(row!.body_key as string);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await zipBack(slug)).status).toBe(404);
    const logged = errors.mock.calls.flat().map(String).join(" ");
    errors.mockRestore();
    expect(logged).toContain("missing body");
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(AUTHOR);
  });
});

test("a Public site serves its files under its Version, with the sandbox on every one, until it is gated again", async () => {
  const slug = await site();
  expect(await status(`/p/${slug}/1/`)).toBe(404);
  await call("POST", `/api/shares/${slug}/visibility`, { public: true });
  for (const [path, type, body] of [
    ["", "text/html; charset=utf-8", SITE["index.html"]], ["css/style.css", "text/css; charset=utf-8", SITE["css/style.css"]], ["img/dot.svg", "image/svg+xml; charset=utf-8", SITE["img/dot.svg"]],
    ["docs/", "text/html; charset=utf-8", SITE["docs/index.html"]], ["a%20b.txt", "text/plain; charset=utf-8", "spaced"],
    ["dir/%24a.b'c-%C3%A9.txt", "text/plain; charset=utf-8", "special-json-path"],
    ["dir/%24a.b'c%22d-%C3%A9.txt", "text/plain; charset=utf-8", "quoted-json-path"],
    ["empty.txt", "text/plain; charset=utf-8", ""],
  ] as const) {
    const r = await get(`/p/${slug}/1/${path}`);
    expect([r.status, r.headers.get("content-type"), await r.text()], path).toEqual([200, type, body]);
    expectSiteHeaders(r, "private, no-cache, no-transform");
  }
  for (const path of ["1/CSS/style.css", "1/missing.css", "1/css%2Fstyle.css", "1/%ZZ", "2/"]) expect(await status(`/p/${slug}/${path}`), path).toBe(404);
  expect(await status(`/p/${slug}/1/css/style.css`, { method: "POST" })).toBe(404);

  const raw = await get(`/p/${slug}/raw`);
  expect([raw.status, raw.headers.get("location")]).toEqual([303, `/p/${slug}/1/`]);
  expect(await text(`/p/${slug}`)).toContain(`src="/p/${slug}/1/"`);
  await call("POST", `/api/shares/${slug}/visibility`, { public: false });
  expect(await status(`/p/${slug}/1/css/style.css`)).toBe(404);
});

describe("a Gated site", () => {
  let slug: string;
  beforeAll(async () => {
    slug = await site();
  });

  test("its page frames it under a ticket of its own, which opens that Version's files with no Access token at all", async () => {
    const author = await asPerson(AUTHOR);
    const src = await framed(`/s/${slug}`, author);
    const index = await get(src);
    expectSiteHeaders(index, "no-store, no-transform");
    expect([await index.text(), await text(`${src}css/style.css`)]).toEqual([SITE["index.html"], SITE["css/style.css"]]);
    const raw = await get(`/s/${slug}/raw`, await asPerson(VIEWER));
    expect([raw.status, raw.headers.get("location")]).toEqual([303, expect.stringMatching(/^\/f\/[A-Za-z0-9_-]+\/$/)]);
    expect(raw.headers.get("location")).not.toBe(src);

    const two = await site();
    await publish(zipOf({ "index.html": "second" }), "title=Site", two);
    expect(await Promise.all(["?v=1", ""].map(async (v) => text(await framed(`/s/${two}${v}`, author))))).toEqual([SITE["index.html"], "second"]);
  });

  test("a ticket opens nothing for someone off the Allowlist, another Version, another Share or another Instance", async () => {
    expect(await status(await ticketFor(slug))).toBe(200);
    for (const other of [{ email: "stranger@example.com" }, { n: 2 }, { aud: "another-instance" }]) expect(await status(await ticketFor(slug, other)), JSON.stringify(other)).toBe(404);
    expect(await status(await ticketFor("AAAAAAAAAAAA"))).toBe(404);
  });

  test("a ticket ends with the Share, with its Version, when that number is a page, or with its reader's place on the list", async () => {
    const [deleted, expired, aged] = [await site(), await site(), await site()];
    const tickets = await Promise.all([deleted, expired, aged].map((s) => ticketFor(s)));
    for (const ticket of tickets) expect(await status(ticket)).toBe(200);
    await call("DELETE", `/api/shares/${deleted}`);
    await localSql(`UPDATE shares SET expires_at = 1 WHERE slug = '${expired}'`);
    for (let i = 0; i < 20; i++) await call("PUT", `/api/shares/${aged}`, { html: page(String(i)) });
    for (const ticket of [...tickets, await ticketFor(aged, { n: 21 })]) expect(await status(ticket)).toBe(404);

    // A guest who is taken off the list loses the frame's files and the print view's at once.
    const email = "recipient@example.test";
    const settings = `/api/shares/${slug}/settings`;
    expect((await call("PATCH", settings, { visibility: "restricted", emails: [email] })).status).toBe(200);
    const guest = { headers: { "cf-access-jwt-assertion": await accessJwt(email, { aud: "htmlgate-test-guests" }) } };
    const print = await (await get(`/s/${slug}/pdf?v=1`, guest)).text();
    const theirs = [(await get(`/s/${slug}/raw?v=1`, guest)).headers.get("location")!, /<base data-htmlgate-base href="(\/f\/[^"]+\/)"/.exec(print)![1]!];
    for (const ticket of theirs) expect(await status(`${ticket}css/style.css`)).toBe(200);
    // A ticket sealed for the same person as a member does not open it for them as a guest.
    expect(await status(await ticketFor(slug, { email }))).toBe(404);
    expect((await call("PATCH", settings, { visibility: "gated", emails: [] })).status).toBe(200);
    for (const ticket of theirs) expect(await status(`${ticket}css/style.css`)).toBe(404);
  });

  test("an expired ticket sends its reader back through the gate for a day, and opens nothing", async () => {
    const past = await ticketFor(slug, { ends: -1 });
    expect(await visit(past)).toEqual({ status: 303, location: `/s/${slug}`, referrer: "no-referrer" });
    const file = await get(`${past}css/style.css`, { headers: { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "style" } });
    expect([file.status, file.headers.get("referrer-policy")]).toEqual([404, "no-referrer"]);
    // It does not say that a Share it cannot open is there.
    const deleted = await site();
    await call("DELETE", `/api/shares/${deleted}`);
    for (const path of [await ticketFor(deleted, { ends: -HOUR }), await ticketFor(slug, { ends: -25 * HOUR }), `${past}%2e%2e%2fx`]) expect((await visit(path)).status).toBe(404);
  });

  test("every answer under /f/ carries no-referrer, only GET is served, and no path leaves the site", async () => {
    for (const path of ["/f/x/", `/f/${"A".repeat(64)}/`, "/f/"]) {
      const r = await get(path);
      expect([r.status, r.headers.get("referrer-policy")], path).toEqual([404, "no-referrer"]);
    }
    const ticket = await ticketFor(slug);
    for (const method of ["POST", "PUT"]) expect(await status(ticket, { method }), method).toBe(404);
    for (const path of ["css%2F..%2Findex.html", "..%2F..%2Ftokens", "%2e%2e/%2e%2e/tokens", "missing.html"]) expect(await status(ticket + path), path).toBe(404);
  });

  test("a ticket names no one, and still opens the site of the longest address there can be", async () => {
    const sealed = Buffer.from((await ticketFor(slug, { email: VIEWER })).slice(3, -1), "base64url").toString("latin1");
    for (const part of [VIEWER, slug]) expect(sealed).not.toContain(part);
    const long = await site();
    const email = `${"\u4e2d".repeat(234)}@x.co`;
    expect((await call("PATCH", `/api/shares/${long}/settings`, { visibility: "restricted", emails: [email] })).status).toBe(200);
    const src = await framed(`/s/${long}`, { headers: { "cf-access-jwt-assertion": await accessJwt(email, { aud: "htmlgate-test-guests" }) } });
    expect(src.length).toBeGreaterThan(1024);
    expect(await status(src)).toBe(200);
  });
});
