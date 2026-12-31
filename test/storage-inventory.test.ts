// scripts/storage-inventory.mjs, which reads what an Instance stores and changes none of it.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { listRemoteR2Objects, reconcileInventory } from "../scripts/storage-inventory.mjs";

function page(keys: string[], truncated: boolean, cursor?: string) {
  return {
    status: 0,
    stdout: JSON.stringify(keys.map((key) => ({ key, size: 1 }))),
    stderr: `result_info: ${JSON.stringify({ is_truncated: truncated, cursor })}\n`,
  };
}

test("names the objects nobody owns and the bodies that are gone, and not what was published or cleaned up meanwhile", () => {
  // Not listed, and no fault: a body to delete, one that a Share stopped using in between, one that a Share began to use.
  const before = new Map([["kept", true], ["lost", true], ["due", false], ["freed", true], ["taken", false], ["cleaned", false], ["dropped", true]]);
  const after = new Map([["kept", true], ["lost", true], ["due", false], ["freed", false], ["taken", true], ["published", true]]);
  const listed = [{ key: "stray-b", size: 4 }, { key: "kept", size: 1 }, { key: "cleaned", size: 2 }, { key: "stray-a", size: 8 }, { key: "published", size: 16 }, { key: "came-and-went", size: 32 }];
  expect(reconcileInventory(before, listed, after, () => listed.slice(0, -1))).toEqual({
    d1Count: 6, r2Count: 6, totalR2Bytes: 63,
    orphanObjects: [{ key: "stray-a", size: 8 }, { key: "stray-b", size: 4 }], orphanBytes: 12,
    danglingKeys: ["lost"],
  });
});

test("follows cf from page to page", () => {
  const responses = [page(["first"], true, "cursor-a"), page([], true, "cursor-b"), page(["last"], false)];
  const cursors: (string | undefined)[] = [];
  const objects = listRemoteR2Objects({ name: "inventory", r2Jurisdiction: "eu" }, (_command: string, args: string[]) => {
    expect(args.join(" ")).toContain("--cf-r2-jurisdiction eu");
    cursors.push(args.find((arg) => arg.startsWith("--cursor="))?.slice("--cursor=".length));
    return responses.shift();
  });
  expect(cursors).toEqual([undefined, "cursor-a", "cursor-b"]);
  expect(objects.map((o: { key: string }) => o.key)).toEqual(["first", "last"]);
});

test.each([
  ["missing cursor", [page(["first"], true)], "missing or repeated cursor"],
  ["repeated cursor", [page(["first"], true, "cursor-a"), page(["second"], true, "cursor-a")], "missing or repeated cursor"],
  ["cyclic cursor", [page(["first"], true, "cursor-a"), page(["second"], true, "cursor-b"), page(["third"], true, "cursor-a")], "missing or repeated cursor"],
  ["missing result_info", [{ ...page(["first"], false), stderr: "" }], "missing pagination metadata"],
  ["failed request", [{ status: 1, stdout: "", stderr: "list unavailable\n" }], "list unavailable"],
] as const)("refuses to report a partial inventory after a %s", (_name, responses, message) => {
  const pending = [...responses];
  let calls = 0;
  expect(() => listRemoteR2Objects({ name: "inventory" }, () => {
    calls++;
    return pending.shift();
  })).toThrow(message);
  expect(calls).toBe(responses.length);
});

test("reads an Instance with more files than fit in a child process's usual buffer, and only reads", () => {
  const dir = mkdtempSync(join(tmpdir(), "htmlgate-inventory-"));
  try {
    for (const file of ["storage-inventory.mjs", "storage-status.sql", "setup.mjs", "lib.ts"]) cpSync(`scripts/${file}`, join(dir, "scripts", file));
    symlinkSync(join(process.cwd(), "src"), join(dir, "src"));
    writeFileSync(join(dir, "instance.json"), JSON.stringify({ name: "stored", authorEmail: "author@example.com", allowlist: [] }));
    // 12,000 files are about 1.5 MB of JSON. The last one's object is gone; so are one nothing uses any more and an upload that never came, which nobody misses.
    const db = new DatabaseSync(join(dir, "d1.sqlite"));
    for (const name of readdirSync("migrations").sort()) db.exec(readFileSync(join("migrations", name), "utf8"));
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000)
      INSERT INTO blobs (author, sha256, r2_key, size, ref_count, created_at) SELECT 'a', printf('%064d', i), printf('blobs/%096d', i), 2, 1, 0 FROM n;
      INSERT INTO blobs (author, sha256, r2_key, size, ref_count, created_at) VALUES ('a', 'unused', 'blobs/unused', 2, 0, 0);
      INSERT INTO trash (body_key, size, due_at, nonce) VALUES ('bodies/never-came', 5, 0, 'n');`);
    db.close();
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    const bin = (name: string, code: string) => writeFileSync(join(dir, "node_modules/.bin", name), `#!${process.execPath}\n${code}`, { mode: 0o755 });
    bin("wrangler", `const { DatabaseSync } = require("node:sqlite");
      const results = new DatabaseSync("d1.sqlite", { readOnly: true }).prepare(process.argv[process.argv.indexOf("--command") + 1]).all();
      console.log(JSON.stringify([{ success: true, results }]));`);
    bin("cf", `if (process.argv[4] !== "list") process.exit(1);
      console.error('result_info: {"is_truncated":false}');
      console.log(JSON.stringify(Array.from({ length: 11999 }, (_, i) => ({ key: "blobs/" + String(i + 1).padStart(96, "0"), size: 2, etag: "e".repeat(32) }))));`);
    const run = spawnSync(process.execPath, ["scripts/storage-inventory.mjs", "--json"], { cwd: dir, encoding: "utf8" });
    expect([run.status, run.stderr]).toEqual([0, ""]);
    expect(JSON.parse(run.stdout)).toMatchObject({
      status: { tracked_bytes: 24_005, blob_count: 12_000, due_trash_count: 1 },
      d1Count: 12_002, r2Count: 11_999, orphanObjects: [], danglingKeys: [`blobs/${"12000".padStart(96, "0")}`],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
