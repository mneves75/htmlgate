#!/usr/bin/env node
// Sets up or updates an Instance on the Operator's own Cloudflare account. Safe to run again.
// Needs Wrangler and Cloudflare's `cf` CLI, both logged in to that account.
// Order (issue #18): domain check, database, migrations, deploy with workers.dev off, Access
// application, deploy with the custom domain on (or workers.dev, without one). The Worker is never reachable before its gate exists, and it
// refuses every gated request on its own if the gate is ever removed.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readArgs, send } from "./lib.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = join(ROOT, "node_modules/.bin/wrangler");
// The project pins cf like Wrangler: a global cf of another version may lack renamed commands.
const CF = join(ROOT, "node_modules/.bin/cf");
const PUBLIC_PATHS = ["/api/*", "/p/*", "/f/*"];
const CRONS = ["17 * * * *"];
const LOCATION_HINTS = ["wnam", "enam", "weur", "eeur", "apac", "oc"];
const R2_JURISDICTIONS = ["eu", "fedramp"];

function parseLocationHint(raw, field) {
  if (raw === undefined) return undefined;
  if (raw === "sam") {
    throw new Error(`${field} "sam" is not supported by Cloudflare D1/R2. Omit ${field} or use "enam" (nearest North America East hint for South America).`);
  }
  if (typeof raw !== "string" || !LOCATION_HINTS.includes(raw)) {
    throw new Error(`${field} must be one of ${LOCATION_HINTS.join(", ")}.`);
  }
  return raw;
}

export const generatedConfig = (inst) => join(ROOT, ".instance", `${inst.name}.wrangler.jsonc`);

const SETTINGS = new Set([
  "name", "authorEmail", "allowlist", "domain", "language", "expiryDays", "maxExpiryDays", "defaultVisibility", "storageLimitGB", "mfa", "guestAccess",
  "contentDomain", "d1Location", "r2Location", "r2Jurisdiction", "rateLimitNamespaceBase", "staging", "bootstrapStorage",
]);

export function readInstance(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Cannot read ${path}: ${e.message}. Copy instance.example.json to instance.json and fill it in.`, { cause: e });
  }
  const unknown = Object.keys(raw).filter((key) => !SETTINGS.has(key));
  if (unknown.length) throw new Error(`${path} has unknown settings: ${unknown.join(", ")}. The settings are ${[...SETTINGS].join(", ")}.`);
  const email = /^[^\s@,]+@[^\s@,]+$/;
  if (typeof raw.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,52}$/.test(raw.name)) {
    throw new Error("name must be 1 to 53 lowercase letters, digits or '-', starting with a letter or digit.");
  }
  if (raw.name === "htmlgate-site" || raw.name === "htmlgate-site-preview") {
    throw new Error(`name ${raw.name} belongs to the htmlgate landing's Worker. Pick another name.`);
  }
  if (typeof raw.authorEmail !== "string" || !email.test(raw.authorEmail)) throw new Error("authorEmail must be an email address.");
  if (!Array.isArray(raw.allowlist) || !raw.allowlist.every((e) => typeof e === "string" && email.test(e))) {
    throw new Error("allowlist must be a list of email addresses (it may be empty; the Author is always allowed).");
  }
  const hostname = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const domain = typeof raw.domain === "string" ? raw.domain.trim().toLowerCase() : raw.domain;
  if (domain !== undefined && (typeof domain !== "string" || !hostname.test(domain) || domain.length > 253)) {
    throw new Error("domain must be a hostname such as html.example.com, without https:// or a path.");
  }
  const language = raw.language === undefined ? "en" : raw.language;
  if (language !== "en" && language !== "pt-BR") throw new Error('language must be "en" or "pt-BR" (default "en").');
  const maxExpiryDays = raw.maxExpiryDays;
  if (maxExpiryDays !== undefined && (!Number.isSafeInteger(maxExpiryDays) || maxExpiryDays < 1 || maxExpiryDays > 3650)) {
    throw new Error("maxExpiryDays must be a whole number of days from 1 to 3650.");
  }
  const expiryDays = raw.expiryDays === undefined ? (maxExpiryDays !== undefined ? Math.min(30, maxExpiryDays) : 30) : raw.expiryDays;
  if (!Number.isSafeInteger(expiryDays) || expiryDays < 0 || expiryDays > 3650) {
    throw new Error("expiryDays must be a whole number of days from 0 (never) to 3650.");
  }
  if (maxExpiryDays !== undefined && (expiryDays === 0 || expiryDays > maxExpiryDays)) {
    throw new Error("expiryDays must be from 1 to maxExpiryDays when maxExpiryDays is set.");
  }
  const defaultVisibility = raw.defaultVisibility;
  if (defaultVisibility !== undefined && defaultVisibility !== "gated" && defaultVisibility !== "private") {
    throw new Error('defaultVisibility must be "gated" or "private" (default "gated").');
  }
  const { storageLimitGB } = raw;
  if (storageLimitGB !== undefined && !(typeof storageLimitGB === "number" && storageLimitGB >= 0.001 && storageLimitGB <= 100_000)) {
    throw new Error("storageLimitGB must be a number of gigabytes from 0.001 to 100000 (default 5).");
  }
  const mfa = raw.mfa === undefined ? false : raw.mfa;
  if (typeof mfa !== "boolean") throw new Error("mfa must be true or false (default false).");
  const staging = raw.staging === undefined ? false : raw.staging;
  if (typeof staging !== "boolean") throw new Error("staging must be true or false (default false).");
  // ASCII letters only: the fold the Worker applies to a sign-in's email (src/access.ts).
  // A non-ASCII capital is refused: 0.1.24 stored its rows under the Unicode lowercase, which this fold no longer reaches.
  const fold = (e) => {
    const folded = e.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (folded !== folded.toLowerCase()) throw new Error(`Write ${e.trim()} in lowercase: htmlgate lowercases only A to Z in an email.`);
    return folded;
  };
  const author = fold(raw.authorEmail);
  const allowlist = [...new Set([author, ...raw.allowlist.map(fold)])];
  if (raw.guestAccess !== undefined && (typeof raw.guestAccess !== "boolean" || (raw.guestAccess && !domain))) {
    throw new Error("guestAccess must be a boolean and requires a custom domain when enabled.");
  }
  const d1Location = parseLocationHint(raw.d1Location, "d1Location");
  const r2Location = parseLocationHint(raw.r2Location, "r2Location");
  const r2Jurisdiction = raw.r2Jurisdiction;
  if (r2Jurisdiction !== undefined && (typeof r2Jurisdiction !== "string" || !R2_JURISDICTIONS.includes(r2Jurisdiction))) {
    throw new Error('r2Jurisdiction must be "eu" or "fedramp".');
  }
  const contentDomain = typeof raw.contentDomain === "string" ? raw.contentDomain.trim().toLowerCase() : raw.contentDomain;
  if (contentDomain !== undefined) {
    if (typeof contentDomain !== "string" || !hostname.test(contentDomain) || contentDomain.length > 253) {
      throw new Error("contentDomain must be a hostname such as content.example.com, without https:// or a path.");
    }
    if (!domain) throw new Error("contentDomain requires domain to be set.");
    if (contentDomain === domain) throw new Error("contentDomain must be a different hostname from domain.");
  }
  const rateLimitNamespaceBase = raw.rateLimitNamespaceBase;
  if (rateLimitNamespaceBase !== undefined && (!Number.isSafeInteger(rateLimitNamespaceBase) || rateLimitNamespaceBase < 1000 || rateLimitNamespaceBase > 999999998)) {
    throw new Error("rateLimitNamespaceBase must be a whole number from 1000 to 999999998.");
  }
  return {
    name: raw.name, author, allowlist, domain, language, expiryDays, mfa, staging,
    ...(maxExpiryDays !== undefined ? { maxExpiryDays } : {}),
    ...(defaultVisibility !== undefined ? { defaultVisibility } : {}),
    ...(storageLimitGB !== undefined ? { storageLimitGB } : {}),
    ...(raw.guestAccess ? { guestAccess: true } : {}),
    ...(d1Location !== undefined ? { d1Location } : {}),
    ...(r2Location !== undefined ? { r2Location } : {}),
    ...(r2Jurisdiction !== undefined ? { r2Jurisdiction } : {}),
    ...(contentDomain !== undefined ? { contentDomain } : {}),
    ...(rateLimitNamespaceBase !== undefined ? { rateLimitNamespaceBase } : {}),
    ...(raw.bootstrapStorage === undefined ? {} : { bootstrapStorage: raw.bootstrapStorage }),
  };
}

