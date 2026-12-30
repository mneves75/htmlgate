import { describe, expect, test, afterAll } from "vitest";
// @ts-expect-error plain JavaScript module
import { listRemoteR2Objects, reconcileInventory } from "../scripts/storage-inventory.mjs";
import { MAX_HTML_BYTES } from "../src/api";
import { startInstance, stopAccess } from "./reviewer-beta10-harness";

afterAll(stopAccess);

function b64Meta(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

describe("raw Content-Type: text/html publishing, provenance, and read-only orphan inventory", () => {
  test("accepts raw text/html with X-Htmlgate-Meta, enforces 2 MiB & UTF-8 caps, and rejects public/passcode smuggling", async () => {
    const inst = await startInstance();

    /** A raw text/html publish: the page is the body, everything else travels in X-Htmlgate-Meta. */
    const enc = (text: string) => new TextEncoder().encode(text);
    const raw = (meta: Record<string, unknown>, body: Uint8Array, type = "text/html") =>
      inst.api("POST", "/api/shares", body, { "content-type": type, "x-htmlgate-meta": b64Meta(meta) });

    // 1. Valid raw text/html + X-Htmlgate-Meta (including bounded provenance)
    const rawHtml = "<!doctype html><title>Raw</title><h1>Zero JSON Escaping</h1>";
    const created = await raw({
      title: "Raw HTML Upload", description: "Direct bytes",
      metadata: { format: "raw" }, provenance: { generator: "feynman", sha: "deadbeef" },
    }, enc(rawHtml), "text/html; charset=utf-8");
    expect(created.status).toBe(201);
    expect(created.json.public).toBe(false);
    expect(created.json.metadata).toEqual({ format: "raw" });
    expect(created.headers.get("etag")).toBe(`"${created.json.slug}-v1"`);

    const v1 = await inst.api("GET", `/api/shares/${created.json.slug}/versions/1`);
    expect(v1.status).toBe(200);
    expect(v1.json.html).toBe(rawHtml);
    expect(v1.json.provenance).toEqual({ generator: "feynman", sha: "deadbeef" });

    // 2. Rejects public / passcode inside X-Htmlgate-Meta
    expect((await raw({ title: "Bypass", public: true }, enc(rawHtml))).status).toBe(400);
    // 3. Rejects provenance > 1024 B
    expect((await inst.api("POST", "/api/shares", { html: "<p>hi</p>", title: "Big Prov", provenance: { blob: "x".repeat(1030) } })).status).toBe(400);
    // 4. Rejects invalid UTF-8 bytes
    expect((await raw({ title: "Bad UTF8" }, new Uint8Array([0xff, 0xfe, 0x00]))).status).toBe(400);
    // 5. Rejects raw text/html > MAX_HTML_BYTES (2 MiB)
    expect((await raw({ title: "Too Big" }, new Uint8Array(MAX_HTML_BYTES + 1).fill(0x61))).status).toBe(413);
  });

  test("reconcileInventory reports orphan R2 objects and dangling D1 keys without mutating storage", () => {
    const d1Keys = ["bodies/abc/v1", "blobs/hash16/deadbeef/01", "bodies/missing/gone"];
    const r2Objects = [
      { key: "bodies/abc/v1", size: 512 },
      { key: "blobs/hash16/deadbeef/01", size: 1024 },
      { key: "bodies/orphan/1", size: 4096 },
      { key: "blobs/hash16/orphan2/02", size: 2048 },
    ];
    const report = reconcileInventory(d1Keys, r2Objects);
    expect(report).toEqual({
      d1Count: 3,
      r2Count: 4,
      totalR2Bytes: 7680,
      orphanObjects: [
        { key: "blobs/hash16/orphan2/02", size: 2048 },
        { key: "bodies/orphan/1", size: 4096 },
      ],
      orphanBytes: 6144,
      danglingKeys: ["bodies/missing/gone"],
    });
  });
});

describe("read-only R2 inventory follows the cf page stream", () => {
  function page(keys: string[], truncated: boolean, cursor?: string) {
    return {
      status: 0,
      stdout: JSON.stringify(keys.map((key) => ({ key, size: 1 }))),
      stderr: `result_info: ${JSON.stringify({ is_truncated: truncated, cursor })}\n`,
    };
  }

  test("passes the previous cursor to each request and includes the last page in the report", () => {
    const responses = [page(["first"], true, "cursor-a"), page([], true, "cursor-b"), page(["last"], false)];
    const cursors: (string | undefined)[] = [];
    const objects = listRemoteR2Objects({ name: "inventory", r2Jurisdiction: "eu" }, (_command: string, args: string[]) => {
      expect(args).toContain("--cf-r2-jurisdiction");
      expect(args).toContain("eu");
      cursors.push(args.find((arg) => arg.startsWith("--cursor="))?.slice("--cursor=".length));
      return responses.shift();
    });

    expect(cursors).toEqual([undefined, "cursor-a", "cursor-b"]);
    expect(reconcileInventory(["first", "last"], objects)).toMatchObject({ r2Count: 2, danglingKeys: [], orphanObjects: [] });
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
});
