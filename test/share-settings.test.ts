// Who may read a Share, set over the Publisher API, and what each reader then gets. The page with the same settings:
// test/settings-page.test.ts.
import { expect, test } from "vitest";
import { accessJwt, api, asPerson, base, mintToken, page } from "./helpers";
import { AUTHOR, VIEWER } from "./instance";

const GUEST = "guest@example.test";

test("each reader gets what the settings give them, and a setting that is not named stays as it was", async () => {
  const call = api(await mintToken());
  const { slug } = (await call("POST", "/api/shares", { title: "Settings", html: page("settings") })).json;
  const [share, settings, url] = [`/api/shares/${slug}`, `/api/shares/${slug}/settings`, `${base}/s/${slug}`];
  const atGuestGate = async (email: string) => ({ headers: { "cf-access-jwt-assertion": await accessJwt(email, { aud: "htmlgate-test-guests" }) } });
  const people: [string, RequestInit][] = [
    ["author", await asPerson(AUTHOR)], ["viewer", await asPerson(VIEWER)], ["guest", await atGuestGate(GUEST)], ["viewer by the guests' door", await atGuestGate(VIEWER)],
  ];
  const members = ["author", "viewer", "viewer by the guests' door"];
  /** Who gets the page, its body, its first Version and its print view: all of them or none. */
  const readers = async () => {
    const who: string[] = [];
    for (const [name, init] of people) {
      const answers = await Promise.all(["", "/raw", "/raw?v=1", "/pdf"].map(async (at) => (await fetch(url + at, init)).status));
      expect(["200,200,200,200", "404,404,404,404"], name).toContain(answers.join());
      if (answers[0] === 200) who.push(name);
    }
    return (await fetch(`${base}/p/${slug}/raw`)).status === 200 ? [...who, "everyone"] : who;
  };
  const closed = async () => expect((await call("POST", `${share}/visibility`, { public: false })).status).toBe(200);
  const state = async (init: RequestInit) => /<span class="state state-\w+">(\w+)<\/span>/.exec(await (await fetch(url, init)).text())?.[1];
  const now = async () => (await call("GET", settings)).json;

  expect(await now()).toEqual({ visibility: "gated", emails: [], tags: {} });
  expect(await readers()).toEqual(members);

  const restricted = { visibility: "restricted", emails: [GUEST, VIEWER], tags: { demo: "yes" } };
  expect((await call("PATCH", settings, restricted)).json).toEqual(restricted);
  expect(await readers()).toEqual(["author", "viewer", "guest", "viewer by the guests' door"]);
  expect(await state(await atGuestGate(GUEST))).toBe("Restricted");
  expect((await fetch(base, await atGuestGate(GUEST))).status).toBe(404);
  // The Author who came through the guests' door still finds the settings, which open at their own.
  expect(await (await fetch(url, await atGuestGate(AUTHOR))).text()).toContain(`href="/shares/${slug}/settings"`);
  const { data } = (await call("GET", "/api/shares?public=false")).json;
  expect(data).toEqual([expect.objectContaining({ slug, public: false, visibility: "restricted" })]);
  expect(JSON.stringify(data)).not.toContain(GUEST);
  expect((await call("PATCH", settings, { emails: [GUEST] })).json).toEqual({ ...restricted, emails: [GUEST] });
  expect(await readers()).toEqual(["author", "guest"]);

  // What closes a Public Share opens nothing: a narrower one stays as it is.
  await closed();
  expect(await now()).toEqual({ ...restricted, emails: [GUEST] });
  expect((await call("GET", share)).json.metadata).toEqual(restricted.tags);
  for (const tags of [[], { status: 42 }]) expect((await call("PATCH", settings, { tags })).status).toBe(400);

  expect((await call("PATCH", settings, { visibility: "private" })).json).toEqual({ ...restricted, emails: [GUEST], visibility: "private" });
  await closed();
  expect((await now()).visibility).toBe("private");
  expect(await readers()).toEqual(["author"]);
  expect(await state(await asPerson(AUTHOR))).toBe("Private");

  // Open to everyone, it keeps no list, so that closing it again gives nobody back what they had.
  expect((await call("PATCH", settings, { visibility: "public", emails: [GUEST] })).json).toEqual({ visibility: "public", emails: [], tags: restricted.tags });
  expect((await call("PATCH", settings, { emails: [GUEST] })).json.emails).toEqual([]);
  expect(await readers()).toEqual([...members, "everyone"]);
  await closed();
  expect((await now()).visibility).toBe("gated");
  expect(await readers()).toEqual(members);
});
