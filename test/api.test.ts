// The Publisher API, through the real entry point. Decisions: issues #9, #11, #13 and #14.
import { beforeAll, describe, expect, test } from "vitest";
import worker from "../src/index";
import { fakeEnv } from "./fake-env";
import { AUTHOR, settings } from "./instance";
import { api, asPerson, base, mintToken, page } from "./helpers";

let call: ReturnType<typeof api>;
let token: string;
let tokenName: string;

beforeAll(async () => {
  tokenName = "laptop-" + Math.random().toString(36).slice(2, 8);
  token = await mintToken(tokenName);
  call = api(token);
});

const publish = (over: Record<string, unknown> = {}) =>
  call("POST", "/api/shares", { html: page("hello"), title: "Hello", description: "first", ...over });

test("the Worker decodes a full compact Site digest check in input order", async () => {
  const digests = Array.from({ length: 1_000 }, (_, i) => {
    const digest = Buffer.alloc(32, 0xf8);
    digest.writeUInt32BE(i);
    return digest;
  });
  const response = await fetch(base + "/api/shares/blobs/check", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-htmlgate-compact-cas": "1" },
    body: JSON.stringify({ hashes_b64: Buffer.concat(digests).toString("base64") }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ missing_indexes: digests.map((_, i) => i) });
});

describe("tokens", () => {
  test("a request without a token is refused with the error envelope", async () => {
    const r = await api(null)("GET", "/api/shares");
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe("unauthorized");
    expect(typeof r.json.error.message).toBe("string");
  });

  test("an unknown token is refused", async () => {
    const r = await api("hg_" + "a".repeat(40))("GET", "/api/shares");
    expect(r.status).toBe(401);
  });

  test("a token is hg_ followed by letters and digits only", async () => {
    const t = await mintToken("format");
    expect(t).toMatch(/^hg_[A-Za-z0-9]{40}$/);
  });

  test("a token cannot create a token", async () => {
    const r = await call("POST", "/api/tokens", { name: "spare" });
    expect(r.status).toBe(404);
  });

  test("a token lists the Author's tokens and revokes one, which stops working on the next request", async () => {
    const victim = await mintToken("lost-laptop");
    const v = api(victim);
    expect((await v("GET", "/api/shares")).status).toBe(200);

    const list = await call("GET", "/api/tokens");
    expect(list.status).toBe(200);
    const row = list.json.data.find((t: any) => t.name === "lost-laptop");
    expect(row).toMatchObject({ id: expect.stringMatching(/^[0-9a-f]{12}$/), revoked_at: null });
    expect(typeof row.created_at).toBe("number");
    expect(row.last_used_at).not.toBeNull();
    expect(JSON.stringify(list.json)).not.toContain(victim);

    expect((await call("DELETE", `/api/tokens/${row.id}`)).status).toBe(204);
    expect((await v("GET", "/api/shares")).status).toBe(401);
  });
});

