// What only the real runtime can show, on one Instance under `wrangler dev` (workerd, local D1 and R2): the bundle boots
// with its bindings, native inflate and R2 ranged reads serve zips other tools made, D1's own clock drives expiry and the
// hourly cleanup, and the Operator's token command writes a D1 the Worker reads. Everything else runs in process (instance.ts).
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { importTicketKey, sealTicket } from "../src/ticket";
import { writeFiles } from "./fixtures/write-files";
import { AUD, AUTHOR, VIEWER, TICKET_KEY, settings } from "./access";
import { accessJwt, api, mintToken, page } from "./helpers";
import { d1, startWorkerd, type Workerd } from "./wrangler";

const run = promisify(execFile);
const work = mkdtempSync(join(tmpdir(), "htmlgate-workerd-files-"));
let inst: Workerd;
let base: string;
let token: string;
beforeAll(async () => {
  inst = await startWorkerd(settings(inject("teamUrl"), { BODY_CACHE_ENABLED: "1", PRIMARY_DOMAIN: "app.example.com", CONTENT_DOMAIN: "content.example.com" }));
  base = inst.base;
  token = await mintToken("workerd", base);
});
afterAll(async () => {
  rmSync(work, { recursive: true, force: true });
  await inst?.stop();
});
const sql = async (command: string) => JSON.parse((await d1(inst.state, "execute", "htmlgate-dev", "--json", "--command", command)).stdout)[0].results as Record<string, unknown>[];

const tree = join(work, "site");
const big = Buffer.from(Uint8Array.from({ length: 3 * 1024 * 1024 }, (_, i) => (i * 2654435761) >>> 24)); // 3 MiB, incompressible
const FILES: Record<string, Buffer> = {
  "index.html": Buffer.from('<!doctype html><title>t</title><link rel="stylesheet" href="css/a.css">'),
  "css/a.css": Buffer.from("body{margin:0}\n".repeat(400)),
  "media/big.bin": big,
  "data/ção.json": Buffer.from('{"ok":1}'),
  "empty.txt": Buffer.alloc(0),
};
beforeAll(() => {
  writeFiles(tree, FILES);
});

