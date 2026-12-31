// The Operator's commands: setup's Access application, the instance file, and the token command. Decision: #15.
import { execFile } from "node:child_process";
import { createServer, type RequestListener } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { accessApp, checkDomain, checkSameAccount, deploymentUrls, gated, generatedConfig, instanceVars, isGateRedirect, listWorkers, parseSetupArgs, r2NotEnabled, readInstance, guestAccessApp, findGuestApp, verifyGuestApp, reconcileManagementAccessApp, robotsApp, verifyAccessApp, workerConfig, wranglerWho } from "../scripts/setup.mjs";
// @ts-expect-error plain JavaScript module
import { newTokenRow, readTokenArgs } from "../scripts/token.mjs";
import { AUTHOR, startInstance } from "./instance";

const run = promisify(execFile);
const servers: ReturnType<typeof createServer>[] = [];
afterAll(() => servers.forEach((server) => { server.closeAllConnections(); server.close(); }));
async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
// A check that never gives up fails by assertion ("hung") instead of hanging until the test timeout.
async function bounded<T>(check: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([check, new Promise<"hung">((r) => { timer = setTimeout(() => r("hung"), 5000); })]);
  } finally {
    clearTimeout(timer);
  }
}
const dir = mkdtempSync(join(tmpdir(), "htmlgate-op-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, body: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(body));
  return p;
};

describe("the instance file", () => {
  test("names the Author and the Allowlist; the Author is always on it; emails are lowercased", () => {
    const inst = readInstance(file("ok.json", { name: "my-bin", authorEmail: "Me@Example.com", allowlist: ["A@b.c"] }));
    expect(inst).toEqual({ name: "my-bin", author: "me@example.com", allowlist: ["me@example.com", "a@b.c"], language: "en", expiryDays: 30, mfa: false, staging: false });
    expect(readInstance(file("u.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: ["jörg@B.c"] })).allowlist).toEqual(["me@example.com", "jörg@b.c"]);
  });

  test("refuses a name that could climb out of .instance/, which Git ignores", async () => {
    for (const name of ["../evil", "a/b", ".hidden", "UPPER", "a b", "x".repeat(54), ""]) {
      expect(() => readInstance(file("name.json", { name, authorEmail: "a@b.c", allowlist: [] })), JSON.stringify(name)).toThrow(/name must be/);
    }
    // A generated config names the Author and the Allowlist: it is never committed.
    await expect(run("git", ["check-ignore", "-q", generatedConfig({ name: "htmlgate" })])).resolves.toBeDefined();
  });

  test("refuses a non-ASCII capital, whose rows 0.1.24 stored under its Unicode lowercase", () => {
    expect(() => readInstance(file("u.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: ["JÖRG@B.c"] }))).toThrow(/JÖRG@B\.c.*lowercase/);
    expect(() => readInstance(file("u.json", { name: "my-bin", authorEmail: "Ärger@example.com", allowlist: [] }))).toThrow(/Ärger@example\.com.*lowercase/);
  });

  test("refuses a setting it does not know, and gives the Worker storageLimitGB in bytes", () => {
    const base = { name: "ok", authorEmail: "a@b.c", allowlist: [] };
    expect(() => readInstance(file("typo.json", { ...base, storageLimitGb: 1 }))).toThrow(/unknown settings: storageLimitGb\./);
    const vars = (body: object) => instanceVars(readInstance(file("cap.json", body)), "https://team.example.com", "aud");
    expect(vars({ ...base, storageLimitGB: 2.5 }).STORAGE_LIMIT_BYTES).toBe("2500000000");
    expect(vars(base)).not.toHaveProperty("STORAGE_LIMIT_BYTES");
  });

  test("every optional setting reaches the Worker's variables, routes, buckets and Access application", () => {
    const full = readInstance(file("full.json", {
      name: "ok", authorEmail: "Me@Example.com", allowlist: ["a@b.c"], language: "pt-BR", maxExpiryDays: 5, defaultVisibility: "private",
      domain: "app.example.com", contentDomain: "Content.Example.COM", d1Location: "enam", r2Location: "wnam", r2Jurisdiction: "eu",
    }));
    expect(full).toMatchObject({ d1Location: "enam", r2Location: "wnam", r2Jurisdiction: "eu", contentDomain: "content.example.com", expiryDays: 5 });
    expect(instanceVars(full, "https://team.cloudflareaccess.com", "aud123")).toEqual({
      ACCESS_TEAM_URL: "https://team.cloudflareaccess.com", ACCESS_AUD: "aud123", AUTHOR_EMAIL: "me@example.com", ALLOWLIST: "me@example.com,a@b.c",
      LANGUAGE: "pt-BR", EXPIRY_DAYS: "5", MAX_EXPIRY_DAYS: "5", DEFAULT_VISIBILITY: "private",
      CONTENT_DOMAIN: "content.example.com", PRIMARY_DOMAIN: "app.example.com",
    });
    const config = workerConfig(full, { name: "ok-db", uuid: "u1" }, { open: true, vars: {} });
    expect(config.routes).toEqual([{ pattern: "app.example.com", custom_domain: true }, { pattern: "content.example.com", custom_domain: true }]);
    expect(config.r2_buckets).toEqual([{ binding: "BODIES", bucket_name: "ok-bodies", jurisdiction: "eu" }]);
    expect("exports" in workerConfig({ name: "ok", author: "a@b.c", allowlist: ["a@b.c"] }, { name: "ok-db", uuid: "u1" }, { open: true, vars: {} })).toBe(false);
    expect(accessApp(full, "w123").destinations[0].overrides.map((o: { path_pattern: string }) => o.path_pattern)).toEqual(["/api/*", "/p/*", "/f/*", "/c/*"]);
    const at = (expiryDays: number) => readInstance(file("expiry.json", { name: "ok", authorEmail: "a@b.c", allowlist: [], expiryDays })).expiryDays;
    expect([at(0), at(3650)]).toEqual([0, 3650]);
  });

  test("rateLimitNamespaceBase defaults to 1001/1002 and accepts 1000 to 999999998", () => {
    for (const [rateLimitNamespaceBase, ids] of [[undefined, ["1001", "1002"]], [12000, ["12000", "12001"]], [1000, ["1000", "1001"]], [999999998, ["999999998", "999999999"]]] as const) {
      const inst = readInstance(file("rl.json", { name: "ok", authorEmail: "a@b.c", allowlist: [], rateLimitNamespaceBase }));
      expect(workerConfig(inst, { name: "ok-db", uuid: "u1" }, { open: false, vars: {} }).ratelimits).toEqual([
        { name: "WRITE_LIMIT", namespace_id: ids[0], simple: { limit: 60, period: 60 } },
        { name: "VIEW_LIMIT", namespace_id: ids[1], simple: { limit: 1, period: 60 } },
      ]);
    }
  });

  const valid = { name: "ok", authorEmail: "a@b.c", allowlist: [] };
  const domain = { ...valid, domain: "app.example.com" };
  test.each<[object, RegExp]>([
    [{ ...valid, name: "My Bin" }, /name/],
    [{ ...valid, name: "htmlgate-site" }, /landing/],
    [{ ...valid, name: "htmlgate-site-preview" }, /landing/],
    [{ ...valid, authorEmail: "nope" }, /authorEmail/],
    [{ ...valid, allowlist: ["*@b.c, x"] }, /allowlist/],
    [{ name: "ok", authorEmail: "a@b.c" }, /allowlist/],
    [{ ...valid, staging: "false" }, /staging/],
    [{ ...valid, staging: null }, /staging/],
    [{ ...valid, mfa: "yes" }, /mfa/],
    ...["pt", "pt-br", "fr", 1, null].map((language): [object, RegExp] => [{ ...valid, language }, /language/]),
    ...[-1, 1.5, 3651, "30", null].map((expiryDays): [object, RegExp] => [{ ...valid, expiryDays }, /expiryDays/]),
    ...[0, -1, 1.5, 3651, "5", null].map((maxExpiryDays): [object, RegExp] => [{ ...valid, maxExpiryDays }, /maxExpiryDays/]),
    [{ ...valid, maxExpiryDays: 5, expiryDays: 6 }, /maxExpiryDays/],
    [{ ...valid, maxExpiryDays: 5, expiryDays: 0 }, /maxExpiryDays/],
    ...["public", "restricted", 1, null].map((defaultVisibility): [object, RegExp] => [{ ...valid, defaultVisibility }, /defaultVisibility/]),
    ...[999, 0, -1, "1001", 1.5, 999999999].map((rateLimitNamespaceBase): [object, RegExp] => [{ ...valid, rateLimitNamespaceBase }, /rateLimitNamespaceBase must be a whole number from 1000 to 999999998\./]),
    [{ ...valid, d1Location: "sam" }, /enam/],
    [{ ...valid, r2Location: "sam" }, /enam/],
    [{ ...valid, d1Location: "mars" }, /d1Location/],
    [{ ...valid, r2Jurisdiction: "us" }, /r2Jurisdiction/],
    [{ ...valid, contentDomain: "content.example.com" }, /requires domain/],
    [{ ...domain, contentDomain: "app.example.com" }, /different hostname/],
    [{ ...domain, contentDomain: "https://content.example.com" }, /contentDomain/],
  ])("refuses %j", (body, why) => {
    expect(() => readInstance(file("bad.json", body))).toThrow(why);
  });

  test.each([
    "https://html.example.com", "example", "html.example.com/x", ".example.com", "a_b.example.com", "html..example.com", 42,
    "html.example.com.", "*.example.com", "html.example.com:8443", "1.2.3.4", "localhost", "-a.example.com", "a-.example.com", "", "   ", null,
    ["html.example.com"], { host: "html.example.com" }, "html.example.com\nx.example.com", "html.example.com?x=1", "user@html.example.com",
    `${"a".repeat(64)}.example.com`, `${"a.".repeat(127)}com`,
  ])("refuses the domain %j", (value) => {
    expect(() => readInstance(file("bad.json", { ...valid, domain: value }))).toThrow(/domain/);
  });

  test.each([
    [undefined, undefined],
    ["  Html.Example.COM  ", "html.example.com"],
    ["a.b.c.example.co.uk", "a.b.c.example.co.uk"],
    ["xn--caf-dma.example.com", "xn--caf-dma.example.com"],
    [`${"a".repeat(63)}.example.com`, `${"a".repeat(63)}.example.com`],
  ])("accepts the domain %j as %j", (value, expected) => {
    expect(readInstance(file("domain.json", { ...valid, domain: value })).domain).toBe(expected);
  });
});

describe("the domain check setup runs before it writes anything", () => {
  const inst = { name: "my-bin", author: "a@b.c", allowlist: ["a@b.c"], domain: "html.example.com" };
  const zone = { id: "z1", name: "example.com", status: "active" };
  const worker = (name: string, ...hosts: [string, string][]) => ({ name, references: { domains: hosts.map(([id, hostname]) => ({ id, hostname })) } });
  // A stand-in for the cf CLI: answers the three reads the check makes and records every call.
  const fakeCf = ({ zones = [zone], workers = [] as unknown[], records = [] as unknown[] } = {}) => {
    const calls: string[][] = [];
    const cf = (...args: string[]) => {
      calls.push(args);
      if (args[0] === "zones") return zones.filter((z) => z.name === args[args.indexOf("--name") + 1]);
      if (args[0] === "workers") return args[args.indexOf("--page") + 1] === "1" ? workers : [];
      if (args[0] === "dns") return records;
      throw new Error(`unexpected cf ${args.join(" ")}`);
    };
    return { cf, calls };
  };

  test("an Instance without a domain makes no calls", () => {
    const { cf, calls } = fakeCf();
    checkDomain({ ...inst, domain: undefined }, cf);
    expect(calls).toEqual([]);
  });

  test("with a contentDomain, checkDomain verifies both domain and contentDomain", () => {
    const { cf, calls } = fakeCf({
      workers: [worker("foreign-w", ["d9", "content.example.com"])],
    });
    expect(() => checkDomain({ ...inst, contentDomain: "content.example.com" }, cf)).toThrow(/content\.example\.com.*foreign-w/);
    expect(calls.some((args) => args.includes("html.example.com"))).toBe(true);
    expect(calls.some((args) => args.includes("content.example.com"))).toBe(true);
  });

  test("an unused hostname in an active zone passes, and the check only reads", () => {
    const { cf, calls } = fakeCf({ workers: [worker("my-bin")] });
    expect(() => checkDomain(inst, cf)).not.toThrow();
    expect(calls.every((c) => c.includes("list"))).toBe(true);
    expect(calls.find((c) => c[0] === "dns")).toEqual(["dns", "records", "list", "-z", "z1", "--name", "html.example.com", "--per-page", "100"]);
  });

  test("a rerun passes when the domain is already this Worker's", () => {
    const records = [{ type: "AAAA", meta: { origin_worker_id: "d1", read_only: true } }];
    const { cf } = fakeCf({ workers: [worker("my-bin", ["d1", "html.example.com"])], records });
    expect(() => checkDomain(inst, cf)).not.toThrow();
  });

  test("mail records on the domain (Email Routing's MX and TXT) never block it", () => {
    const records = [{ type: "AAAA", meta: { origin_worker_id: "d1", read_only: true } }, { type: "MX", meta: {} }, { type: "TXT", meta: {} }];
    const { cf } = fakeCf({ workers: [worker("my-bin", ["d1", "html.example.com"])], records });
    expect(() => checkDomain(inst, cf)).not.toThrow();
    expect(() => checkDomain(inst, fakeCf({ workers: [worker("my-bin")], records: [{ type: "MX", meta: {} }] }).cf)).not.toThrow();
  });

  test("reads every page of Workers: the owner may be past the first", () => {
    const pages = [[worker("a")], [worker("my-bin", ["d1", "html.example.com"])], []];
    const calls: string[] = [];
    const cf = (...args: string[]) => {
      if (args[0] !== "workers") throw new Error("unexpected");
      const page = Number(args[args.indexOf("--page") + 1]);
      calls.push(String(page));
      return pages[page - 1] ?? [];
    };
    expect(listWorkers(cf).map((w: { name: string }) => w.name)).toEqual(["a", "my-bin"]);
    expect(calls).toEqual(["1", "2", "3"]);
  });

  test("the zone is the longest suffix on a label boundary, and the apex can be the domain", () => {
    const { cf, calls } = fakeCf({ zones: [{ id: "z0", name: "ample.com", status: "active" }, zone, { id: "z2", name: "html.example.com", status: "active" }] });
    checkDomain(inst, cf);
    expect(calls.find((c) => c[0] === "dns")?.[4]).toBe("z2");
    const apex = fakeCf({ zones: [{ id: "z0", name: "ample.com", status: "active" }] });
    expect(() => checkDomain(inst, apex.cf)).toThrow(/no active zone/);
  });

  test.each([
    ["no zone on the account covers it", { zones: [] }, /no active zone/],
    ["its zone is not active", { zones: [{ ...zone, status: "pending" }] }, /no active zone/],
    ["another Worker serves it", { workers: [worker("my-bin"), worker("other", ["d9", "html.example.com"])] }, /Worker other/],
    ["it has a plain DNS record", { records: [{ type: "CNAME", meta: {} }] }, /CNAME record/],
    ["it has a plain address record beside mail records", { records: [{ type: "MX", meta: {} }, { type: "A", meta: {} }] }, /A record/],
    ["it has a Worker record this Worker does not own", { workers: [worker("my-bin")], records: [{ type: "AAAA", meta: { origin_worker_id: "d9", read_only: true } }] }, /AAAA record/],
    ["the Worker list is not a list", { workers: { error: "nope" } as unknown as unknown[] }, /Worker list/],
    ["the DNS answer is not a list", { records: { error: "nope" } as unknown as unknown[] }, /DNS record list/],
  ])("refuses when %s", (_why, fixtures, message) => {
    const { cf } = fakeCf(fixtures);
    expect(() => checkDomain(inst, cf)).toThrow(message);
  });
});

describe("the gate check", () => {
  const team = "https://team.cloudflareaccess.com";
  const gate = { teamUrl: team, aud: "aud1", host: "html.example.com" };
  const login = (origin: string, kid: string, host = "html.example.com") => `${origin}/cdn-cgi/access/login/${host}?kid=${kid}&redirect_url=%2F`;

  test("accepts a redirect to this team's sign-in for this application and hostname", () => {
    expect(isGateRedirect(302, login(team, "aud1"), gate)).toBe(true);
  });

  test.each([
    ["another application", 302, login(team, "aud2")],
    ["a look-alike team origin", 302, login("https://team.cloudflareaccess.com.evil.example", "aud1")],
    ["embedded userinfo credentials", 302, login("https://user:pass@team.cloudflareaccess.com", "aud1")],
    ["another hostname's sign-in", 302, login(team, "aud1", "other.example.com")],
    ["no redirect", 200, login(team, "aud1")],
    ["no location", 302, null],
    ["a broken location", 302, "::not a url"],
  ])("refuses %s", (_why, status, location) => {
    expect(isGateRedirect(status, location, gate)).toBe(false);
  });
});

describe("the gate check against a live hostname", () => {
  const team = "https://team.example.com";
  const signIn = (host: string) => `${team}/cdn-cgi/access/login/${host}?kid=aud1`;

  test("passes a hostname that sends people to sign in, asks Publishers for a token and leaves /f/ to the Worker", async () => {
    const url = await serve((req, res) => {
      if (req.url === "/") res.writeHead(302, { location: signIn(req.headers.host!) }).end();
      else if (req.url!.startsWith("/f/")) res.writeHead(404).end();
      else res.writeHead(401).end();
    });
    expect(await gated(url, { teamUrl: team, aud: "aud1" }, { budgetMs: 2000, pauseMs: 50 })).toBe(true);
  });

  test("requires the guest audience on a nested gated Share route", async () => {
    const url = await serve((req, res) => {
      const location = signIn(req.headers.host!);
      if (req.url === "/") res.writeHead(302, { location }).end();
      else if (req.url === "/s/guest-access-check/pdf") res.writeHead(302, { location: location.replace("aud1", "guest-aud") }).end();
      else if (req.url!.startsWith("/f/")) res.writeHead(404).end();
      else res.writeHead(401).end();
    });
    const options = { budgetMs: 300, pauseMs: 50 };
    expect(await gated(url, { teamUrl: team, aud: "aud1", guestAud: "guest-aud" }, options)).toBe(true);
    expect(await bounded(gated(url, { teamUrl: team, aud: "aud1", guestAud: "wrong-aud" }, options))).toBe(false);
  });

  test("fails when Access, not the Worker, answers a ticket path", async () => {
    const url = await serve((req, res) => {
      if (req.url === "/" || req.url!.startsWith("/f/")) res.writeHead(302, { location: signIn(req.headers.host!) }).end();
      else res.writeHead(401).end();
    });
    expect(await bounded(gated(url, { teamUrl: team, aud: "aud1" }, { budgetMs: 300, pauseMs: 50 }))).toBe(false);
  });

  test("fails when the API answers with a redirect instead of a 401", async () => {
    const url = await serve((req, res) => {
      if (req.url === "/") res.writeHead(302, { location: signIn(req.headers.host!) }).end();
      else if (req.url === "/api/shares") res.writeHead(302, { location: "/elsewhere" }).end();
      // /f/ reaches the Worker, so only the API's redirect can fail this check.
      else if (req.url!.startsWith("/f/")) res.writeHead(404).end();
      else res.writeHead(401).end();
    });
    expect(await bounded(gated(url, { teamUrl: team, aud: "aud1" }, { budgetMs: 300, pauseMs: 50 }))).toBe(false);
  });

  test("gives up on a hostname that never answers, within its budget", async () => {
    const url = await serve(() => {});
    const started = Date.now();
    expect(await bounded(gated(url, { teamUrl: team, aud: "aud1" }, { budgetMs: 500, pauseMs: 50 }))).toBe(false);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe("the account check: Wrangler and cf must act on one and the same account", () => {
  const A = { id: "a".repeat(32), name: "Personal" };
  const B = { id: "b".repeat(32), name: "Work" };
  const wr = (...accounts: unknown[]) => ({ loggedIn: true, accounts });
  const cfw = (...accounts: unknown[]) => ({ tokenValid: true, accounts });

  test("one shared account passes and is returned, CLOUDFLARE_ACCOUNT_ID choosing among Wrangler's", () => {
    expect(checkSameAccount(wr(A), cfw(A), {})).toBe(A.id);
    expect(checkSameAccount(wr(A, B), cfw(A), { CLOUDFLARE_ACCOUNT_ID: A.id })).toBe(A.id);
  });

  test.each<[string, unknown, unknown, Record<string, string>, RegExp]>([
    ["two different accounts, naming both", wr(A), cfw(B), {}, /Personal.*Work|Work.*Personal/],
    ["several accounts without CLOUDFLARE_ACCOUNT_ID", wr(A, B), cfw(A), {}, /CLOUDFLARE_ACCOUNT_ID/],
    ["CLOUDFLARE_ACCOUNT_ID naming another of Wrangler's accounts", wr(A, B), cfw(A), { CLOUDFLARE_ACCOUNT_ID: B.id }, /./],
    ["CLOUDFLARE_ACCOUNT_ID naming an account neither has", wr(A), cfw(A), { CLOUDFLARE_ACCOUNT_ID: B.id }, /CLOUDFLARE_ACCOUNT_ID/],
    ["cf reaching several accounts", wr(A), cfw(A, B), {}, /one account/],
    ["a logged-out Wrangler", { loggedIn: false, accounts: [A] }, cfw(A), {}, /wrangler login/],
    ["a logged-out cf", wr(A), { tokenValid: false, accounts: [A] }, {}, /cf auth login/],
    ["Wrangler with no account", wr(), cfw(A), {}, /./],
    ["cf with no account", wr(A), cfw(), {}, /./],
    ["a scoped token that cannot list accounts", wr(), cfw(A), { CLOUDFLARE_ACCOUNT_ID: A.id }, /Account Settings: Read/],
  ])("refuses %s", (_why, wrangler, cf, env, message) => {
    expect(() => checkSameAccount(wrangler, cf, env)).toThrow(message);
  });

  test("a logged-out Wrangler, which exits 1, gets the login hint rather than a generic failure", () => {
    const { CLOUDFLARE_API_TOKEN: _t, CLOUDFLARE_ACCOUNT_ID: _a, ...env } = process.env;
    const noLogin = mkdtempSync(join(dir, "nologin-"));
    const who = wranglerWho({ ...env, HOME: noLogin, XDG_CONFIG_HOME: noLogin });
    expect(who).toEqual({ loggedIn: false });
    expect(() => checkSameAccount(who, cfw(A), {})).toThrow(/wrangler login/);
  });
});

describe("the Worker config setup deploys", () => {
  const inst = { name: "my-bin", author: "a@b.c", allowlist: ["a@b.c"], domain: "html.example.com" };
  const db = { name: "my-bin-db", uuid: "u1" };

  test("the generated bootstrap marker alone cannot open any gated route", async () => {
    const config = workerConfig(inst, db, { open: false, vars: {} });
    const instance = await startInstance(config.vars);
    try {
      for (const path of ["/", "/tokens", "/s/AAAAAAAAAAAA", "/s/AAAAAAAAAAAA/raw"]) {
        const response = await fetch(instance.base + path, { headers: { "cf-access-jwt-assertion": "forged" } });
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ error: { code: "server_misconfigured" } });
      }
    } finally { await instance.stop(); }
  });

  test("the first deploy answers nowhere: no workers.dev, no route, no settings but the marker", () => {
    for (const domain of [inst.domain, undefined]) {
      const c = workerConfig({ ...inst, domain }, db, { open: false, vars: {} });
      expect(c.workers_dev).toBe(false);
      expect("routes" in c).toBe(false);
      expect(c.vars).toEqual({ HTMLGATE_INSTANCE: inst.name });
    }
  });

  // workers.dev has no WAF and no Always Use HTTPS: with a domain it would be the way around both.
  test("the gated deploy answers at its one hostname: the domain, or else workers.dev", () => {
    const vars = { ACCESS_AUD: "aud" };
    const c = workerConfig(inst, db, { open: true, vars });
    expect(c).toMatchObject({ workers_dev: false, preview_urls: false, routes: [{ pattern: "html.example.com", custom_domain: true }] });
    expect(c.vars).toEqual({ ...vars, HTMLGATE_INSTANCE: inst.name });
    expect(c.d1_databases[0].database_id).toBe("u1");
    const bare = workerConfig({ ...inst, domain: undefined }, db, { open: true, vars: {} });
    expect(bare.workers_dev).toBe(true);
    expect(bare.routes).toBeUndefined();
  });

  test("every deploy keeps only the Worker's own errors, runs the hourly cleanup, binds its own bucket and bundles the card poster", () => {
    for (const domain of [inst.domain, undefined]) {
      for (const open of [false, true]) {
        const c = workerConfig({ ...inst, domain }, db, { open, vars: {} });
        expect(c.observability).toEqual({ enabled: true, logs: { enabled: true, invocation_logs: false }, traces: { enabled: false } });
        expect(c.triggers).toEqual({ crons: ["17 * * * *"] });
        expect(c.r2_buckets).toEqual([{ binding: "BODIES", bucket_name: "my-bin-bodies" }]);
        // Without it, `wrangler deploy` builds the Worker without the image module and the card points at nothing.
        expect(c.rules).toEqual([{ type: "Data", globs: ["**/media/*.jpg"], fallthrough: true }]);
      }
    }
  });
});

describe("the hostname setup checks the gate on", () => {
  const inst = { name: "my-bin", author: "a@b.c", allowlist: ["a@b.c"], domain: "html.example.com" };
  const printed = "Deployed my-bin triggers\n  https://my-bin.acct.workers.dev\n  schedule: 17 * * * *";

  test("with a domain, only the domain", () => {
    expect(deploymentUrls(inst, "Deployed my-bin triggers\n  html.example.com (custom domain)")).toEqual(["https://html.example.com"]);
  });

  test("with a domain, a workers.dev URL in Wrangler's output means it is still on: setup refuses", () => {
    expect(() => deploymentUrls(inst, printed)).toThrow(/workers\.dev is still on/);
  });

  test("without a domain, the workers.dev URL Wrangler printed", () => {
    expect(deploymentUrls({ ...inst, domain: undefined }, printed)).toEqual(["https://my-bin.acct.workers.dev"]);
  });

  test("without a domain and no workers.dev URL printed, it refuses rather than check nothing", () => {
    expect(() => deploymentUrls({ ...inst, domain: undefined }, "Deployed my-bin")).toThrow(/printed no workers\.dev URL/);
  });
});

test("setup names R2's 'not enabled' answer, and only that, as a missing subscription", () => {
  expect(r2NotEnabled("wrangler r2 bucket create failed: Please enable R2 through the Cloudflare Dashboard. [code: 10042]")).toBe(true);
  expect(r2NotEnabled("cf r2 buckets list failed: Authentication error [code: 10000]")).toBe(false);
});

describe("guest Access", () => {
  const inst = { name: "my-bin", domain: "app.example.com", guestAccess: true, allowlist: ["me@example.com"] };
  const management = {
    ...accessApp(inst, "worker"),
    aud: "management-aud",
    allowed_idps: ["idp-one"],
    mfa_config: { mfa_disabled: false, allowed_authenticators: ["security_key"], session_duration: "4h" },
    session_duration: "8h",
  };
  const auth = {
    allowed_idps: ["idp-one"], allow_authenticate_via_warp: false, session_duration: "8h",
    mfa_config: { mfa_disabled: false, allowed_authenticators: ["security_key"], session_duration: "4h" },
  };
  const app = {
    type: "self_hosted", name: "htmlgate: my-bin guests", id: "guest-app", aud: "guest-aud",
    domain: "app.example.com/s/*", app_launcher_visible: false, ...auth,
    same_site_cookie_attribute: "lax", http_only_cookie_attribute: true,
    policies: [{ name: "htmlgate: my-bin guests", decision: "allow", include: [{ everyone: {} }] }],
  };

  test("copies live sign-in requirements and verifies them on the independent guest audience", () => {
    const { id: _id, aud: _aud, ...body } = app;
    expect(guestAccessApp(inst, management)).toEqual(body);
    expect(findGuestApp(inst, [app])).toBe(app);
    expect(verifyGuestApp(app, inst, management)).toBeUndefined();
    expect(() => verifyGuestApp({ ...app, aud: management.aud }, inst, management)).toThrow(/audience/i);
  });

  test.each([
    { allowed_idps: [] },
    { allow_authenticate_via_warp: true },
    { session_duration: "24h" },
    { mfa_config: { ...auth.mfa_config, allowed_authenticators: ["totp"] } },
    { mfa_config: { ...auth.mfa_config, session_duration: "24h" } },
    { mfa_config: { mfa_disabled: true } },
    { policies: [{ ...app.policies[0], decision: "bypass" }] },
    { policies: [{ ...app.policies[0], mfa_config: { mfa_disabled: true } }] },
  ])("refuses guest sign-in drift %j", (fields) => {
    expect(() => verifyGuestApp({ ...app, ...fields }, inst, management)).toThrow(/Guest Access/i);
  });

  test.each([
    { require: [{ device_posture: { integration_uid: "posture" } }] },
    { exclude: [{ email: { email: "blocked@example.com" } }] },
    { mfa_config: { mfa_disabled: false } },
    { approval_required: true },
    { purpose_justification_required: true },
    { session_duration: "1h" },
    { include: [{ email: { email: "different@example.com" } }] },
  ])("refuses a management policy that guest activation cannot preserve %j", (fields) => {
    expect(() => guestAccessApp(inst, {
      ...management, policies: [{ ...management.policies[0], ...fields }],
    })).toThrow(/management Access policy/i);
  });

  test("requires an explicit management IdP list", () => {
    expect(() => guestAccessApp(inst, { ...management, allowed_idps: [] })).toThrow(/identity providers/i);
  });

  test("refuses a conflicting destination, stale opt-in or same-name application on another host", () => {
    expect(() => findGuestApp(inst, [{ ...app, name: "foreign" }])).toThrow(/guest Access/i);
    expect(() => findGuestApp(inst, [{ ...app, domain: "other.example.com/s/*" }])).toThrow(/guest Access/i);
    expect(() => findGuestApp({ ...inst, guestAccess: false }, [app])).toThrow(/guest Access/i);
  });
});

describe("the Access application setup creates", () => {
  const app = accessApp({ name: "my-bin", author: "me@example.com", allowlist: ["me@example.com", "a@b.c"] }, "w123");

  test("gates the Worker everywhere but the public prefixes, admits named emails only, and protects the cookie", () => {
    expect(app.destinations).toEqual([{ type: "worker", worker_id: "w123", overrides: ["/api/*", "/p/*", "/f/*"].map((path_pattern) => ({ behavior: "public", path_pattern })) }]);
    expect(app.policies).toHaveLength(1);
    expect(app.policies[0].decision).toBe("allow");
    expect(app.policies[0].include).toEqual([{ email: { email: "me@example.com" } }, { email: { email: "a@b.c" } }]);
    expect(JSON.stringify(app)).not.toMatch(/everyone|email_domain|login_method/);
    expect(app.same_site_cookie_attribute).toBe("lax");
    expect(app.http_only_cookie_attribute).toBe(true);
  });

  test("mfa asks for a second factor the organization allows, once a day; without it the organization decides", () => {
    expect(app.mfa_config).toBeUndefined();
    const inst = readInstance(file("mfa.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: [], mfa: true }));
    expect(inst.mfa).toBe(true);
    // Infrastructure-only methods (SSH keys) never apply to a web application.
    expect(accessApp(inst, "w123", ["biometrics", "security_key", "piv_key", "ssh_fido2_key"]).mfa_config)
      .toEqual({ mfa_disabled: false, allowed_authenticators: ["biometrics", "security_key"], session_duration: "24h" });
    expect(() => accessApp(inst, "w123", [])).toThrow(/Access settings/);
    expect(() => accessApp(inst, "w123", ["piv_key"])).toThrow(/Access settings/);
  });

  test("the robots application opens exactly robots.txt, to everyone, and nothing else", () => {
    // A gated robots.txt is a policy no crawler can read; X refuses to build a card for a site whose robots.txt it
    // cannot fetch, which is why a Public Share previewed on WhatsApp and not on X.
    const robots = robotsApp({ name: "my-bin", author: "me@example.com", allowlist: ["me@example.com"] }, "app.example.com");
    expect(robots.name).toBe("htmlgate: my-bin robots");
    expect(robots.domain).toBe("app.example.com/robots.txt");
    expect(robots.destinations).toBeUndefined();
    expect(robots.policies).toEqual([expect.objectContaining({ decision: "bypass", include: [{ everyone: {} }] })]);
  });
});

test("the token command refuses an Instance never set up, even when another one was", async () => {
  const other = generatedConfig({ name: "htmlgate-test-other" });
  mkdirSync(join(process.cwd(), ".instance"), { recursive: true });
  writeFileSync(other, "{}\n");
  try {
    const cfg = file("never-set-up.json", { name: "htmlgate-test-never", authorEmail: AUTHOR, allowlist: [] });
    const err = await run("node", ["scripts/token.mjs", "list", "--config", cfg]).then(() => null, (e: { stderr: string }) => e.stderr);
    expect(err).toContain("htmlgate-test-never.wrangler.jsonc");
    expect(err).toContain(`pnpm run setup --config ${cfg}`);
  } finally {
    rmSync(other, { force: true });
  }
});

describe("strict operator CLI flag and response validation", () => {
  test("setup refuses a flag it does not have, and a --config without its path", () => {
    expect(parseSetupArgs([])).toEqual({ config: "instance.json", rotateTicketKey: false });
    expect(parseSetupArgs(["--config", ".instance/production.json", "--rotate-ticket-key"])).toEqual({ config: ".instance/production.json", rotateTicketKey: true });
    for (const wrong of [["--config"], ["--config", "--rotate-ticket-key"], ["--rotate-ticket"], ["now"]]) expect(() => parseSetupArgs(wrong), wrong.join(" ")).toThrow(/\nUsage: pnpm run setup /);
  });

  test("setup verifyAccessApp requires aud, Lax+HttpOnly cookies, matching Worker destination, and MFA when requested", () => {
    const inst = { name: "my-bin", mfa: false };
    const good = { aud: "a1", same_site_cookie_attribute: "lax", http_only_cookie_attribute: true, destinations: [{ type: "worker", worker_id: "w1" }] };
    expect(() => verifyAccessApp(good, inst, "w1")).not.toThrow();
    expect(() => verifyAccessApp({ ...good, aud: "" }, inst, "w1")).toThrow(/audience/);
    expect(() => verifyAccessApp({ ...good, aud: "   " }, inst, "w1")).toThrow(/audience/);
    expect(() => verifyAccessApp({ ...good, aud: {} as unknown as string }, inst, "w1")).toThrow(/audience/);
    expect(() => verifyAccessApp({ ...good, same_site_cookie_attribute: "none" }, inst, "w1")).toThrow(/SameSite=Lax/);
    expect(() => verifyAccessApp({ ...good, http_only_cookie_attribute: false }, inst, "w1")).toThrow(/HttpOnly/);
    expect(() => verifyAccessApp({ ...good, destinations: [{ type: "worker", worker_id: "w2" }] }, inst, "w1")).toThrow(/destination/);
    expect(() => verifyAccessApp({ aud: "a1" }, inst, "w1")).toThrow(/SameSite=Lax/);
    expect(() => verifyAccessApp({ aud: "a1", same_site_cookie_attribute: "lax", http_only_cookie_attribute: true }, inst, "w1")).toThrow(/destination/);
    expect(() => verifyAccessApp(good, { ...inst, mfa: true }, "w1")).toThrow(/MFA/);
    expect(() => verifyAccessApp({ ...good, mfa_config: { mfa_disabled: true } }, { ...inst, mfa: true }, "w1")).toThrow(/MFA/);
    expect(() => verifyAccessApp({ ...good, mfa_config: { mfa_disabled: false } }, { ...inst, mfa: true }, "w1")).not.toThrow();
  });

  test("a new token may do what its options say and no more, and what they cannot mean together is refused", async () => {
    const made = async (options: string, inst: object = {}) => {
      const { arg, flags } = readTokenArgs(["create", "laptop", ...options.split(" ").filter(Boolean)]);
      const { token, row } = await newTokenRow({ author: AUTHOR, ...inst }, flags, arg);
      const { id, author, name, created_at: at, expires_at: ends, digest, public_key: key, ...may } = row;
      expect([author, name, /^[0-9a-f]{12}$/.test(id)]).toEqual([AUTHOR, "laptop", true]);
      return { ...may, ttl: ends && ends - at, signs: key !== null, kind: /^(hg_|hgcap1d\.)/.exec(token)![0], limited: digest.startsWith("scoped:") };
    };
    const full = { role: "full", share_slug: null, max_expiry_days: null, allow_public_write: 1, ttl: null, signs: false, kind: "hg_", limited: false };
    expect(await made("")).toEqual(full);
    expect(await made("--no-allow-public-write")).toEqual({ ...full, allow_public_write: 0, limited: true });
    expect(await made("--expires 30m")).toEqual({ ...full, ttl: 1_800_000, limited: true });
    expect(await made("--attenuatable")).toEqual({ ...full, signs: true, kind: "hgcap1d." });
    expect(await made("--role publisher")).toEqual({ ...full, role: "publisher", allow_public_write: 0, limited: true });
    expect(await made("--role slug_writer --slug AAAAAAAAAAAA --expires 12H --max-expiry-days 7 --allow-public-write", { maxExpiryDays: 7 }))
      .toEqual({ ...full, role: "slug_writer", share_slug: "AAAAAAAAAAAA", max_expiry_days: 7, ttl: 43_200_000, limited: true });
    for (const wrong of [
      "--role admin", "--slug AAAAAAAAAAAA", "--role slug_writer", "--role slug_writer --slug '", "--role publisher --slug '", "--expires 7", "--expires 0d", "--expires 3651d",
      "--max-expiry-days 0", "--max-expiry-days 1.5", "--max-expiry-days 31", "--max-expiry-days x", "--max-expiry-days 0x10", "--max-expiry-days 1e1", "--allow-public-write --no-allow-public-write", "--roles full", "again",
    ]) await expect(made(wrong, { maxExpiryDays: 30 }), wrong).rejects.toThrow();
  });

  test("a token command refuses what it would ignore: revoke-all --role admin ends every token, not those of one role", () => {
    for (const line of [
      "revoke-all --role admin", "revoke-all --slug AAAAAAAAAAAA", "revoke 0123456789ab --expires 1d", "list --attenuatable", "list extra", "revoke-all now", "revoke 0123456789ab now", "create ci now",
      "revoke-all --local", "list --persist-to state", "mint", "",
    ]) expect(() => readTokenArgs(line.split(" ").filter(Boolean)), line).toThrow(/^(?:.+\n)?Usage: pnpm run token /);
    expect(readTokenArgs(["revoke", "0123456789ab", "--local", "--persist-to", "state"])).toMatchObject({ cmd: "revoke", arg: "0123456789ab", flags: { config: "instance.json", local: true, "persist-to": "state" } });
  });

  test("contentDomain reconciles /c/* Access overrides while preserving IdPs/policies and probes contentUrl gate", async () => {
    const inst = { name: "my-bin", author: "a@example.com", allowlist: ["a@example.com"], domain: "app.example.com", contentDomain: "content.example.com", mfa: false };
    const staleMgmt = {
      id: "mgmt-1",
      name: "htmlgate: my-bin",
      type: "self_hosted",
      aud: "a1",
      same_site_cookie_attribute: "lax",
      http_only_cookie_attribute: true,
      session_duration: "12h",
      allowed_idps: ["idp-1"],
      mfa_config: { mfa_disabled: false, allowed_authenticators: ["totp"], session_duration: "12h" },
      destinations: [{ type: "worker", worker_id: "w1", overrides: [{ behavior: "public", path_pattern: "/api/*" }, { behavior: "public", path_pattern: "/p/*" }, { behavior: "public", path_pattern: "/f/*" }] }],
      policies: [{ name: "allowlist", decision: "allow", include: [{ email: { email: "a@example.com" } }] }],
    };
    expect(() => verifyAccessApp(staleMgmt, inst, "w1")).toThrow(/\/c\/\*/);
    const reconciled = reconcileManagementAccessApp(staleMgmt, inst, "w1");
    expect(reconciled.allowed_idps).toEqual(["idp-1"]);
    expect(reconciled.session_duration).toBe("12h");
    expect(reconciled.mfa_config).toEqual(staleMgmt.mfa_config);
    expect(reconciled.policies).toEqual(staleMgmt.policies);
    expect(reconciled.destinations[0].overrides.map((o: { path_pattern: string }) => o.path_pattern)).toEqual(["/api/*", "/p/*", "/f/*", "/c/*"]);
    expect(() => verifyAccessApp({ ...reconciled, aud: "a1" }, inst, "w1")).not.toThrow();

    // Default allowlist policy tracks inst.allowlist updates and inst.mfa: true replaces disabled mfa_config
    const defaultPolicyMgmt = {
      ...staleMgmt,
      mfa_config: { mfa_disabled: true },
      policies: [{ id: "pol-1", name: "htmlgate: my-bin allowlist", decision: "allow", include: [{ email: { email: "a@example.com" } }] }],
    };
    const mfaUpgraded = reconcileManagementAccessApp(
      defaultPolicyMgmt,
      { ...inst, allowlist: ["a@example.com", "b@example.com"], mfa: true },
      "w1",
      ["totp"],
    );
    expect(mfaUpgraded.policies).toEqual([{
      id: "pol-1",
      name: "htmlgate: my-bin allowlist",
      decision: "allow",
      include: [{ email: { email: "a@example.com" } }, { email: { email: "b@example.com" } }],
    }]);
    expect(mfaUpgraded.mfa_config).toEqual({ mfa_disabled: false, allowed_authenticators: ["totp"], session_duration: "24h" });

    // gated() fails if contentUrl /c/<64>/raw redirects to Access instead of answering 404.
    const team = "https://team.cloudflareaccess.com";
    let cStatus = 302;
    const origin = await serve((req, res) => {
      if (req.url === "/") res.writeHead(302, { location: `${team}/cdn-cgi/access/login/${req.headers.host}?kid=aud1` }).end();
      else res.writeHead(req.url === "/api/shares" ? 401 : req.url!.startsWith("/c/") ? cStatus : 404).end();
    });
    expect(await bounded(gated(origin, { teamUrl: team, aud: "aud1", contentUrl: origin }, { budgetMs: 250, pauseMs: 40 }))).toBe(false);
    cStatus = 404;
    expect(await bounded(gated(origin, { teamUrl: team, aud: "aud1", contentUrl: origin }, { budgetMs: 1000, pauseMs: 40 }))).toBe(true);
  });
});
