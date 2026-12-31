// scripts/storage-inventory.mjs, which reads what an Instance stores and changes none of it.
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { listRemoteR2Objects, reconcileInventory } from "../scripts/storage-inventory.mjs";
import { answerJson, cfEnv, standIn, tempDir } from "./run-cli";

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

test.each([
  ["a page that is no list", { key: "b", size: 1 }, "invalid object list"],
  ["an object without a size", [{ key: "b" }], "invalid object metadata"],
  ["an object it had already", [{ key: "a", size: 1 }], "an object twice"],
])("refuses to report a partial inventory after %s", (_what, second, why) => {
  const pages = [[{ key: "a", size: 1 }], second];
  expect(() => listRemoteR2Objects({ name: "inventory" }, () => ({ page: pages.shift() }))).toThrow(why);
  expect(pages).toEqual([]);
});

test("reads an Instance with more files than one page or a child process's usual buffer takes, and only reads", async () => {
  const dir = tempDir("inventory");
  for (const file of ["storage-inventory.mjs", "storage-status.sql", "setup.mjs", "lib.ts"]) cpSync(`scripts/${file}`, join(dir, "scripts", file));
  symlinkSync(join(process.cwd(), "src"), join(dir, "src"));
  writeFileSync(join(dir, "instance.json"), JSON.stringify({ name: "stored", authorEmail: "author@example.com", allowlist: [], r2Jurisdiction: "eu" }));
  // 1,500 names of 1,000 bytes are about 1.5 MB of JSON. The last one's object is gone; so are one nothing uses any more and an upload that never came, which nobody misses.
  const name = (i: number) => `blobs/${String(i).padStart(994, "0")}`;
  const db = new DatabaseSync(join(dir, "d1.sqlite"));
  for (const file of readdirSync("migrations").sort()) db.exec(readFileSync(join("migrations", file), "utf8"));
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500)
    INSERT INTO blobs (author, sha256, r2_key, size, ref_count, created_at) SELECT 'a', printf('%064d', i), printf('blobs/%0994d', i), 2, 1, 0 FROM n;
    INSERT INTO blobs (author, sha256, r2_key, size, ref_count, created_at) VALUES ('a', 'unused', 'blobs/unused', 2, 0, 0);
    INSERT INTO trash (body_key, size, due_at, nonce) VALUES ('bodies/never-came', 5, 0, 'n');`);
  db.close();
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  symlinkSync(join(process.cwd(), "node_modules/.bin/cf"), join(dir, "node_modules/.bin/cf"));
  writeFileSync(join(dir, "node_modules/.bin/wrangler"), `#!${process.execPath}
    const { DatabaseSync } = require("node:sqlite");
    const results = new DatabaseSync("d1.sqlite", { readOnly: true }).prepare(process.argv[process.argv.indexOf("--command") + 1]).all();
    console.log(JSON.stringify([{ success: true, results }]));`, { mode: 0o755 });
  const stored = Array.from({ length: 1499 }, (_, i) => name(i + 1));
  let stuck = false;
  const r2 = await standIn((req, res) => {
    const asked = new URL(req.url!, "http://r2").searchParams, per_page = Number(asked.get("per_page"));
    const rest = stored.filter((key) => key > (asked.get("start_after") ?? asked.get("cursor") ?? ""));
    const page = rest.slice(0, stuck && asked.has("start_after") ? 0 : per_page);
    answerJson(res, 200, {
      success: true, errors: [], messages: [], result: page.map((key) => ({ key, size: 2, etag: "e".repeat(32) })),
      // As R2 does it: only a page that is not the last one says anything about paging.
      ...(rest.length > page.length && { result_info: { cursor: page.at(-1) ?? "stuck", is_truncated: true, per_page } }),
    });
  });
  const inventory = () => promisify(execFile)(process.execPath, ["scripts/storage-inventory.mjs", "--json"], { cwd: dir, env: cfEnv(r2.url) })
    .catch((e: { stdout: string; stderr: string }) => e);
  const run = await inventory();
  expect(run.stderr).toBe("");
  expect(JSON.parse(run.stdout)).toMatchObject({
    status: { tracked_bytes: 3_005, blob_count: 1_500, due_trash_count: 1 },
    d1Count: 1_502, r2Count: 1_499, totalR2Bytes: 2_998, orphanObjects: [], danglingKeys: [name(1500)],
  });
  const bucket = `/client/v4/accounts/${"0".repeat(32)}/r2/buckets/stored-bodies/objects`;
  expect(r2.hits.map(({ method, url, headers }) => [method, url!.split("?")[0], headers["cf-r2-jurisdiction"]])).toEqual(Array.from({ length: 3 }, () => ["GET", bucket, "eu"]));

  // An empty page that says more comes after it: what the list lacks may well be there.
  stuck = true;
  expect(await inventory()).toMatchObject({ stdout: "", stderr: "R2 inventory returned an empty page and says that more comes after it.\n" });
});
