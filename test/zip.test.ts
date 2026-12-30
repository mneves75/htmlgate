// The site zip reader (src/zip.ts) on its own: what it accepts, what it refuses, and that a stored entry
// serves back exactly what was zipped. Runs in Node; no Worker needed. test/fixtures/site-*.zip were made by
// other tools (Info-ZIP zip, macOS ditto, Python's zipfile) from one folder, so the reader is not only
// tested against our own writer.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, test, vi } from "vitest";
import { writeZip } from "../packages/cli/src/zip";
import { entryStream, readSite, SITE_LIMITS, SiteError, siteRequestPath, streamStoreZip, writeStoreZip, type SiteEntry } from "../src/zip";

interface Raw {
  name: string | Uint8Array;
  data?: Uint8Array | string;
  method?: number;
  flags?: number;
  localFlags?: number;
  madeBy?: number;
  extAttr?: number;
  diskStart?: number;
  cdExtra?: Uint8Array;
  localExtra?: Uint8Array;
  /** Overrides written into the central directory only. */
  size?: number;
  csize?: number;
  localName?: string;
  localCrc?: number;
  localCsize?: number;
  localSize?: number;
  /** Point this entry's central record at an earlier entry's local header. */
  sameLocalAs?: number;
  /** The CRC written in the central directory. */
  crc?: number;
  /** Change the stored bytes after compressing: append junk, or cut the end off. */
  junk?: string;
  cut?: number;
}

const enc = new TextEncoder();
const bytes = (d: Uint8Array | string | undefined) => (typeof d === "string" ? enc.encode(d) : (d ?? new Uint8Array()));