export const instanceVars = (inst, teamUrl, aud, guestAud) => ({
  ACCESS_TEAM_URL: teamUrl, ACCESS_AUD: aud, AUTHOR_EMAIL: inst.author, ALLOWLIST: inst.allowlist.join(","), LANGUAGE: inst.language,
  EXPIRY_DAYS: String(inst.expiryDays),
  ...(inst.maxExpiryDays !== undefined ? { MAX_EXPIRY_DAYS: String(inst.maxExpiryDays) } : {}),
  ...(inst.defaultVisibility !== undefined ? { DEFAULT_VISIBILITY: inst.defaultVisibility } : {}),
  ...(inst.storageLimitGB !== undefined ? { STORAGE_LIMIT_BYTES: String(Math.round(inst.storageLimitGB * 1e9)) } : {}),
  ...(inst.contentDomain ? { CONTENT_DOMAIN: inst.contentDomain, PRIMARY_DOMAIN: inst.domain } : {}),
  ...(guestAud ? { ACCESS_GUEST_AUD: guestAud } : {}),
});

export function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" }, maxBuffer: 2 ** 28, ...opts });
  } catch (e) {
    throw new Error(`${cmd} ${args.slice(0, 4).join(" ")} failed:\n${(e.stderr || e.stdout || e.message).toString().slice(0, 2000)}`, { cause: e });
  }
}

/**
 * Runs SQL on the Instance's database, or with --local on the one `wrangler dev` keeps, and answers the last statement's
 * result. Not `--file`: remotely that runs as an import, which can interrupt the Instance and returns no rows.
 */
export function d1(sql, inst, { local, "persist-to": kept }, config = generatedConfig(inst), statements = 1) {
  if (local && !kept) throw new Error("--local needs --persist-to <directory>.");
  const target = local ? ["--local", "--persist-to", kept, "-c", join(ROOT, "wrangler.jsonc")] : ["--remote", "-c", config];
  const results = JSON.parse(sh(WRANGLER, ["d1", "execute", local ? "htmlgate-dev" : `${inst.name}-db`, "--json", "--command", sql, ...target]));
  if (!Array.isArray(results) || results.length !== statements || results.some((r) => r?.success !== true || !Array.isArray(r.results))) {
    throw new Error("Wrangler did not confirm the database operation.");
  }
  return results.at(-1);
}

/** cf answers a list with its first page and says nothing about the rest, and asks before it destroys, which no one can answer here. */
export function cfArgs(args) {
  if (args.includes("list") && !["--per-page", "--name", "--bucket-name"].some((flag) => args.includes(flag))) {
    throw new Error(`cf ${args.join(" ")} may return only the first page. Read every page, or ask for one name.`);
  }
  return ["delete", "revoke-tokens"].some((verb) => args.includes(verb)) && !args.includes("--force") ? [...args, "--force"] : args;
}

export const cf = (...args) => JSON.parse(sh(CF, cfArgs(args)));

const DEPLOYED = ["src", "site", "migrations", "packages/cli/src", "scripts", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json"];
const gitStatus = () => {
  const root = sh("git", ["rev-parse", "--show-toplevel"]).trim();
  if (realpathSync(root) !== realpathSync(ROOT)) {
    throw new Error("Git checkout root does not match this project. Use a Git clone or registered worktree rooted at the project directory.");
  }
  return sh("git", ["status", "--porcelain", "--untracked-files=all", "--", ...DEPLOYED]);
};

export function checkCleanTree(status = gitStatus) {
  const dirty = status().trim();
  if (dirty) throw new Error(`These files have uncommitted changes. Commit or restore them, then deploy:\n${dirty}`);
}

/** Who Wrangler is logged in as. Logged out, `whoami --json` still prints its JSON but exits 1, so read stdout either way. */
export function wranglerWho(env = process.env) {
  let out;
  try {
    out = execFileSync(WRANGLER, ["whoami", "--json"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...env, CI: "1" } });
  } catch (e) {
    out = String(e.stdout ?? "");
  }
  try {
    return JSON.parse(out);
  } catch {
    throw new Error("Wrangler could not say which account it is logged in to. Run `pnpm exec wrangler whoami` to see why.");
  }
}

export function checkSameAccount(wranglerWho, cfWho, env) {
  if (!wranglerWho?.loggedIn) throw new Error("Wrangler is not logged in. Run `pnpm exec wrangler login`.");
  if (!cfWho?.tokenValid) throw new Error("cf is not logged in. Run `pnpm exec cf auth login`.");
  const w = Array.isArray(wranglerWho.accounts) ? wranglerWho.accounts : [];
  const c = Array.isArray(cfWho.accounts) ? cfWho.accounts : [];
  let mine;
  if (env.CLOUDFLARE_ACCOUNT_ID) {
    mine = w.find((a) => a.id === env.CLOUDFLARE_ACCOUNT_ID);
    if (!mine && !w.length) throw new Error("Wrangler's login lists no accounts, so setup cannot check CLOUDFLARE_ACCOUNT_ID. Give its API token Account Settings: Read.");
    if (!mine) throw new Error("CLOUDFLARE_ACCOUNT_ID names an account Wrangler's login cannot reach.");
  } else if (w.length === 1) {
    mine = w[0];
  } else {
    throw new Error(w.length ? "Wrangler's login reaches several accounts. Set CLOUDFLARE_ACCOUNT_ID to the one for this Instance." : "Wrangler's login reaches no account.");
  }
  if (c.length !== 1) {
    throw new Error(c.length
      ? "cf's login reaches several accounts, and setup cannot tell which one cf would act on. Use a cf login or token scoped to one account (`cf auth create`, then `cf auth activate`)."
      : "cf's login reaches no account.");
  }
  if (c[0].id !== mine.id) throw new Error(`Wrangler would use the account "${mine.name}" and cf the account "${c[0].name}". Log both in to the same account.`);
  if (typeof mine.id !== "string" || !mine.id) throw new Error("The tools did not identify the shared Cloudflare account.");
  return mine.id;
}

export const bodiesBucket = (inst) => `${inst.name}-bodies`;

