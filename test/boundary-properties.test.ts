// Properties of the parsers and readers that take bytes from outside: sealed tickets, capped bodies, content types,
// site zips and site request paths.
import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { writeZip } from "../packages/cli/src/zip";
import { contentTypeFor, readCapped, readCappedBytes, readStreamText } from "../src/http";
import { importTicketKey, isTicketKey, openTicket, sealTicket } from "../src/ticket";
import { decodeEntry, encodeIndex, entryStream, listIndex, readSite, SiteError, siteRequestPath } from "../src/zip";

const ENC = new TextEncoder();
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

describe("sealed tickets", () => {
  const key = fc.uint8Array({ minLength: 32, maxLength: 32 }).map(b64url);
  const slug = fc.string({ unit: fc.constantFrom(..."abcXYZ0189"), minLength: 12, maxLength: 12 });
  // An email of multi-byte characters seals to over 1,024 characters (2982c6d).
  const email = fc.tuple(fc.constantFrom("a", "é", "中", "😀"), fc.integer({ min: 1, max: 249 })).map(([c, n]) => `${c.repeat(Math.max(1, Math.floor(n / c.length)))}@x.co`);
  const ticket = fc.record({ slug, n: fc.integer({ min: 1, max: 1000 }), email, exp: fc.integer({ min: 1, max: 2_000_000_000_000 }) });

  test("open returns what was sealed, unless its expiry is not positive", async () => {
    await fc.assert(
      fc.property(key, ticket, fc.integer({ min: -5, max: 0 }), async (k, t, dead) => {
        const imported = (await importTicketKey(k))!;
        expect(await openTicket(imported, "aud", await sealTicket(imported, "aud", t))).toEqual(t);
        expect(await openTicket(imported, "aud", await sealTicket(imported, "aud", { ...t, exp: dead }))).toBeNull();
      }),
      { examples: [[b64url(new Uint8Array(32)), { slug: "aaaaaaaaaaaa", n: 1, email: `${"中".repeat(234)}@x.co`, exp: 1 }, 0]] },
    );
  });

  test("another key, another audience, any changed character or a shorter ticket opens nothing", async () => {
    await fc.assert(
      fc.property(key, key, ticket, fc.nat(), fc.nat(63), async (k, other, t, at, by) => {
        fc.pre(k !== other);
        const imported = (await importTicketKey(k))!;
        const sealed = await sealTicket(imported, "aud", t);
        const i = at % sealed.length;
        fc.pre(B64[by] !== sealed[i]);
        for (const forged of [sealed.slice(0, i) + B64[by]! + sealed.slice(i + 1), sealed.slice(0, -1), "not a ticket", "A".repeat(41)]) {
          expect(await openTicket(imported, "aud", forged)).toBeNull();
        }
        expect(await openTicket(imported, "aud-2", sealed)).toBeNull();
        expect(await openTicket((await importTicketKey(other))!, "aud", sealed)).toBeNull();
      }),
    );
  });

  test("a payload that is not a ticket opens nothing, and only a canonical 32-byte key is one", async () => {
    const k = b64url(new Uint8Array(32));
    const imported = (await importTicketKey(k))!;
    for (const t of [{ slug: "bad" }, { email: "not-an-email" }, { n: 0 }]) {
      expect(await openTicket(imported, "aud", await sealTicket(imported, "aud", { slug: "aaaaaaaaaaaa", n: 1, email: "r@example.com", exp: 1, ...t }))).toBeNull();
    }
    // The last character of 32 bytes carries two unused bits: a key that sets one decodes to the same bytes.
    const loose = k.slice(0, 42) + B64[B64.indexOf(k[42]!) ^ 1]!;
    expect([isTicketKey(loose), await importTicketKey(loose)]).toEqual([false, null]);
  });
});

test("capped readers return the whole body exactly when it, and any declared length, fits the cap", async () => {
  const stream = (bytes: Uint8Array, size: number) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.subarray(i, i + size));
        c.close();
      },
    });
  await fc.assert(
    fc.property(fc.string({ unit: "binary", maxLength: 40 }), fc.integer({ min: 1, max: 8 }), fc.integer({ min: 0, max: 60 }), fc.constantFrom("none", "true", "over", "zero"), async (text, size, max, declared) => {
      const bytes = ENC.encode(text);
      const length = { none: null, true: bytes.length, over: max + 10, zero: 0 }[declared]!;
      const request = () => new Request("https://x.test/", { method: "POST", headers: length === null ? {} : { "content-length": String(length) }, body: stream(bytes, size), duplex: "half" } as RequestInit);
      const fits = bytes.length <= max;
      const decoded = new TextDecoder().decode(bytes);
      expect((await readCappedBytes(request(), max))?.length ?? null).toBe(fits && declared !== "over" ? bytes.length : null);
      expect(await readCapped(request(), max)).toBe(fits && declared !== "over" ? decoded : null);
      expect(await readStreamText(stream(bytes, size), max)).toBe(fits ? decoded : null);
    }),
  );
});

test("a content type comes from a known extension after a file name, never from a folder, a dotfile or a prototype", () => {
  const html = "text/html; charset=utf-8";
  const none = "application/octet-stream";
  const cases = { "index.HTML": html, "v1.0/a.css": "text/css; charset=utf-8", "a.wasm": "application/wasm", ".html": none, "dir/.css": none, "v1.0/file": none, "file.": none, "a.unknown": none, "a.__proto__": none, "a.constructor": none, "a.toString": none };
  expect(Object.fromEntries(Object.keys(cases).map((path) => [path, contentTypeFor(path)]))).toEqual(cases);
});

