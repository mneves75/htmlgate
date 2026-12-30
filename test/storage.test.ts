// Share bodies live in R2 (issue #14, revised): one object per Version under a key that is never reused,
// pruned objects really go, concurrent publishes never overwrite each other, and soft delete keeps bodies.
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { settings, startInstance, type Instance } from "./instance";
import { api, mintToken, page } from "./helpers";

let inst: Instance;
let call: ReturnType<typeof api>;

const objectCount = (of = inst) => of.objects();

/** Polls until the bucket reaches a count; R2 deletes run after the response. */
async function untilObjects(count: number, ms = 10_000, of = inst) {
  const end = Date.now() + ms;
  while (objectCount(of) !== count && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

beforeAll(async () => {
  inst = await startInstance(settings(inject("teamUrl")));
  call = api(await mintToken("storage", inst.base), inst.base);
});
afterAll(() => inst?.stop());

describe("bodies in R2", () => {
  test("each Version is one object; past 20 Versions the pruned objects are deleted from the bucket", async () => {
    const start = objectCount();
    const { json: d } = await call("POST", "/api/shares", { html: page("v1"), title: "t" });
    for (let i = 2; i <= 25; i++) expect((await call("PUT", `/api/shares/${d.slug}`, { html: page("v" + i) })).status).toBe(200);
    await untilObjects(start + 20);
    expect(objectCount()).toBe(start + 20);
    expect((await call("GET", `/api/shares/${d.slug}/versions/6`)).json.html).toBe(page("v6"));
    expect((await call("GET", `/api/shares/${d.slug}/versions/5`)).status).toBe(404);
  });

  test("concurrent publishes to one Share each become their own Version; none overwrites another", async () => {
    const { json: d } = await call("POST", "/api/shares", { html: page("base"), title: "t" });
    const bodies = Array.from({ length: 6 }, (_, i) => page("parallel " + i));
    const results = await Promise.all(bodies.map((html) => call("PUT", `/api/shares/${d.slug}`, { html })));
    expect(results.map((r) => r.status)).toEqual(bodies.map(() => 200));
    const kept = (await call("GET", `/api/shares/${d.slug}/versions`)).json.data.map((v: any) => v.n);
    expect(kept.sort((a: number, b: number) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const read = await Promise.all(kept.filter((n: number) => n > 1).map(async (n: number) => (await call("GET", `/api/shares/${d.slug}/versions/${n}`)).json.html));
    expect(read.sort()).toEqual([...bodies].sort());
  });

  test("Versions written while their Share is deleted leave no ledger row and no body that no Version names", async () => {
    const { json: d } = await call("POST", "/api/shares", { html: page("base"), title: "t" });
    const answers = await Promise.all([call("DELETE", `/api/shares/${d.slug}`), ...Array.from({ length: 4 }, (_, i) => call("PUT", `/api/shares/${d.slug}`, { html: page("late " + i) }))]);
    for (const r of answers) expect([200, 204, 404]).toContain(r.status);
    await inst.settled();
    expect(await inst.sql("SELECT body_key FROM trash")).toEqual([]);
    const [kept] = await inst.sql("SELECT COUNT(*) AS n FROM versions");
    expect(objectCount()).toBe(kept!.n);
  });

  test("a soft-deleted Share keeps its bodies in the bucket", async () => {
    const { json: d } = await call("POST", "/api/shares", { html: page("keep"), title: "t" });
    const before = objectCount();
    expect((await call("DELETE", `/api/shares/${d.slug}`)).status).toBe(204);
    await inst.settled();
    expect(objectCount()).toBe(before);
  });

  test("a publish refused for want of room leaves no object in the bucket: its upload is ledgered, then deleted", async () => {
    const small = await startInstance(settings(inject("teamUrl"), { STORAGE_LIMIT_BYTES: String(2_500_000) }));
    try {
      const c = api(await mintToken("full", small.base), small.base);
      const big = page("z".repeat(1_000_000));
      expect((await c("POST", "/api/shares", { html: big, title: "a" })).status).toBe(201);
      expect((await c("POST", "/api/shares", { html: big, title: "b" })).status).toBe(201);
      const stored = objectCount(small);
      for (let i = 0; i < 3; i++) {
        expect((await c("POST", "/api/shares", { html: big, title: "refused" })).status).toBe(507);
        // Room is reserved before the upload, so a refused publish never puts a body in the bucket at all.
        expect(objectCount(small)).toBe(stored);
      }
      expect(await small.sql("SELECT (SELECT COUNT(*) FROM shares) AS shares, (SELECT COUNT(*) FROM versions) AS versions")).toEqual([{ shares: 2, versions: 2 }]);
    } finally {
      await small.stop();
    }
  });
});