// `open: false` deploys a Worker that answers at no hostname; only the gated deploy opens it, at the domain if there is
// one and otherwise at workers.dev. With a domain, workers.dev stays off: it has no WAF and no Always Use HTTPS.
export function workerConfig(inst, db, { open, vars, accountId }) {
  const rateLimitBase = inst.rateLimitNamespaceBase ?? 1001;
  return {
    name: inst.name,
    ...(accountId === undefined ? {} : { account_id: accountId }),
    main: "../src/index.ts",
    compatibility_date: "2026-09-29",
    workers_dev: open && !inst.domain,
    ...(open && inst.domain ? {
      routes: [
        { pattern: inst.domain, custom_domain: true },
        ...(inst.contentDomain ? [{ pattern: inst.contentDomain, custom_domain: true }] : []),
      ],
    } : {}),
    preview_urls: false,
    d1_databases: [{ binding: "DB", database_name: db.name, database_id: db.uuid, migrations_dir: "../migrations" }],
    r2_buckets: [{ binding: "BODIES", bucket_name: bodiesBucket(inst), ...(inst.r2Jurisdiction ? { jurisdiction: inst.r2Jurisdiction } : {}) }],
    ratelimits: [
      { name: "WRITE_LIMIT", namespace_id: String(rateLimitBase), simple: { limit: 60, period: 60 } },
      { name: "VIEW_LIMIT", namespace_id: String(rateLimitBase + 1), simple: { limit: 1, period: 60 } },
    ],
    triggers: { crons: inst.staging ? [] : CRONS },
    // No `limits.cpu_ms`, as the owner decided on 2026-10-12: nobody has measured the largest valid zip or cleanup, and a limit would cut it off.
    rules: [{ type: "Data", globs: ["**/media/*.jpg"], fallthrough: true }],
    observability: { enabled: true, logs: { enabled: true, invocation_logs: false }, traces: { enabled: false } },
    vars: { ...vars, HTMLGATE_INSTANCE: inst.name },
  };
}

export function deploymentUrls(inst, output) {
  const dev = /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(output)?.[0];
  if (inst.domain) {
    if (dev) throw new Error(`Deployed, but Wrangler printed ${dev}: workers.dev is still on. Turn it off in the dashboard (Workers, ${inst.name}, Settings, Domains & Routes) and run setup again.`);
    return [`https://${inst.domain}`];
  }
  if (!dev) throw new Error("Deployed, but Wrangler printed no workers.dev URL.");
  return [dev];
}

function ensureInstanceDir(dir) {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${dir} must be a real directory, not a symbolic link.`);
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  chmodSync(dir, 0o700);
}

function writePrivateAtomic(file, content, { fsyncDir = false } = {}) {
  const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, content, { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, file);
    if (fsyncDir) {
      const dir = openSync(dirname(file), "r");
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

function writeConfig(inst, db, opts) {
  const file = generatedConfig(inst);
  ensureInstanceDir(dirname(file));
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${file} is a symbolic link; refusing to overwrite it.`);
  writePrivateAtomic(file, "// Generated by scripts/setup.mjs. Do not edit; do not commit.\n" + JSON.stringify(workerConfig(inst, db, opts), null, 2) + "\n");
}

// cf pages silently, so read every page until an empty one. The cap stops a CLI that ignores --page.
export function listWorkers(cf) {
  const all = [];
  for (let page = 1; page <= 1000; page++) {
    const batch = cf("workers", "list", "--per-page", "100", "--page", String(page));
    if (!Array.isArray(batch)) throw new Error("cf returned no Worker list.");
    if (batch.length === 0) return all;
    all.push(...batch);
  }
  throw new Error("cf kept returning Workers past page 1000.");
}

// Access lists page silently too. A partial list cannot prove that a name or destination is free.
export function listApplications(cfImpl = cf) {
  const all = [];
  for (let page = 1; page <= 1000; page++) {
    const batch = cfImpl("zero-trust", "access", "applications", "list", "--per-page", "1000", "--page", String(page));
    if (!Array.isArray(batch)) throw new Error("cf returned no Access application list.");
    if (!batch.length) return all;
    all.push(...batch);
  }
  throw new Error("cf kept returning Access applications past page 1000.");
}

// cf omits the cursor, so advance by name and require an empty terminal page.
function listBuckets(jurisdiction) {
  const all = [];
  let after = "";
  for (let page = 1; page <= 1000; page++) {
    const buckets = cf("r2", "buckets", "list", "--per-page", "1000", "--order", "name", "--direction", "asc", ...(jurisdiction ? ["--cf-r2-jurisdiction", jurisdiction] : []), ...(after ? ["--start-after", after] : []))?.buckets;
    if (!Array.isArray(buckets) || buckets.some((b) => !b || typeof b.name !== "string")) throw new Error("Malformed R2 bucket list.");
    if (!buckets.length) return all;
    for (const bucket of buckets) {
      if (bucket.name <= after) throw new Error("R2 bucket names are ambiguous or not advancing.");
      after = bucket.name;
    }
    all.push(...buckets);
  }
  throw new Error("cf kept returning R2 buckets past page 1000.");
}

function namedOwnedResource(items, name, what, instName) {
  if (items.some((item) => !item || typeof item.name !== "string" || !item.name || typeof item.id !== "string" || !item.id)
    || new Set(items.map((item) => item.id)).size !== items.length) {
    throw new Error(`Malformed or ambiguous ${what} list; cannot establish Instance ownership.`);
  }
  const matches = items.filter((item) => item.name === name);
  if (matches.length > 1) throw new Error(`Ambiguous ${what} ownership for ${instName}.`);
  return matches[0];
}

function areValidDestinations(apps) {
  return apps.every((a) => !Object.hasOwn(a, "destinations") || (Array.isArray(a.destinations) && a.destinations.every((d) => {
    if (!d || typeof d !== "object" || Array.isArray(d)) return false;
    if (d.type === "worker" || d.type === "preview_worker") return typeof d.worker_id === "string" && d.worker_id.trim().length > 0;
    if (Object.hasOwn(d, "worker_id")) return false;
    if (d.type === undefined || d.type === "public") return d.uri === undefined || typeof d.uri === "string";
    return ["private", "via_mcp_server_portal", "all_workers", "all_preview_workers"].includes(d.type);
  })));
}

