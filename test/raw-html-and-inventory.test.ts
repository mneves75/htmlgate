import { describe, expect, test, afterAll } from "vitest";
// @ts-expect-error plain JavaScript module
import { reconcileInventory } from "../scripts/storage-inventory.mjs";
import { MAX_HTML_BYTES } from "../src/api";
import { startInstance, stopAccess } from "./reviewer-beta10-harness";

afterAll(stopAccess);

function b64Meta(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

describe("raw Content-Type: text/html publishing, provenance, and read-only orphan inventory", () => {
  test("accepts raw text/html with X-Htmlgate-Meta, enforces 2 MiB & UTF-8 caps, and rejects public/passcode smuggling", async () => {
    const inst = await startInstance();

    // 1. Valid raw text/html + X-Htmlgate-Meta (including bounded provenance)
    const rawHtml = "<!doctype html><title>Raw</title><h1>Zero JSON Escaping</h1>";
    const created = await inst.call("/api/shares", {
      method: "POST",
      headers: {
        authorization: `Bearer ${inst.token}`,
        "content-type": "text/html; charset=utf-8",
        "x-htmlgate-meta": b64Meta({
          title: "Raw HTML Upload",
          description: "Direct bytes",
          metadata: { format: "raw" },
          provenance: { generator: "feynman", sha: "deadbeef" },
        }),
      },
      body: rawHtml,
    });
    expect(created.status).toBe(201);
    const createdJson = (await created.json()) as { slug: string; latest_version: number; public: boolean; metadata: Record<string, string> };
    expect(createdJson.public).toBe(false);
    expect(createdJson.metadata).toEqual({ format: "raw" });
    expect(created.headers.get("etag")).toBe(`"${createdJson.slug}-v1"`);

    const v1 = await inst.api("GET", `/api/shares/${createdJson.slug}/versions/1`);
    expect(v1.status).toBe(200);
    expect(v1.json.html).toBe(rawHtml);
    expect(v1.json.provenance).toEqual({ generator: "feynman", sha: "deadbeef" });

    // 2. Rejects public / passcode inside X-Htmlgate-Meta
    const smuggledPublic = await inst.call("/api/shares", {
      method: "POST",
      headers: {
        authorization: `Bearer ${inst.token}`,
        "content-type": "text/html",
        "x-htmlgate-meta": b64Meta({ title: "Bypass", public: true }),
      },
      body: rawHtml,
    });
    expect(smuggledPublic.status).toBe(400);

    // 3. Rejects provenance > 1024 B
    const bigProv = await inst.api("POST", "/api/shares", {
      html: "<p>hi</p>",
      title: "Big Prov",
      provenance: { blob: "x".repeat(1030) },
    });
    expect(bigProv.status).toBe(400);

    // 4. Rejects invalid UTF-8 bytes
    const badUtf8 = await inst.call("/api/shares", {
      method: "POST",
      headers: {
        authorization: `Bearer ${inst.token}`,
        "content-type": "text/html",
        "x-htmlgate-meta": b64Meta({ title: "Bad UTF8" }),
      },
      body: new Uint8Array([0xff, 0xfe, 0x00]),
    });
    expect(badUtf8.status).toBe(400);

    // 5. Rejects raw text/html > MAX_HTML_BYTES (2 MiB)
    const oversized = new Uint8Array(MAX_HTML_BYTES + 1).fill(0x61);
    const tooBig = await inst.call("/api/shares", {
      method: "POST",
      headers: {
        authorization: `Bearer ${inst.token}`,
        "content-type": "text/html",
        "x-htmlgate-meta": b64Meta({ title: "Too Big" }),
      },
      body: oversized,
    });
    expect(tooBig.status).toBe(413);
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