describe("site zips", () => {
  const drain = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());
  const path = fc.constantFrom("style.css", "sub/page.html", "sub/café.html", "sub/hello world.txt", "100%.html", 'a"b.html', "a$b[0].html", "__proto__", "constructor", "empty.txt", `${"a".repeat(500)}.html`);

  // 2982c6d: the 512-byte path limit counts the path served, after the one wrapping folder is stripped.
  test("every file of a zip, wrapped in a folder or not, comes back byte for byte at its own request path", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("", "dist/", "site-wrapper/"), fc.uniqueArray(fc.tuple(path, fc.string({ unit: "binary", maxLength: 60 })), { maxLength: 5, selector: ([p]) => p }), async (wrap, extras) => {
        const files = new Map([["index.html", "<p>"], ...extras].map(([p, body]) => [p!, ENC.encode(body)]));
        const zip = writeZip([...files].map(([p, data]) => ({ path: wrap + p, data })));
        const entries = await readSite(zip);
        const index = JSON.parse(encodeIndex(entries)) as Record<string, unknown>;
        expect(listIndex(encodeIndex(entries))).toHaveLength(files.size);
        expect(entries.map((e) => e.path).sort()).toEqual([...files.keys()].sort());
        for (const e of entries) {
          expect(siteRequestPath(e.path.split("/").map(encodeURIComponent).join("/"))).toBe(e.path);
          const stored = decodeEntry(e.path, JSON.stringify(index[e.path]));
          const slice = zip.subarray(stored.offset, stored.offset + stored.csize);
          expect(stored.csize === 0 ? new Uint8Array(0) : await drain(entryStream(new Blob([slice]).stream(), stored))).toEqual(files.get(e.path));
        }
      }),
      { examples: [["site-wrapper/", [[`${"a".repeat(500)}.html`, "ok"]]]], numRuns: 40 },
    );
  });

  const zipOf = (...paths: string[]) => writeZip(paths.map((p) => ({ path: p, data: ENC.encode(p) })));

  /** A two-entry zip with `gap` bytes nobody points at before the first entry, the second, the directory or its end. */
  function withGap(where: number, gap: number): Uint8Array {
    const base = zipOf("index.html", "a.txt");
    const view = new DataView(base.buffer, base.byteOffset);
    const end = base.length - 22;
    const directory = view.getUint32(end + 16, true);
    const first = 46 + view.getUint16(directory + 28, true) + view.getUint16(directory + 30, true) + view.getUint16(directory + 32, true);
    const second = view.getUint32(directory + first + 42, true);
    const parts = [base.slice(0, second), base.slice(second, directory), base.slice(directory, end), base.slice(end)];
    const at: number[] = [];
    let next = 0;
    parts.forEach((part, i) => {
      if (i === where) next += gap;
      at.push(next);
      next += part.length;
    });
    const out = new Uint8Array(next).fill(0x58);
    new DataView(parts[2]!.buffer).setUint32(42, at[0]!, true);
    new DataView(parts[2]!.buffer).setUint32(first + 42, at[1]!, true);
    new DataView(parts[3]!.buffer).setUint32(16, at[2]!, true);
    parts.forEach((part, i) => out.set(part, at[i]!));
    return out;
  }

  const rejected = (zip: Uint8Array) => expect(readSite(zip)).rejects.toBeInstanceOf(SiteError);

  // 2982c6d: bytes between entries, or before the directory, were carried along unread.
  test("a zip with bytes that belong to nothing is refused wherever they are", async () => {
    await fc.assert(
      fc.property(fc.nat(3), fc.integer({ min: 1, max: 128 }), async (where, gap) => {
        await rejected(withGap(where, gap));
      }),
    );
  });

  test("a zip is refused for a bad checksum, a symbolic link, no index, a path too long, or a file that is also a folder", async () => {
    const base = zipOf("index.html", "a.txt");
    const directory = new DataView(base.buffer).getUint32(base.length - 6, true);
    const patched = (at: number[], value: number) => {
      const out = new Uint8Array(base);
      for (const offset of at) new DataView(out.buffer).setUint32(offset, value, true);
      return out;
    };
    await rejected(patched([14, directory + 16], 1));
    await rejected(patched([directory + 38], (0o120777 << 16) >>> 0));
    await rejected(zipOf("about.html"));
    await rejected(zipOf("index.html", `${"a".repeat(508)}.html`));
    await rejected(zipOf("index.html", "foo", "foo/bar.txt"));
  });

  test("a request path is its NFC file path, and anything that could leave the site is none", () => {
    for (const seg of ["docs", "café", "café", "a b", "100%25"]) {
      const at = (rest: string) => siteRequestPath(rest);
      const name = decodeURIComponent(seg).normalize("NFC");
      expect([at(`${seg}/page.html`), at(`${seg}/`)]).toEqual([`${name}/page.html`, `${name}/index.html`]);
      for (const unsafe of [`${seg}/%2e%2e/secret.txt`, `${seg}%2fsub.html`, `${seg}%5cpage.html`, `${seg}‮.html`, `${seg}/%ZZ`]) expect(at(unsafe)).toBeNull();
    }
  });
});