describe("shares", () => {
  test("publishing creates a gated Share at version 1 with a Viewer URL", async () => {
    const r = await publish({ metadata: { pr: "1" } });
    expect(r.status).toBe(201);
    expect(r.json.slug).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(r.json).toMatchObject({
      url: `${base}/s/${r.json.slug}`, title: "Hello", description: "first",
      public: false, latest_version: 1, metadata: { pr: "1" },
    });
    expect(typeof r.json.updated_at).toBe("number");
    expect(r.json.changed_by).toEqual({ id: expect.stringMatching(/^[0-9a-f]{12}$/), name: tokenName });
  });

  test("a token reads a Share and the HTML of a Version", async () => {
    const { json: d } = await publish({ html: page("body one") });
    const got = await call("GET", `/api/shares/${d.slug}`);
    expect(got.status).toBe(200);
    expect(got.json.slug).toBe(d.slug);
    const v = await call("GET", `/api/shares/${d.slug}/versions/1`);
    expect(v.status).toBe(200);
    expect(v.json).toMatchObject({ n: 1, html: page("body one"), size: page("body one").length });
  });

  test("API paths are matched exactly: extra segments after a Version, a Share or a list are not found", async () => {
    const { json: d } = await publish({ html: page("exact") });
    for (const p of [`/api/shares/${d.slug}/versions/1/x`, `/api/shares/${d.slug}/versions/1/`, `/api/shares/${d.slug}/versions/x`, `/api/shares/${d.slug}/x`, `/api/shares/${d.slug}/visibility/x`]) {
      expect((await call("GET", p)).status, p).toBe(404);
    }
  });

  test("PUT with HTML adds a Version at the same URL; PATCH changes fields without one", async () => {
    const { json: d } = await publish();
    const put = await call("PUT", `/api/shares/${d.slug}`, { html: page("two"), title: "Two" });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ slug: d.slug, url: d.url, latest_version: 2, title: "Two" });
    const patch = await call("PATCH", `/api/shares/${d.slug}`, { title: "Renamed", metadata: { k: "v" } });
    expect(patch.status).toBe(200);
    expect(patch.json).toMatchObject({ latest_version: 2, title: "Renamed", metadata: { k: "v" } });
    const versions = await call("GET", `/api/shares/${d.slug}/versions`);
    expect(versions.status).toBe(200);
    expect(versions.json.data.map((v: any) => v.n)).toEqual([2, 1]);
  });

  test("PATCH refuses HTML", async () => {
    const { json: d } = await publish();
    const r = await call("PATCH", `/api/shares/${d.slug}`, { html: page("x") });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("metadata_only_on_patch");
  });

  test("a Share keeps its latest 20 Versions", async () => {
    const { json: d } = await publish({ html: page("v1") });
    for (let i = 2; i <= 21; i++) {
      const r = await call("PUT", `/api/shares/${d.slug}`, { html: page("v" + i), title: "Hello" });
      expect(r.status).toBe(200);
    }
    const versions = await call("GET", `/api/shares/${d.slug}/versions`);
    expect(versions.status).toBe(200);
    expect(versions.json.data.map((v: any) => v.n)).toEqual(Array.from({ length: 20 }, (_, i) => 21 - i));
    const gone = await call("GET", `/api/shares/${d.slug}/versions/1`);
    expect(gone.status).toBe(404);
    expect(gone.json.error.code).toBe("version_not_found");
    const kept = await call("GET", `/api/shares/${d.slug}/versions/2`);
    expect(kept.status).toBe(200);
    expect(kept.json.html).toBe(page("v2"));
  });

  test("list paginates, sorts by update and filters by every given Tag", async () => {
    const tag = "run-" + Math.random().toString(36).slice(2, 8);
    const a = (await publish({ metadata: { run: tag, pr: "7" } })).json;
    const b = (await publish({ metadata: { run: tag, pr: "8" } })).json;
    const both = await call("GET", `/api/shares?page=1&pageSize=100&sortBy=updated_at&metadata.run=${tag}`);
    expect(both.status).toBe(200);
    expect(both.json.data.map((d: any) => d.slug)).toEqual([b.slug, a.slug]);
    expect(both.json.pagination).toMatchObject({ page: 1, total: 2, total_pages: 1 });
    const one = await call("GET", `/api/shares?pageSize=1&metadata.run=${tag}&metadata.pr=7`);
    expect(one.status).toBe(200);
    expect(one.json.data.map((d: any) => d.slug)).toEqual([a.slug]);
    const paged = await call("GET", `/api/shares?pageSize=1&page=2&metadata.run=${tag}`);
    expect(paged.status).toBe(200);
    expect(paged.json.data.map((d: any) => d.slug)).toEqual([a.slug]);
    expect(paged.json.pagination.total_pages).toBe(2);
  });

  test("bad input is refused with the reference's codes", async () => {
    // Each refusal is a 400 before its code is read, so a planted bug fails by assertion, not by a crash.
    const refused = async (over: Record<string, unknown>) => {
      const r = await publish(over);
      expect(r.status).toBe(400);
      return r.json.error.code;
    };
    expect(await refused({ html: undefined })).toBe("html_required");
    expect(await refused({ title: "" })).toBe("title_required");
    expect(await refused({ title: "t".repeat(201) })).toBe("title_too_long");
    expect(await refused({ description: "d".repeat(501) })).toBe("description_too_long");
    const tooMany = Object.fromEntries(Array.from({ length: 11 }, (_, i) => ["k" + i, "v"]));
    expect(await refused({ metadata: tooMany })).toBe("invalid_arg");
    expect(await refused({ metadata: { "bad key!": "v" } })).toBe("invalid_arg");
    const raw = await fetch(`${base}/api/shares`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{" });
    expect(raw.status).toBe(400);
    expect(((await raw.json()) as any).error.code).toBe("invalid_json");
  });

  test("publishing can never set the gate: public and passcode fields are refused", async () => {
    const pub = await publish({ public: true });
    expect(pub.status).toBe(400);
    expect(pub.json.error.code).toBe("invalid_arg");
    const pass = await publish({ passcode: "1234" });
    expect(pass.status).toBe(400);
    expect(pass.json.error.code).toBe("invalid_arg");
    expect(pass.json.error.message).toMatch(/visibility/);
    // Nor can a change: whatever the value, on a gated Share and on a public one, nothing is written.
    const tag = "gate-" + Math.random().toString(36).slice(2, 8);
    const { json: d } = await publish({ metadata: { t: tag } });
    // Its own token: refused changes count against the 60 a minute too.
    const caller = api(await mintToken("gate-fields"));
    for (const open of [false, true]) {
      if (open) expect((await call("POST", `/api/shares/${d.slug}/visibility`, { public: true })).status).toBe(200);
      for (const gate of [{ public: true }, { public: false }, { public: null }, { public: "true" }, { passcode: "abcd1234" }]) {
        for (const [m, p] of [["POST", "/api/shares"], ["PUT", `/api/shares/${d.slug}`], ["PATCH", `/api/shares/${d.slug}`]] as const) {
          const body = m === "PATCH" ? { title: "sneak", ...gate } : { html: page("sneak"), title: "sneak", metadata: { t: tag }, ...gate };
          expect((await caller(m, p, body)).status, `${m} ${JSON.stringify(gate)}`).toBe(400);
        }
      }
      expect((await call("GET", `/api/shares/${d.slug}`)).json).toMatchObject({ public: open, latest_version: 1, title: "Hello" });
    }
    expect((await call("GET", `/api/shares?metadata.t=${tag}`)).json.pagination.total).toBe(1);
  });

  test("a body over 2 MiB is refused; exactly 2 MiB is accepted", async () => {
    const mib = 2 * 1024 * 1024;
    const shell = page("");
    const fits = shell.replace("<p></p>", "<p>" + "x".repeat(mib - shell.length) + "</p>");
    expect(new TextEncoder().encode(fits).length).toBe(mib);
    const ok = await publish({ html: fits });
    expect(ok.status).toBe(201);
    const over = await publish({ html: fits + "x" });
    expect(over.status).toBe(413);
    expect(over.json.error.code).toBe("html_too_large");
    // Bytes, not characters: 2-byte characters count twice.
    const wide = await publish({ html: "é".repeat(mib / 2 + 1) });
    expect(wide.status).toBe(413);
    expect(wide.json.error.code).toBe("html_too_large");
  });

  test("list paging refuses numbers D1 cannot use, with the error envelope", async () => {
    for (const q of ["page=1e21", "page=0x10", "page=1.0", "pageSize=1e3", "page=0"]) {
      const r = await call("GET", `/api/shares?${q}`);
      expect(r.status, q).toBe(400);
      expect(r.json.error.code, q).toBe("invalid_arg");
    }
  });

  test("the size cap is on the HTML's bytes, not on how long its JSON escaping is", async () => {
    const r = await publish({ html: "\u0001".repeat(2 * 1024 * 1024) });
    expect(r.status).toBe(201);
  });

  test("an unknown slug is not found", async () => {
    const r = await call("GET", "/api/shares/AAAAAAAAAAAA");
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe("not_found");
  });
});

