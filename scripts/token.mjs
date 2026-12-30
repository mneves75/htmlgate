#!/usr/bin/env node
import { createHash, generateKeyPairSync, randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readArgs } from "./lib.ts";
import { bodiesBucket, cf, checkOwnership, checkSameAccount, d1, findDatabase, findGuestApp, generatedConfig, listApplications, listWorkers, matchesBucketJurisdiction, putTicketKey, readInstance, wranglerWho } from "./setup.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const newToken = () => "hg_" + Array.from({ length: 40 }, () => ALPHABET[randomInt(62)]).join("");

const USAGE = `Usage: pnpm run token create <name> [--role full|publisher|slug_writer] [--slug <slug>] [--expires <n>m|<n>h|<n>d]
         [--max-expiry-days <days>] [--allow-public-write | --no-allow-public-write] [--attenuatable]
       pnpm run token list | revoke <id> | revoke-all
Each takes --config <path>, and --local --persist-to <directory> for the database of wrangler dev.`;
const TTL_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 };

function parseTtlMs(raw) {
  const m = /^([1-9][0-9]{0,5})([mhd])$/i.exec(raw.trim());
  if (!m) return null;
  const ms = Number(m[1]) * TTL_MS[m[2].toLowerCase()];
  if (!Number.isSafeInteger(ms) || ms < 60_000 || ms > 3650 * 86_400_000) return null;
  return ms;
}

