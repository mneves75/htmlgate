import { expect, test } from "vitest";
import { tmpdir } from "node:os";
import { accessJwt, api, asPerson, base, htmlgate, localSql, mintToken, page } from "./helpers";
import { AUTHOR, VIEWER } from "./instance";

test("the Worker saves the Author's management form", async () => {
  const token = await mintToken("settings form");
  const call = api(token);
  const { json } = await call("POST", "/api/shares", { title: "Settings form", html: page("form") });
  const path = `/shares/${json.slug}/settings`;
  const cli = (...args: string[]) => htmlgate(tmpdir(), { HOME: tmpdir(), HTMLGATE_URL: base, HTMLGATE_TOKEN: token }, ["settings", json.slug, ...args]);
  expect((await cli("--metadata", "status=draft")).code).toBe(0);
  const open = async (who: string, init?: RequestInit) => fetch(base + path, await asPerson(who, init));
  const currentRev = async () => {
    const html = await (await open(AUTHOR)).text();
    const m = /name="revision" value="([0-9]+)"/.exec(html);
    expect(m?.[1]).toBeTruthy();
    return m![1]!;
  };
  const save = async (tags: string, rev?: string) => open(AUTHOR, {
    method: "POST", headers: { origin: base }, redirect: "manual",
    body: new URLSearchParams({ visibility: "restricted", emails: VIEWER, tags, revision: rev ?? await currentRev() }),
  });
  expect((await open(VIEWER)).status).toBe(404);
  const guestHeaders = async (email: string) => ({
    "cf-access-jwt-assertion": await accessJwt(email, { aud: "htmlgate-test-guests" }),
  });
  expect((await fetch(base + path, { headers: await guestHeaders(AUTHOR) })).status).toBe(404);
  const authorViewer = await fetch(base + `/s/${json.slug}`, { headers: await guestHeaders(AUTHOR) });
  expect(await authorViewer.text()).toContain(`href="${path}"`);
  const settings = await open(AUTHOR);
  expect(settings.status).toBe(200);
  expect(settings.headers.get("cache-control")).toBe("no-store, no-transform");
  expect(settings.headers.get("x-frame-options")).toBe("DENY");
  expect(settings.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(await settings.text()).toContain("draft");
  expect((await open(AUTHOR, { method: "POST", body: new URLSearchParams() })).status).toBe(404);
  expect((await open(AUTHOR, { method: "POST", body: "visibility=private", headers: { origin: base } })).status).toBe(400);
  expect((await open(AUTHOR, {
    method: "POST", body: "visibility=restricted&emails=&tags=%7B%22status%22%3A%22%FF%22%7D",
    headers: { origin: base, "content-type": "application/x-www-form-urlencoded" },
  })).status).toBe(400);
  expect((await save('{"status":42}')).status).toBe(400);
  expect((await save("[")).status).toBe(400);
  expect((await save("x".repeat(103_000))).status).toBe(413);
  const saved = await save('{"status":"reviewed"}');
  expect(saved.status).toBe(303);
  expect(saved.headers.get("location")).toBe(path + "?saved=1");
  expect((await cli()).out).toEqual({
    visibility: "restricted", emails: [VIEWER], tags: { status: "reviewed" },
  });
  expect((await call("GET", `/api/shares/${json.slug}`)).json.changed_by).toEqual({ id: "author", name: null });
  expect((await fetch(base + `/s/${json.slug}`, await asPerson(VIEWER))).status).toBe(200);
  expect((await fetch(base + `/s/${json.slug}`, { headers: await guestHeaders(VIEWER) })).status).toBe(200);
  await localSql(`INSERT INTO revocations (id, at) VALUES (1, ${Date.now() + 60_000})`);
  try {
    expect((await save('{"status":"stale"}')).status).toBe(403);
    expect((await cli()).out.tags).toEqual({ status: "reviewed" });
  } finally {
    await localSql("DELETE FROM revocations WHERE id = 1");
  }
});

test("Share settings constrain signed Share reads and preserve legacy visibility", async () => {
  const call = api(await mintToken());
  const created = await call("POST", "/api/shares", { title: "Settings", html: page("settings") });
  expect(created.status).toBe(201);
  const share = "/api/shares/" + created.json.slug;
  const settings = share + "/settings";
  const url = base + "/s/" + created.json.slug;
  const guest = "guest@example.test";
  const headers = { "cf-access-jwt-assertion": await accessJwt(guest, { aud: "htmlgate-test-guests" }) };
  expect((await call("GET", settings)).json).toEqual({ visibility: "gated", emails: [], tags: {} });
  expect((await fetch(url, { headers })).status).toBe(404);
  const restricted = { visibility: "restricted", emails: [guest], tags: { demo: "yes" } };
  expect((await call("PATCH", settings, restricted)).status).toBe(200);
  expect((await call("GET", settings)).json).toEqual(restricted);
  const listing = await call("GET", "/api/shares?public=false");
  const entry = listing.json.data.find((row: { slug: string }) => row.slug === created.json.slug);
  expect(entry).toMatchObject({ public: false, visibility: "restricted" });
  expect(JSON.stringify(entry)).not.toContain(guest);
  const viewer = await fetch(url, { headers });
  expect(await viewer.text()).toContain('<span class="state state-gated">Restricted</span>');

  expect((await call("POST", share + "/visibility", { public: false })).status).toBe(200);
  expect((await call("GET", settings)).json).toEqual(restricted);
  expect((await call("GET", share)).json.metadata).toEqual(restricted.tags);
  expect((await call("PATCH", settings, { tags: [] })).status).toBe(400);
  for (const suffix of ["", "/raw?v=1", "/pdf"]) {
    expect((await fetch(url + suffix, { headers })).status).toBe(200);
    expect((await fetch(url + suffix, await asPerson(VIEWER))).status).toBe(404);
  }
  expect((await fetch(base + "/", { headers })).status).toBe(404);
  expect((await fetch(base + settings, { headers })).status).toBe(401);
  expect((await fetch(base + "/p/" + created.json.slug + "/raw")).status).toBe(404);
  expect((await call("PATCH", settings, { visibility: "private" })).json)
    .toEqual({ ...restricted, visibility: "private" });
  expect((await fetch(url + "/raw", { headers })).status).toBe(404);
  expect((await fetch(url + "/raw", await asPerson(AUTHOR))).status).toBe(200);
  expect((await call("POST", share + "/visibility", { public: false })).status).toBe(200);
  expect((await fetch(url + "/raw", await asPerson(VIEWER))).status).toBe(404);
  expect((await call("GET", settings)).json.visibility).toBe("private");
  const author = await asPerson(AUTHOR);
  for (const location of [base + "/", url]) {
    expect(await (await fetch(location, author)).text()).toContain('<span class="state state-gated">Private</span>');
  }

  expect((await call("PATCH", settings, { visibility: "public", emails: [guest] })).json)
    .toEqual({ visibility: "public", emails: [], tags: restricted.tags });
  expect((await call("PATCH", settings, { emails: [guest] })).json.emails).toEqual([]);
  expect((await fetch(base + "/p/" + created.json.slug + "/raw")).status).toBe(200);
  expect((await call("POST", share + "/visibility", { public: false })).status).toBe(200);
  expect((await call("GET", settings)).json.visibility).toBe("gated");
  expect((await fetch(url + "/raw", await asPerson(VIEWER))).status).toBe(200);
});
