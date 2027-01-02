// The Publisher API, through the real entry point. Decisions: issues #9, #11, #13 and #14.
import { beforeAll, describe, expect, test, vi } from "vitest";
import worker from "../src/index";
import { sha256HexBytes } from "../src/ids";
import { VERSION } from "../src/version";
import { fakeEnv } from "./fake-env";
import { AUTHOR, settings } from "./instance";
import { api, asPerson, base, mintToken, page } from "./helpers";

const NAME = "laptop";
let call: ReturnType<typeof api>;
let token: string;
beforeAll(async () => {
  token = await mintToken(NAME);
  call = api(token);
});

/** Another token: each may write 60 times a minute. */
const another = async (name: string) => api(await mintToken(name));
const publish = (over: Record<string, unknown> = {}) => call("POST", "/api/shares", { html: page("hello"), title: "Hello", description: "first", ...over });
const slugs = (list: any) => list.json.data.map((d: any) => d.slug);

describe("shares", () => {
  test("publishing creates a gated Share at version 1 with a Viewer URL, whose HTML a token reads back", async () => {
    const r = await publish({ metadata: { pr: "1" } });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      slug: expect.stringMatching(/^[A-Za-z0-9]{12}$/), url: `${base}/s/${r.json.slug}`, title: "Hello", description: "first", public: false, latest_version: 1, metadata: { pr: "1" },
      updated_at: expect.any(Number), changed_by: { id: expect.stringMatching(/^[0-9a-f]{12}$/), name: NAME },
    });
    expect((await call("GET", `/api/shares/${r.json.slug}`)).json).toEqual(r.json);
    const v = await call("GET", `/api/shares/${r.json.slug}/versions/1`);
    expect([v.status, v.json]).toEqual([200, expect.objectContaining({ n: 1, html: page("hello"), size: page("hello").length })]);
  });

  test("API paths are matched exactly: extra segments after a Version, a Share or a list are not found", async () => {
    const { json: d } = await publish();
    for (const p of ["versions/1/x", "versions/1/", "versions/x", "x", "visibility/x"]) expect((await call("GET", `/api/shares/${d.slug}/${p}`)).status, p).toBe(404);
  });

  test("PUT with HTML adds a Version at the same URL; PATCH changes fields without one, and refuses HTML", async () => {
    const { json: d } = await publish();
    const put = await call("PUT", `/api/shares/${d.slug}`, { html: page("two"), title: "Two" });
    expect([put.status, put.json]).toEqual([200, expect.objectContaining({ slug: d.slug, url: d.url, latest_version: 2, title: "Two" })]);
    const patch = await call("PATCH", `/api/shares/${d.slug}`, { title: "Renamed", metadata: { k: "v" } });
    expect([patch.status, patch.json]).toEqual([200, expect.objectContaining({ latest_version: 2, title: "Renamed", metadata: { k: "v" } })]);
    const html = await call("PATCH", `/api/shares/${d.slug}`, { html: page("x") });
    expect([html.status, html.json.error?.code]).toEqual([400, "metadata_only_on_patch"]);
    expect((await call("GET", `/api/shares/${d.slug}/versions`)).json.data.map((v: any) => v.n)).toEqual([2, 1]);
  });

  test("a Share keeps its latest 20 Versions", async () => {
    const { json: d } = await publish({ html: page("v1") });
    for (let i = 2; i <= 21; i++) expect((await call("PUT", `/api/shares/${d.slug}`, { html: page("v" + i) })).status).toBe(200);
    expect((await call("GET", `/api/shares/${d.slug}/versions`)).json.data.map((v: any) => v.n)).toEqual(Array.from({ length: 20 }, (_, i) => 21 - i));
    const gone = await call("GET", `/api/shares/${d.slug}/versions/1`);
    expect([gone.status, gone.json.error?.code]).toEqual([404, "version_not_found"]);
    expect((await call("GET", `/api/shares/${d.slug}/versions/2`)).json.html).toBe(page("v2"));
  });

  test("a list pages, sorts by update and filters by every given Tag and by who may read", async () => {
    const baseTime = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(baseTime);
    let a: string, b: string;
    try {
      a = (await publish({ metadata: { run: "one", pr: "7" } })).json.slug;
      clock.mockReturnValue(baseTime + 1);
      b = (await publish({ metadata: { run: "one", pr: "8" } })).json.slug;
    } finally {
      clock.mockRestore();
    }
    const both = await call("GET", "/api/shares?page=1&pageSize=100&sortBy=updated_at&metadata.run=one");
    expect([slugs(both), both.json.pagination]).toEqual([[b, a], expect.objectContaining({ page: 1, total: 2, total_pages: 1 })]);
    expect(slugs(await call("GET", "/api/shares?pageSize=1&metadata.run=one&metadata.pr=7"))).toEqual([a]);
    const second = await call("GET", "/api/shares?pageSize=1&page=2&metadata.run=one");
    expect([slugs(second), second.json.pagination.total_pages]).toEqual([[a], 2]);
    await call("POST", `/api/shares/${a}/visibility`, { public: true });
    expect(slugs(await call("GET", "/api/shares?public=true&metadata.run=one"))).toEqual([a]);
  });

  test("the size of a page is its HTML's, in bytes, however long its JSON is", async () => {
    const caller = await another("sizes");
    const MiB = 1024 * 1024;
    for (const [html, status] of [["x".repeat(2 * MiB), 201], ["x".repeat(2 * MiB + 1), 413], ["\u00e9".repeat(MiB + 1), 413], ["\u0001".repeat(2 * MiB), 201]] as const) {
      const r = await caller("POST", "/api/shares", { html, title: "Size" });
      expect([r.status, r.json.error?.code], `${html.length} of ${JSON.stringify(html[0])}`).toEqual([status, status === 413 ? "html_too_large" : undefined]);
    }
  });

  test("bad input is refused with a code that says what is wrong", async () => {
    const headers = { authorization: `Bearer ${await mintToken("bad input")}`, "content-type": "application/json" };
    const outcome = async (path: string, body?: unknown) => {
      const r = await fetch(base + path, body === undefined ? { headers } : { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
      return [r.status, ((await r.json()) as any).error?.code];
    };
    const refused = async (code: string, path: string, body?: unknown) => expect(await outcome(path, body), `${path} ${JSON.stringify(body)?.slice(0, 60)}`).toEqual([400, code]);
    const deep = '{"a":' + "[".repeat(32) + "]".repeat(32) + "}";
    for (const [code, over] of [
      ["html_required", { html: undefined }], ["title_required", { title: "" }], ["title_too_long", { title: "t".repeat(201) }], ["description_too_long", { description: "d".repeat(501) }],
      ["invalid_arg", { metadata: Object.fromEntries(Array.from({ length: 11 }, (_, i) => ["k" + i, "v"])) }], ["invalid_arg", { metadata: { "bad key!": "v" } }],
      // Characters that hide or turn text around. A description may have lines.
      ...["Hello\u202eWorld", "Line\nBreak", "Esc\u001b[31m", "Null\u0000Byte", "Tab\tTitle", "Bom\ufeffMark"].map((title) => ["invalid_arg", { title }] as const),
      ...["Secret\u202eFlip", "Null\u0000Desc", "Bom\ufeffDesc"].map((description) => ["invalid_arg", { description }] as const),
    ] as const) await refused(code, "/api/shares", { html: page("x"), title: "Hello", ...over });
    expect(await outcome("/api/shares", { html: page("x"), title: "Hello", description: "Line 1\nLine 2\tindented" })).toEqual([201, undefined]);
    // Refused before it is parsed: too deep, too many values.
    // Escaped quotes, literal backslashes, and unterminated strings in the single-pass JSON shape check.
    expect(await outcome("/api/shares", '{"html":"<p>\\\\\\"ok\\\\\\"</p>","title":"Escaped"}')).toEqual([201, undefined]);
    for (const body of ["{", '{"html":"unterminated', deep, '{"a":[' + "[],".repeat(600) + "[]]}", '{"a":[' + "0,".repeat(1200) + "0]}"]) await refused("invalid_json", "/api/shares", body);
    const backing = new Uint8Array([0, 1, 2, 3, 4, 104, 101, 108, 108, 111, 9, 9]);
    const slice = backing.subarray(5, 10);
    expect(await sha256HexBytes(slice)).toBe(await sha256HexBytes(Uint8Array.from(slice)));
    await refused("invalid_json", "/api/shares/AnySlug00001/clone", deep);
    // Numbers D1 cannot use.
    for (const q of ["page=1e21", "page=0x10", "page=1.0", "pageSize=1e3", "page=0"]) await refused("invalid_arg", `/api/shares?${q}`);
  });

  test("delete is soft and looks like a Share that never existed", async () => {
    const own = await another("deleter");
    const { json: d } = await publish({ metadata: { t: "deleted" } });
    const neighbour = (await publish({ metadata: { t: "deleted" } })).json.slug;
    const del = await own("DELETE", `/api/shares/${d.slug}`);
    expect([del.status, del.text]).toEqual([204, ""]);
    for (const [m, path, body] of [["GET", ""], ["GET", "/versions/1"], ["PUT", "", { html: page("x"), title: "x" }], ["DELETE", ""], ["POST", "/visibility", { public: true }], ["POST", "/visibility", { public: false }]] as const) {
      const [r, never] = [await own(m, `/api/shares/${d.slug}${path}`, body), await own(m, `/api/shares/AAAAAAAAAAAA${path}`, body)];
      expect([r.status, r.json.error?.code], `${m} ${path}`).toEqual([404, "not_found"]);
      expect(r.text).toBe(never.text);
    }
    expect(slugs(await call("GET", "/api/shares?metadata.t=deleted"))).toEqual([neighbour]);
  });

  test("each Share names the token that last changed it, and each Version the token that wrote it", async () => {
    const thief = await another("leaked");
    const { json: d } = await publish();
    await thief("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    expect((await call("GET", `/api/shares/${d.slug}`)).json).toMatchObject({ changed_by: { name: "leaked" }, changed_at: expect.any(Number) });
    await thief("PUT", `/api/shares/${d.slug}`, { html: page("defaced"), title: "Hello" });
    expect((await call("GET", `/api/shares/${d.slug}/versions`)).json.data.map((v: any) => v.token.name)).toEqual(["leaked", NAME]);
  });
});

describe("the public switch", () => {
  test("only the explicit call makes a Share public, a new Version keeps it, and it can be gated again", async () => {
    const { json: d } = await publish();
    const at = `/api/shares/${d.slug}`;
    const on = await call("POST", `${at}/visibility`, { public: true });
    expect([on.status, on.json]).toEqual([200, expect.objectContaining({ public: true, url: `${base}/p/${d.slug}` })]);
    expect((await call("PUT", at, { html: page("v2"), title: "Hello" })).json).toMatchObject({ latest_version: 2, public: true });
    const off = await call("POST", `${at}/visibility`, { public: false });
    expect([off.status, off.json]).toEqual([200, expect.objectContaining({ public: false, url: `${base}/s/${d.slug}` })]);
    // It takes exactly {public: boolean}, by POST.
    const own = await mintToken("switch");
    const caller = api(own);
    for (const body of [{}, { public: "true" }, { public: 1 }, { public: null }, { public: true, title: "x" }, { public: true, role: "admin" }, [], "true", null, 5]) {
      const bad = await caller("POST", `${at}/visibility`, body);
      expect([bad.status, bad.json.error?.code], JSON.stringify(body)).toEqual([400, expect.stringMatching(/^invalid_/)]);
    }
    for (const [type, body] of [["application/json", "{public:true"], ["application/x-www-form-urlencoded", "public=1"]]) {
      expect((await fetch(`${base}${at}/visibility`, { method: "POST", headers: { authorization: `Bearer ${own}`, "content-type": type! }, body })).status, type).toBe(400);
    }
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) expect((await caller(method, `${at}/visibility`, method === "PUT" || method === "PATCH" ? { public: true } : undefined)).status, method).toBe(404);
    expect((await call("GET", at)).json.public).toBe(false);
  });

  test("a publish or a change never sets it: whatever the value, on a gated Share and on a public one, nothing is written", async () => {
    const { json: d } = await publish({ metadata: { t: "gate" } });
    const caller = await another("gate-fields");
    for (const open of [false, true]) {
      if (open) expect((await call("POST", `/api/shares/${d.slug}/visibility`, { public: true })).status).toBe(200);
      for (const gate of [{ public: true }, { public: false }, { public: null }, { public: "true" }, { passcode: "abcd1234" }]) {
        for (const [m, p] of [["POST", "/api/shares"], ["PUT", `/api/shares/${d.slug}`], ["PATCH", `/api/shares/${d.slug}`]] as const) {
          const r = await caller(m, p, { title: "sneak", ...gate, ...(m === "PATCH" ? {} : { html: page("sneak"), metadata: { t: "gate" } }) });
          expect([r.status, r.json.error?.code, r.json.error?.message], `${m} ${JSON.stringify(gate)}`).toEqual([400, "invalid_arg", expect.stringContaining("visibility")]);
        }
      }
      expect((await call("GET", `/api/shares/${d.slug}`)).json).toMatchObject({ public: open, latest_version: 1, title: "Hello" });
    }
    expect((await call("GET", "/api/shares?metadata.t=gate")).json.pagination.total).toBe(1);
  });
});

