// Views per Share: counted on the server from the request a browser already sends, and shown to the Author. No cookie, no
// script and no visitor: a row per Share and UTC day says how often, never by whom. Each network address counts at most once a
// minute per Share (VIEW_LIMIT), so nobody can inflate a count, or drive one database write per request (docs/privacy.md).
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { workerConfig } from "../scripts/setup.mjs";
import { dayFrom } from "../src/store";
import { windowLimit } from "./fake-env";
import { AUTHOR, inProcess, type InProcess, PAGE } from "./instance";

const views = (i: InProcess, slug: string) => i.fake.one<{ v: number }>("SELECT COALESCE(SUM(views), 0) AS v FROM share_views WHERE slug = ?", slug).v;
async function publicShare(i: InProcess, title = "pub"): Promise<string> {
  const { slug } = (await i.api("POST", "/api/shares", { html: PAGE, title })).json;
  expect((await i.api("POST", `/api/shares/${slug}/visibility`, { public: true })).status).toBe(200);
  return slug;
}
/** What a browser sends when a person opens a link. */
const open = async (i: InProcess, path: string, address = "203.0.113.7", headers: Record<string, string> = {}) =>
  expect((await i.call(path, { as: path.startsWith("/p/") ? undefined : AUTHOR, headers: { "sec-fetch-dest": "document", "cf-connecting-ip": address, ...headers } })).status, path).toBe(200);

test("opening a Share's page counts, at both addresses, and the Author sees it; its body, its print view and a prefetch do not", async () => {
  const i = await inProcess();
  const [seen, unseen] = [await publicShare(i, "Counted share"), await publicShare(i, "Never opened")];
  await open(i, `/s/${seen}`);
  await open(i, `/p/${seen}`, "198.51.100.4");
  for (const path of [`/s/${unseen}/raw`, `/p/${unseen}/raw`, `/s/${unseen}/pdf`]) await open(i, path);
  await open(i, `/s/${unseen}`, undefined, { "sec-purpose": "prefetch" });
  await open(i, `/s/${unseen}`, undefined, { "sec-fetch-dest": "empty" });
  // The 30 days are today and the 29 before it.
  for (const ago of [-29, -30]) await i.store.countView(seen, dayFrom(Date.now(), ago));

  const page = await (await i.call("/metrics", { as: AUTHOR })).text();
  const row = (title: string) => page.split('<tr class="hg-data-row"').find((r) => r.includes(title)) ?? "";
  for (const [label, count] of [["30 days", 3], ["All time", 4]]) {
    expect(row("Counted share")).toContain(`data-l="${label}"><span class="hg-views-num">${count}</span>`);
    // Marked, so that the column reads as "nothing yet" and not as an empty cell.
    expect(row("Never opened")).toContain(`data-l="${label}"><span class="hg-views-num hg-zero">0</span>`);
  }
  expect(await (await i.call("/", { as: AUTHOR })).text()).toMatch(/<td class="hg-col-views_recent"[^>]*data-l="30 days"/);
});

test("one address counts once a minute per Share, and one IPv6 subscriber is one address", async () => {
  const i = await inProcess();
  const [slug, other] = [await publicShare(i), await publicShare(i)];
  let count = 0;
  const counts = async (address: string, adds: 0 | 1) => {
    await open(i, `/p/${slug}`, address);
    expect(views(i, slug), address).toBe(count += adds);
  };
  await counts("203.0.113.7", 1);
  await counts("203.0.113.7", 0);
  await open(i, `/p/${other}`);
  expect(views(i, other)).toBe(1);
  // IPv4 keeps the whole address: neighbours are different subscribers.
  await counts("203.0.113.8", 1);
  // A subscriber holds a /64, and may write it in more than one way.
  await counts("2001:db8:1:2::1", 1);
  await counts("2001:db8:1:2:aaaa:bbbb:cccc:dddd", 0);
  await counts("2001:0db8:0001:0002:0:0:0:ffff", 0);
  await counts("2001:db8:1:3::1", 1);
  // An IPv4 address written as IPv6 is that address, and not one /64 for everybody.
  await counts("::ffff:203.0.113.7", 0);
  await counts("::ffff:198.51.100.4", 1);
  await counts("::ffff:198.51.100.5", 1);
});

test.each([["without its view limit", undefined], ["past its view limit", windowLimit(0)]])("%s an Instance serves the page and counts nothing", async (_, VIEW_LIMIT) => {
  const i = await inProcess({ VIEW_LIMIT });
  const slug = await publicShare(i);
  await open(i, `/p/${slug}`);
  expect(views(i, slug)).toBe(0);
});

test("setup's config and the local one carry the limit, beside the write limit and not in its place", () => {
  const config = workerConfig({ name: "x", author: "a@b.c", allowlist: [], language: "en", expiryDays: 30 }, { uuid: "u", name: "x-db" }, { open: false, vars: {} });
  const local = JSON.parse(readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, ""));
  for (const { ratelimits } of [config, local]) {
    expect(ratelimits).toContainEqual({ name: "VIEW_LIMIT", namespace_id: expect.any(String), simple: { limit: 1, period: 60 } });
    expect(new Set(ratelimits.map((r: { namespace_id: string }) => r.namespace_id)).size).toBe(ratelimits.length);
  }
});
