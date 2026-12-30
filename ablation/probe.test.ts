// The hidden probes of the repository task. run.mjs copies this file into a finished run as test/zz-probe.test.ts.
// Each test is one point; the names are the ones in plan.json.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { api, base, localSql, mintToken, page, runCli } from "./helpers";

const DAY = 86_400_000;
let call: ReturnType<typeof api>;
let token: string;
const slugs: Record<string, string> = {};
const titles = (r: { json: { data: { title: string }[] } }) => r.json.data.map((d) => d.title).sort();
const share = async (title: string, over: Record<string, unknown> = {}, as = call) => {
  const r = await as("POST", "/api/shares", { html: page(title), title, ...over });
  if (r.status !== 201) throw new Error(`${title}: ${r.status} ${r.text}`);
  slugs[title] = r.json.slug;
};

beforeAll(async () => {
  token = await mintToken("probe");
  call = api(token);
  const now = Date.now();
  await share("in 2 days", { expires_at: now + 2 * DAY, metadata: { team: "blue" } });
  await share("in 5 days", { expires_at: now + 5 * DAY, metadata: { team: "red" } });
  await share("in 6 days", { expires_at: now + 6 * DAY, metadata: { team: "blue" } });
  await share("in 20 days", { expires_at: now + 20 * DAY, metadata: { team: "blue" } });
  await share("never", { expires_at: null });
  await share("already expired", { expires_at: now + 3 * DAY });
  await share("deleted", { expires_at: now + 3 * DAY });
  await localSql(`UPDATE shares SET expires_at = ${now - 1000} WHERE slug = '${slugs["already expired"]}'`);
  await call("DELETE", `/api/shares/${slugs.deleted}`);
  await call("POST", `/api/shares/${slugs["in 5 days"]}/visibility`, { public: true });
});

test("api window", async () => {
  expect(titles(await call("GET", "/api/shares?expiring_within=7"))).toEqual(["in 2 days", "in 5 days", "in 6 days"]);
  expect(titles(await call("GET", "/api/shares?expiring_within=3"))).toEqual(["in 2 days"]);
  expect(titles(await call("GET", "/api/shares?expiring_within=1"))).toEqual([]);
  expect(titles(await call("GET", "/api/shares?expiring_within=3650"))).toEqual(["in 2 days", "in 20 days", "in 5 days", "in 6 days"]);
  expect((await call("GET", "/api/shares")).json.pagination.total).toBe(5);
});

test("api refuses bad values", async () => {
  for (const value of ["0", "3651", "-1", "1.5", "7d", "", "%20", "1e2", "99999999999999999999", "NaN"]) {
    const r = await call("GET", `/api/shares?expiring_within=${value}`);
    expect([value, r.status, r.json?.error?.code]).toEqual([value, 400, "invalid_arg"]);
  }
});

test("api combines and counts", async () => {
  const blue = await call("GET", "/api/shares?expiring_within=7&metadata.team=blue");
  expect(titles(blue)).toEqual(["in 2 days", "in 6 days"]);
  expect(blue.json.pagination.total).toBe(2);
  expect(titles(await call("GET", "/api/shares?expiring_within=7&public=true"))).toEqual(["in 5 days"]);
  const first = await call("GET", "/api/shares?expiring_within=7&pageSize=2&page=1&sortBy=created_at");
  const second = await call("GET", "/api/shares?expiring_within=7&pageSize=2&page=2&sortBy=created_at");
  expect(first.json.pagination).toMatchObject({ total: 3, total_pages: 2, page_size: 2 });
  expect([...titles(first), ...titles(second)].sort()).toEqual(["in 2 days", "in 5 days", "in 6 days"]);
});

test("api respects token scope", async () => {
  // A publisher token sees only the Shares it created.
  const publisher = await mintToken("probe publisher");
  await localSql(`UPDATE tokens SET role = 'publisher' WHERE name = 'probe publisher'`);
  const mine = api(publisher);
  expect((await mine("GET", "/api/shares?expiring_within=7")).json).toMatchObject({ data: [], pagination: { total: 0 } });
  await share("a publisher's", { expires_at: Date.now() + DAY }, mine);
  expect(titles(await mine("GET", "/api/shares?expiring_within=7"))).toEqual(["a publisher's"]);
  await mine("DELETE", `/api/shares/${slugs["a publisher's"]}`);
  await localSql(`UPDATE shares SET deleted_at = ${Date.now()} WHERE slug = '${slugs["a publisher's"]}'`);
});

const cli = (...args: string[]) => {
  const home = mkdtempSync(join(tmpdir(), "htmlgate-probe-"));
  return runCli(home, { HOME: home, XDG_CONFIG_HOME: home, HTMLGATE_URL: base, HTMLGATE_TOKEN: token }, args);
};

test("cli lists", async () => {
  const r = await cli("list", "--expiring", "7");
  expect(r.code).toBe(0);
  expect(r.out.map((d: { title: string }) => d.title).sort()).toEqual(["in 2 days", "in 5 days", "in 6 days"]);
  const both = await cli("list", "--expiring", "7", "--metadata", "team=blue", "-n", "1");
  expect(both.out).toHaveLength(1);
  expect((await cli("--help")).stdout).toContain("--expiring");
});

test("cli refuses bad values", async () => {
  for (const value of ["0", "3651", "1.5", "7d", "", "soon"]) {
    const r = await cli("list", `--expiring=${value}`);
    expect([value, r.code, r.err?.code]).toEqual([value, 7, "invalid_arg"]);
  }
});