function checkVersionBindings(inst, db, app, version, requireAppAudience, guestAudience) {
  const detail = JSON.parse(sh(WRANGLER, ["versions", "view", version.version_id, "--name", inst.name, "--json"]));
  const bindings = detail?.resources?.bindings;
  if (!Array.isArray(bindings) || bindings.some((b) => !b || typeof b.name !== "string" || typeof b.type !== "string")) {
    throw new Error("Missing or malformed active Worker bindings.");
  }
  const one = (name) => {
    const matches = bindings.filter((b) => b.name === name);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const database = one("DB");
  const bodies = one("BODIES");
  if (database?.type !== "d1" || database.id !== db.uuid || bodies?.type !== "r2_bucket" || bodies.bucket_name !== bodiesBucket(inst) || !matchesBucketJurisdiction(bodies.jurisdiction, inst.r2Jurisdiction)) {
    throw new Error("Active Worker bindings do not belong to this Instance.");
  }
  if (!app) {
    const marker = one("HTMLGATE_INSTANCE");
    if (marker?.type !== "plain_text" || marker.text !== inst.name
      || bindings.some((b) => ["ACCESS_TEAM_URL", "ACCESS_AUD", "ACCESS_GUEST_AUD", "AUTHOR_EMAIL", "ALLOWLIST"].includes(b.name))) {
      throw new Error("Worker is not a marked closed htmlgate bootstrap; cannot establish Instance ownership.");
    }
  }
  if (requireAppAudience) {
    const guest = bindings.filter((b) => b.name === "ACCESS_GUEST_AUD");
    if (guestAudience ? guest.length !== 1 || guest[0].type !== "plain_text" || guest[0].text !== guestAudience : guest.length !== 0) {
      throw new Error("Active Worker guest audience does not match its Access application.");
    }
    const audience = one("ACCESS_AUD");
    if (audience?.type !== "plain_text" || audience.text !== app.aud) {
      throw new Error("Active Worker audience does not match its Access application.");
    }
  }
}

export function checkOwnership(inst, db, workers, apps, { requireAppAudience = false, guestAudience } = {}) {
  const worker = namedOwnedResource(workers, inst.name, "Worker", inst.name);
  const app = namedOwnedResource(apps, `htmlgate: ${inst.name}`, "Access application", inst.name);
  const validDestinations = areValidDestinations(apps);
  if (!validDestinations) throw new Error("Malformed Access destinations; cannot establish Instance ownership.");
  if (!worker) {
    if (app) throw new Error("An Access application exists without its Worker; cannot establish Instance ownership.");
    return { worker, app };
  }
  if (requireAppAudience && (typeof app?.aud !== "string" || !app.aud)) throw new Error("Missing Access application audience; cannot establish Instance ownership.");
  if (!db?.uuid) throw new Error(`Worker ${inst.name} exists without this Instance's database; pick another name.`);
  // Exact Worker destinations override account-wide policies; preview-only destinations have their own scope.
  const attached = apps.filter((a) => Array.isArray(a.destinations) && a.destinations.some((d) => d?.type === "worker" && d.worker_id === worker.id));
  if (app) {
    if (app.type !== "self_hosted" || !Array.isArray(app.destinations) || app.destinations.length !== 1
      || app.destinations[0]?.type !== "worker" || app.destinations[0].worker_id !== worker.id
      || attached.length !== 1 || attached[0].id !== app.id) {
      throw new Error("Access application does not uniquely belong to this Instance's Worker.");
    }
  } else if (attached.length) throw new Error("Another Access application owns this Worker.");

  const active = cf("workers", "deployments", "list", "--worker", inst.name, "--page", "1", "--per-page", "1");
  const versions = active?.deployments?.[0]?.versions;
  if (!Array.isArray(active?.deployments) || active.deployments.length !== 1 || !Array.isArray(versions) || !versions.length
    || versions.some((v) => !v || typeof v.version_id !== "string" || !v.version_id || typeof v.percentage !== "number" || !Number.isFinite(v.percentage) || v.percentage < 0 || v.percentage > 100)
    || new Set(versions.map((v) => v.version_id)).size !== versions.length
    || Math.abs(versions.reduce((total, v) => total + v.percentage, 0) - 100) > 0.000001) {
    throw new Error("Missing or malformed active deployment; cannot establish Instance ownership.");
  }
  for (const version of versions.filter((v) => v.percentage > 0)) {
    checkVersionBindings(inst, db, app, version, requireAppAudience, guestAudience);
  }
  return { worker, app };
}

const databaseName = (inst) => `${inst.name}-db`;
const isDatabaseId = (id) => typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);

export function findDatabase(inst) {
  const list = JSON.parse(sh(WRANGLER, ["d1", "list", "--json"]));
  if (!Array.isArray(list) || list.some((d) => !d || typeof d.name !== "string" || !isDatabaseId(d.uuid))) throw new Error("Malformed database list.");
  const matches = list.filter((d) => d.name === databaseName(inst));
  if (matches.length > 1) throw new Error("Ambiguous Instance database name.");
  return matches[0];
}

export const isDefaultBucketJurisdiction = (jurisdiction) => jurisdiction === undefined || jurisdiction === "default";
export const matchesBucketJurisdiction = (actual, expected) => expected ? actual === expected : isDefaultBucketJurisdiction(actual);
const bucketIdentity = (bucket) => ({ createdAt: bucket?.creation_date, jurisdiction: bucket?.jurisdiction === undefined ? "default" : bucket.jurisdiction });
const validBucketIdentity = (bucket, expectedJurisdiction) => typeof bucket?.createdAt === "string" && Number.isFinite(Date.parse(bucket.createdAt))
  && matchesBucketJurisdiction(bucket.jurisdiction, expectedJurisdiction);
const sameBucket = (a, b) => a.createdAt === b.createdAt && a.jurisdiction === b.jurisdiction;

function checkBucketPrivacy(bucket, jurisdiction) {
  const jArgs = jurisdiction ? ["--cf-r2-jurisdiction", jurisdiction] : [];
  const managed = cf("r2", "buckets", "domains", "managed", "get", bucket, ...jArgs);
  const custom = cf("r2", "buckets", "domains", "custom", "list", "--bucket-name", bucket, ...jArgs);
  if (managed?.enabled !== false || !Array.isArray(custom?.domains) || custom.domains.some((d) => !d || d.enabled !== false)) throw new Error("The reused R2 bucket is public or its privacy is unknown. Disable every public domain before setup.");
}

function checkStorageProof(proof, accountId, db, bucket, source, expectedJurisdiction) {
  if (!proof || proof.accountId !== accountId || !(Object.hasOwn(proof, "databaseId") || Object.hasOwn(proof, "bucket"))) {
    throw new Error(`Invalid bootstrap storage ${source} for this account.`);
  }
  if (Object.hasOwn(proof, "databaseId") && (!isDatabaseId(proof.databaseId) || proof.databaseId !== db?.uuid)) {
    throw new Error(`The database does not match the bootstrap storage ${source}.`);
  }
  if (Object.hasOwn(proof, "bucket") && (!validBucketIdentity(proof.bucket, expectedJurisdiction) || !sameBucket(proof.bucket, bucketIdentity(bucket)))) {
    throw new Error(`The R2 bucket does not match the bootstrap storage ${source}.`);
  }
}

