// Publishing under a name of one's own (PUT /api/shares/by-key/:key), and If-Match, which refuses to write over anything but the
// Version its writer last saw. A race for that Version: test/store-races.test.ts.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { attenuateCapability } from "../packages/cli/src/capability";
import { mintCapabilityRoot } from "../src/capability";
import { sha256Hex } from "../src/ids";
import { base, htmlgate, mintToken } from "./helpers";
import { AUTHOR, inProcess, PAGE } from "./instance";
import { tempDir } from "./run-cli";

const KEY = "/api/shares/by-key/nightly-report";
const OTHER_SHARE = "AAAAAAAAAAAA";

test("a key has one live Share: two first publishes make one, later ones update it, and another follows one that was deleted or ended", async () => {
  const { api, fake } = await inProcess();
  const publish = (html: string) => api("PUT", KEY, { html, title: "t" });
  const [a, b] = await Promise.all([publish("a"), publish("b")]);
  expect([a.status, b.status].sort()).toEqual([200, 201]);
  expect(b.json.slug).toBe(a.json.slug);
  expect((await publish("c")).json).toMatchObject({ slug: a.json.slug, latest_version: 3 });
  const slugs = [a.json.slug];
  for (const end of ["deleted_at = 1", "expires_at = 1"]) {
    fake.sqlite.exec(`UPDATE shares SET ${end} WHERE slug = '${slugs.at(-1)}'`);
    const next = await publish("d");
    expect(next).toMatchObject({ status: 201, json: { latest_version: 1 } });
    slugs.push(next.json.slug);
  }
  expect(new Set(slugs).size).toBe(3);
});

test("If-Match takes the slug and the Version that are live; anything else changes nothing and is told what is", async () => {
  const { api, fake, store } = await inProcess();
  const { slug } = (await api("PUT", KEY, { html: PAGE, title: "t" })).json;
  const share = `/api/shares/${slug}`;
  await api("PUT", share, { html: PAGE });
  expect((await api("GET", share)).headers.get("etag")).toBe(`"${slug}-v2"`);
  // By its key alone nobody knows which Share a bare Version is of: the one before it may have had the same number.
  for (const [path, tag] of [[share, `"${slug}-v1"`], [share, `W/"${slug}-v2"`], [share, `"${OTHER_SHARE}-v2"`], [KEY, `W/"${slug}-v2"`], [KEY, `"${OTHER_SHARE}-v2"`], [KEY, '"v2"']] as const) {
    const r = await api("PUT", path, { html: PAGE }, { "if-match": tag });
    expect([r.status, r.json.error], `${path} ${tag}`).toEqual([412, expect.objectContaining({ code: "precondition_failed", current_slug: slug, current_version: 2 })]);
  }
  await store.emptyTrash();
  expect(fake.objects.size).toBe(2);
  expect((await api("PUT", share, { html: PAGE }, { "if-match": '"v2"' })).json.latest_version).toBe(3);
  expect((await api("PUT", KEY, { html: PAGE }, { "if-match": `"${slug}-v3"` })).json.latest_version).toBe(4);
  // A key without a Share matches nothing, and makes none.
  expect((await api("PUT", "/api/shares/by-key/never-created", { html: PAGE, title: "t" }, { "if-match": "*" })).status).toBe(412);
  expect(fake.one("SELECT COUNT(*) AS n FROM shares")).toEqual({ n: 1 });
});

test("another Publisher, or a token for one other Share, cannot take over a key, make one, or learn what it holds", async () => {
  const { api, store } = await inProcess();
  await api("PUT", KEY, { html: PAGE, title: "t" });
  const other = "hg_" + "K".repeat(40);
  await store.createToken("bbbbbbbbbbbb", AUTHOR, "other", await sha256Hex(other), Date.now(), Date.now(), { role: "publisher" });
  const root = await mintCapabilityRoot("beef0000cafe");
  await store.createToken("beef0000cafe", AUTHOR, "root", root.digest, Date.now(), Date.now(), { publicKey: root.publicKey });
  const pinned = attenuateCapability(root.token, { slug: OTHER_SHARE, bearer: true });
  for (const [bearer, path, tag] of [[other, KEY], [other, KEY, `"${OTHER_SHARE}-v9"`], [pinned, KEY, `"${OTHER_SHARE}-v9"`], [pinned, KEY, '"bogus-v9"'], [pinned, "/api/shares/by-key/fresh-key"]]) {
    const r = await api("PUT", path!, { html: PAGE, title: "t" }, { authorization: `Bearer ${bearer}`, ...(tag && { "if-match": tag }) });
    expect([r.status, Object.keys(r.json.error)], `${path} ${tag}`).toEqual([403, ["code", "message"]]);
  }
});

test("the CLI's --key and --if-match do the same, and a lost race has an exit code of its own", async () => {
  const dir = tempDir("htmlgate-keys-"), file = join(dir, "report.html");
  writeFileSync(file, "<h1>V1</h1>");
  const env = { HOME: dir, HTMLGATE_URL: base, HTMLGATE_TOKEN: await mintToken("keys") };
  const cli = (...args: string[]) => htmlgate(dir, env, args);
  const first = (await cli("publish", file, "--key", "daily.build", "--title", "Daily")).out as { slug: string; etag: string };
  expect(first).toMatchObject({ created: true, latest_version: 1, etag: `"${first.slug}-v1"` });
  expect((await cli("publish", file, "--key", "daily.build", "--if-match", first.etag)).out).toMatchObject({ slug: first.slug, created: false, latest_version: 2 });
  const stale = await cli("update", first.slug, "--file", file, "--if-match", "1");
  expect([stale.code, stale.err?.code]).toEqual([9, "precondition_failed"]);
  const noTarget = await cli("publish", file, "--if-match", first.etag);
  expect([noTarget.code, noTarget.err?.code]).toEqual([7, "invalid_arg"]);
});
