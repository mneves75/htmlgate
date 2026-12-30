// The Operator's commands: setup's Access application, the instance file, and the token command. Decision: #15.
import { execFile } from "node:child_process";
import { createServer, type RequestListener } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { accessApp, checkDomain, checkSameAccount, deploymentUrls, gated, generatedConfig, instanceVars, isGateRedirect, listWorkers, parseSetupArgs, r2NotEnabled, readInstance, guestAccessApp, findGuestApp, verifyGuestApp, reconcileManagementAccessApp, robotsApp, verifyAccessApp, workerConfig, wranglerWho } from "../scripts/setup.mjs";
// @ts-expect-error plain JavaScript module
import { parseArgs as parseTokenArgs } from "../scripts/token.mjs";
// @ts-expect-error plain JavaScript module
import { args as parseEdgeArgs, parseBase as parseEdgeBase } from "../scripts/perf/edge.mjs";
import { AUTHOR, settings, startInstance, type Instance } from "./global-setup";

const run = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), "htmlgate-op-"));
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

  test("refuses a non-ASCII capital, whose rows 0.1.24 stored under its Unicode lowercase", () => {
    expect(() => readInstance(file("u.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: ["JÖRG@B.c"] }))).toThrow(/JÖRG@B\.c.*lowercase/);
    expect(() => readInstance(file("u.json", { name: "my-bin", authorEmail: "Ärger@example.com", allowlist: [] }))).toThrow(/Ärger@example\.com.*lowercase/);
  });

  test("sets the Instance's language: English unless the file says pt-BR", () => {
    const base = { name: "ok", authorEmail: "a@b.c", allowlist: [] };
    expect(readInstance(file("en.json", base)).language).toBe("en");
    expect(readInstance(file("en2.json", { ...base, language: "en" })).language).toBe("en");
    expect(readInstance(file("pt.json", { ...base, language: "pt-BR" })).language).toBe("pt-BR");
    for (const language of ["pt", "pt-br", "fr", 1, null]) {
      expect(() => readInstance(file("lang.json", { ...base, language })), JSON.stringify(language)).toThrow(/language/);
    }
  });

  test("supports optional d1Location, r2Location, r2Jurisdiction, bodyCache, and contentDomain and explicitly rejects sam", () => {
    const baseCfg = { name: "ok", authorEmail: "a@b.c", allowlist: [] };
    const full = readInstance(file("phase3.json", {
      ...baseCfg,
      domain: "app.example.com",
      d1Location: "enam",
      r2Location: "wnam",
      r2Jurisdiction: "eu",
      bodyCache: true,
      contentDomain: "Content.Example.COM",
    }));
    expect(full.d1Location).toBe("enam");
    expect(full.r2Location).toBe("wnam");
    expect(full.r2Jurisdiction).toBe("eu");
    expect(full.bodyCache).toBe(true);
    expect(full.contentDomain).toBe("content.example.com");

    expect(instanceVars(full, "https://team.cloudflareaccess.com", "aud123")).toEqual({
      ACCESS_TEAM_URL: "https://team.cloudflareaccess.com",
      ACCESS_AUD: "aud123",
      AUTHOR_EMAIL: "a@b.c",
      ALLOWLIST: "a@b.c",
      LANGUAGE: "en",
      EXPIRY_DAYS: "30",
      BODY_CACHE_ENABLED: "1",
      CONTENT_DOMAIN: "content.example.com",
      PRIMARY_DOMAIN: "app.example.com",
    });

    const wc = workerConfig(full, { name: "ok-db", uuid: "u1" }, { open: true, vars: {} });
    expect(wc.routes).toEqual([
      { pattern: "app.example.com", custom_domain: true },
      { pattern: "content.example.com", custom_domain: true },
    ]);
    expect(wc.r2_buckets).toEqual([{ binding: "BODIES", bucket_name: "ok-bodies", jurisdiction: "eu" }]);
    expect(wc.exports).toEqual({
      default: { type: "worker", cache: { enabled: false } },
      BodyCache: { type: "worker", cache: { enabled: true } },
    });

    const offWc = workerConfig({ name: "ok", author: "a@b.c", allowlist: ["a@b.c"] }, { name: "ok-db", uuid: "u1" }, { open: true, vars: {} });
    expect("exports" in offWc).toBe(false);

    const app = accessApp(full, "w123");
    expect(app.destinations[0].overrides.map((o: { path_pattern: string }) => o.path_pattern)).toEqual(["/api/*", "/p/*", "/f/*", "/c/*"]);

    expect(() => readInstance(file("sam-d1.json", { ...baseCfg, d1Location: "sam" }))).toThrow(/enam/);
    expect(() => readInstance(file("sam-r2.json", { ...baseCfg, r2Location: "sam" }))).toThrow(/enam/);
    expect(() => readInstance(file("bad-d1.json", { ...baseCfg, d1Location: "mars" }))).toThrow(/d1Location/);
    expect(() => readInstance(file("bad-j.json", { ...baseCfg, r2Jurisdiction: "us" }))).toThrow(/r2Jurisdiction/);
    expect(() => readInstance(file("bad-bc.json", { ...baseCfg, bodyCache: "true" }))).toThrow(/bodyCache/);
    expect(() => readInstance(file("cd-no-domain.json", { ...baseCfg, contentDomain: "content.example.com" }))).toThrow(/requires domain/);
    expect(() => readInstance(file("cd-same.json", { ...baseCfg, domain: "app.example.com", contentDomain: "app.example.com" }))).toThrow(/different hostname/);
    expect(() => readInstance(file("cd-bad.json", { ...baseCfg, domain: "app.example.com", contentDomain: "https://content.example.com" }))).toThrow(/contentDomain/);
  });

  test("the deployed Worker gets every setting, the language included", () => {
    const inst = readInstance(file("vars.json", { name: "ok", authorEmail: "Me@Example.com", allowlist: ["a@b.c"], language: "pt-BR" }));
    expect(instanceVars(inst, "https://team.cloudflareaccess.com", "aud123")).toEqual({
      ACCESS_TEAM_URL: "https://team.cloudflareaccess.com", ACCESS_AUD: "aud123", AUTHOR_EMAIL: "me@example.com",
      ALLOWLIST: "me@example.com,a@b.c", LANGUAGE: "pt-BR", EXPIRY_DAYS: "30",
    });
  });

  test("expiryDays defaults to 30, 0 means never, and anything but 0 to 3650 whole days is refused", () => {
    const at = (expiryDays: unknown) => readInstance(file("expiry.json", { name: "ok", authorEmail: "a@b.c", allowlist: [], expiryDays }));
    expect(at(0).expiryDays).toBe(0);
    expect(at(3650).expiryDays).toBe(3650);
    for (const bad of [-1, 1.5, 3651, "30", null]) expect(() => at(bad)).toThrow(/expiryDays/);
  });

  test("maxExpiryDays and defaultVisibility validate cleanly and reach instanceVars only when set", () => {
    const baseCfg = { name: "ok", authorEmail: "a@b.c", allowlist: [] };
    const inst = readInstance(file("policy.json", { ...baseCfg, maxExpiryDays: 5, defaultVisibility: "private" }));
    expect(inst.maxExpiryDays).toBe(5);
    expect(inst.expiryDays).toBe(5);
    expect(inst.defaultVisibility).toBe("private");
    expect(instanceVars(inst, "https://team.cloudflareaccess.com", "aud123")).toEqual({
      ACCESS_TEAM_URL: "https://team.cloudflareaccess.com", ACCESS_AUD: "aud123", AUTHOR_EMAIL: "a@b.c",
      ALLOWLIST: "a@b.c", LANGUAGE: "en", EXPIRY_DAYS: "5", MAX_EXPIRY_DAYS: "5", DEFAULT_VISIBILITY: "private",
    });

    for (const bad of [0, -1, 1.5, 3651, "5", null]) {
      expect(() => readInstance(file("badmax.json", { ...baseCfg, maxExpiryDays: bad }))).toThrow(/maxExpiryDays/);
    }
    expect(() => readInstance(file("gtmax.json", { ...baseCfg, maxExpiryDays: 5, expiryDays: 6 }))).toThrow(/maxExpiryDays/);
    expect(() => readInstance(file("zeromax.json", { ...baseCfg, maxExpiryDays: 5, expiryDays: 0 }))).toThrow(/maxExpiryDays/);
    for (const badVis of ["public", "restricted", 1, null]) {
      expect(() => readInstance(file("badvis.json", { ...baseCfg, defaultVisibility: badVis }))).toThrow(/defaultVisibility/);
    }
  });

  test("rateLimitNamespaceBase defaults to 1001/1002, accepts 1000 to 999999998, and rejects invalid values", () => {
    const baseCfg = { name: "ok", authorEmail: "a@b.c", allowlist: [] };
    const db = { name: "ok-db", uuid: "u1" };

    const omitted = readInstance(file("rl-default.json", baseCfg));
    expect(omitted.rateLimitNamespaceBase).toBeUndefined();
    expect(workerConfig(omitted, db, { open: false, vars: {} }).ratelimits).toEqual([
      { name: "WRITE_LIMIT", namespace_id: "1001", simple: { limit: 60, period: 60 } },
      { name: "VIEW_LIMIT", namespace_id: "1002", simple: { limit: 1, period: 60 } },
    ]);

    const custom = readInstance(file("rl-custom.json", { ...baseCfg, rateLimitNamespaceBase: 12000 }));
    expect(custom.rateLimitNamespaceBase).toBe(12000);
    expect(workerConfig(custom, db, { open: false, vars: {} }).ratelimits).toEqual([
      { name: "WRITE_LIMIT", namespace_id: "12000", simple: { limit: 60, period: 60 } },
      { name: "VIEW_LIMIT", namespace_id: "12001", simple: { limit: 1, period: 60 } },
    ]);

    expect(workerConfig(readInstance(file("rl-min.json", { ...baseCfg, rateLimitNamespaceBase: 1000 })), db, { open: false, vars: {} }).ratelimits)
      .toMatchObject([{ namespace_id: "1000" }, { namespace_id: "1001" }]);
    expect(workerConfig(readInstance(file("rl-max.json", { ...baseCfg, rateLimitNamespaceBase: 999999998 })), db, { open: false, vars: {} }).ratelimits)
      .toMatchObject([{ namespace_id: "999999998" }, { namespace_id: "999999999" }]);

    for (const bad of [999, 0, -1, "1001", 1.5, 999999999]) {
      expect(() => readInstance(file("rl-bad.json", { ...baseCfg, rateLimitNamespaceBase: bad })), JSON.stringify(bad))
        .toThrow("rateLimitNamespaceBase must be a whole number from 1000 to 999999998.");
    }
  });

  test.each([
    [{ name: "My Bin", authorEmail: "a@b.c", allowlist: [] }, /name/],
    [{ name: "ok", authorEmail: "nope", allowlist: [] }, /authorEmail/],
    [{ name: "ok", authorEmail: "a@b.c", allowlist: ["*@b.c, x"] }, /allowlist/],
    [{ name: "ok", authorEmail: "a@b.c" }, /allowlist/],
    [{ name: "ok", authorEmail: "a@b.c", allowlist: [], staging: "false" }, /staging/],
    [{ name: "ok", authorEmail: "a@b.c", allowlist: [], staging: null }, /staging/],
  ])("refuses %j", (body, why) => {
    expect(() => readInstance(file("bad.json", body))).toThrow(why);
  });

  test.each(["https://html.example.com", "example", "html.example.com/x", ".example.com", "a_b.example.com", "html..example.com", 42])(
    "refuses the domain %j",
    (domain) => {
      expect(() => readInstance(file("bad.json", { name: "ok", authorEmail: "a@b.c", allowlist: [], domain }))).toThrow(/domain/);
    },
  );

  test.each([
    "html.example.com.",
    "*.example.com",
    "html.example.com:8443",
    "1.2.3.4",
    "localhost",
    "-a.example.com",
    "a-.example.com",
    "",
    "   ",
    null,
    ["html.example.com"],
    { host: "html.example.com" },
    "html.example.com\nx.example.com",
    "html.example.com?x=1",
    "user@html.example.com",
    `${"a".repeat(64)}.example.com`,
    `${"a.".repeat(127)}com`,
  ])("also refuses the domain %j", (domain) => {
    expect(() => readInstance(file("bad.json", { name: "ok", authorEmail: "a@b.c", allowlist: [], domain }))).toThrow(/domain/);
  });

  test.each([
    ["example.com", "example.com"],
    ["  Html.Example.COM  ", "html.example.com"],
    ["a.b.c.example.co.uk", "a.b.c.example.co.uk"],
    ["xn--caf-dma.example.com", "xn--caf-dma.example.com"],
    ["a".repeat(63) + ".example.com", "a".repeat(63) + ".example.com"],
  ])("accepts the domain %j as %j", (domain, expected) => {
    expect(readInstance(file("domain.json", { name: "ok", authorEmail: "a@b.c", allowlist: [], domain })).domain).toBe(expected);
  });

  test("a missing domain stays missing", () => {
    expect(readInstance(file("nodomain.json", { name: "ok", authorEmail: "a@b.c", allowlist: [] })).domain).toBeUndefined();
  });

  test("takes an optional domain, lowercased", () => {
    const inst = readInstance(file("domain.json", { name: "my-bin", authorEmail: "a@b.c", allowlist: [], domain: "HTML.Example.com" }));
    expect(inst.domain).toBe("html.example.com");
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
    const { cf } = fakeCf(fixtures as Parameters<typeof fakeCf>[0]);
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
  const servers: { close: () => void }[] = [];
  afterAll(() => servers.forEach((s) => s.close()));
  const serve = async (handler: RequestListener) => {
    const server = createServer(handler);
    servers.push({ close: () => server.close() });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    return `http://127.0.0.1:${port}`;
  };
  const signIn = (host: string) => `${team}/cdn-cgi/access/login/${host}?kid=aud1`;
  // A check that never gives up fails here by assertion ("hung") instead of hanging until the test timeout.
  const bounded = async <T>(check: Promise<T>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([check, new Promise<"hung">((r) => { timer = setTimeout(() => r("hung"), 5000); })]);
    } finally {
      clearTimeout(timer);
    }
  };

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

  test("one shared account passes and is returned", () => {
    expect(checkSameAccount(wr(A), cfw(A), {})).toBe(A.id);
  });

  test("two different accounts are refused, naming both", () => {
    expect(() => checkSameAccount(wr(A), cfw(B), {})).toThrow(/Personal.*Work|Work.*Personal/);
  });

  test("Wrangler with several accounts needs CLOUDFLARE_ACCOUNT_ID, and the one named must be cf's", () => {
    expect(() => checkSameAccount(wr(A, B), cfw(A), {})).toThrow(/CLOUDFLARE_ACCOUNT_ID/);
    expect(checkSameAccount(wr(A, B), cfw(A), { CLOUDFLARE_ACCOUNT_ID: A.id })).toBe(A.id);
    expect(() => checkSameAccount(wr(A, B), cfw(A), { CLOUDFLARE_ACCOUNT_ID: B.id })).toThrow();
    expect(() => checkSameAccount(wr(A), cfw(A), { CLOUDFLARE_ACCOUNT_ID: B.id })).toThrow(/CLOUDFLARE_ACCOUNT_ID/);
  });

  test("cf reaching several accounts is refused, because which one it acts on cannot be told", () => {
    expect(() => checkSameAccount(wr(A), cfw(A, B), {})).toThrow(/one account/);
  });

  test("a tool that is not logged in, or reports no account, is refused", () => {
    expect(() => checkSameAccount({ loggedIn: false, accounts: [A] }, cfw(A), {})).toThrow(/wrangler login/);
    expect(() => checkSameAccount(wr(A), { tokenValid: false, accounts: [A] }, {})).toThrow(/cf auth login/);
    expect(() => checkSameAccount(wr(), cfw(A), {})).toThrow();
    expect(() => checkSameAccount(wr(A), cfw(), {})).toThrow();
  });

  test("a logged-out Wrangler, which exits 1, gets the login hint rather than a generic failure", () => {
    const { CLOUDFLARE_API_TOKEN: _t, CLOUDFLARE_ACCOUNT_ID: _a, ...env } = process.env;
    const noLogin = mkdtempSync(join(tmpdir(), "htmlgate-nologin-"));
    const who = wranglerWho({ ...env, HOME: noLogin, XDG_CONFIG_HOME: noLogin });
    expect(who).toEqual({ loggedIn: false });
    expect(() => checkSameAccount(who, cfw(A), {})).toThrow(/wrangler login/);
  });

  test("a scoped token that cannot list accounts says which permission it lacks", () => {
    expect(() => checkSameAccount(wr(), cfw(A), { CLOUDFLARE_ACCOUNT_ID: A.id })).toThrow(/Account Settings: Read/);
  });
});

describe("setup's order", () => {
  test("checks that both tools share one account before its first write", async () => {
    const { readFileSync } = await import("node:fs");
    const main = readFileSync("scripts/setup.mjs", "utf8").split("async function main()")[1]!;
    const check = main.indexOf("checkSameAccount(");
    const firstWrite = Math.min(...['"create"', '"deploy"', '"apply"'].map((w) => main.indexOf(w)).filter((i) => i >= 0));
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(firstWrite);
  });


  test("checks the domain before its first write", async () => {
    const { readFileSync } = await import("node:fs");
    const main = readFileSync("scripts/setup.mjs", "utf8").split("async function main()")[1]!;
    const check = main.indexOf("checkDomain(inst, cf);");
    const firstWrite = Math.min(...['"create"', '"deploy"', '"apply"'].map((w) => main.indexOf(w)).filter((i) => i >= 0));
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(firstWrite);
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

  test("the first deploy answers nowhere: no workers.dev and no custom domain", () => {
    const c = workerConfig(inst, db, { open: false, vars: {} });
    expect(c.workers_dev).toBe(false);
    expect(c.routes).toBeUndefined();
    expect(c.vars).toEqual({ HTMLGATE_INSTANCE: inst.name });
  });

  // workers.dev has no WAF and no Always Use HTTPS: with a domain it would be the way around both.
  test("the gated deploy with a domain answers only there: workers.dev stays off", () => {
    const c = workerConfig(inst, db, { open: true, vars: {} });
    expect(c.workers_dev).toBe(false);
    expect(c.routes).toEqual([{ pattern: "html.example.com", custom_domain: true }]);
  });

  test("the gated deploy without a domain answers at workers.dev, its one hostname", () => {
    const c = workerConfig({ ...inst, domain: undefined }, db, { open: true, vars: {} });
    expect(c.workers_dev).toBe(true);
    expect(c.routes).toBeUndefined();
  });

  test("every deploy keeps the Worker's own error logs, but no per-request logs and no traces", () => {
    for (const domain of [inst.domain, undefined]) {
      for (const open of [false, true]) {
        expect(workerConfig({ ...inst, domain }, db, { open, vars: {} }).observability).toEqual({
          enabled: true, logs: { enabled: true, invocation_logs: false }, traces: { enabled: false },
        });
      }
    }
  });

  test("the first deploy has no routes key at all, with or without a domain", () => {
    expect("routes" in workerConfig(inst, db, { open: false, vars: {} })).toBe(false);
    expect("routes" in workerConfig({ ...inst, domain: undefined }, db, { open: false, vars: {} })).toBe(false);
  });

  test("opening adds the domain without losing the settings or the closed-preview flag", () => {
    const vars = { ACCESS_AUD: "aud" };
    const c = workerConfig(inst, db, { open: true, vars });
    expect(c.vars).toEqual({ ...vars, HTMLGATE_INSTANCE: inst.name });
    expect(c.preview_urls).toBe(false);
    expect(c.d1_databases[0].database_id).toBe("u1");
  });

  test("every deploy runs the hourly cleanup of expired Shares", () => {
    for (const open of [false, true]) expect(workerConfig(inst, db, { open, vars: {} }).triggers).toEqual({ crons: ["17 * * * *"] });
  });

  test("every deploy binds the Instance's own R2 bucket for Share bodies", () => {
    for (const open of [false, true]) {
      expect(workerConfig(inst, db, { open, vars: {} }).r2_buckets).toEqual([{ binding: "BODIES", bucket_name: "my-bin-bodies" }]);
    }
  });

  test("without a domain there are no routes", () => {
    expect(workerConfig({ ...inst, domain: undefined }, db, { open: true, vars: {} }).routes).toBeUndefined();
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

  test("the privacy notice and docs say what setup logs: an Instance's errors, not every request", async () => {
    const { readFileSync } = await import("node:fs");
    const instances = (path: string) => readFileSync(path, "utf8").split('id="instances"')[1]!.split("</section>")[0]!;
    const en = instances("site/public/en/privacy/index.html");
    const pt = instances("site/public/privacidade/index.html");
    expect(en).not.toMatch(/records each request/);
    expect(en).toMatch(/only the Instance's unexpected errors/);
    expect(pt).not.toMatch(/registra cada pedido/);
    expect(pt).toMatch(/só os erros inesperados da Instância/);
    expect(readFileSync("docs/privacy.md", "utf8")).toMatch(/per-request invocation logs and traces off/);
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
    const { id, aud, ...body } = app;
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

  test("without mfa the application leaves MFA to the organization, and never turns it off", () => {
    expect(app.mfa_config).toBeUndefined();
    expect(readInstance(file("no-mfa.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: [] })).mfa).toBe(false);
  });

  test("with mfa the application asks for a second factor the organization allows, once a day", () => {
    const inst = readInstance(file("mfa.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: [], mfa: true }));
    expect(inst.mfa).toBe(true);
    // Infrastructure-only methods (SSH keys) never apply to a web application.
    const withMfa = accessApp(inst, "w123", ["biometrics", "security_key", "piv_key", "ssh_fido2_key"]);
    expect(withMfa.mfa_config).toEqual({ mfa_disabled: false, allowed_authenticators: ["biometrics", "security_key"], session_duration: "24h" });
  });

  test("mfa with no method allowed in the organization stops setup and says where to allow one", () => {
    const inst = readInstance(file("mfa2.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: [], mfa: true }));
    expect(() => accessApp(inst, "w123", [])).toThrow(/Access settings/);
    expect(() => accessApp(inst, "w123", ["piv_key"])).toThrow(/Access settings/);
    expect(() => readInstance(file("mfa3.json", { name: "my-bin", authorEmail: "me@example.com", allowlist: [], mfa: "yes" }))).toThrow(/mfa/);
  });

  test("the robots application opens exactly robots.txt, to everyone, and nothing else", () => {
    // A gated robots.txt is a policy no crawler can read; X refuses to build a card for a site whose robots.txt it
    // cannot fetch, which is why a Public Share previewed on WhatsApp and not on X.
    const app = robotsApp({ name: "my-bin", author: "me@example.com", allowlist: ["me@example.com"] }, "app.example.com");
    expect(app.name).toBe("htmlgate: my-bin robots");
    expect(app.domain).toBe("app.example.com/robots.txt");
    expect(app.destinations).toBeUndefined();
    expect(app.policies).toHaveLength(1);
    expect(app.policies[0].decision).toBe("bypass");
    expect(app.policies[0].include).toEqual([{ everyone: {} }]);
  });

  test("the robots application is found by path as well as by name", () => {
    // The check lives in setup's run, so this pins the shape it compares: the name and the exact domain.
    const app = robotsApp({ name: "my-bin" }, "app.example.com");
    expect(app.domain).toBe("app.example.com/robots.txt");
    expect(app.name).toBe("htmlgate: my-bin robots");
  });

  test("the deployed config keeps the rule that bundles the card poster", () => {
    // Without it, `wrangler deploy` builds the Worker without the image module and the card points at nothing.
    const config = workerConfig({ name: "my-bin", author: "me@example.com", allowlist: ["me@example.com"] }, { name: "my-bin-db", uuid: "00000000-0000-0000-0000-000000000000" }, { open: true, vars: {} });
    expect(config.rules).toEqual([{ type: "Data", globs: ["**/media/*.jpg"], fallthrough: true }]);
  });

  test("gates the Worker everywhere except the API and the public prefixes", () => {
    expect(app.destinations).toEqual([{
      type: "worker", worker_id: "w123",
      overrides: [
        { behavior: "public", path_pattern: "/api/*" }, { behavior: "public", path_pattern: "/p/*" },
        { behavior: "public", path_pattern: "/f/*" },
      ],
    }]);
  });

  test("admits named emails only: no Everyone, no domain, no login method", () => {
    expect(app.policies).toHaveLength(1);
    expect(app.policies[0].decision).toBe("allow");
    expect(app.policies[0].include).toEqual([{ email: { email: "me@example.com" } }, { email: { email: "a@b.c" } }]);
    expect(JSON.stringify(app)).not.toMatch(/everyone|email_domain|login_method/);
  });

  test("a sign-in cookie that other sites cannot make the browser send, and no script can read", () => {
    expect(app.same_site_cookie_attribute).toBe("lax");
    expect(app.http_only_cookie_attribute).toBe(true);
  });
});

describe("the token command", () => {
  let inst: Instance;
  // Started in a hook, with the hooks' longer timeout: on a busy host, starting wrangler dev alone can take 30 s.
  beforeAll(async () => {
    inst = await startInstance(settings(inject("teamUrl")));
  });
  afterAll(() => inst?.stop());

  // Each token command starts Wrangler against the local D1, which takes seconds per call on a busy host.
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
    await run(join(process.cwd(), "node_modules/.bin/wrangler"), ["d1", "execute", "htmlgate-dev", "--local", "--persist-to", inst.state, "--command",
      `INSERT INTO tokens (id, author, name, digest, created_at) VALUES ('0123456789ab', '${AUTHOR}', ${name}, 'x', 1)`], { env: { ...process.env, CI: "1" } });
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
    await expect(run("node", ["scripts/token.mjs", "create", "x'); DROP TABLE tokens; --", "--config", cfg, "--local", "--persist-to", dir])).rejects.toThrow(/name/);
  });
});

describe("each Instance's generated config", () => {
  test.each(["htmlgate-site", "htmlgate-site-preview"])("an Instance may not be named %s, the landing's own Worker", (name) => {
    const cfg = file(`reserved-${name}.json`, { name, authorEmail: AUTHOR, allowlist: [] });
    expect(() => readInstance(cfg)).toThrow(/landing/);
  });

  // Staging and production run setup from one checkout: one shared generated file would let the
  // token command act on whichever Instance was set up last.
  test("is a file of its own, named after the Instance", () => {
    const a = generatedConfig({ name: "htmlgate-staging" });
    const b = generatedConfig({ name: "htmlgate" });
    expect(a).toBe(join(process.cwd(), ".instance", "htmlgate-staging.wrangler.jsonc"));
    expect(b).toBe(join(process.cwd(), ".instance", "htmlgate.wrangler.jsonc"));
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
});

describe("strict operator CLI flag and response validation", () => {
  test("setup parseSetupArgs refuses unknown flags, --flag=value, and missing --config paths", () => {
    expect(parseSetupArgs([])).toEqual({ config: "instance.json", rotateTicketKey: false });
    expect(parseSetupArgs(["--config", ".instance/production.json", "--rotate-ticket-key"])).toEqual({ config: ".instance/production.json", rotateTicketKey: true });
    expect(() => parseSetupArgs(["--config=.instance/production.json"])).toThrow(/Unknown argument/);
    expect(() => parseSetupArgs(["--config"])).toThrow(/--config requires a path/);
    expect(() => parseSetupArgs(["--unknown"])).toThrow(/Unknown argument/);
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

  test("token parseArgs refuses unknown flags, --config=..., missing values, and extra args", () => {
    expect(parseTokenArgs(["list", "--config", "a.json"])).toEqual({ cmd: "list", arg: undefined, flags: { config: "a.json", local: false, persistTo: undefined } });
    expect(() => parseTokenArgs(["list", "--config=a.json"])).toThrow(/Unknown flag/);
    expect(() => parseTokenArgs(["list", "--config"])).toThrow(/--config requires a path/);
    expect(() => parseTokenArgs(["list", "--bogus"])).toThrow(/Unknown flag/);
    expect(() => parseTokenArgs(["revoke", "0123456789ab", "extra"])).toThrow(/Unexpected argument/);
  });

  test("edge benchmark args refuse non-finite/negative --gap and cleartext remote --base without leaking rejected URLs", () => {
    expect(parseEdgeBase("https://htmlgate.com/").url).toBe("https://htmlgate.com");
    expect(parseEdgeBase("http://127.0.0.1:8787").url).toBe("http://127.0.0.1:8787");
    expect(() => parseEdgeBase("http://htmlgate.com")).toThrow(/https or loopback/);
    expect(() => parseEdgeBase("https://htmlgate.com|a=1|b=2")).toThrow(/at most one/);
    for (const secretUrl of [
      "https://user:SECRET_MARKER_1@htmlgate.com/",
      "https://htmlgate.com/?token=SECRET_MARKER_2",
      "https://htmlgate.com/#SECRET_MARKER_3",
      "http://htmlgate.com/SECRET_MARKER_4",
      "not a url SECRET_MARKER_5",
    ]) {
      let msg = "";
      try { parseEdgeBase(secretUrl); } catch (e) { msg = String(e); }
      expect(msg).not.toBe("");
      expect(msg).not.toContain("SECRET_MARKER");
    }
    expect(() => parseEdgeArgs(["--base", "https://htmlgate.com", "--paths", "/", "--gap", "abc"])).toThrow(/non-negative/);
    expect(() => parseEdgeArgs(["--base", "https://htmlgate.com", "--paths", "/", "--gap", "-1"])).toThrow(/non-negative/);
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

    // gated() fails if contentUrl /c/<64>/raw redirects to Access instead of answering 404
    const team = "https://team.cloudflareaccess.com";
    let cStatus = 302;
    const bounded = async <T>(check: Promise<T>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([check, new Promise<"hung">((r) => { timer = setTimeout(() => r("hung"), 2500); })]);
      } finally {
        clearTimeout(timer);
      }
    };
    const server = createServer((req, res) => {
      if (req.url === "/") { res.writeHead(302, { location: `${team}/cdn-cgi/access/login/${req.headers.host}?kid=aud1` }).end(); return; }
      if (req.url === "/api/shares") { res.writeHead(401).end(); return; }
      if (req.url!.startsWith("/c/")) { res.writeHead(cStatus).end(); return; }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      expect(await bounded(gated(origin, { teamUrl: team, aud: "aud1", contentUrl: origin }, { budgetMs: 250, pauseMs: 40 }))).toBe(false);
      cStatus = 404;
      expect(await bounded(gated(origin, { teamUrl: team, aud: "aud1", contentUrl: origin }, { budgetMs: 1000, pauseMs: 40 }))).toBe(true);
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });
});