/** A zip built byte by byte, so a test can write what no well-behaved tool would. */
function rawZip(entries: Raw[], opts: { afterDirectory?: string; prepend?: Uint8Array; comment?: Uint8Array; count?: number } = {}): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  const offsets: number[] = [];
  const prefix = opts.prepend ?? new Uint8Array();
  let at = prefix.length;
  for (const e of entries) {
    const name = typeof e.name === "string" ? enc.encode(e.name) : e.name;
    const plain = bytes(e.data);
    const method = e.method ?? 8;
    let stored = method === 8 ? new Uint8Array(deflateRawSync(plain)) : plain;
    if (e.junk !== undefined) stored = new Uint8Array([...stored, ...enc.encode(e.junk)]);
    if (e.cut !== undefined) stored = stored.slice(0, stored.length - e.cut);
    const lname = e.localName !== undefined ? enc.encode(e.localName) : name;
    const lextra = e.localExtra ?? new Uint8Array();
    const local = new Uint8Array(30 + lname.length + lextra.length + stored.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, e.localFlags ?? e.flags ?? 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, e.localCrc ?? e.crc ?? crc32(plain), true);
    lv.setUint32(18, e.localCsize ?? stored.length, true);
    lv.setUint32(22, e.localSize ?? plain.length, true);
    lv.setUint16(26, lname.length, true);
    lv.setUint16(28, lextra.length, true);
    local.set(lname, 30);
    local.set(lextra, 30 + lname.length);
    local.set(stored, 30 + lname.length + lextra.length);
    const offset = e.sameLocalAs !== undefined ? offsets[e.sameLocalAs]! : at;
    offsets.push(offset);
    if (e.sameLocalAs === undefined) {
      locals.push(local);
      at += local.length;
    }
    const cextra = e.cdExtra ?? new Uint8Array();
    const central = new Uint8Array(46 + name.length + cextra.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, e.madeBy ?? (3 << 8) | 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, e.flags ?? 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, e.crc ?? crc32(plain), true);
    cv.setUint32(20, e.csize ?? stored.length, true);
    cv.setUint32(24, e.size ?? plain.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, cextra.length, true);
    cv.setUint16(34, e.diskStart ?? 0, true);
    cv.setUint32(38, e.extAttr ?? (0o100644 << 16) >>> 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    central.set(cextra, 46 + name.length);
    centrals.push(central);
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const between = enc.encode(opts.afterDirectory ?? "");
  const comment = opts.comment ?? new Uint8Array();
  const eocd = new Uint8Array(22 + comment.length);
  eocd.set(comment, 22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, opts.count ?? entries.length, true);
  ev.setUint16(10, opts.count ?? entries.length, true);
  ev.setUint16(20, comment.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, at, true);
  const out = new Uint8Array(at + cdSize + between.length + eocd.length);
  let p = 0;
  for (const part of [prefix, ...locals, ...centrals, between, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

const INDEX = { name: "index.html", data: "<!doctype html><title>t</title><link rel=stylesheet href=style.css>" };

async function refused(zip: Uint8Array, code: string, mention?: string) {
  const err = await readSite(zip).then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(SiteError);
  expect((err as SiteError).code).toBe(code);
  if (mention !== undefined) expect((err as SiteError).message).toContain(mention);
}

async function served(zip: Uint8Array, e: SiteEntry): Promise<string> {
  const raw = new Blob([zip.slice(e.offset, e.offset + e.csize)]).stream();
  return new Response(entryStream(raw, e)).text();
}

describe("a site zip that is accepted", () => {
  test.each(["site-infozip.zip", "site-ditto.zip", "site-python.zip"])("%s, made by another tool", async (name) => {
    const zip = new Uint8Array(readFileSync(join(process.cwd(), "test/fixtures", name)));
    const site = await readSite(zip);
    expect(site.map((e) => e.path).sort()).toEqual(["caf\u00e9.txt", "css/style.css", "data.json", "empty.txt", "img/dot.svg", "index.html"]);
    expect(await served(zip, site.find((e) => e.path === "css/style.css")!)).toBe("p { color: rgb(1, 2, 3); }\n");
    expect(await served(zip, site.find((e) => e.path === "empty.txt")!)).toBe("");
  });

  test("verification bounds each compressed write before the decoder allocates output", async () => {
    const Decoder = DecompressionStream;
    const writes: number[] = [];
    vi.stubGlobal("DecompressionStream", function (format: ConstructorParameters<typeof Decoder>[0]) {
      const input = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          writes.push(chunk.byteLength);
          out.enqueue(chunk);
        },
      });
      return { writable: input.writable, readable: input.readable.pipeThrough(new Decoder(format)) };
    });
    try {
      const data = new Uint8Array(3 * 1024 * 1024);
      const site = await readSite(rawZip([{ name: "index.html", data }]));
      expect(site[0]?.size).toBe(data.length);
      expect(writes.length).toBeGreaterThan(1);
      expect(Math.max(...writes)).toBeLessThanOrEqual(1024);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("the CLI's own zip reads back file by file, deflated or stored", async () => {
    const files = [
      { path: "index.html", data: enc.encode("<!doctype html><title>t</title>" + "x".repeat(4000)) },
      { path: "img/dot.png", data: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) },
      { path: "data.json", data: enc.encode('{"a":1}') },
    ];
    const zip = writeZip(files);
    const site = await readSite(zip);
    expect(site.map((e) => e.path).sort()).toEqual(["data.json", "img/dot.png", "index.html"]);
    for (const f of files) {
      const e = site.find((x) => x.path === f.path)!;
      expect(e.size).toBe(f.data.length);
      expect(new Uint8Array(await new Response(entryStream(new Blob([zip.slice(e.offset, e.offset + e.csize)]).stream(), e)).arrayBuffer())).toEqual(f.data);
    }
    expect(site.find((e) => e.path === "index.html")!.method).toBe(8);
  });

  test("one shared top folder is stripped; directories and macOS extras are skipped", async () => {
    const site = await readSite(rawZip([
      { name: "site/" },
      { name: "site/index.html", data: INDEX.data },
      { name: "site/css/style.css", data: "p{}" },
      { name: "__MACOSX/site/._index.html", data: "junk" },
      { name: "site/.DS_Store", data: "junk" },
    ]));
    expect(site.map((e) => e.path).sort()).toEqual(["css/style.css", "index.html"]);
  });

  test("a leading ./ (a zip made from \".\") reads from the top, and still cannot make a duplicate", async () => {
    expect((await readSite(rawZip([INDEX, { name: "./x.html", data: "x" }]))).map((e) => e.path)).toEqual(["index.html", "x.html"]);
    await refused(rawZip([INDEX, { name: "x.html", data: "1" }, { name: "./x.html", data: "2" }]), "site_invalid", "twice");
  });

  // `git archive --format=zip` puts the commit id there. A comment is never read as a second directory.
  test("a zip comment is allowed, and an end record inside it cannot redirect the reader", async () => {
    const zip = rawZip([INDEX], { comment: rawZip([{ name: "index.html", data: "another index" }]) });
    const site = await readSite(zip).catch(() => null);
    if (site) expect(await served(zip, site[0]!)).toBe(INDEX.data);
    expect((await readSite(rawZip([INDEX], { comment: enc.encode("0123456789abcdef") }))).map((e) => e.path)).toEqual(["index.html"]);
  });

  test("a file never serves more than its proven size, whatever its stored bytes say", async () => {
    const zip = writeZip([{ path: "index.html", data: enc.encode("x".repeat(5000)) }]);
    const [e] = await readSite(zip);
    const lying = { ...e!, size: 100 };
    await expect(served(zip, lying)).rejects.toThrow();
  });

  test("names are UTF-8 even without the flag, and stored in NFC", async () => {
    const site = await readSite(rawZip([INDEX, { name: "cafe\u0301.txt", data: "x", flags: 0 }]));
    expect(site.map((e) => e.path)).toContain("caf\u00e9.txt");
    const stored = rawZip([INDEX, { name: "a.txt", data: "ol\u00e1", method: 0 }]);
    expect(await served(stored, (await readSite(stored)).find((e) => e.path === "a.txt")!)).toBe("ol\u00e1");
  });
});

describe("the path a request asks for", () => {
  test.each([
    ["css/style.css", "css/style.css"],
    ["", "index.html"],
    ["docs/", "docs/index.html"],
    ["caf%C3%A9.txt", "caf\u00e9.txt"],
    ["cafe%CC%81.txt", "caf\u00e9.txt"],
    ["x%3F.txt", "x?.txt"],
    ["a%20b.html", "a b.html"],
  ])("%j is %j", (rest, path) => {
    expect(siteRequestPath(rest)).toBe(path);
  });

  test.each(["..", "a/../b", "%2e%2e/x", "./a", "a%2Fb", "a%5Cb", "a//b", "%ZZ", "a%00b", "%2F", ".", "%", "%E0%A4%A", "a%0Ab", "//x", "%2E%2E/x", "a%5cb"])("%j is refused", (rest) => {
    expect(siteRequestPath(rest)).toBeNull();
  });
});

describe("a site zip that is refused", () => {
  test.each([
    ["../evil.html", "outside"],
    ["/etc/passwd", "outside"],
    ["a//b.html", "outside"],
    ["a/./b.html", "outside"],
    ["a\\b.html", "backslash"],
    ["a\u0007.html", "control"],
  ])("a path like %j", async (name, word) => {
    await refused(rawZip([INDEX, { name, data: "x" }]), "site_invalid", word);
  });

  test("a name that is not UTF-8", async () => {
    await refused(rawZip([INDEX, { name: new Uint8Array([0x61, 0xff, 0x2e, 0x74]), data: "x" }]), "site_invalid", "UTF-8");
  });

  test("a symbolic link, or any file that is not a regular file", async () => {
    await refused(rawZip([INDEX, { name: "a.txt", data: "/etc/passwd", method: 0, extAttr: (0o120777 << 16) >>> 0 }]), "site_invalid", "is a symbolic link");
    await refused(rawZip([INDEX, { name: "b.txt", data: "", method: 0, extAttr: (0o010644 << 16) >>> 0 }]), "site_invalid", "is not a regular file");
  });

  test("encryption, an unknown method, and ZIP64 sizes", async () => {
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", flags: 0x0801 }]), "site_invalid", "encrypted");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", method: 12 }]), "site_invalid", "method");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", csize: 0xffffffff }]), "site_invalid", "ZIP64");
  });

  test("two files with one name, also once both are in NFC", async () => {
    await refused(rawZip([INDEX, { name: "a.txt", data: "1" }, { name: "a.txt", data: "2" }]), "site_invalid", "twice");
    await refused(rawZip([INDEX, { name: "caf\u00e9", data: "1" }, { name: "cafe\u0301", data: "2" }]), "site_invalid", "twice");
  });

  test("entries that share bytes, a local name that disagrees, and sizes that lie", async () => {
    await refused(rawZip([INDEX, { name: "a.txt", data: "aaaa" }, { name: "a.txt", data: "aaaa", sameLocalAs: 1 }]), "site_invalid", "overlap");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", localName: "b.txt" }]), "site_invalid", "local");
    await refused(rawZip([INDEX, { name: "a.txt", data: "abcdef", method: 0, size: 3 }]), "site_invalid", "a.txt");
    await refused(rawZip([INDEX, { name: "a.txt", data: "a".repeat(5000), size: 100, localSize: 100 }]), "site_invalid", "a.txt");
    await refused(rawZip([INDEX, { name: "a.txt", data: "abc", size: 100, localSize: 100 }]), "site_invalid", "a.txt");
  });

  test("bytes that do not inflate cleanly, or that fail their checksum", async () => {
    await refused(rawZip([INDEX, { name: "a.txt", data: "hello ".repeat(50), junk: "JUNK" }]), "site_invalid", "damaged");
    await refused(rawZip([INDEX, { name: "a.txt", data: "hello ".repeat(50), cut: 3 }]), "site_invalid", "a.txt");
    await refused(rawZip([INDEX, { name: "a.txt", data: "hello", crc: 1234 }]), "site_invalid", "checksum");
    await refused(rawZip([INDEX, { name: "a.txt", data: "hello", method: 0, crc: 1234 }]), "site_invalid", "checksum");
  });

  test("no index.html, and bytes that are not a zip", async () => {
    await refused(rawZip([{ name: "page.html", data: "x" }]), "site_invalid", "index.html");
    await refused(enc.encode("<!doctype html> not a zip"), "site_invalid");
    await refused(rawZip([INDEX]).slice(0, 40), "site_invalid");
    await refused(rawZip([INDEX], { afterDirectory: "hidden" }), "site_invalid", "between its directory");
  });

  test("a directory that disagrees with its end record, two top folders, trailing bytes and an empty zip", async () => {
    await refused(rawZip([INDEX], { count: 2 }), "site_invalid");
    await refused(rawZip([INDEX, { name: "a.txt", data: "hello", csize: 100_000 }]), "site_invalid");
    await refused(rawZip([{ name: "a/index.html", data: "x" }, { name: "b/other.html", data: "y" }]), "site_invalid", "index.html");
    await refused(new Uint8Array([...rawZip([INDEX]), ...enc.encode("tail")]), "site_invalid");
    await refused(rawZip([]), "site_invalid");
    await refused(new Uint8Array(), "site_invalid");
  });

  // 128 MiB of zeros is about 130 KB deflated: the reader must stop at the declared size, not inflate it all.
  test("a deflate bomb that under-declares its size is cut off there", async () => {
    const Decoder = DecompressionStream;
    let inflated = 0;
    vi.stubGlobal("DecompressionStream", function (format: ConstructorParameters<typeof Decoder>[0]) {
      const real = new Decoder(format);
      const count = new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) { inflated += chunk.byteLength; out.enqueue(chunk); } });
      return { writable: real.writable, readable: real.readable.pipeThrough(count) };
    });
    try {
      await refused(rawZip([INDEX, { name: "bomb.bin", data: new Uint8Array(128 * 1024 * 1024), size: 10, localSize: 10 }]), "site_invalid", "bomb.bin");
      expect(inflated).toBeLessThan(8 * 1024 * 1024);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("past the limits", async () => {
    expect(SITE_LIMITS).toEqual({ zipBytes: 10 * 1024 * 1024, files: 1000, fileBytes: 5 * 1024 * 1024, totalBytes: 25 * 1024 * 1024, pathBytes: 512 });
    const many = [INDEX, ...Array.from({ length: SITE_LIMITS.files }, (_, i) => ({ name: `f${i}.txt`, data: "x", method: 0 }))];
    await refused(rawZip(many), "site_too_large", "files");
    const folders = [INDEX, ...Array.from({ length: 2 * SITE_LIMITS.files }, (_, i) => ({ name: `d${i}/`, method: 0 }))];
    await refused(rawZip(folders), "site_too_large", "entries");
    await refused(rawZip([INDEX, { name: "big.bin", data: new Uint8Array(SITE_LIMITS.fileBytes + 1) }]), "site_too_large", "big.bin");
    const sixty = Array.from({ length: 6 }, (_, i) => ({ name: `part${i}.bin`, data: new Uint8Array(SITE_LIMITS.fileBytes - 1) }));
    await refused(rawZip([INDEX, ...sixty]), "site_too_large", "unzipped");
    await refused(rawZip([INDEX, { name: "x".repeat(513), data: "x" }]), "site_invalid", "long");
  });

  test("skipped macOS entries and directories cannot smuggle unverified bombs or payloads", async () => {
    await refused(rawZip([INDEX, { name: "dir/", data: "hidden payload", method: 8, size: 0, localSize: 0, crc: 0, localCrc: 0 }]), "site_invalid", "dir");
    // A valid multi-block deflate stream inflating to 0 bytes still exceeds the 2-byte empty stream cap on a directory.
    await refused(rawZip([INDEX, { name: "dir2/", data: "", method: 8, junk: "\x00\x00\x00\xff\xff", size: 0, localSize: 0, crc: 0, localCrc: 0 }]), "site_invalid", "folder with content");
    await refused(rawZip([INDEX, { name: "__MACOSX/bomb", data: new Uint8Array(SITE_LIMITS.fileBytes + 1) }]), "site_too_large", "__MACOSX/bomb");
    await refused(rawZip([INDEX, { name: "__MACOSX/bad", data: "hello", crc: 1234 }]), "site_invalid", "checksum");
    await refused(rawZip([INDEX, { name: ".DS_Store", data: "hello ".repeat(50), junk: "JUNK" }]), "site_invalid", "damaged");
  });

  test("symlinks and special files are refused regardless of madeBy host OS (including macOS madeBy=19)", async () => {
    await refused(rawZip([INDEX, { name: "link.txt", data: "/etc/passwd", method: 0, madeBy: (19 << 8) | 20, extAttr: (0o120777 << 16) >>> 0 }]), "site_invalid", "is a symbolic link");
    await refused(rawZip([INDEX, { name: "link0.txt", data: "/etc/passwd", method: 0, madeBy: 20, extAttr: (0o120777 << 16) >>> 0 }]), "site_invalid", "is a symbolic link");
    await refused(rawZip([INDEX, { name: "fifo.txt", data: "", method: 0, madeBy: (19 << 8) | 20, extAttr: (0o010644 << 16) >>> 0 }]), "site_invalid", "is not a regular file");
  });

  test("polyglot prepends, LFH/CD disagreements, split disks, alternate extra headers, and bidi filenames are refused", async () => {
    await refused(rawZip([INDEX], { prepend: enc.encode("GIF89a") }), "site_invalid", "before its first entry");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", diskStart: 1 }]), "site_invalid", "split");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", localFlags: 0x0808 }]), "site_invalid", "local header disagrees");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", flags: 0x0800, localFlags: 0x0000 }]), "site_invalid", "local header disagrees");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", flags: 0x0808, localFlags: 0x0808, localCrc: 0, localCsize: 0, localSize: 0 }]), "site_invalid", "data descriptor");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", localFlags: 0x0801 }]), "site_invalid", "local header disagrees");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", localCrc: 9999 }]), "site_invalid", "local header disagrees");
    // Info-ZIP Unicode Path (0x7075) and ZIP64 (0x0001) extra fields alter parser interpretation.
    const unicodePath = new Uint8Array([0x75, 0x70, 0x05, 0x00, 0x01, 0, 0, 0, 0]);
    const zip64Extra = new Uint8Array([0x01, 0x00, 0x00, 0x00]);
    const truncatedExtra = new Uint8Array([0x55, 0x54, 0x10, 0x00, 0x01]);
    const benignUtExtra = new Uint8Array([0x55, 0x54, 0x05, 0x00, 0x01, 0, 0, 0, 0]);
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", cdExtra: unicodePath }]), "site_invalid", "Unicode path");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", localExtra: unicodePath }]), "site_invalid", "Unicode path");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", cdExtra: zip64Extra }]), "site_invalid", "ZIP64");
    await refused(rawZip([INDEX, { name: "a.txt", data: "x", cdExtra: truncatedExtra }]), "site_invalid", "extra header");
    expect((await readSite(rawZip([INDEX, { name: "a.txt", data: "x", cdExtra: benignUtExtra, localExtra: benignUtExtra }]))).map((e) => e.path)).toContain("a.txt");
    await refused(rawZip([INDEX, { name: "safe\u202ehtml.txt", data: "x" }]), "site_invalid", "control character");
  });

  test("streamStoreZip matches writeStoreZip byte-for-byte with exact contentLength and propagates read errors", async () => {
    const collect = async (s: ReadableStream<Uint8Array>): Promise<Uint8Array> => {
      const reader = s.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.byteLength; }
      return out;
    };
    for (const entries of [
      [],
      [{ path: "index.html", data: enc.encode("<h1>only</h1>") }],
      [
        { path: "index.html", data: enc.encode("<!doctype html><title>t</title>") },
        { path: "assets/app.js", data: enc.encode("console.log('ok');") },
      ],
    ]) {
      const expected = writeStoreZip(entries);
      const map = new Map(entries.map((e) => [e.path, e.data]));
      const meta = entries.map((e) => ({ path: e.path, size: e.data.byteLength }));
      const streamed = streamStoreZip(meta, async (e) => map.get(e.path) ?? null);
      expect(streamed.contentLength).toBe(expected.byteLength);
      expect(await collect(streamed.stream)).toEqual(expected);
    }
    const failing = streamStoreZip([{ path: "a.txt", size: 3 }], async () => {
      throw new Error("boom");
    });
    await expect(collect(failing.stream)).rejects.toThrow("boom");
  });
});