async function publish(zip: Uint8Array, query = "title=T") {
  const res = await fetch(`${base}/api/shares?${query}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/zip" }, body: zip });
  return { status: res.status, json: (await res.json()) as any };
}
async function ticket(slug: string, n = 1, exp = Date.now() + 3600_000) {
  return sealTicket((await importTicketKey(TICKET_KEY))!, AUD, { slug, n, email: VIEWER, exp });
}

describe("zips other tools made, through workerd", () => {
  const makers: [string, (out: string) => void][] = [
    ["Info-ZIP", (out) => void execFileSync("zip", ["-r", "-q", out, "."], { cwd: tree })],
    ["ditto (Finder)", (out) => void execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", tree, out])],
    ["bsdtar, the folder", (out) => void execFileSync("bsdtar", ["-a", "-cf", out, "-C", join(tree, ".."), "site"])],
  ];
  test.each(process.platform === "darwin" ? makers : makers.slice(0, 1))("%s: every file is served, byte for byte, with a ticket and with no cookie, from the Share and from its clone", async (name, make) => {
    const out = join(work, name.replace(/\W+/g, "-") + ".zip");
    make(out);
    const r = await publish(new Uint8Array(readFileSync(out)));
    expect([name, r.status]).toEqual([name, 201]);
    const clone = await fetch(`${base}/api/shares/${r.json.slug}/clone`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect([name, clone.status]).toEqual([name, 201]);
    for (const slug of [r.json.slug, ((await clone.json()) as { slug: string }).slug]) {
      const t = await ticket(slug);
      for (const [p, data] of Object.entries(FILES)) {
        const res = await fetch(`${base}/f/${t}/${p.split("/").map(encodeURIComponent).join("/")}`);
        expect([name, p, res.status]).toEqual([name, p, 200]);
        expect(Buffer.from(await res.arrayBuffer()).equals(data), `${name} ${p}`).toBe(true);
      }
    }
  });
});

describe("expiry on D1's own clock, and the hourly cleanup", () => {
  test("a Share whose date passes is missing at once, and the cleanup deletes its Version", async () => {
    const call = api(token, base);
    const { slug } = (await call("POST", "/api/shares", { html: page("soon gone"), title: "gone" })).json;
    const keep = (await call("POST", "/api/shares", { html: page("kept"), title: "kept", expires_at: null })).json.slug;
    await sql(`UPDATE shares SET expires_at = ${Date.now() - 1000} WHERE slug = '${slug}'`);
    expect((await call("GET", `/api/shares/${slug}`)).status).toBe(404);
    expect((await call("GET", `/api/shares/${keep}`)).status).toBe(200);
    expect((await fetch(`${base}/__scheduled?cron=${encodeURIComponent("17 * * * *")}`)).status).toBe(200);
    expect(await sql(`SELECT slug FROM versions WHERE slug IN ('${slug}', '${keep}')`)).toEqual([{ slug: keep }]);
  });
});

test("a viewer page frames the Share from the content domain, with the BodyCache entrypoint exported", async () => {
  const { slug } = (await api(token, base)("POST", "/api/shares", { html: page("framed"), title: "framed" })).json;
  const view = await fetch(`${base}/s/${slug}`, { headers: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) } });
  expect(view.status).toBe(200);
  expect(view.headers.get("content-security-policy")).toContain("frame-src 'self' https://content.example.com");
  expect(await view.text()).toMatch(/src="https:\/\/content\.example\.com\/c\/[A-Za-z0-9_-]+\/raw"/);
});

describe("the token command", () => {
  const file = (name: string, body: unknown) => {
    const p = join(work, name);
    writeFileSync(p, JSON.stringify(body));
    return p;
  };

  test("creates a working token, lists it without the secret, and revokes it", async () => {
    const cfg = file("instance.json", { name: "local", authorEmail: AUTHOR, allowlist: [] });
    const tok = (...a: string[]) => run("node", ["scripts/token.mjs", ...a, "--config", cfg, "--local", "--persist-to", inst.state]);

    const { stdout } = await tok("create", "ci laptop");
    const token = stdout.trim();
    expect(token).toMatch(/^hg_[A-Za-z0-9]{40}$/);
    const use = () => fetch(`${inst.base}/api/shares`, { headers: { authorization: `Bearer ${token}` } });
    expect((await use()).status).toBe(200);

    const listed = (await tok("list")).stdout;
    expect(listed).toContain("ci laptop");
    expect(listed).not.toContain(token);
    const id = /^([0-9a-f]{12})/m.exec(listed)![1]!;
    expect((await tok("revoke", id)).stdout).toContain(`Token ${id} revoked.`);
    expect((await use()).status).toBe(401);
    expect((await tok("revoke", id)).stdout).toContain(`Token ${id} was already revoked.`);
    await expect(tok("revoke", "ffffffffffff")).rejects.toThrow(/No token ffffffffffff/);
  }, 120_000);

  test("list prints a stored name without its control or bidi characters, one line per token", async () => {
    const cfg = file("instance.json", { name: "local", authorEmail: AUTHOR, allowlist: [] });
    // A name stored with an OSC 52 clipboard write, a newline and a bidi override, as an older form allowed.
    const name = "'pub' || char(27) || ']52;c;UFdORUQ=' || char(7) || char(10) || 'forged' || char(8238) || 'x'";
    await sql(`INSERT INTO tokens (id, author, name, digest, created_at) VALUES ('0123456789ab', '${AUTHOR}', ${name}, 'x', 1)`);
    const listed = (await run("node", ["scripts/token.mjs", "list", "--config", cfg, "--local", "--persist-to", inst.state])).stdout;
    const line = listed.split("\n").find((l) => l.startsWith("0123456789ab"))!;
    expect(line).toContain("pub");
    expect(line).toContain("forged");
    expect(listed).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
  }, 120_000);

  test("a token issued to a different Author is refused, as if the Author changed", async () => {
    const cfg = file("other.json", { name: "local", authorEmail: "someone-else@example.com", allowlist: [] });
    const { stdout } = await run("node", ["scripts/token.mjs", "create", "foreign", "--config", cfg, "--local", "--persist-to", inst.state]);
    const r = await fetch(`${inst.base}/api/shares`, { headers: { authorization: `Bearer ${stdout.trim()}` } });
    expect(r.status).toBe(401);
  });

  // Last in this block but one: it revokes every token the tests above made.
  test("revoke-all ends every live token in one command", async () => {
    const cfg = file("instance.json", { name: "local", authorEmail: AUTHOR, allowlist: [] });
    const tok = (...a: string[]) => run("node", ["scripts/token.mjs", ...a, "--config", cfg, "--local", "--persist-to", inst.state]);
    const tokens = [(await tok("create", "laptop")).stdout.trim(), (await tok("create", "ci")).stdout.trim()];
    const use = (t: string) => fetch(`${inst.base}/api/shares`, { headers: { authorization: `Bearer ${t}` } });
    for (const t of tokens) expect((await use(t)).status).toBe(200);
    const { stdout } = await tok("revoke-all");
    expect(stdout).toMatch(/^Tokens: [0-9]+ revoked\.$/m);
    // Locally there is no deployed ticket key or Access application to touch, and the command says so.
    expect(stdout).toContain("--local");
    for (const t of tokens) expect((await use(t)).status).toBe(401);
    expect((await tok("list")).stdout).not.toMatch(/ live$/m);
  }, 120_000);

  test("refuses a name that could break out of the SQL", async () => {
    const cfg = file("instance2.json", { name: "local", authorEmail: AUTHOR, allowlist: [] });
    await expect(run("node", ["scripts/token.mjs", "create", "x'); DROP TABLE tokens; --", "--config", cfg, "--local", "--persist-to", work])).rejects.toThrow(/name/);
  });
});
