// Share bodies live in R2 (issue #14, revised): one object per Version under a key that is never reused,
// pruned objects really go, concurrent publishes never overwrite each other, and soft delete keeps bodies.
import { beforeEach, expect, test } from "vitest";
import { inProcess, type InProcess, page } from "./instance";

let i: InProcess;
let slug: string;
beforeEach(async () => {
  i = await inProcess();
  slug = (await i.api("POST", "/api/shares", { html: page("v1"), title: "t" })).json.slug;
});
const put = (html: string) => i.api("PUT", `/api/shares/${slug}`, { html: page(html) });
const version = (n: number) => i.api("GET", `/api/shares/${slug}/versions/${n}`);

test("each Version is one object; past 20 Versions the pruned objects are deleted from the bucket", async () => {
  for (let n = 2; n <= 25; n++) expect((await put(`v${n}`)).status).toBe(200);
  expect(i.fake.objects.size).toBe(20);
  expect((await version(6)).json.html).toBe(page("v6"));
  expect((await version(5)).status).toBe(404);
});

test("concurrent publishes to one Share each become their own Version; none overwrites another", async () => {
  const texts = Array.from({ length: 6 }, (_, k) => `parallel ${k}`);
  expect((await Promise.all(texts.map(put))).map((r) => r.status)).toEqual(texts.map(() => 200));
  const read = await Promise.all([2, 3, 4, 5, 6, 7].map(async (n) => (await version(n)).json.html));
  expect(read.sort()).toEqual(texts.map(page));
});

test("Versions written while their Share is deleted leave no ledger row and no body that no Version names", async () => {
  const answers = await Promise.all([i.api("DELETE", `/api/shares/${slug}`), ...[1, 2, 3, 4].map((k) => put(`late ${k}`))]);
  for (const r of answers) expect([200, 204, 404]).toContain(r.status);
  expect(i.fake.rows("SELECT body_key FROM trash")).toEqual([]);
  expect(i.fake.objects.size).toBe(i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM versions").n);
});

test("a soft-deleted Share keeps its bodies in the bucket", async () => {
  expect((await i.api("DELETE", `/api/shares/${slug}`)).status).toBe(204);
  expect(i.fake.objects.size).toBe(1);
});
