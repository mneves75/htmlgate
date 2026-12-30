import { describe, expect, test } from "vitest";
import { MAX_HTML_BYTES } from "../src/api";
import { inProcess } from "./instance";


function b64Meta(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

describe("publishing with a page as the request's body", () => {
  test("accepts raw text/html with X-Htmlgate-Meta, enforces 2 MiB & UTF-8 caps, and rejects public/passcode smuggling", async () => {
    const inst = await inProcess();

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
});