function newCapabilityRoot(id) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubJwk = publicKey.export({ format: "jwk" });
  const privJwk = privateKey.export({ format: "jwk" });
  if (!pubJwk.x || !privJwk.d) throw new Error("Failed to generate Ed25519 keypair.");
  const payload = { v: 1, id, sk: privJwk.d, chain: [] };
  const token = `hgcap1d.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
  const digest = createHash("sha256").update(`ed25519:${pubJwk.x}`).digest("hex");
  return { token, digest, publicKey: pubJwk.x };
}

export function readTokenArgs(args) {
  const text = { type: "string" }, yes = { type: "boolean", default: false };
  const { values: flags, positionals: [cmd, arg, extra] } = readArgs(USAGE, {
    args, allowPositionals: true,
    options: {
      config: { ...text, default: "instance.json" }, local: yes, "persist-to": text, role: { ...text, default: "full" }, slug: text, expires: text, "max-expiry-days": text,
      "allow-public-write": yes, "no-allow-public-write": yes, attenuatable: yes,
    },
  });
  if (extra !== undefined) throw new Error(`Unexpected argument "${extra}".\n${USAGE}`);
  return { cmd, arg, flags };
}

const CLOCK = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";

/**
 * revoke-all's token step, one statement per D1 call and in this order. The table is created first, so the step works
 * on a database that predates migration 0009. The revocation time is recorded before the tokens are revoked: from then
 * on Store.createToken refuses any Access sign-in issued before it, including a request already inside the Worker, so
 * no token can be minted after the UPDATE by a session that started before revoke-all.
 */
export function revokeTokenStatements(now) {
  return [
    "CREATE TABLE IF NOT EXISTS revocations (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL)",
    `INSERT INTO revocations (id, at) VALUES (1, ${CLOCK}) ON CONFLICT (id) DO UPDATE SET at = MAX(at, excluded.at)`,
    `UPDATE tokens SET revoked_at = ${now} WHERE revoked_at IS NULL`,
  ];
}

export function revokeAll({ checkAccount, revokeSessions, revokeTokens, rotateTicketKey }, { local, config = "instance.json", persistTo, say }) {
  // The retry repeats this run's own target: dropping --local would send it to the deployed Instance.
  const quote = (s) => (/^[\w./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
  const retry = `pnpm run token revoke-all --config ${quote(config)}${local ? ` --local --persist-to ${quote(persistTo)}` : ""}`;
  const steps = local
    ? [["Tokens", revokeTokens]]
    : [["Account", checkAccount], ["Access sign-ins", revokeSessions], ["Tokens", revokeTokens], ["Ticket key", rotateTicketKey]];
  for (const [name, step] of steps) {
    let result;
    try {
      result = step();
    } catch (e) {
      throw new Error(`${name}: ${e.message}\nThe steps after it did not run. Every step is safe to repeat: run ${retry} again.`, { cause: e });
    }
    say(`${name}: ${result}.`);
  }
  if (local) say("--local: the ticket key and Access sign-ins belong to a deployed Instance and were not touched.");
}

function revocationTarget(inst, accountId) {
  const db = findDatabase(inst);
  const apps = listApplications();
  const guest = findGuestApp(inst, apps);
  if (inst.guestAccess && (typeof guest?.aud !== "string" || !guest.aud.trim())) {
    throw new Error("Could not establish ownership of the Guest Access application.");
  }
  const { worker, app } = checkOwnership(inst, db, listWorkers(cf), apps, { requireAppAudience: true, guestAudience: guest?.aud });
  if (!worker || !app) throw new Error("Could not establish ownership of a deployed Instance and its Access application.");
  if (guest && (guest.aud === app.aud || guest.id === app.id)) throw new Error("Guest Access must use a distinct Access application.");

  const generated = JSON.parse(readFileSync(generatedConfig(inst), "utf8").replace(/^\/\/[^\n]*\n/, ""));
  const database = generated?.d1_databases;
  const buckets = generated?.r2_buckets;
  if (generated?.name !== worker.name || (Object.hasOwn(generated, "account_id") && generated.account_id !== accountId)
    || !Array.isArray(database) || database.length !== 1 || database[0]?.binding !== "DB" || database[0].database_id !== db.uuid || database[0].database_name !== db.name
    || !Array.isArray(buckets) || buckets.length !== 1 || buckets[0]?.binding !== "BODIES" || buckets[0].bucket_name !== bodiesBucket(inst) || !matchesBucketJurisdiction(buckets[0].jurisdiction, inst.r2Jurisdiction)
    || generated.vars?.ACCESS_GUEST_AUD !== guest?.aud
    || generated.vars?.ACCESS_AUD !== app.aud || (Object.hasOwn(generated.vars, "HTMLGATE_INSTANCE") && generated.vars.HTMLGATE_INSTANCE !== inst.name)) {
    throw new Error("The generated configuration does not match the verified Instance target. Check the config and run setup before retrying.");
  }
  return { appIds: guest ? [app.id, guest.id] : [app.id], config: { account_id: accountId, name: worker.name, d1_databases: [{ binding: "DB", database_name: db.name, database_id: db.uuid }] } };
}

function activeDeployment(inst) {
  const deployment = cf("workers", "deployments", "list", "--worker", inst.name, "--page", "1", "--per-page", "1")?.deployments?.[0];
  const versions = deployment?.versions;
  if (!Array.isArray(versions) || !versions.length || versions.some((v) => typeof v?.version_id !== "string" || typeof v.percentage !== "number")) {
    throw new Error("cf did not return the Worker's active deployment");
  }
  return { versions, trigger: deployment.annotations?.["workers/triggered_by"] };
}

function revokeSession(appId) {
  const result = cf("zero-trust", "access", "applications", "revoke-tokens", appId, "--force");
  // cf prints the result of Cloudflare's successful response, an empty object.
  if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length !== 0) throw new Error("cf did not confirm the session revocation");
}

/** The new token, and its row: what it may do is decided here. */
export function newTokenRow(inst, flags, name) {
  const { role, slug, expires, "max-expiry-days": days } = flags;
  const ttl = expires === undefined ? null : parseTtlMs(expires);
  const maxDays = days === undefined ? null : Number(days), mostDays = inst.maxExpiryDays ?? 3650;
  if (!name || !/^[A-Za-z0-9 ._-]{1,64}$/.test(name)) throw new Error("Give the token a name: 1 to 64 letters, digits, spaces, '.', '_' or '-'.");
  if (!["full", "publisher", "slug_writer"].includes(role)) throw new Error(`There is no role "${role}": use full, publisher or slug_writer.`);
  if (role === "slug_writer" ? !/^[A-Za-z0-9]{12}$/.test(slug ?? "") : slug !== undefined) throw new Error("--role slug_writer needs --slug <the Share's 12 characters>, and no other role takes one.");
  if (expires !== undefined && ttl === null) throw new Error(`--expires "${expires}" is not <n>m, <n>h or <n>d, from 1m to 3650d.`);
  if (maxDays !== null && !(Number.isInteger(maxDays) && maxDays >= 1 && maxDays <= mostDays)) throw new Error(`--max-expiry-days must be a whole number from 1 to ${mostDays}.`);
  if (flags["allow-public-write"] && flags["no-allow-public-write"]) throw new Error("Choose either --allow-public-write or --no-allow-public-write.");

  const now = Date.now();
  const id = randomBytes(6).toString("hex");
  const writesPublic = !flags["no-allow-public-write"] && (role === "full" || flags["allow-public-write"]);
  const root = flags.attenuatable ? newCapabilityRoot(id) : null;
  const token = root?.token ?? newToken();
  const limited = role !== "full" || ttl !== null || maxDays !== null || !writesPublic;
  const row = {
    id, author: inst.author, name, created_at: now, role, expires_at: ttl && now + ttl, share_slug: slug ?? null, max_expiry_days: maxDays,
    allow_public_write: Number(writesPublic), public_key: root?.publicKey ?? null,
    // A release that does not know limits does not find this digest, so a limited token never has all power there.
    digest: root?.digest ?? (limited ? "scoped:" : "") + createHash("sha256").update(token).digest("hex"),
  };
  return { token, row };
}

const quoted = (value) => (value === null ? "NULL" : typeof value === "number" ? value : `'${value.replaceAll("'", "''")}'`);

function createTokenCmd(inst, flags, name) {
  const { token, row } = newTokenRow(inst, flags, name);
  d1(`INSERT INTO tokens (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(quoted).join(", ")})`, inst, flags);
  console.error(`Token "${name}" created. It is shown once; store it where your Publisher reads it.`);
  console.log(token);
}

