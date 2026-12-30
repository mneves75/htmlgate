// An Instance whose Operator set a longest expiry and Private by default. Settings that are refused: test/config.test.ts.
import { beforeAll, expect, test } from "vitest";
import { writeZip } from "./fixtures/zip";
import { AUTHOR, inProcess, type InProcess, PAGE, VIEWER } from "./instance";

const DAY = 86_400_000;
const site = writeZip([{ path: "index.html", data: new TextEncoder().encode(PAGE) }]);
let i: InProcess;
beforeAll(async () => {
  i = await inProcess({ EXPIRY_DAYS: "5", MAX_EXPIRY_DAYS: "5", DEFAULT_VISIBILITY: "private" });
});
/** The same publish as a page and as a folder. */
const publish = (kind: "page" | "site", method: string, path: string, expires?: number | null) => kind === "page"
  ? i.api(method, path, { html: PAGE, title: "t", ...(expires !== undefined && { expires_at: expires }) })
  : i.api(method, `${path}?title=t${expires === undefined ? "" : `&expires_at=${expires ?? "never"}`}`, site, i.zipHeaders);
const inDays = (r: { json: any }) => (r.json.expires_at - Date.now()) / DAY;

test("says so to agents, and to who publishes: when a new Share ends, and that nobody else may read it", async () => {
  const { json } = await i.api("GET", "/api/onboard");
  expect(json).toMatchObject({ default_visibility: "private", expiry: { default_days: 5, max_days: 5, rule: expect.stringContaining("shortens any existing expiry beyond 5 days") } });
  for (const kind of ["page", "site"] as const) {
    const made = await publish(kind, "POST", "/api/shares");
    expect(made).toMatchObject({ status: 201, json: { public: false, visibility: "private" } });
    expect(inDays(made)).toBeCloseTo(5, 3);
    const { slug } = made.json;
    expect((await i.api("GET", `/api/shares/${slug}/settings`)).json.visibility).toBe("private");
    expect([(await i.call(`/s/${slug}`, { as: AUTHOR })).status, (await i.call(`/s/${slug}`, { as: VIEWER })).status, (await i.call(`/p/${slug}`)).status]).toEqual([200, 404, 404]);
  }
});

test("takes a date up to its limit, and refuses a later one or none at all, whatever sends it", async () => {
  const { slug } = (await publish("page", "POST", "/api/shares")).json;
  const share = `/api/shares/${slug}`;
  const all = (expires: number | null) => Promise.all([
    publish("page", "POST", "/api/shares", expires), publish("site", "POST", "/api/shares", expires), publish("page", "PUT", share, expires), i.api("PATCH", share, { expires_at: expires }),
  ]);
  const inside = Date.now() + 4 * DAY;
  for (const r of await all(inside)) expect(r.json.expires_at).toBe(inside);
  for (const expires of [null, Date.now() + 6 * DAY]) {
    for (const r of await all(expires)) expect([r.status, r.json.error?.code]).toEqual([400, "invalid_expiry"]);
  }
});

// A Share from before the limit keeps its date until something changes it.
test("offers no token a longer limit than its own", async () => {
  const form = async (init: object) => (await i.call("/tokens", { as: AUTHOR, ...init }));
  expect(await (await form({})).text()).toMatch(/ name="max_expiry_days"[^>]* max="5"/);
  const ask = (days: number) => form({
    method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" }, body: `name=ci&max_expiry_days=${days}`,
  });
  expect([(await ask(5)).status, (await ask(6)).status]).toEqual([200, 400]);
});

test("brings an older Share under its limit with the next change, and leaves a nearer date alone", async () => {
  const change = {
    page: (share: string) => publish("page", "PUT", share), site: (share: string) => publish("site", "PUT", share),
    title: (share: string) => i.api("PATCH", share, { title: "new" }), metadata: (share: string) => i.api("PATCH", share, { metadata: { policy: "checked" } }),
  };
  for (const [what, make] of Object.entries(change)) {
    for (const [had, days] of [[null, 5], [Date.now() + 30 * DAY, 5], [Date.now() + 2 * DAY, 2]] as const) {
      const { slug } = (await publish("page", "POST", "/api/shares")).json;
      i.fake.sqlite.prepare("UPDATE shares SET expires_at = ?, expiry_set = 1 WHERE slug = ?").run(had, slug);
      const r = await make(`/api/shares/${slug}`);
      expect(r.status).toBe(200);
      expect(inDays(r), `${what}, ${had}`).toBeCloseTo(days, 3);
    }
  }
});
