// What each kind of limited token may do. How one is narrowed offline is test/capability-tokens.test.ts.
import { beforeAll, expect, test } from "vitest";
import { attenuateCapability } from "../packages/cli/src/capability";
import { mintCapabilityRoot } from "../src/capability";
import { newToken, sha256Hex } from "../src/ids";
import { AUTHOR, held, inProcess, type InProcess, PAGE } from "./instance";

const DAY = 86_400_000;
let inst: InProcess;
beforeAll(async () => { inst = await inProcess({ EXPIRY_DAYS: "0" }); });

async function limited(scope: Parameters<InProcess["store"]["createToken"]>[6]): Promise<string> {
  const token = newToken();
  const digest = await sha256Hex(token);
  await inst.store.createToken(digest.slice(0, 12), AUTHOR, "limited", digest, Date.now(), Date.now(), scope);
  return token;
}
/** The Publisher API with this token instead of the Author's full one. */
const as = (token: string) => (method: string, path: string, body?: unknown) => inst.api(method, path, body, { authorization: `Bearer ${token}` });
/** Sends each request with the token, and expects its status. */
async function answers(token: string, expected: [status: number, method: string, path: string, body?: object][]): Promise<void> {
  for (const [status, method, path, body] of expected) expect((await as(token)(method, path, body)).status, `${method} ${path} ${JSON.stringify(body)}`).toBe(status);
}
/** The path of a new Share. */
const publish = async (title: string, token = inst.token) => `/api/shares/${(await as(token)("POST", "/api/shares", { html: PAGE, title })).json.slug}`;
const slugOf = (path: string) => path.split("/").at(-1)!;
async function listed(token: string): Promise<string[]> {
  const { data, pagination } = (await as(token)("GET", "/api/shares")).json;
  expect(pagination.total).toBe(data.length);
  return data.map((share: { slug: string }) => `/api/shares/${share.slug}`);
}
const form = (fields: Record<string, string>) => inst.call("/tokens", {
  as: AUTHOR, method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString(),
});

test("a publisher lists and changes what it published, but opens, deletes and shares nothing, and is told no reader's address", async () => {
  const token = await limited({ role: "publisher" });
  const [mine, other] = [await publish("mine", token), await publish("other")];
  await answers(token, [
    [200, "PUT", mine, { html: "<p>2" }], [200, "PATCH", mine, { title: "renamed" }], [200, "PATCH", `${mine}/settings`, { tags: { env: "ci" } }],
    [403, "POST", `${mine}/visibility`, { public: true }], [403, "PATCH", `${mine}/settings`, { visibility: "public" }], [403, "PATCH", `${mine}/settings`, { emails: ["a@example.com"] }],
    [403, "DELETE", mine], [403, "GET", "/api/tokens"],
    // Another token's Share answers as one that does not exist.
    [404, "GET", other], [404, "PUT", other, { html: "<p>2" }], [404, "PATCH", other, { title: "taken" }], [404, "PATCH", `${other}/settings`, { tags: { env: "ci" } }], [404, "GET", `${other}/versions`],
  ]);
  expect(await listed(token)).toEqual([mine]);
  expect((await inst.api("PATCH", `${mine}/settings`, { visibility: "restricted", emails: ["reader@example.com"] })).status).toBe(200);
  expect((await as(token)("GET", `${mine}/settings`)).json).toMatchObject({ visibility: "restricted", emails: [] });
});

test("a slug writer changes its one Share, and cannot tell another from one that does not exist", async () => {
  const mine = await publish("pinned");
  const token = await limited({ role: "slug_writer", shareSlug: slugOf(mine) });
  await answers(token, [
    [200, "GET", mine], [200, "PUT", mine, { html: "<p>2" }], [200, "PATCH", mine, { title: "renamed" }],
    [403, "DELETE", mine], [403, "POST", `${mine}/visibility`, { public: true }], [403, "POST", "/api/shares", { html: PAGE, title: "new" }],
    ...[await publish("other"), "/api/shares/NoSuchSlug01"].flatMap((path): Parameters<typeof answers>[1] =>
      [[404, "GET", path], [404, "PUT", path, { html: "<p>2" }], [404, "DELETE", path], [404, "POST", `${path}/visibility`, { public: true }]]),
  ]);
  expect(await listed(token)).toEqual([mine]);
});

const changes = (status: number, path: string): Parameters<typeof answers>[1] =>
  [[status, "PUT", path, { html: "<p>2" }], [status, "PATCH", path, { title: "changed" }], [status, "PATCH", `${path}/settings`, { tags: { env: "public" } }]];

test("a token that may not write Public Shares cannot change one, even one that was opened while its body arrived", async () => {
  const path = await publish("fence");
  const scope = { role: "slug_writer" as const, shareSlug: slugOf(path) };
  const token = await limited({ ...scope, allowPublicWrite: false });
  const open = () => inst.api("POST", `${path}/visibility`, { public: true });
  const late = await inst.call(path, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...held({ html: "<p>late" }, open) });
  expect(late.status).toBe(403);
  await answers(token, changes(403, path));
  expect((await inst.api("GET", path)).json).toMatchObject({ public: true, title: "fence", latest_version: 1 });
  await answers(await limited({ ...scope, allowPublicWrite: true }), changes(200, path));
});