describe("what needs no token", () => {
  test("/api/onboard names this Instance and holds no Share data", async () => {
    const r = await api(null)("GET", "/api/onboard");
    expect([r.status, r.json]).toEqual([200, expect.objectContaining({ version: VERSION, api_url: base, token_format: "hg_ followed by 40 letters and digits" })]);
    expect(r.json.expiry.rule).toContain("1 minute to 3650 days ahead, or null for never");
  });

  test("robots.txt lets a crawler read a Public Share and nothing else", async () => {
    expect(await (await fetch(`${base}/robots.txt`)).text()).toBe("User-agent: *\nAllow: /p/\nDisallow: /\n");
    expect((await fetch(`${base}/robots.txt`, { method: "HEAD" })).status).toBe(200);
    expect((await fetch(`${base}/robots.txt`, { method: "POST" })).status).toBe(404);
  });
});

describe("a token publishes and nothing more", () => {
  const list = async () => (await call("GET", "/api/tokens")).json.data as { id: string; name: string; revoked_at: number | null }[];

  test("no API request creates a token or shows a secret", async () => {
    const before = await list();
    const id = before[0]!.id;
    for (const [m, p] of [["POST", "/api/tokens"], ["PUT", "/api/tokens"], ["PATCH", "/api/tokens"], ["POST", "/api/tokens/"], ["POST", `/api/tokens/${id}`], ["PUT", `/api/tokens/${id}`],
      ["POST", `/api/tokens/${id}/revoke`], ["POST", `/api/tokens/${id}/rotate`], ["POST", "/api/tokens/new"], ["POST", "/api/token"], ["POST", "/api/auth/start"], ["GET", "/api/auth/poll?token=x"]] as const) {
      const r = await call(m, p, m === "GET" ? undefined : { name: "x" });
      expect(r.status, `${m} ${p}`).toBeGreaterThanOrEqual(400);
      expect(r.text, `${m} ${p}`).not.toMatch(/hg_[A-Za-z0-9]{40}/);
    }
    expect((await list()).length).toBe(before.length);
  });

  test("only a well-formed Bearer token authenticates, and a malformed one reads no database", async () => {
    const tries: Record<string, string>[] = [
      {}, { authorization: `bearer ${token}` }, { authorization: `Basic ${btoa(token)}` }, { authorization: token }, { authorization: `Bearer  ${token}` },
      { authorization: `Bearer ${token},` }, { authorization: `Bearer ${token.slice(0, -1)}` }, { authorization: `Bearer ${token}x` },
      { authorization: `Bearer ${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}` }, { "x-api-key": token }, { cookie: `token=${token}` },
    ];
    for (const headers of tries) {
      const r = await fetch(`${base}/api/shares`, { headers });
      expect([r.status, await r.json()], JSON.stringify(headers)).toEqual([401, { error: { code: "unauthorized", message: expect.any(String) } }]);
    }
    expect((await fetch(`${base}/api/shares?access_token=${token}&token=${token}`)).status).toBe(401);
    expect((await fetch(`${base}/api/shares`, await asPerson(AUTHOR))).status).toBe(401);
    let reads = 0;
    const fake = fakeEnv();
    const env = { ...settings("https://team.example.cloudflareaccess.com"), DB: { prepare: (sql: string) => (reads++, fake.db.prepare(sql)) }, BODIES: fake.bucket };
    for (const authorization of ["", "Bearer short", "Basic dXNlcjpwYXNz", "Bearer hg_" + "!".repeat(40), "Bearer hg_" + "A".repeat(41)]) {
      const r = await worker.fetch(new Request("https://gate.example.com/api/shares", { headers: authorization ? { authorization } : {} }), env as never, {} as ExecutionContext);
      expect([r.status, reads], authorization).toEqual([401, 0]);
    }
  });

  test("a token opens no page for people", async () => {
    const { json: d } = await publish();
    for (const p of [`/s/${d.slug}`, `/s/${d.slug}/raw`, "/", "/tokens"]) expect((await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } })).status, p).toBe(404);
  });

  test("a token lists the Author's tokens without their secrets and revokes one, which is refused on every route from then on; what it did stays", async () => {
    const secret = await mintToken("victim");
    const victim = api(secret);
    const slug = (await victim("POST", "/api/shares", { html: page("made"), title: "Victim's" })).json.slug as string;
    const listed = await call("GET", "/api/tokens");
    const row = listed.json.data.find((t: any) => t.name === "victim");
    expect(row).toMatchObject({ id: expect.stringMatching(/^[0-9a-f]{12}$/), created_at: expect.any(Number), last_used_at: expect.any(Number), revoked_at: null });
    expect(listed.text).not.toContain(secret);

    expect((await call("DELETE", `/api/tokens/${row.id}`)).status).toBe(204);
    for (const [m, p] of [["GET", "/api/shares"], ["GET", `/api/shares/${slug}`], ["POST", "/api/shares"], ["PUT", `/api/shares/${slug}`], ["PATCH", `/api/shares/${slug}`],
      ["POST", `/api/shares/${slug}/visibility`], ["GET", `/api/shares/${slug}/versions/1`], ["GET", "/api/tokens"], ["DELETE", `/api/tokens/${row.id}`], ["DELETE", `/api/shares/${slug}`]] as const) {
      const r = await victim(m, p, m === "GET" || m === "DELETE" ? undefined : { html: page("y"), title: "y", public: true });
      expect([r.status, r.json?.error?.code], `${m} ${p}`).toEqual([401, "unauthorized"]);
    }
    expect((await call("GET", `/api/shares/${slug}`)).json).toMatchObject({ title: "Victim's", public: false, latest_version: 1 });
    expect((await call("DELETE", `/api/tokens/${row.id}`)).status).toBe(404);
    expect((await list()).find((t) => t.id === row.id)!.revoked_at).toEqual(expect.any(Number));
  });
});
