import { expect, test } from "vitest";
import { accessJwt, api, asPerson, base, mintToken, page } from "./helpers";
import { AUTHOR, VIEWER } from "./global-setup";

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
  const restricted = { visibility: "restricted", emails: [guest], tags: { demo: "yes" } };
  expect((await call("PATCH", settings, restricted)).status).toBe(200);
  expect((await call("GET", settings)).json).toEqual(restricted);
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
  expect((await call("PATCH", settings, { visibility: "private", emails: [] })).json.tags).toEqual(restricted.tags);
  expect((await fetch(url + "/raw", { headers })).status).toBe(404);
  expect((await fetch(url + "/raw", await asPerson(AUTHOR))).status).toBe(200);
  expect((await call("POST", share + "/visibility", { public: false })).status).toBe(200);
  expect((await fetch(url + "/raw", await asPerson(VIEWER))).status).toBe(404);
  expect((await call("GET", settings)).json.visibility).toBe("private");
  expect((await call("PATCH", settings, { visibility: "public", emails: [guest] })).json)
    .toEqual({ visibility: "public", emails: [], tags: restricted.tags });
  expect((await call("PATCH", settings, { emails: [guest] })).json.emails).toEqual([]);
  expect((await fetch(base + "/p/" + created.json.slug + "/raw")).status).toBe(200);
  expect((await call("POST", share + "/visibility", { public: false })).status).toBe(200);
  expect((await call("GET", settings)).json.visibility).toBe("gated");
  expect((await fetch(url + "/raw", await asPerson(VIEWER))).status).toBe(200);
});