test("a full token that may not write Public Shares can close one, and never open one: it could replace it in between", async () => {
  const token = /<code id="new-token">(hg_[A-Za-z0-9]{40})<\/code>/.exec(await (await form({ name: "no public", role: "full", allow_public_write: "0" })).text())![1]!;
  const path = await publish("closed by it");
  expect((await inst.api("POST", `${path}/visibility`, { public: true })).status).toBe(200);
  await answers(token, [
    ...changes(403, path), [200, "PATCH", `${path}/settings`, { visibility: "gated" }],
    [403, "POST", `${path}/visibility`, { public: true }], [403, "PATCH", `${path}/settings`, { visibility: "public" }],
  ]);
  expect((await inst.api("GET", path)).json.public).toBe(false);
});

test("a capability reads what it may write, also when only its root names the Share", async () => {
  const path = await publish("pinned");
  const root = await mintCapabilityRoot("feed0000cafe");
  await inst.store.createToken("feed0000cafe", AUTHOR, "pinned root", root.digest, Date.now(), Date.now(), { role: "slug_writer", shareSlug: slugOf(path), publicKey: root.publicKey });
  await answers(attenuateCapability(root.token, { maxExpiryDays: 1, bearer: true }), [[200, "PATCH", path, { title: "written" }], [200, "GET", path]]);
});

test("an expired token reads nothing, and a ceiling in days holds for all that a token publishes", async () => {
  await answers(await limited({ role: "full", expiresAt: Date.now() - 10_000 }), [[401, "GET", "/api/shares"]]);
  const token = await limited({ role: "publisher", maxExpiryDays: 5 });
  const made = await as(token)("POST", "/api/shares", { html: PAGE, title: "bounded" });
  expect(Math.abs(made.json.expires_at - (Date.now() + 5 * DAY))).toBeLessThan(5_000);
  await answers(token, [null, Date.now() + 10 * DAY].map((expires_at) => [400, "POST", "/api/shares", { html: PAGE, title: "longer", expires_at }]));
});

// Before 0.6.0 a token was its digest and had no limits.
test("a release that knows no limits finds a full token, and no limited one", async () => {
  const found = async (token: string) => inst.fake.rows("SELECT id FROM tokens WHERE digest = ? AND revoked_at IS NULL", await sha256Hex(token)).length;
  expect(await found(await limited({ role: "full" }))).toBe(1);
  const shareSlug = slugOf(await publish("pinned"));
  for (const scope of [{ role: "publisher" }, { role: "slug_writer", shareSlug }, { role: "full", expiresAt: Date.now() + DAY }, { role: "full", maxExpiryDays: 5 }, { role: "full", allowPublicWrite: false }] as const) {
    const token = await limited(scope);
    expect([await found(token), (await as(token)("GET", "/api/shares")).status], JSON.stringify(scope)).toEqual([0, 200]);
  }
});

test("the token page refuses a scope that makes no sense, and gives the form back as it was filled: sent again, it never asks for more", async () => {
  const tokens = () => inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM tokens").n;
  const before = tokens();
  const nonsense: Record<string, string>[] = [
    { role: "admin" }, { role: "slug_writer" }, { role: "slug_writer", share_slug: "not-12-chars" }, { role: "publisher", share_slug: "AAAAAAAAAAAA" }, { max_expiry_days: "0" }, { allow_public_write: "2" },
  ];
  for (const scope of nonsense) expect((await form({ name: "x", ...scope })).status, JSON.stringify(scope)).toBe(400);
  const asked = { name: 'ci "main"', role: "publisher", share_slug: "", expires_in: "7days", max_expiry_days: "5", allow_public_write: "0", attenuatable: "1" };
  const res = await form(asked);
  expect([res.status, tokens()]).toEqual([400, before]);
  const html = /<form method="post" action="\/tokens"[^]*?<\/form>/.exec(await res.text())![0];
  const again: Record<string, string> = {};
  for (const [input] of html.matchAll(/<input [^>]*>/g)) {
    const of = (attribute: string) => new RegExp(` ${attribute}="([^"]*)"`).exec(input)?.[1];
    if (of("type") !== "checkbox" || / checked/.test(input)) again[of("name")!] = (of("value") ?? "").replaceAll("&quot;", '"');
  }
  for (const [, name, options] of html.matchAll(/<select [^>]*name="(\w+)"[^>]*>([^]*?)<\/select>/g)) {
    again[name!] = (/value="(\w+)" selected/.exec(options!) ?? /value="(\w+)"/.exec(options!))![1]!;
  }
  expect(again).toEqual(asked);
  expect(html).toContain('<details class="token-scope" open>');
});
