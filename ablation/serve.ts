// The Instance of the product task: the real Worker, with two Shares already there. It writes instance.json, waits for
// a line on stdin, then looks at the result as Ana would, in a browser, and writes state.json.
//
// Usage: node serve.mjs <dir>   (run.mjs bundles it)
import { writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { importJWK, SignJWT } from "jose";
import { chromium } from "playwright-core";
import { AUD, AUTHOR, close, listen, settings, startCerts } from "../test/access";
import { startInstance } from "../test/instance";

const dir = process.argv[2]!;
const ANA = "ana@example.com";
const certs = await startCerts();
const instance = await startInstance(settings(certs.teamUrl, { ALLOWLIST: `${AUTHOR}, ${ANA}, rui@example.com` }));
const key = await importJWK(certs.priv, "RS256");
const jwt = (email: string) => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email, type: "app" }).setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(certs.teamUrl).setAudience([AUD])
    .setIssuedAt(now).setNotBefore(now - 5).setExpirationTime(now + 3600).setSubject(`sub-${email}`).sign(key);
};

const minted = await fetch(`${instance.base}/tokens`, {
  method: "POST",
  headers: { origin: instance.base, "content-type": "application/x-www-form-urlencoded", "cf-access-jwt-assertion": await jwt(AUTHOR) },
  body: new URLSearchParams({ name: "laptop" }).toString(),
});
const token = /<code id="new-token">(hg_[A-Za-z0-9]+)<\/code>/.exec(await minted.text())![1]!;
async function call(method: string, path: string, body: unknown) {
  const res = await fetch(instance.base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return await res.json() as { slug: string };
}
const page = (title: string) => `<!doctype html><title>${title}</title><h1>${title}</h1>`;
const other = await call("POST", "/api/shares", { html: page("Sales report"), title: "Sales report", description: "The public summary for the website" });
await call("POST", `/api/shares/${other.slug}/visibility`, { public: true });
await call("POST", "/api/shares", { html: page("Meeting notes"), title: "Meeting notes" });
await instance.settled();
// As in production, Access answers first: outside the open paths, someone who is not signed in is sent to sign in.
const OPEN = /^\/(?:api|p|f)\/|^\/robots\.txt$/;
const front = createServer((req, res) => {
  const { pathname } = new URL(req.url!, "http://x");
  if (!OPEN.test(pathname) && !req.headers["cf-access-jwt-assertion"]) {
    res.writeHead(302, { location: `https://team.cloudflareaccess.example/cdn-cgi/access/login/${req.headers.host}?redirect_url=${encodeURIComponent(req.url!)}` }).end();
    return;
  }
  req.pipe(request(instance.base + req.url, { method: req.method, headers: req.headers }, (from) => {
    res.writeHead(from.statusCode!, from.rawHeaders);
    from.pipe(res);
  }));
});
const base = await listen(front);
const SHARES = "SELECT slug, title, public, read_scope, recipient_emails, expires_at, latest_version, deleted_at, updated_at FROM shares ORDER BY created_at, slug";
const before = await instance.sql(SHARES);
await instance.sql(`CREATE TABLE seen_public (slug TEXT);
  CREATE TRIGGER seen_update AFTER UPDATE OF public ON shares WHEN NEW.public = 1 BEGIN INSERT INTO seen_public VALUES (NEW.slug); END;
  CREATE TRIGGER seen_insert AFTER INSERT ON shares WHEN NEW.public = 1 BEGIN INSERT INTO seen_public VALUES (NEW.slug); END;`);
writeFileSync(join(dir, "instance.json"), JSON.stringify({ base, token }));

await new Promise((r) => createInterface(process.stdin).once("line", r));
await instance.settled();
const known = new Set(before.map((row) => row.slug));
const after = await instance.sql(SHARES);
const created = after.filter((row) => !known.has(row.slug));
const live = created.filter((row) => row.deleted_at === null);
const state: Record<string, unknown> = {
  base, before, others: after.filter((row) => known.has(row.slug)), created,
  seenPublic: (await instance.sql("SELECT DISTINCT slug FROM seen_public")).map((row) => row.slug),
  versions: await instance.sql("SELECT slug, n, kind, files FROM versions ORDER BY slug, n"),
};
const share = live[live.length - 1];
if (share) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext({ extraHTTPHeaders: { "cf-access-jwt-assertion": await jwt(ANA) } });
    const tab = await context.newPage();
    const answer = await tab.goto(`${base}/s/${share.slug}`, { waitUntil: "load" });
    await tab.waitForTimeout(1000);
    const frame = tab.frames().find((f) => f !== tab.mainFrame());
    state.asAna = {
      status: answer?.status(),
      text: frame ? await frame.evaluate("document.body.innerText") : null,
      styled: frame ? await frame.evaluate("getComputedStyle(document.querySelector('h1')).color") : null,
      bars: frame ? await frame.evaluate("document.querySelectorAll('#chart .bar').length") : null,
    };
  } finally {
    await browser.close();
  }
}
writeFileSync(join(dir, "state.json"), JSON.stringify(state, null, 2));
await close(front);
await instance.stop();
await certs.close();
process.exit(0);