function readBootstrapReceipt(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077)) throw new Error("expected a private regular file (0600)");
    return JSON.parse(readFileSync(fd, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`Cannot read bootstrap storage receipt: ${e.message}`, { cause: e });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function writeBootstrapReceipt(file, proof) {
  try {
    writePrivateAtomic(file, JSON.stringify(proof, null, 2) + "\n", { fsyncDir: true });
  } catch (e) {
    throw new Error(`Cannot save bootstrap storage receipt: ${e.message}. Before retrying, verify which resources were created and pin their identities in bootstrapStorage.`, { cause: e });
  }
}

function createStorageResource(name, ...args) {
  const out = sh(CF, [...args, "--name", name]);
  let resource;
  try { resource = JSON.parse(out); } catch {}
  if (resource?.name !== name) {
    throw new Error(`Cloudflare did not identify the created resource ${name}. Check the account and pin its identity in bootstrapStorage before retrying.`);
  }
  return resource;
}

// Wrangler runs here without a terminal, so it would replace an existing DNS record or move another
// Worker's Custom Domain without asking. This refuses any domain the Instance does not already own,
// before setup writes anything. `cf` is injected so the tests can stand in for the CLI.
// A Custom Domain's records are address records pointing at its Worker, so only an address record on the
// hostname can be replaced by it or stand in its way; mail records (MX, TXT, such as Email Routing's) stay beside it.
const ADDRESS_TYPES = new Set(["A", "AAAA", "CNAME"]);

function checkSingleDomain(inst, domain, cf) {
  if (!domain) return;
  const list = (what, ...args) => {
    const out = cf(...args);
    if (!Array.isArray(out)) throw new Error(`cf returned no ${what} list; cannot check domain ${domain}.`);
    return out;
  };
  const labels = domain.split(".");
  let zone;
  for (let i = 0; i < labels.length - 1 && !zone; i++) {
    const name = labels.slice(i).join(".");
    zone = list("zone", "zones", "list", "--name", name).find((z) => z.name === name && z.status === "active");
  }
  if (!zone) throw new Error(`domain ${domain}: no active zone on this Cloudflare account covers it. Add the zone first.`);

  // A Worker's Custom Domain ids are the `origin_worker_id` of the DNS records it manages.
  const workers = listWorkers(cf);
  const customDomains = (w) => (w.references?.domains ?? []).filter((d) => d.hostname === domain);
  const other = workers.find((w) => w.name !== inst.name && customDomains(w).length > 0);
  if (other) throw new Error(`domain ${domain} is a Custom Domain of the Worker ${other.name}. Setup will not move it.`);
  const ourDomainIds = new Set(workers.filter((w) => w.name === inst.name).flatMap(customDomains).map((d) => d.id).filter((id) => typeof id === "string" && id.length > 0));

  const records = [];
  for (let page = 1; ; page++) {
    if (page > 1000) throw new Error("cf kept returning DNS records past page 1000.");
    const batch = list("DNS record", "dns", "records", "list", "-z", zone.id, "--name", domain, "--per-page", "100", ...(page > 1 ? ["--page", String(page)] : []));
    if (batch.length === 0) break;
    records.push(...batch);
    if (batch.length < 100) break;
  }
  const foreign = records.find((r) => ADDRESS_TYPES.has(r.type) && !ourDomainIds.has(r.meta?.origin_worker_id));
  if (foreign) throw new Error(`domain ${domain} has a ${foreign.type} record that setup would replace. Remove it or pick another hostname.`);
}

export function checkDomain(inst, cf) {
  checkSingleDomain(inst, inst.domain, cf);
  if (inst.contentDomain) checkSingleDomain(inst, inst.contentDomain, cf);
}

export function isGateRedirect(status, location, { teamUrl, aud, host }) {
  if (status !== 302 || !location || !URL.canParse(location)) return false;
  const to = new URL(location);
  if (to.username || to.password) return false;
  if (to.origin !== teamUrl) return false;
  if (to.searchParams.get("kid") !== aud) return false;
  return to.pathname === `/cdn-cgi/access/login/${host}`;
}

// Polls because a freshly enabled workers.dev route answers 404 for a few seconds (issue #18), and a
// new custom domain needs its DNS record and certificate first. Every request ends by the deadline,
// so one hostname never takes longer than its budget plus one pause.
export async function gated(url, gate, { budgetMs = 180_000, pauseMs = 2000 } = {}) {
  const until = Date.now() + budgetMs;
  let home, api, files, share, cRaw, cFiles, ok = false;
  const done = () => ok && api.status === 401 && files.status === 404
    && (!gate.contentUrl || (cRaw?.status === 404 && cFiles?.status === 404));
  for (let i = 0; !done(); i++) {
    if (i) await new Promise((r) => setTimeout(r, pauseMs));
    const left = until - Date.now();
    if (left <= 0) break;
    try {
      const signal = AbortSignal.timeout(Math.min(10_000, left));
      home = await send(url + "/", { signal });
      api = await send(url + "/api/shares", { signal });
      files = await send(url + "/f/" + "A".repeat(64) + "/", { signal });
      if (gate.guestAud) share = await send(url + "/s/guest-access-check/pdf", { signal });
      if (gate.contentUrl) {
        cRaw = await send(gate.contentUrl + "/c/" + "A".repeat(64) + "/raw", { signal });
        cFiles = await send(gate.contentUrl + "/f/" + "A".repeat(64) + "/", { signal });
      }
    } catch {
      ok = false;
      continue;
    }
    const host = new URL(url).host;
    ok = isGateRedirect(home.status, home.headers.get("location"), { ...gate, host })
      && (!gate.guestAud || isGateRedirect(share.status, share.headers.get("location"), { teamUrl: gate.teamUrl, aud: gate.guestAud, host }));
  }
  const contentNote = gate.contentUrl ? `; ${gate.contentUrl} /c/=${cRaw?.status ?? "nothing"} /f/=${cFiles?.status ?? "nothing"} (404 expected)` : "";
  console.log(`  ${url}: ${done() ? "ok" : "NOT GATED"}: / answers ${home?.status ?? "nothing"}; /api/shares answers ${api?.status ?? "nothing"} (401 expected); /f/ answers ${files?.status ?? "nothing"} (404 expected)${contentNote}`);
  return done();
}

export const expectedPublicPaths = (inst) => (inst.contentDomain ? [...PUBLIC_PATHS, "/c/*"] : PUBLIC_PATHS);

export function hasRequiredPublicOverrides(app, inst) {
  const overrides = app?.destinations?.[0]?.overrides;
  if (!Array.isArray(overrides)) return false;
  return expectedPublicPaths(inst).every((p) => overrides.some((o) => o?.behavior === "public" && o?.path_pattern === p));
}

export function reconcileManagementAccessApp(management, inst, workerId, orgMfa = []) {
  const existingOverrides = Array.isArray(management?.destinations?.[0]?.overrides) ? management.destinations[0].overrides : [];
  const mergedOverrides = [...existingOverrides];
  for (const p of expectedPublicPaths(inst)) {
    if (!mergedOverrides.some((o) => o?.behavior === "public" && o?.path_pattern === p)) {
      mergedOverrides.push({ behavior: "public", path_pattern: p });
    }
  }
  const dest = { ...management?.destinations?.[0], type: "worker", worker_id: workerId, overrides: mergedOverrides };
  const { destinations: _destinations, ...base } = accessApp(inst, workerId, orgMfa);
  const allowlistName = `htmlgate: ${inst.name} allowlist`;
  const existingPolicies = management?.policies;
  const policies = Array.isArray(existingPolicies) && existingPolicies.length > 0
    ? (existingPolicies.length === 1 && existingPolicies[0]?.name === allowlistName
      ? [{ ...existingPolicies[0], ...base.policies[0] }]
      : existingPolicies)
    : base.policies;
  const mfaConfig = management?.mfa_config?.mfa_disabled === false ? management.mfa_config : base.mfa_config;
  return {
    ...base,
    name: management.name ?? base.name,
    session_duration: management.session_duration ?? base.session_duration,
    app_launcher_visible: management.app_launcher_visible ?? base.app_launcher_visible,
    ...(management.allow_authenticate_via_warp !== undefined ? { allow_authenticate_via_warp: management.allow_authenticate_via_warp } : {}),
    ...(management.auto_redirect_to_identity !== undefined ? { auto_redirect_to_identity: management.auto_redirect_to_identity } : {}),
    ...(Array.isArray(management.allowed_idps) ? { allowed_idps: management.allowed_idps } : {}),
    ...(mfaConfig ? { mfa_config: mfaConfig } : {}),
    destinations: [dest],
    policies,
  };
}

// Second factors Access can ask for in a browser; piv_key and ssh_fido2_key apply only to SSH applications.
const WEB_MFA = ["totp", "biometrics", "security_key"];

export function accessApp(inst, workerId, orgMfa = []) {
  const methods = orgMfa.filter((m) => WEB_MFA.includes(m));
  if (inst.mfa && !methods.length) {
    throw new Error("mfa is on, but the Zero Trust organization allows no second factor for web sign-in. In the dashboard: Zero Trust, Access controls, Access settings, Allow multi-factor authentication: choose Biometrics, Security key or Authenticator application, save, enrol yours at https://<team>.cloudflareaccess.com/AddMfaDevice, then run setup again.");
  }
  return {
    type: "self_hosted",
    name: `htmlgate: ${inst.name}`,
    session_duration: "24h",
    // Cloudflare's default is SameSite=None: another site could make a signed-in browser send the cookie. Lax still
    // goes with a top-level link to a Share. The token page's Fetch Metadata check stays the deciding defence.
    same_site_cookie_attribute: "lax",
    http_only_cookie_attribute: true,
    app_launcher_visible: false,
    destinations: [{ type: "worker", worker_id: workerId, overrides: expectedPublicPaths(inst).map((p) => ({ behavior: "public", path_pattern: p })) }],
    policies: [{ name: `htmlgate: ${inst.name} allowlist`, decision: "allow", include: inst.allowlist.map((email) => ({ email: { email } })) }],
    ...(inst.mfa ? { mfa_config: { mfa_disabled: false, allowed_authenticators: methods, session_duration: "24h" } } : {}),
  };
}

const guestName = (inst) => "htmlgate: " + inst.name + " guests";
const guestDomain = (inst) => inst.domain + "/s/*";

const sameStrings = (actual, expected) => Array.isArray(actual) && actual.length === expected.length
  && new Set(actual).size === expected.length && expected.every((value) => actual.includes(value));

function guestPolicy(app, label) {
  const policy = app.policies?.[0];
  if (app.policies?.length !== 1 || policy?.decision !== "allow" || !Array.isArray(policy.include)
    || ![policy.require, policy.exclude].every((rules) => rules == null || (Array.isArray(rules) && !rules.length))
    || (policy.session_duration && policy.session_duration !== app.session_duration)
    || (policy.mfa_config != null && Object.keys(policy.mfa_config).length)
    || policy.isolation_required || policy.purpose_justification_required
    || policy.approval_required || policy.approval_groups?.length) {
    throw new Error("Unsupported " + label + " Access policy for guest sign-in.");
  }
  return policy;
}

function guestMfa(app, label) {
  const mfa = app.mfa_config;
  if (mfa == null || (typeof mfa === "object" && !Array.isArray(mfa) && Object.keys(mfa).length === 0)) return undefined;
  if (mfa.mfa_disabled !== false || !Array.isArray(mfa.allowed_authenticators) || !mfa.allowed_authenticators.length
    || new Set(mfa.allowed_authenticators).size !== mfa.allowed_authenticators.length
    || mfa.allowed_authenticators.some((method) => !WEB_MFA.includes(method))
    || typeof mfa.session_duration !== "string" || !mfa.session_duration.trim()
    || Object.keys(mfa).some((key) => !["mfa_disabled", "allowed_authenticators", "session_duration"].includes(key))) {
    throw new Error("Unsupported " + label + " Access MFA configuration.");
  }
  return mfa;
}

export function guestAccessApp(inst, management) {
  const policy = guestPolicy(management, "management");
  const emails = policy.include.map((rule) => Object.keys(rule ?? {}).length === 1
    && Object.keys(rule.email ?? {}).length === 1 ? rule.email.email : undefined);
  if (!sameStrings(emails, inst.allowlist)) throw new Error("The management Access policy must match the Instance Allowlist.");
  const ids = management.allowed_idps;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length
    || ids.some((id) => typeof id !== "string" || !id.trim())) {
    throw new Error("Management Access requires an explicit list of identity providers.");
  }
  if (management.allow_authenticate_via_warp === true || management.skip_interstitial || management.scim_config
    || typeof management.session_duration !== "string" || !management.session_duration.trim()) {
    throw new Error("Unsupported management Access authentication settings.");
  }
  const mfa = guestMfa(management, "management");
  if (inst.mfa && !mfa) throw new Error("Guest Access requires the configured application MFA on management.");
  const { destinations: _destinations, ...app } = accessApp({ ...inst, mfa: false });
  return {
    ...app,
    name: guestName(inst),
    domain: guestDomain(inst),
    session_duration: management.session_duration,
    allowed_idps: ids,
    allow_authenticate_via_warp: false,
    ...(mfa ? { mfa_config: mfa } : {}),
    policies: [{ name: guestName(inst), decision: "allow", include: [{ everyone: {} }] }],
  };
}

