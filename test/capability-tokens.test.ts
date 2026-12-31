// A token its holder can narrow offline (hgcap1…): the token page makes one, the CLI narrows it and signs each request
// with it, and the Instance checks every link.
import { generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, expect, test } from "vitest";
import { attenuateCapability, sealCapabilityPop } from "../packages/cli/src/capability";
import { api, asPerson, base, htmlgate, localSql, page } from "./helpers";
import { AUTHOR } from "./instance";
import { tempDir } from "./run-cli";

const DAY = 86_400_000;
const FORM = { origin: base, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" };
const pack = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const unpack = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());

async function mint(fields: Record<string, string> = {}): Promise<{ token: string; id: string }> {
  const res = await fetch(`${base}/tokens/new`, await asPerson(AUTHOR, { method: "POST", headers: FORM, body: new URLSearchParams({ name: "root", attenuatable: "1", ...fields }).toString() }));
  const html = await res.text();
  expect(res.status, html).toBe(200);
  // Nothing runs on the page that shows a token.
  expect([res.headers.get("content-security-policy"), html.includes("<script")]).toEqual([expect.stringContaining("default-src 'none'"), false]);
  const token = /<code id="new-token">(hgcap1d\.[^<]+)<\/code>/.exec(html)![1]!;
  return { token, id: unpack(token.slice("hgcap1d.".length)).id };
}
/** The API as the CLI calls it: each request signed on its own. */
const signed = (token: string) => (method: string, path: string, body?: unknown) => api(sealCapabilityPop(token, method, path))(method, path, body);
async function publish(token: string): Promise<string> {
  const made = await signed(token)("POST", "/api/shares", { html: page("made"), title: "Made" });
  expect(made.status).toBe(201);
  return made.json.slug;
}

let root: string, publisher: string, share: string;
beforeAll(async () => {
  root = (await mint()).token;
  share = await publish(root);
  publisher = attenuateCapability(root, { role: "publisher", exp: Date.now() + 7 * DAY });
});

test("the key itself is refused, a signature is good for its own request only, and neither counts as a use", async () => {
  const { token, id } = await mint();
  const raw = await api(token)("GET", "/api/shares");
  expect([raw.status, raw.json.error.message]).toEqual([401, expect.stringContaining("Refusing raw delegatable capability key")]);
  const proof = sealCapabilityPop(token, "GET", "/api/shares");
  const seal = Buffer.from(proof.split(".")[4]!, "base64url");
  seal[0]! ^= 0xff;
  expect((await api([...proof.split(".").slice(0, 4), seal.toString("base64url")].join("."))("GET", "/api/shares")).status).toBe(401);
  expect((await api(proof)("GET", "/api/tokens")).status).toBe(401);
  expect(await localSql(`SELECT last_used_at FROM tokens WHERE id = '${id}'`)).toEqual([{ last_used_at: null }]);
  const list = await signed(token)("GET", "/api/tokens");
  expect(list.json.data.find((t: { id: string }) => t.id === id).attenuatable).toBe(true);
});

test("the CLI narrows it twice, offline: the last one changes its one Share and no more, and is never printed", async () => {
  const dir = tempDir("narrow");
  const cli = (args: string[], input?: string, token?: string) => htmlgate(dir, { HOME: dir, HTMLGATE_URL: base, ...(token ? { HTMLGATE_TOKEN: token } : {}) }, args, input);
  const first = await cli(["tokens", "attenuate", "--token", "-", "--role", "publisher", "--expires", "7d"], root);
  expect([first.code, first.out.kind, first.out.token]).toEqual([0, "delegatable", expect.stringMatching(/^hgcap1d\./)]);
  const inArgs = await cli(["tokens", "attenuate", "--token", root, "--role", "publisher"]);
  expect([inArgs.code, inArgs.stdout], "a token in the arguments, which other programs can read").toEqual([7, ""]);

  const last = await cli(["token", "attenuate", "--token", "-", "--role", "slug_writer", "--slug", share, "--expires", "1h", "--bearer"], first.out.token);
  expect([last.code, last.out.kind, last.out.token]).toEqual([0, "bearer", expect.stringMatching(/^hgcap1b\./)]);
  expect((await cli(["update", share, "--title", "Renamed"], "", last.out.token)).code).toBe(0);
  const list = await cli(["list"], "", last.out.token);
  expect(list.out.map((s: { slug: string; title: string }) => [s.slug, s.title])).toEqual([[share, "Renamed"]]);
  expect((await api(last.out.token)("POST", "/api/shares", { html: page("no"), title: "No" })).status).toBe(403);
  const misused = await cli(["tokens", "revoke", last.out.token], "", last.out.token);
  expect([misused.stdout + misused.stderr]).toEqual([expect.stringContaining("hgcap1…")]);
  expect(misused.stdout + misused.stderr).not.toContain(last.out.token);
});

test("a chain that was cut short, widened or signed by someone else is refused", async () => {
  const read = async (token: string) => (await api(token)("GET", `/api/shares/${share}`)).status;
  const writer = attenuateCapability(publisher, { role: "slug_writer", slug: share, bearer: true });
  expect(await read(writer)).toBe(200);
  const [, id, chain, seal] = writer.split(".");
  expect(await read(`hgcap1b.${id}.${pack(unpack(chain!).slice(0, 1))}.${seal}`), "without its last link").toBe(401);
  for (const wider of [{ role: "full" }, { exp: Date.now() + 30 * DAY }, { allowPublicWrite: true }] as const) {
    expect(await read(attenuateCapability(publisher, { ...wider, bearer: true })), Object.keys(wider)[0]).toBe(401);
  }
  // A key of the attacker's own, in a link that the root never signed.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const forged = pack([{ d: pack({ pk: publicKey.export({ format: "jwk" }).x, role: "slug_writer", slug: share }), s: Buffer.alloc(64, 7).toString("base64url") }]);
  const sealed = sign(null, Buffer.from(`htmlgate-bearer-v1\n${id}\n${forged}`), privateKey).toString("base64url");
  expect(await read(`hgcap1b.${id}.${forged}.${sealed}`)).toBe(401);
});

test("one narrowed from a publisher stays with the Shares its root published", async () => {
  const other = await publish((await mint()).token);
  for (const from of [publisher, (await mint({ role: "publisher" })).token]) {
    const writer = api(attenuateCapability(from, { role: "slug_writer", slug: other, bearer: true }));
    expect((await writer("GET", `/api/shares/${other}`)).status).toBe(404);
    expect((await writer("PATCH", `/api/shares/${other}`, { title: "taken" })).status).toBe(404);
  }
});

test("revoking the root ends every token made from it, at once", async () => {
  const { token, id } = await mint();
  const path = `/api/shares/${await publish(token)}`;
  const [bearer, child] = [attenuateCapability(token, { role: "publisher", bearer: true }), attenuateCapability(token, { role: "publisher" })];
  const statuses = async () => [(await api(bearer)("GET", path)).status, (await signed(child)("GET", path)).status];
  expect(await statuses()).toEqual([200, 200]);
  expect((await fetch(`${base}/tokens/${id}/revoke`, await asPerson(AUTHOR, { method: "POST", headers: FORM, redirect: "manual" }))).status).toBe(303);
  expect(await statuses()).toEqual([401, 401]);
});
