#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { bodiesBucket, generatedConfig, readInstance } from "./setup.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = join(ROOT, "node_modules/.bin/wrangler");
const CF = join(ROOT, "node_modules/.bin/cf");

/**
 * Pure reconciliation between live/pending D1 object keys and R2 bucket objects.
 * Never deletes objects — returns an auditable inventory report.
 */
export function reconcileInventory(d1Keys, r2Objects) {
  const d1Set = new Set(d1Keys);
  const objects = [...r2Objects];
  const r2Set = new Set(objects.map((o) => o.key));
  const orphanObjects = objects.filter((o) => !d1Set.has(o.key)).sort((a, b) => a.key.localeCompare(b.key));
  const danglingKeys = [...d1Set].filter((k) => !r2Set.has(k)).sort();
  let orphanBytes = 0;
  let totalR2Bytes = 0;
  for (const o of objects) totalR2Bytes += o.size;
  for (const o of orphanObjects) orphanBytes += o.size;
  return {
    d1Count: d1Set.size,
    r2Count: objects.length,
    totalR2Bytes,
    orphanObjects,
    orphanBytes,
    danglingKeys,
  };
}

function parseArgs(argv) {
  const flags = { config: "instance.json", local: false, persistTo: undefined, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config") flags.config = argv[++i] ?? "";
    else if (a === "--persist-to") flags.persistTo = argv[++i] ?? "";
    else if (a === "--local") flags.local = true;
    else if (a === "--json") flags.json = true;
    else if (a === "--help" || a === "-h") flags.help = true;
    else throw new Error(`Unknown flag "${a}". Use --config <path>, --local --persist-to <dir>, or --json.`);
  }
  if (!flags.config) throw new Error("--config requires a path.");
  if (flags.local && !flags.persistTo) throw new Error("--local needs --persist-to <dir>.");
  return flags;
}

const KEYS = "SELECT k, group_concat(DISTINCT t) AS t FROM (SELECT body_key AS k, 'versions' AS t FROM versions WHERE kind != 'site_cas' UNION ALL SELECT r2_key, 'blobs' FROM blobs UNION ALL SELECT body_key, 'trash' FROM trash WHERE body_key NOT LIKE 'cas/%') GROUP BY k";
const STATUS = readFileSync(join(ROOT, "scripts/storage-status.sql"), "utf8");

/** Not `--file`: remotely that runs as an import, which can interrupt the Instance and returns no rows. */
function query(inst, flags, sql) {
  const args = ["d1", "execute", flags.local ? "htmlgate-dev" : `${inst.name}-db`, "--json", "--command", sql];
  if (flags.local) args.push("--local", "--persist-to", flags.persistTo, "-c", join(ROOT, "wrangler.jsonc"));
  else args.push("--remote", "-c", generatedConfig(inst));
  const out = execFileSync(WRANGLER, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } });
  return JSON.parse(out)?.[0]?.results ?? [];
}

const since = (at) => (at === null ? "none" : `the oldest since ${new Date(at).toISOString()}`);

function listLocalR2Objects(persistTo) {
  const r2Dir = join(persistTo, "v3/r2");
  if (!existsSync(r2Dir)) return [];
  const objects = [];
  for (const sub of readdirSync(r2Dir)) {
    const subPath = join(r2Dir, sub);
    if (sub.endsWith(".sqlite")) continue;
    try {
      const files = readdirSync(subPath);
      const dbFile = files.find((f) => f.endsWith(".sqlite"));
      if (!dbFile) continue;
      const db = new DatabaseSync(join(subPath, dbFile), { readOnly: true });
      try {
        for (const row of db.prepare("SELECT key, size FROM _mf_objects").all()) {
          objects.push({ key: String(row.key), size: Number(row.size ?? 0) });
        }
      } finally {
        db.close();
      }
    } catch {
      // Ignore non-bucket folders
    }
  }
  return objects;
}

export function listRemoteR2Objects(inst, run = spawnSync) {
  const base = ["r2", "objects", "list", "--bucket-name", bodiesBucket(inst), "--per-page", "1000"];
  if (inst.r2Jurisdiction) base.push("--cf-r2-jurisdiction", inst.r2Jurisdiction);
  const objects = [];
  const cursors = new Set();
  let cursor;
  for (;;) {
    const args = cursor === undefined ? base : [...base, `--cursor=${cursor}`];
    const { error, status, stdout, stderr } = run(CF, args, { cwd: ROOT, encoding: "utf8", env: { ...process.env, CI: "1" } });
    if (status !== 0) throw new Error(`R2 inventory listing failed: ${error?.message ?? (stderr?.trim() || `exit status ${status}`)}`);
    // cf prints the object array on stdout and the API's result_info on stderr.
    const pagination = /^result_info: (.+)$/m.exec(stderr);
    const info = pagination ? JSON.parse(pagination[1]) : null;
    if (typeof info?.is_truncated !== "boolean") throw new Error("R2 inventory is missing pagination metadata.");
    const batch = JSON.parse(stdout);
    if (!Array.isArray(batch)) throw new Error("R2 inventory returned an invalid object list.");
    for (const object of batch) {
      if (typeof object?.key !== "string" || !Number.isSafeInteger(object.size) || object.size < 0) {
        throw new Error("R2 inventory returned invalid object metadata.");
      }
      objects.push({ key: object.key, size: object.size });
    }
    if (!info.is_truncated) return objects;
    const next = info.cursor;
    if (typeof next !== "string" || next.length === 0 || cursors.has(next)) {
      throw new Error("R2 inventory returned a missing or repeated cursor.");
    }
    cursors.add(next);
    cursor = next;
  }
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log("Usage: pnpm run storage:inventory [--config instance.json | --local --persist-to <dir>] [--json]");
    return;
  }
  const inst = flags.local ? { name: "htmlgate-dev" } : readInstance(flags.config);
  const [status] = query(inst, flags, STATUS);
  const r2Objects = flags.local ? listLocalR2Objects(flags.persistTo) : listRemoteR2Objects(inst);
  const tables = new Map(query(inst, flags, KEYS).map((row) => [String(row.k), row.t]));
  const inventory = reconcileInventory(tables.keys(), r2Objects);
  const report = { status, ...inventory, danglingKeys: inventory.danglingKeys.map((key) => ({ key, tables: tables.get(key) })) };
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`Counted toward the storage cap: ${status.tracked_bytes} B.`);
  console.log(`Waiting for the hourly cleanup: ${status.due_expired_share_count} expired Shares (${since(status.oldest_due_expired_share_at_ms)}), ${status.due_trash_count} bodies (${since(status.oldest_due_trash_at_ms)}).`);
  console.log(`Inventory (${flags.local ? "local" : inst.name}): D1=${report.d1Count} keys, R2=${report.r2Count} objects (${report.totalR2Bytes} B).`);
  console.log(`Orphan R2 objects (not tracked in D1, read-only): ${report.orphanObjects.length} (${report.orphanBytes} B)`);
  for (const o of report.orphanObjects) console.log(`  orphan  ${o.size}\t${o.key}`);
  console.log(`Dangling D1 keys (missing in R2): ${report.danglingKeys.length}`);
  for (const { key, tables } of report.danglingKeys) console.log(`  missing\t${tables}\t${key}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
