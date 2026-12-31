// What a revoked token can learn from a write that fails, and what someone signed in can still do while revoke-all runs.
// That a dead token changes nothing, whenever it dies, is a property of test/past-bugs.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { revokeTokenStatements } from "../scripts/token.mjs";
import type { Env } from "../src/config";
import { newToken, randomHex, sha256Hex } from "../src/ids";
import { fakeEnv } from "./fake-env";
import { accessJwt, AUTHOR, held, inProcess, type InProcess, PAGE } from "./instance";
import { full } from "./model-world";

const share = async (on: InProcess) => (await on.api("POST", "/api/shares", { html: PAGE, title: "kept" })).json.slug as string;

/** A token of its own, the ways it can be revoked in the middle of a write, and a write with it. */
async function freshToken(on: InProcess) {
  const token = newToken();
  const id = randomHex(6);
  await on.store.createToken(id, AUTHOR, "in-flight", await sha256Hex(token), Date.now(), Date.now());
  return {
    revoke: () => on.store.revokeToken(AUTHOR, id, full(id), Date.now()),
    /** Revokes it inside its own lookup: the request is let in, and the token is dead before any route runs. */
    revokeOnceLetIn() {
      on.fake.hooks.between = (n, sql) => {
        if (n !== 1 || !sql.startsWith("UPDATE tokens AS k SET last_used_at")) return;
        on.fake.sqlite.prepare("UPDATE tokens SET revoked_at = ? WHERE id = ?").run(Date.now(), id);
        on.fake.hooks.between = undefined;
      };
    },
    put: async (slug: string) => (await on.call(`/api/shares/${slug}`, {
      method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ html: "<p>late</p>" }),
    })).status,
  };
}

test.each<[string, number, { [K in keyof Env]?: Env[K] | undefined }, string?]>([
  ["over its rate limit", 429, { WRITE_LIMIT: { limit: async () => ({ success: false }) } }],
  ["without a write limit", 503, { WRITE_LIMIT: undefined }],
  ["whose rate limit check fails", 500, { WRITE_LIMIT: { limit: async () => { throw new Error("limiter down"); } } }],
  ["with room for one small page only", 507, { STORAGE_LIMIT_BYTES: "30000" }],
  ["on a malformed path", 404, {}, "bad"],
])("a write %s answers %i to a live token and 401 to a revoked one", async (_, status, env, path) => {
  const on = await inProcess();
  const slug = path ?? await share(on);
  Object.assign(on.env, env);
  expect(await (await freshToken(on)).put(slug)).toBe(status);
  const t = await freshToken(on);
  t.revokeOnceLetIn();
  expect(await t.put(slug)).toBe(401);
});

test("an upload that fails after its token was revoked answers 401 too", async () => {
  const on = await inProcess();
  const slug = await share(on);
  const t = await freshToken(on);
  let during: () => Promise<unknown> = async () => {};
  on.env.BODIES = { ...on.fake.bucket, put: async () => { await during(); throw new Error("bucket unavailable"); } };
  expect(await t.put(slug), "a live token hears of the failure").toBe(500);
  during = t.revoke;
  expect(await t.put(slug)).toBe(401);
});

test("when the token cannot be checked again, a Share that exists and one that does not answer the same 503", async () => {
  const on = await inProcess();
  for (const slug of [await share(on), "Missing00000"]) {
    const t = await freshToken(on);
    t.revokeOnceLetIn();
    on.fake.hooks.failFirst = (sql) => sql.startsWith("SELECT 1 AS live WHERE");
    expect(await t.put(slug), slug).toBe(503);
    on.fake.hooks.failFirst = undefined;
  }
});

describe("token creation against revoke-all", () => {
  /** revoke-all's token step, exactly as scripts/token.mjs sends it to D1. */
  const statements = () => revokeTokenStatements(Date.now()) as string[];
  const run = async (on: { fake: Pick<InProcess["fake"], "db"> }, some = statements()) => { for (const sql of some) await on.fake.db.prepare(sql).run(); };
  const live = (on: InProcess) => on.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM tokens WHERE revoked_at IS NULL").n;
  const now = () => Math.floor(Date.now() / 1000);
  /** Sends the token page's form from an Access sign-in issued at `iat` (seconds, or null for one that does not say). */
  async function mint(on: InProcess, iat: number | null, form: RequestInit = { body: "name=late" }) {
    const headers = { "cf-access-jwt-assertion": await accessJwt(AUTHOR, { iat }), "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" };
    const res = await on.call("/tokens/new", { method: "POST", headers, ...form });
    return { status: res.status, token: /<code id="new-token">(hg_[A-Za-z0-9]{40})<\/code>/.exec(await res.text())?.[1] };
  }

  test.each([0, 1, 2, 3])("a form held open that lands after %i of its three statements leaves no live token", async (k) => {
    const on = await inProcess();
    const all = statements();
    expect(all).toHaveLength(3);
    const made = await mint(on, now(), held("name=late", () => run(on, all.slice(0, k))));
    await run(on, all.slice(k));
    expect(live(on)).toBe(0);
    if (k >= 2) expect(made).toEqual({ status: 403, token: undefined });
  });

  test("a sign-in without an issue time gets no token, before any revoke-all and after one", async () => {
    const on = await inProcess();
    expect(await mint(on, null)).toEqual({ status: 403, token: undefined });
    await run(on);
    expect(await mint(on, null)).toEqual({ status: 403, token: undefined });
    expect(live(on)).toBe(0);
  });

  test("the Author signing in again after it makes a working token", async () => {
    const on = await inProcess();
    await run(on);
    const { status, token } = await mint(on, now() + 2);
    expect(status).toBe(200);
    expect((await on.call("/api/shares", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  test("on a database older than the revocation record it makes the migration's own table, and revokes every token", async () => {
    const fake = fakeEnv({ through: "0008_trash_nonce.sql" });
    fake.sqlite.prepare("INSERT INTO tokens (id, author, name, digest, created_at) VALUES ('aaaaaaaaaaaa', ?, 'old', 'd', 1)").run(AUTHOR);
    await run({ fake });
    expect(fake.one("SELECT (SELECT COUNT(*) FROM tokens WHERE revoked_at IS NULL) AS live, (SELECT COUNT(*) FROM revocations) AS revocations")).toEqual({ live: 0, revocations: 1 });
    expect(readFileSync("migrations/0009_revocations.sql", "utf8")).toContain(`\n${statements()[0]};\n`);
  });
});