function listTokensCmd(inst, flags) {
  const when = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16) : "never");
  const now = Date.now();
  for (const t of d1("SELECT id, name, role, expires_at, share_slug, max_expiry_days, allow_public_write, (public_key IS NOT NULL) AS attenuatable, created_at, last_used_at, revoked_at FROM tokens ORDER BY created_at DESC", inst, flags).results) {
    const name = t.name.replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/gu, "");
    const status = t.revoked_at ? "REVOKED" : t.expires_at && t.expires_at <= now ? "EXPIRED" : "live";
    const scope = `${t.role ?? "full"}${t.share_slug ? `:${t.share_slug}` : ""}${t.attenuatable ? "+ed25519" : ""}`;
    console.log(`${t.id}  ${name.padEnd(24)} role ${scope.padEnd(22)} created ${when(t.created_at)}  last used ${when(t.last_used_at)}  expires ${when(t.expires_at)}  ${status}`);
  }
}

function revokeSingleTokenCmd(inst, flags, arg) {
  if (!arg || !/^[0-9a-f]{12}$/.test(arg)) throw new Error("Give the token id (12 hex characters) from `pnpm run token list`.");
  const changed = d1(`UPDATE tokens SET revoked_at = ${Date.now()} WHERE id = '${arg}' AND revoked_at IS NULL RETURNING id`, inst, flags).results;
  if (changed[0]?.id === arg) console.log(`Token ${arg} revoked.`);
  else if (d1(`SELECT id FROM tokens WHERE id = '${arg}' AND revoked_at IS NOT NULL`, inst, flags).results[0]?.id === arg) {
    console.log(`Token ${arg} was already revoked.`);
  } else throw new Error(`No token ${arg} exists.`);
}

function rotateInstanceTicketKey(inst, targetConfig) {
  const before = new Set(activeDeployment(inst).versions.map((v) => v.version_id));
  putTicketKey(targetConfig);
  // A version still in the active deployment, even at 0%, answers a version override and accepts old tickets.
  // Only the secret upload's own deployment is known to carry the new key: a rollout racing it can put an
  // older version, inactive before the upload, at 100%.
  const { versions: after, trigger } = activeDeployment(inst);
  if (trigger !== "secret" || after.length !== 1 || after[0].percentage !== 100 || before.has(after[0].version_id)) {
    throw new Error("the new key was uploaded, but the active deployment still holds a version from before it, which accepts the old tickets. Run setup with this Instance's config so one version serves 100%, give the deployment a minute to settle, then run revoke-all again");
  }
  return "replaced; open tickets end as the new version propagates, unless another deployment or a rollback brings back an older version";
}

function main() {
  const { cmd, arg, flags } = readTokenArgs(process.argv.slice(2));
  const inst = readInstance(resolve(ROOT, flags.config));
  if (!flags.local && !existsSync(generatedConfig(inst))) {
    throw new Error(`${generatedConfig(inst)} does not exist. Run \`pnpm run setup --config ${flags.config}\` first.`);
  }

  if (cmd === "create") createTokenCmd(inst, flags, arg);
  else if (cmd === "list") listTokensCmd(inst, flags);
  else if (cmd === "revoke") revokeSingleTokenCmd(inst, flags, arg);
  else if (cmd === "revoke-all") {
    let directory, targetConfig, appIds;
    try {
      revokeAll({
        checkAccount: () => {
          const accountId = checkSameAccount(wranglerWho(), cf("auth", "whoami"), process.env);
          const target = revocationTarget(inst, accountId);
          appIds = target.appIds;
          directory = mkdtempSync(join(dirname(generatedConfig(inst)), ".revoke-"));
          targetConfig = join(directory, "wrangler.json");
          writeFileSync(targetConfig, JSON.stringify(target.config), { mode: 0o600 });
          return "Wrangler and cf target the verified Instance";
        },
        revokeTokens: () => {
          const [table, marker, update] = revokeTokenStatements(Date.now());
          d1(table, inst, flags, targetConfig);
          d1(marker, inst, flags, targetConfig);
          // Wrangler's local JSON keeps only duration in meta. Its batch runs both statements on the same D1 connection.
          const count = flags.local
            ? d1(`${update}; SELECT changes() AS count`, inst, flags, targetConfig, 2).results[0]?.count
            : d1(update, inst, flags, targetConfig).meta?.changes;
          if (!Number.isSafeInteger(count) || count < 0) throw new Error("Wrangler did not confirm the number of revoked tokens.");
          return `${count} revoked`;
        },
        rotateTicketKey: () => rotateInstanceTicketKey(inst, targetConfig),
        revokeSessions: () => {
          for (const id of appIds) revokeSession(id);
          return "revoked; everyone signs in again";
        },
      }, { local: flags.local, config: flags.config, persistTo: flags["persist-to"], say: (line) => console.log(line) });
    } finally {
      if (directory) rmSync(directory, { recursive: true, force: true });
    }
  } else {
    throw new Error(USAGE);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`token failed: ${e.message}`);
    process.exit(1);
  }
}