describe("the public switch", () => {
  test("only the explicit call makes a Share public, a new Version keeps it, and it can be gated again", async () => {
    const { json: d } = await publish();
    const on = await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    expect(on.status).toBe(200);
    expect(on.json).toMatchObject({ public: true, url: `${base}/p/${d.slug}` });
    const put = await call("PUT", `/api/shares/${d.slug}`, { html: page("v2"), title: "Hello" });
    expect(put.status).toBe(200);
    expect(put.json.public).toBe(true);
    const off = await call("POST", `/api/shares/${d.slug}/visibility`, { public: false });
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ public: false, url: `${base}/s/${d.slug}` });
    // The switch takes exactly {public: boolean}, by POST. Its own token, for the write limit.
    const own = await mintToken("switch");
    const caller = api(own);
    for (const body of [{}, { public: "true" }, { public: 1 }, { public: null }, { public: true, title: "x" }, { public: true, role: "admin" }, [], "true", null, 5]) {
      const bad = await caller("POST", `/api/shares/${d.slug}/visibility`, body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
      expect(bad.json.error.code, JSON.stringify(body)).toMatch(/^invalid_/);
    }
    for (const [type, body] of [["application/json", "{public:true"], ["application/x-www-form-urlencoded", "public=1"]]) {
      const raw = await fetch(`${base}/api/shares/${d.slug}/visibility`, { method: "POST", headers: { authorization: `Bearer ${own}`, "content-type": type! }, body });
      expect([raw.status, ((await raw.json()) as any).error.code], type).toEqual([400, "invalid_json"]);
    }
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect((await caller(method, `/api/shares/${d.slug}/visibility`, method === "PUT" || method === "PATCH" ? { public: true } : undefined)).status, method).toBe(404);
    }
    expect((await caller("PUT", "/api/shares")).status).toBe(404);
    expect((await call("GET", `/api/shares/${d.slug}`)).json.public).toBe(false);
  });

  test("list filters by state, so 'which Shares are public' is one call", async () => {
    const tag = "vis-" + Math.random().toString(36).slice(2, 8);
    const a = (await publish({ metadata: { t: tag } })).json;
    await publish({ metadata: { t: tag } });
    await call("POST", `/api/shares/${a.slug}/visibility`, { public: true });
    const r = await call("GET", `/api/shares?public=true&metadata.t=${tag}`);
    expect(r.status).toBe(200);
    expect(r.json.data.map((d: any) => d.slug)).toEqual([a.slug]);
  });
});