export function findGuestApp(inst, apps) {
  const domain = guestDomain(inst);
  const matches = apps.filter((a) => a?.name === guestName(inst)
    || (inst.guestAccess && (a?.domain === domain || a?.self_hosted_domains?.includes(domain)
      || a?.destinations?.some((d) => d?.uri === domain))));
  if (!matches.length) return undefined;
  const [app] = matches;
  if (!inst.guestAccess || matches.length !== 1 || app.name !== guestName(inst) || !app.id || app.type !== "self_hosted"
    || (app.domain && app.domain !== domain) || app.self_hosted_domains?.some((value) => value !== domain)
    || (app.destinations?.length ? app.destinations.length !== 1
      || app.destinations[0].type !== "public" || app.destinations[0].uri !== domain || app.destinations[0].overrides?.length
      : app.domain !== domain && !app.self_hosted_domains?.includes(domain))) {
    throw new Error("Guest Access application conflicts with the Instance config or another application. Review the name and exact destination in Cloudflare.");
  }
  return app;
}

export function verifyGuestApp(app, inst, management) {
  if (!findGuestApp(inst, [app])) throw new Error("Cloudflare did not return the Guest Access application.");
  if (typeof app.aud !== "string" || !app.aud.trim() || app.aud === management.aud) {
    throw new Error("Guest Access requires a distinct audience.");
  }
  const expected = guestAccessApp(inst, management);
  const mfa = guestMfa(app, "Guest");
  const policy = guestPolicy(app, "Guest");
  if (app.same_site_cookie_attribute !== "lax" || app.http_only_cookie_attribute !== true
    || app.allow_authenticate_via_warp !== false || app.skip_interstitial || app.scim_config
    || app.session_duration !== expected.session_duration || !sameStrings(app.allowed_idps, expected.allowed_idps)
    || Boolean(mfa) !== Boolean(expected.mfa_config)
    || (mfa && (mfa.session_duration !== expected.mfa_config.session_duration
      || !sameStrings(mfa.allowed_authenticators, expected.mfa_config.allowed_authenticators)))) {
    throw new Error("Guest Access authentication or cookie settings differ from the required configuration.");
  }
  const [rule] = policy.include;
  if (policy.include.length !== 1 || Object.keys(rule ?? {}).length !== 1 || !rule.everyone
    || Object.keys(rule.everyone).length !== 0) throw new Error("Guest Access sign-in policy did not persist.");
}

/**
 * The robots Access application opens one path to everyone. A crawler reads robots.txt
 * before it reads anything else, so a gated one is a policy no crawler can follow - X in particular refuses to build a
 * card for a site whose robots.txt it cannot read, which is why a Public Share previewed on WhatsApp and not on X. The
 * path is a separate application because a public override on the gate application only matches `<segment>/*` paths:
 * `/og.jpg` and `/robots.txt` were persisted there and never took effect.
 */
export function robotsApp(inst, host) {
  return {
    type: "self_hosted",
    name: `htmlgate: ${inst.name} robots`,
    domain: `${host}/robots.txt`,
    session_duration: "24h",
    app_launcher_visible: false,
    policies: [{ name: `htmlgate: ${inst.name} robots bypass`, decision: "bypass", include: [{ everyone: {} }] }],
  };
}

export const r2NotEnabled = (message) => /\b10042\b|enable R2/i.test(message);

