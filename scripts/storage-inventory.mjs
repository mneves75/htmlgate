#!/usr/bin/env node
// What an Instance stores, changing none of it: what counts toward its cap, what waits for the hourly cleanup, the R2
// objects that D1 does not name, and the bodies that a Share needs and R2 does not have.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readArgs } from "./lib.ts";
import { bodiesBucket, d1, readInstance } from "./setup.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STATUS = readFileSync(join(ROOT, "scripts/storage-status.sql"), "utf8");
/** Every object D1 names, and whether a Share needs it: an upload on its way and a body to delete are only in `trash`. */
const NAMED = `SELECT k, MAX(needed) AS needed FROM (
  SELECT body_key AS k, 1 AS needed FROM versions WHERE kind != 'site_cas' UNION ALL SELECT r2_key, ref_count > 0 FROM blobs UNION ALL SELECT body_key, 0 FROM trash
) GROUP BY k`;

/**
 * Compares what D1 named before and after the listing with what R2 listed. One read of D1 is not enough: a publish or a
 * cleanup that ran in between would look like a fault. Nor is one listing: a body that came and went between the two
 * reads is in that listing alone, so the objects that nothing names are looked for again.
 */
export function reconcileInventory(before, objects, after, listAgain) {
  const stored = new Set(objects.map((o) => o.key));
  const unnamed = objects.filter(({ key }) => !before.has(key) && !after.has(key)).sort((a, b) => a.key.localeCompare(b.key));
  const still = new Set((unnamed.length ? listAgain() : []).map((o) => o.key));
  const orphanObjects = unnamed.filter(({ key }) => still.has(key));
  const bytes = (list) => list.reduce((sum, { size }) => sum + size, 0);
  return {
    d1Count: after.size,
    r2Count: objects.length,
    totalR2Bytes: bytes(objects),
    orphanObjects,
    orphanBytes: bytes(orphanObjects),
    danglingKeys: [...after.keys()].filter((key) => before.get(key) && after.get(key) && !stored.has(key)).sort(),
  };
}

export function listRemoteR2Objects(inst, run = spawnSync) {
  const base = ["r2", "objects", "list", "--bucket-name", bodiesBucket(inst), "--per-page", "1000"];
  if (inst.r2Jurisdiction) base.push("--cf-r2-jurisdiction", inst.r2Jurisdiction);
  const objects = [];
  const cursors = new Set();
  let cursor;
  for (;;) {
    const args = cursor === undefined ? base : [...base, `--cursor=${cursor}`];
    const { error, status, stdout, stderr } = run(join(ROOT, "node_modules/.bin/cf"), args, { cwd: ROOT, encoding: "utf8", env: { ...process.env, CI: "1" }, maxBuffer: 2 ** 28 });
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
  const { values } = readArgs("Usage: pnpm run storage:inventory [--config <path>] [--json]", {
    options: { config: { type: "string", default: "instance.json" }, json: { type: "boolean" } },
  });
  const inst = readInstance(values.config);
  const ask = (sql) => d1(sql, inst, {}).results;
  const named = () => new Map(ask(NAMED).map(({ k, needed }) => [k, needed === 1]));
  const [status] = ask(STATUS);
  const before = named();
  const list = () => listRemoteR2Objects(inst);
  const report = { status, ...reconcileInventory(before, list(), named(), list) };
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const since = (at) => (at === null ? "none" : `the oldest since ${new Date(at).toISOString()}`);
  console.log(`Counted toward the storage cap: ${status.tracked_bytes} B.`);
  console.log(`Waiting for the hourly cleanup: ${status.due_expired_share_count} expired Shares (${since(status.oldest_due_expired_share_at_ms)}), ${status.due_trash_count} bodies (${since(status.oldest_due_trash_at_ms)}).`);
  console.log(`Inventory (${inst.name}): D1=${report.d1Count} keys, R2=${report.r2Count} objects (${report.totalR2Bytes} B).`);
  console.log(`Orphan R2 objects (not tracked in D1, read-only): ${report.orphanObjects.length} (${report.orphanBytes} B)`);
  for (const o of report.orphanObjects) console.log(`  orphan  ${o.size}\t${o.key}`);
  console.log(`Dangling D1 keys (missing in R2): ${report.danglingKeys.length}`);
  for (const key of report.danglingKeys) console.log(`  missing\t${key}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