describe("after a token leaks", () => {
  test("each Share names the token that last changed it, and each Version the token that wrote it", async () => {
    const leaked = await mintToken("leaked");
    const thief = api(leaked);
    const { json: d } = await publish();
    await thief("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    const seen = await call("GET", `/api/shares/${d.slug}`);
    expect(seen.status).toBe(200);
    expect(seen.json.changed_by.name).toBe("leaked");
    expect(typeof seen.json.changed_at).toBe("number");
    await thief("PUT", `/api/shares/${d.slug}`, { html: page("defaced"), title: "Hello" });
    const listed = await call("GET", `/api/shares/${d.slug}/versions`);
    expect(listed.status).toBe(200);
    const versions = listed.json.data;
    expect(versions[0].token).toMatchObject({ name: "leaked" });
    expect(versions[1].token).toMatchObject({ name: tokenName });
  });
});

describe("delete", () => {
  test("delete is soft and looks like a Share that never existed", async () => {
    // Its own token, for the write limit.
    const own = api(await mintToken("deleter"));
    const tag = "del-" + Math.random().toString(36).slice(2, 8);
    const { json: d } = await publish({ metadata: { t: tag } });
    const neighbour = (await publish()).json.slug;
    const del = await own("DELETE", `/api/shares/${d.slug}`);
    expect(del.status).toBe(204);
    expect(del.text).toBe("");
    for (const [m, p] of [["GET", `/api/shares/${d.slug}`], ["GET", `/api/shares/${d.slug}/versions/1`], ["PUT", `/api/shares/${d.slug}`], ["DELETE", `/api/shares/${d.slug}`]] as const) {
      const r = await own(m, p, m === "PUT" ? { html: page("x"), title: "x" } : undefined);
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(r.json.error.code).toBe("not_found");
    }
    for (const open of [true, false]) expect((await own("POST", `/api/shares/${d.slug}/visibility`, { public: open })).status).toBe(404);
    const left = await call("GET", `/api/shares?metadata.t=${tag}`);
    expect(left.status).toBe(200);
    expect(left.json.data).toEqual([]);
    expect((await call("GET", `/api/shares/${neighbour}`)).status).toBe(200);
  });
});

describe("discoverability", () => {
  test("/api/onboard names this Instance and holds no Share data", async () => {
    const r = await api(null)("GET", "/api/onboard");
    expect(r.status).toBe(200);
    expect(r.json.api_url).toBe(base);
    expect(r.json.token_format).toBe("hg_ followed by 40 letters and digits");
  });

  test("robots.txt lets a crawler read a Public Share and nothing else", async () => {
    const r = await fetch(`${base}/robots.txt`);
    expect(await r.text()).toBe("User-agent: *\nAllow: /p/\nDisallow: /\n");
    const head = await fetch(`${base}/robots.txt`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect((await fetch(`${base}/robots.txt`, { method: "POST" })).status).toBe(404);
  });
});

describe("API input hardening", () => {
  let hardenToken: string;
  let hardenCall: ReturnType<typeof api>;
  beforeAll(async () => {
    hardenToken = await mintToken("api-harden");
    hardenCall = api(hardenToken);
  });

  test("deeply nested or structurally excessive JSON is rejected before parsing", async () => {
    const deep = '{"a":' + "[".repeat(32) + "]".repeat(32) + "}";
    const r1 = await fetch(`${base}/api/shares`, {
      method: "POST",
      headers: { authorization: `Bearer ${hardenToken}`, "content-type": "application/json" },
      body: deep,
    });
    expect(r1.status).toBe(400);
    expect(((await r1.json()) as any).error.code).toBe("invalid_json");
    const wide = '{"a":[' + "[]".repeat(600).split("][").join("],[") + "]}";
    const r2 = await fetch(`${base}/api/shares`, {
      method: "POST",
      headers: { authorization: `Bearer ${hardenToken}`, "content-type": "application/json" },
      body: wide,
    });
    expect(r2.status).toBe(400);
    expect(((await r2.json()) as any).error.code).toBe("invalid_json");
    const flat = '{"a":[' + "0,".repeat(1200) + "0]}";
    const r3 = await fetch(`${base}/api/shares`, {
      method: "POST",
      headers: { authorization: `Bearer ${hardenToken}`, "content-type": "application/json" },
      body: flat,
    });
    expect(r3.status).toBe(400);
    expect(((await r3.json()) as any).error.code).toBe("invalid_json");
    const r4 = await fetch(`${base}/api/shares/AnySlug00001/clone`, {
      method: "POST",
      headers: { authorization: `Bearer ${hardenToken}`, "content-type": "application/json" },
      body: deep,
    });
    expect(r4.status).toBe(400);
    expect(((await r4.json()) as any).error.code).toBe("invalid_json");
  });

  test("bidi and control characters are refused in Share title and description, while newlines stay valid in description", async () => {
    for (const bad of ["Hello\u202eWorld", "Line\nBreak", "Esc\u001b[31m", "Null\u0000Byte", "Bell\u0007Ring", "Tab\tTitle", "Bom\ufeffMark"]) {
      const r = await hardenCall("POST", "/api/shares", { html: page("x"), title: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.json.error.code).toBe("invalid_arg");
    }
    for (const badDescVal of ["Secret\u202eFlip", "Null\u0000Desc", "Bom\ufeffDesc"]) {
      const badDesc = await hardenCall("POST", "/api/shares", { html: page("x"), title: "Hello", description: badDescVal });
      expect(badDesc.status, JSON.stringify(badDescVal)).toBe(400);
      expect(badDesc.json.error.code).toBe("invalid_arg");
    }
    const goodDesc = await hardenCall("POST", "/api/shares", { html: page("x"), title: "Hello", description: "Line 1\nLine 2\tindented" });
    expect(goodDesc.status).toBe(201);
  });

  test("duplicate expires_at query parameter on zip publish is refused", async () => {
    const { writeZip } = await import("../packages/cli/src/zip");
    const zip = writeZip([{ path: "index.html", data: new TextEncoder().encode("<p>ok</p>") }]);
    const r = await fetch(`${base}/api/shares?title=dup&expires_at=never&expires_at=never`, {
      method: "POST",
      headers: { authorization: `Bearer ${hardenToken}`, "content-type": "application/zip" },
      body: zip,
    });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error.code).toBe("invalid_arg");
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
      { authorization: `bearer ${token}` }, { authorization: `Basic ${btoa(token)}` }, { authorization: token }, { authorization: `Bearer  ${token}` },
      { authorization: `Bearer ${token},` }, { authorization: `Bearer ${token.slice(0, -1)}` }, { authorization: `Bearer ${token}x` },
      { authorization: `Bearer ${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}` }, { "x-api-key": token }, { cookie: `token=${token}` },
    ];
    for (const headers of tries) expect((await fetch(`${base}/api/shares`, { headers })).status, JSON.stringify(headers)).toBe(401);
    expect((await fetch(`${base}/api/shares?access_token=${token}&token=${token}`)).status).toBe(401);
    expect((await fetch(`${base}/api/shares`, await asPerson(AUTHOR))).status).toBe(401);
    let reads = 0;
    const fake = fakeEnv();
    const env = { ...settings("https://team.example.cloudflareaccess.com"), DB: { prepare: (sql: string) => (reads++, fake.db.prepare(sql)) }, BODIES: fake.bucket };
    for (const authorization of ["", "Bearer short", "Basic dXNlcjpwYXNz", "Bearer hg_" + "!".repeat(40), "Bearer hg_" + "A".repeat(41)]) {
      const r = await worker.fetch!(new Request("https://gate.example.com/api/shares", { headers: authorization ? { authorization } : {} }) as never, env as never, {} as ExecutionContext);
      expect([r.status, reads], authorization).toEqual([401, 0]);
    }
  });

  test("a token opens no page for people", async () => {
    const { json: d } = await publish();
    for (const p of [`/s/${d.slug}`, `/s/${d.slug}/raw`, "/", "/tokens"]) {
      expect((await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } })).status, p).toBe(404);
    }
  });

  test("a revoked token is refused on every route from the next request on, and what it did stays", async () => {
    const call = api(await mintToken("revoker"));
    const victim = api(await mintToken("victim"));
    const slug = (await victim("POST", "/api/shares", { html: page("made"), title: "Victim's" })).json.slug as string;
    const id = (await list()).find((t) => t.name === "victim")!.id;
    expect((await call("DELETE", `/api/tokens/${id}`)).status).toBe(204);
    for (const [m, p] of [["GET", "/api/shares"], ["GET", `/api/shares/${slug}`], ["POST", "/api/shares"], ["PUT", `/api/shares/${slug}`], ["PATCH", `/api/shares/${slug}`],
      ["POST", `/api/shares/${slug}/visibility`], ["GET", `/api/shares/${slug}/versions/1`], ["GET", "/api/tokens"], ["DELETE", `/api/tokens/${id}`], ["DELETE", `/api/shares/${slug}`]] as const) {
      const r = await victim(m, p, m === "GET" || m === "DELETE" ? undefined : { html: page("y"), title: "y", public: true });
      expect([r.status, r.json?.error?.code], `${m} ${p}`).toEqual([401, "unauthorized"]);
    }
    const burst = await Promise.all(Array.from({ length: 20 }, () => victim("POST", "/api/shares", { html: page("late"), title: "late" })));
    expect(burst.map((r) => r.status)).toEqual(Array(20).fill(401));
    expect((await call("GET", `/api/shares/${slug}`)).json).toMatchObject({ title: "Victim's", public: false, latest_version: 1 });
    expect((await call("DELETE", `/api/tokens/${id}`)).status).toBe(404);
    expect(typeof (await list()).find((t) => t.id === id)!.revoked_at).toBe("number");
  });
});