function ensureTicketKey(config, rotate) {
  const names = JSON.parse(sh(WRANGLER, ["secret", "list", "-c", config, "--format", "json"])).map((s) => s.name);
  if (names.includes("TICKET_KEY") && !rotate) return "kept";
  putTicketKey(config);
  return names.includes("TICKET_KEY") ? "replaced" : "created";
}

export function putTicketKey(config) {
  const out = execFileSync(WRANGLER, ["secret", "put", "TICKET_KEY", "-c", config], {
    cwd: ROOT, input: randomBytes(32).toString("base64url"), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, CI: "1" },
  });
  if (!out.includes("Success! Uploaded secret TICKET_KEY")) throw new Error("Wrangler did not confirm that it uploaded the ticket key.");
}

export function parseSetupArgs(args) {
  const { values } = readArgs("Usage: pnpm run setup [--config <path>] [--rotate-ticket-key]", {
    args, options: { config: { type: "string", default: "instance.json" }, "rotate-ticket-key": { type: "boolean", default: false } },
  });
  return { config: values.config, rotateTicketKey: values["rotate-ticket-key"] };
}

const AUTH_DOMAIN_HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function verifyAccessApp(app, inst, workerId, { requireContentOverrides = Boolean(inst.contentDomain) } = {}) {
  if (typeof app?.aud !== "string" || !app.aud.trim()) throw new Error("The Access application has no audience tag.");
  if (app.same_site_cookie_attribute !== "lax" || app.http_only_cookie_attribute !== true) {
    throw new Error("Cloudflare returned an Access application without SameSite=Lax and HttpOnly cookies.");
  }
  if (!Array.isArray(app.destinations) || app.destinations.length !== 1 || app.destinations[0]?.type !== "worker" || app.destinations[0].worker_id !== workerId) {
    throw new Error("Cloudflare returned an Access application whose Worker destination does not match this Instance.");
  }
  if (requireContentOverrides && inst.contentDomain && !hasRequiredPublicOverrides(app, inst)) {
    throw new Error("The Access application is missing the required public override(s) (including /c/*) for contentDomain.");
  }
  if (inst.mfa && app.mfa_config?.mfa_disabled !== false) {
    throw new Error("mfa is enabled in the Instance config, but Cloudflare did not enable MFA on the Access application.");
  }
}

function resolveZeroTrustOrg() {
  const orgs = cf("zero-trust", "organization", "get");
  const org = Array.isArray(orgs) ? orgs[0] : orgs;
  const authDomain = typeof org?.auth_domain === "string" ? org.auth_domain.trim().toLowerCase() : "";
  if (!authDomain) throw new Error("This account has no Zero Trust organization. Create one in the dashboard (Zero Trust), then run setup again.");
  if (!AUTH_DOMAIN_HOST.test(authDomain) || authDomain.length > 253) {
    throw new Error(`Zero Trust organization auth_domain "${authDomain}" is not a valid hostname.`);
  }
  return { org, teamUrl: `https://${authDomain}` };
}

function prepareGuestAccess(inst, org, owned, existingGuest) {
  if (!inst.guestAccess) return {};
  if (!owned.app || !owned.worker) {
    throw new Error("Set up management Access and select its identity providers before enabling Guest Access.");
  }
  const management = cf("zero-trust", "access", "applications", "get", owned.app.id);
  if (management?.id !== owned.app.id || management.aud !== owned.app.aud) {
    throw new Error("Cloudflare returned an unexpected management Access application.");
  }
  verifyAccessApp(management, inst, owned.worker.id, { requireContentOverrides: false });
  const managementNeedsUpdate = Boolean(inst.contentDomain && !hasRequiredPublicOverrides(management, inst));
  const expected = guestAccessApp(inst, management);
  if (expected.mfa_config?.allowed_authenticators.some((method) => !org.mfa_config?.allowed_authenticators?.includes(method))) {
    throw new Error("Guest Access requires the management MFA authenticators to be enabled in the organization.");
  }
  const guestBody = JSON.stringify(expected);
  if (!existingGuest) return { management, guestBody, managementNeedsUpdate };
  const guest = cf("zero-trust", "access", "applications", "get", existingGuest.id);
  if (guest?.id !== existingGuest.id || guest.aud !== existingGuest.aud) {
    throw new Error("Cloudflare returned an unexpected Guest Access application.");
  }
  verifyGuestApp(guest, inst, management);
  return { management, guest, guestBody, managementNeedsUpdate };
}

function ensureStorage(inst, accountId, db, freshDb, dbName, owned) {
  const bucket = bodiesBucket(inst);
  try {
    const existingBucket = listBuckets(inst.r2Jurisdiction).find((b) => b.name === bucket);
    if (existingBucket) checkBucketPrivacy(bucket, inst.r2Jurisdiction);
    if (owned.worker && !existingBucket) throw new Error("The Instance's active Worker has no R2 bucket; check its storage before setup.");

    const instanceDir = dirname(generatedConfig(inst));
    ensureInstanceDir(instanceDir);
    const receiptFile = join(instanceDir, `${inst.name}.bootstrap.json`);
    const receipt = readBootstrapReceipt(receiptFile);
    if (receipt !== undefined) checkStorageProof(receipt, accountId, db, existingBucket, "receipt", inst.r2Jurisdiction);
    if (owned.worker) return db;

    const adoption = inst.bootstrapStorage;
    if (adoption !== undefined) checkStorageProof(adoption, accountId, db, existingBucket, "adoption", inst.r2Jurisdiction);
    const proof = { accountId, databaseId: adoption?.databaseId ?? receipt?.databaseId, bucket: adoption?.bucket ?? receipt?.bucket };
    if ((db && !proof.databaseId) || (existingBucket && !proof.bucket)) {
      throw new Error("Cannot establish bootstrap storage ownership from a name alone. Pick another Instance name or verify and pin the existing resources in bootstrapStorage.");
    }
    if (adoption !== undefined) writeBootstrapReceipt(receiptFile, proof);
    if (freshDb) {
      db = createStorageResource(dbName, "d1", "create", ...(inst.d1Location ? ["--primary-location-hint", inst.d1Location] : []));
      if (!isDatabaseId(db.uuid)) throw new Error("Cloudflare did not return the created database ID. Verify it and pin it in bootstrapStorage before retrying.");
      proof.databaseId = db.uuid;
      writeBootstrapReceipt(receiptFile, proof);
    }
    if (!existingBucket) {
      const created = bucketIdentity(createStorageResource(
        bucket,
        "r2",
        "buckets",
        "create",
        ...(inst.r2Location ? ["--location-hint", inst.r2Location] : []),
        ...(inst.r2Jurisdiction ? ["--cf-r2-jurisdiction", inst.r2Jurisdiction] : []),
      ));
      if (!validBucketIdentity(created, inst.r2Jurisdiction)) throw new Error("Cloudflare did not return the created R2 bucket identity. Verify it and pin it in bootstrapStorage before retrying.");
      proof.bucket = created;
      writeBootstrapReceipt(receiptFile, proof);
      checkBucketPrivacy(bucket, inst.r2Jurisdiction);
    }
    return db;
  } catch (e) {
    if (!r2NotEnabled(e.message)) throw e;
    throw new Error("R2 is not enabled on this account. In the Cloudflare dashboard open Storage & databases, R2, Overview, and "
      + "complete the checkout to add the R2 subscription (it includes a free monthly allowance), then run setup again.", { cause: e });
  }
}

function ensureAccessApplications(step, inst, org, worker, existing, existingGuest, management, guest, guestBody, managementNeedsUpdate = false) {
  let app = management;
  if (!app || managementNeedsUpdate) {
    step(!app ? (existing ? "updating the Access application" : "creating the Access application") : "updating the Access application for contentDomain overrides");
    const orgMfa = org.mfa_config?.allowed_authenticators ?? [];
    let existingApp = app;
    if (!existingApp && existing) {
      const fetched = cf("zero-trust", "access", "applications", "get", existing.id);
      existingApp = fetched && (!fetched.aud || fetched.aud === existing.aud) ? { ...existing, ...fetched } : existing;
    }
    const body = JSON.stringify(existingApp
      ? reconcileManagementAccessApp(existingApp, inst, worker.id, orgMfa)
      : accessApp(inst, worker.id, orgMfa));
    const targetId = app?.id ?? existing?.id;
    app = targetId
      ? cf("zero-trust", "access", "applications", "update", targetId, "--body", body)
      : cf("zero-trust", "access", "applications", "create", "--body", body);
    if (app?.id && (typeof app.aud !== "string" || !app.aud.trim() || !Object.hasOwn(app, "same_site_cookie_attribute") || !Object.hasOwn(app, "http_only_cookie_attribute") || !Object.hasOwn(app, "destinations") || (inst.mfa && !Object.hasOwn(app, "mfa_config")))) {
      app = cf("zero-trust", "access", "applications", "get", app.id);
    }
    verifyAccessApp(app, inst, worker.id);
    if (inst.mfa && existing && existing.mfa_config?.mfa_disabled !== false) {
      console.log("  note: MFA is now enabled; run `pnpm run token revoke-all` or revoke Access sessions in Zero Trust if existing 24h sessions should re-authenticate immediately.");
    }
    if (!inst.mfa && app.mfa_config?.mfa_disabled === false) {
      console.log("  note: MFA remains enabled on the existing Access application (set mfa: true in your Instance config to track it, or disable MFA in Zero Trust).");
    }
  }
  if (inst.guestAccess && !guest) {
    step("creating Access sign-in for gated Share paths");
    const result = cf("zero-trust", "access", "applications", "create", "--body", guestBody);
    if (!result?.id) throw new Error("Cloudflare did not confirm the Guest Access application ID.");
    guest = cf("zero-trust", "access", "applications", "get", result.id);
    if (guest?.id !== result.id) throw new Error("Cloudflare returned an unexpected Guest Access application ID.");
    verifyGuestApp(guest, inst, app);
  }
  return { app, guest };
}

function ensureRobotsBypass(inst, host) {
  const robotsName = `htmlgate: ${inst.name} robots`;
  const robotsWanted = `${host}/robots.txt`;
  const apps = listApplications();
  const byName = apps.filter((a) => a?.name === robotsName);
  if (byName.length > 1) throw new Error(`Ambiguous ownership for ${robotsName}; more than one application has that name.`);
  const byPath = apps.filter((a) => a?.domain === robotsWanted);
  if (byPath.length > 1) throw new Error(`Ambiguous ownership for ${robotsWanted}; more than one application answers it.`);
  if (byPath.length && byName.length && byPath[0].id !== byName[0].id) {
    throw new Error(`${robotsName} answers ${byName[0].domain} while another application answers ${robotsWanted}; refusing to guess.`);
  }
  if (byPath.length && !byName.length) {
    throw new Error(`${robotsWanted} is already answered by the application "${byPath[0].name}", which setup does not own. Remove it, or rename it ${robotsName}.`);
  }
  if (byName.length && byName[0].domain !== robotsWanted) {
    throw new Error(`${robotsName} answers ${byName[0].domain}, not ${robotsWanted}; refusing to repoint another application.`);
  }
  cf("zero-trust", "access", "applications", byName.length ? "update" : "create", ...(byName.length ? [byName[0].id] : []),
    "--body", JSON.stringify(robotsApp(inst, host)));
  console.log(`  ${robotsWanted} answers without a session`);
}

async function main() {
  const { config: configArg, rotateTicketKey } = parseSetupArgs(process.argv.slice(2));
  const inst = readInstance(resolve(ROOT, configArg));
  const step = (s) => console.log(`- ${s}`);

  step("checking that the source is committed");
  checkCleanTree();
  step("checking the Cloudflare logins");
  const accountId = checkSameAccount(wranglerWho(), cf("auth", "whoami"), process.env);
  const { org, teamUrl } = resolveZeroTrustOrg();

  if (inst.domain) {
    step(`checking that ${inst.domain} is free or already this Instance's`);
    checkDomain(inst, cf);
  }

  step("finding or creating the database");
  const dbName = databaseName(inst);
  let db = findDatabase(inst);
  const freshDb = !db;
  step("checking existing Instance ownership before any remote write");
  const applications = listApplications();
  const owned = checkOwnership(inst, db, listWorkers(cf), applications);
  const existingGuest = findGuestApp(inst, applications);
  if (existingGuest && (!owned.worker || !owned.app)) {
    throw new Error("Guest Access exists without an owned Worker and management application.");
  }

  const { management, guest: verifiedGuest, guestBody, managementNeedsUpdate } = prepareGuestAccess(inst, org, owned, existingGuest);

  step("finding or creating the R2 bucket");
  db = ensureStorage(inst, accountId, db, freshDb, dbName, owned);

  step("applying migrations");
  const config = generatedConfig(inst);
  const existingAudience = owned.app?.aud;
  writeConfig(inst, db, { open: Boolean(existingAudience), vars: existingAudience ? instanceVars(inst, teamUrl, existingAudience, existingGuest?.aud) : {}, accountId });
  sh(WRANGLER, ["d1", "migrations", "apply", dbName, "--remote", "-c", config]);

  const existing = owned.app;
  let worker = owned.worker;
  if (!existing || !worker) {
    step("first deploy, with workers.dev off");
    sh(WRANGLER, ["deploy", "-c", config]);
    worker = listWorkers(cf).find((w) => w.name === inst.name);
  }
  if (!worker?.id) throw new Error(`Could not find the Worker ${inst.name} after deploying it.`);

  step("checking the ticket key");
  console.log(`  ${ensureTicketKey(config, rotateTicketKey)}`);

  const { app, guest } = ensureAccessApplications(step, inst, org, worker, existing, existingGuest, management, verifiedGuest, guestBody, managementNeedsUpdate);

  step(inst.domain ? `deploying with ${inst.domain} on and workers.dev off` : "deploying with workers.dev on");
  writeConfig(inst, db, {
    open: true,
    vars: instanceVars(inst, teamUrl, app.aud, guest?.aud),
    accountId,
  });
  const urls = deploymentUrls(inst, sh(WRANGLER, ["deploy", "-c", config]));

  step("opening robots.txt to crawlers");
  ensureRobotsBypass(inst, new URL(urls[0]).host);

  step("checking the gate");
  const contentUrl = inst.contentDomain ? `https://${inst.contentDomain}` : undefined;
  const results = [];
  for (const u of urls) results.push(await gated(u, { teamUrl, aud: app.aud, guestAud: guest?.aud, contentUrl }));
  if (results.includes(false)) {
    throw new Error("The Instance is not behind its gate yet. Access, DNS and certificates can take a while; run setup again. It refuses gated requests on its own meanwhile.");
  }
  console.log(`\nInstance ready: ${urls.at(-1)}\nNext: pnpm run token create <name> for your first Publisher.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`setup failed: ${e.message}`);
    process.exit(1);
  });
}
