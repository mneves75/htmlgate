// What a site's zip may be, and that its files come back as they were zipped. test/fixtures/site-*.zip were made by other
// tools (Info-ZIP, macOS ditto, Python's zipfile) from one folder, so the reader is not only tested against our own writer.
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { HttpError, readStreamBytes } from "../src/http";
import { buildZip, entryStream, readManifest, readSite, SITE_LIMITS, zipLength, type SiteEntry } from "../src/zip";
import { writeZip, type ZipFile } from "./fixtures/zip";

const INDEX = { path: "index.html", data: "<!doctype html><title>t</title>" };
const withIndex = (...files: ZipFile[]) => writeZip([INDEX, ...files]);
const served = (zip: Uint8Array, e: SiteEntry) => new Response(entryStream(new Blob([zip.slice(e.offset, e.offset + e.csize)]).stream(), e)).text();
const paths = async (zip: Uint8Array) => (await readSite(zip)).map((e) => e.path).sort();
const outcome = (zip: Uint8Array) => readSite(zip).then(() => "accepted", (e: { code?: string; message: string }) => `${e.code}: ${e.message}`);

describe("a site's zip is read", () => {
  test.each(["site-infozip.zip", "site-ditto.zip", "site-python.zip"])("%s, made by another tool", async (name) => {
    const zip = new Uint8Array(readFileSync(`test/fixtures/${name}`));
    const site = await readSite(zip);
    expect(site.map((e) => e.path).sort()).toEqual(["caf\u00e9.txt", "css/style.css", "data.json", "empty.txt", "img/dot.svg", "index.html"]);
    expect(await served(zip, site.find((e) => e.path === "css/style.css")!)).toBe("p { color: rgb(1, 2, 3); }\n");
    expect(await served(zip, site.find((e) => e.path === "empty.txt")!)).toBe("");
  });

  test("without the folder that holds everything, the folders themselves and what macOS adds", async () => {
    const files = [{ path: "site/", mode: 0o040755 }, { path: "site/index.html", data: "x" }, { path: "site/css/style.css", data: "p{}" }, { path: "__MACOSX/site/._index.html", data: "junk" }, { path: "site/.DS_Store", data: "junk" }];
    expect(await paths(writeZip(files))).toEqual(["css/style.css", "index.html"]);
  });

  test("with names from the top in a zip made from \".\", as UTF-8 even where it does not say so, and in NFC", async () => {
    expect(await paths(withIndex({ path: "./", mode: 0o040755 }, { path: "./x.html" }, { path: "cafe\u0301.txt", flags: 0 }))).toEqual(["caf\u00e9.txt", "index.html", "x.html"]);
  });

  // `git archive --format=zip` puts the commit's id there, and an end record inside it must not become the zip's own.
  test("with a comment, which is never read as a second directory", async () => {
    expect(await paths(writeZip([INDEX], { comment: "0123456789abcdef" }))).toEqual(["index.html"]);
    const zip = writeZip([INDEX], { comment: writeZip([{ path: "index.html", data: "another index" }]) });
    const site = await readSite(zip).catch(() => []);
    for (const e of site) expect(await served(zip, e)).toBe(INDEX.data);
  });

  test("with extra fields that change nothing", async () => {
    const extra = Uint8Array.of(0x55, 0x54, 5, 0, 1, 0, 0, 0, 0);
    expect(await paths(withIndex({ path: "a.txt", extra, local: { extra } }))).toEqual(["a.txt", "index.html"]);
  });

  test("and a file is served to the size it was checked for and never past it", async () => {
    const zip = writeZip([{ path: "index.html", data: "x".repeat(5000) }]);
    const [e] = await readSite(zip);
    expect([e!.method, await served(zip, e!)]).toEqual([8, "x".repeat(5000)]);
    await expect(served(zip, { ...e!, size: 100 })).rejects.toThrow("past its size");
  });
});

describe("a site's zip is refused", () => {
  const LINK = 0o120777, FIFO = 0o010644, HIDDEN = { path: "b", data: "hidden" };
  const text = "hello ".repeat(50);
  const add = (extra: string) => (bytes: Buffer) => Buffer.concat([bytes, Buffer.from(extra, "latin1")]);
  const big = new Uint8Array(SITE_LIMITS.fileBytes + 1);
  const many = (n: number, path: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ path: path(i) }));
  const UNICODE_PATH = Uint8Array.of(0x75, 0x70, 5, 0, 1, 0, 0, 0, 0);

  test.each<[string, Uint8Array, RegExp]>([
    // Paths
    ["a path that climbs out", withIndex({ path: "../evil.html" }), /"\.\.\/evil\.html" points outside/],
    ["a path from the root", withIndex({ path: "/etc/passwd" }), /outside/],
    ["an empty part", withIndex({ path: "a//b.html" }), /outside/],
    ["a . part", withIndex({ path: "a/./b.html" }), /outside/],
    ["a folder of no name", withIndex({ path: "/" }), /outside/],
    ["a backslash", withIndex({ path: "a\\b.html" }), /backslash/],
    ["a control character", withIndex({ path: "a\u0007.html" }), /control/],
    ["a name that reads backwards", withIndex({ path: "safe\u202ehtml.txt" }), /control/],
    ["a name that is not UTF-8", withIndex({ path: Uint8Array.of(0x61, 0xff, 0x2e, 0x74) }), /UTF-8/],
    ["a long path", withIndex({ path: "x".repeat(513) }), /too long/],
    ["one path twice", withIndex({ path: "a.txt", data: "1" }, { path: "a.txt", data: "2" }), /twice/],
    ["one path twice, once spelled from the top", withIndex({ path: "x.html", data: "1" }, { path: "./x.html", data: "2" }), /twice/],
    ["one path twice, in two Unicode forms", withIndex({ path: "caf\u00e9" }, { path: "cafe\u0301" }), /twice/],
    ["a file that is also a folder", withIndex({ path: "foo" }, { path: "foo/bar.txt" }), /both a file and a folder/],
    ["no index.html", writeZip([{ path: "page.html" }]), /index\.html/],
    ["two top folders", writeZip([{ path: "a/index.html" }, { path: "b/other.html" }]), /index\.html/],
    ["no entry", writeZip([]), /index\.html/],
    // What an entry is
    ["a symbolic link", withIndex({ path: "a", data: "/etc/passwd", mode: LINK }), /"a" is a symbolic link/],
    ["a symbolic link from another system", withIndex({ path: "a", data: "/etc/passwd", mode: LINK, madeBy: 0 }), /symbolic link/],
    ["a pipe", withIndex({ path: "a", mode: FIFO, madeBy: 19 }), /not a regular file/],
    ["an encrypted file", withIndex({ path: "a", flags: 0x0801 }), /encrypted/],
    ["another way to compress", withIndex({ path: "a", method: 12 }), /method 12/],
    ["a ZIP64 size", withIndex({ path: "a", data: "x", csize: 0xffffffff }), /ZIP64/],
    ["a ZIP64 field", withIndex({ path: "a", extra: Uint8Array.of(1, 0, 0, 0) }), /ZIP64/],
    ["a part of a split zip", withIndex({ path: "a", disk: 1 }), /split/],
    ["another path in an extra field", withIndex({ path: "a", extra: UNICODE_PATH }), /Unicode path/],
    ["another path in its own header's extra field", withIndex({ path: "a", local: { extra: UNICODE_PATH } }), /Unicode path/],
    ["an extra field that is cut off", withIndex({ path: "a", extra: Uint8Array.of(0x55, 0x54, 0x10, 0, 1) }), /damaged extra/],
    // Headers that disagree, and bytes that two entries or none have
    ["another name in its own header", withIndex({ path: "a", local: { path: "b" } }), /local header disagrees/],
    ["other flags in its own header", withIndex({ path: "a", local: { flags: 0x0801 } }), /local header disagrees/],
    ["another checksum in its own header", withIndex({ path: "a", local: { crc: 9999 } }), /local header disagrees/],
    ["no descriptor after its data", withIndex({ path: "a", data: "x", flags: 0x0808, local: { crc: 0, csize: 0, size: 0 } }), /data descriptor/],
    ["a file inside the bytes of another", withIndex({ path: "a", data: writeZip([HIDDEN]).slice(0, 37), method: 0 }, { ...HIDDEN, last: 37 }), /"b" overlaps/],
    ["a size that runs past the files", withIndex({ path: "a", data: "hello", method: 8, csize: 100_000, local: { csize: 100_000 } }), /runs into/],
    ["bytes after the end", Buffer.concat([writeZip([INDEX]), Buffer.from("tail")]), /not a zip/],
    ["fewer records than it says", writeZip([INDEX], { count: 2 }), /directory is damaged/],
    ["what is no zip", new TextEncoder().encode("<!doctype html> not a zip"), /not a zip/],
    ["half a zip", writeZip([INDEX]).slice(0, 40), /not a zip/],
    ["nothing", new Uint8Array(), /not a zip/],
    // Data that is not what the directory says
    ["a stored file with two sizes", withIndex({ path: "a.txt", data: "abcdef", method: 0, size: 3 }), /two sizes/],
    ["a file larger than it says", withIndex({ path: "a.txt", data: "a".repeat(5000), size: 100 }), /says it is 100 bytes/],
    ["a file smaller than it says", withIndex({ path: "a.txt", data: "abc", method: 8, size: 100 }), /says it is 100 bytes/],
    ["bytes after the compressed data", withIndex({ path: "a.txt", data: text, stored: add("JUNK") }), /damaged/],
    ["compressed data that is cut off", withIndex({ path: "a.txt", data: text, stored: (bytes) => bytes.subarray(0, -3) }), /damaged/],
    ["a wrong checksum", withIndex({ path: "a.txt", data: text, crc: 1234 }), /checksum/],
    ["a wrong checksum of a stored file", withIndex({ path: "a.txt", data: "hello", method: 0, crc: 1234 }), /checksum/],
    ["a wrong checksum in what macOS adds", withIndex({ path: "__MACOSX/bad", data: "hello", crc: 1234 }), /checksum/],
    ["compressed data that is cut off in what macOS adds", withIndex({ path: "css/.DS_Store", data: text, stored: (bytes) => bytes.subarray(0, -3) }), /damaged/],
    ["a folder with content", withIndex({ path: "dir/", data: text, size: 0, crc: 0 }), /folder with content/],
    // It inflates to nothing, so only its length gives it away.
    ["a folder with an empty stream that is too long", withIndex({ path: "dir/", method: 8, stored: add("\x00\x00\x00\xff\xff") }), /folder with content/],
  ])("%s", async (_, zip, why) => {
    const said = await outcome(zip);
    expect(said).toMatch(/^site_invalid: /);
    expect(said).toMatch(why);
  });

  test.each<[string, () => Uint8Array, RegExp]>([
    ["1,001 files", () => withIndex(...many(1000, (i) => `f${i}.txt`)), /1000 files/],
    ["2,001 entries", () => withIndex(...many(2000, (i) => `d${i}/`)), /2000 entries/],
    ["a file past 5 MiB", () => withIndex({ path: "big.bin", data: big }), /"big\.bin" is 5242881 bytes/],
    ["the same in what macOS adds", () => withIndex({ path: "__MACOSX/big", data: big }), /__MACOSX/],
    ["more than 25 MiB together", () => withIndex(...many(6, (i) => `part${i}.bin`).map((f) => ({ ...f, data: big.subarray(2) }))), /26214400 bytes together/],
  ])("%s", async (_, zip, why) => {
    const said = await outcome(zip());
    expect(said).toMatch(/^site_too_large: /);
    expect(said).toMatch(why);
  });

  // 128 MiB of zeros is about 130 KB deflated.
  test("a file that inflates to far more than it says, before that much is in memory", async () => {
    const Decoder = DecompressionStream;
    const writes: number[] = [], reads: number[] = [];
    const counted = (sizes: number[]) => new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) { sizes.push(chunk.byteLength); out.enqueue(chunk); } });
    vi.stubGlobal("DecompressionStream", function (format: ConstructorParameters<typeof Decoder>[0]) {
      const input = counted(writes);
      return { writable: input.writable, readable: input.readable.pipeThrough(new Decoder(format)).pipeThrough(counted(reads)) };
    });
    try {
      expect(await outcome(withIndex({ path: "bomb.bin", data: new Uint8Array(128 * 1024 * 1024), size: 10 }))).toMatch(/"bomb\.bin" says it is 10 bytes/);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(Math.max(...writes)).toBeLessThanOrEqual(1024);
    expect(reads.reduce((sum, n) => sum + n, 0)).toBeLessThan(8 * 1024 * 1024);
  });
});

test("a folder's list says for each file a path inside it, a digest, a size and a type that can be a header", () => {
  const file = { path: "./index.html", sha256: "0".repeat(64), size: 1, contentType: "Text/HTML ;\tcharset=UTF-8" };
  expect(readManifest([file])).toEqual([{ ...file, path: "index.html" }]);
  for (const bad of [null, [], { path: "" }, { path: "../index.html" }, { sha256: "A".repeat(64) }, { size: -1 }, { size: 0.5 }, { contentType: "html" }, { contentType: "text/html\n;charset=utf-8" }, { contentType: "text/html; charset=utf-8; x=1" }]) {
    expect(() => readManifest([bad && !Array.isArray(bad) ? { ...file, ...bad } : bad]), JSON.stringify(bad)).toThrow(HttpError);
  }
});

test("the zip an Instance builds from a site's files reads back unchanged, has the length it announced, and ends in the error of a failed read", async () => {
  const files: Record<string, string> = { "index.html": INDEX.data, "assets/app.js": "console.log('ok');", "\u00e9/vazio.txt": "" };
  const bytes = (path: string) => new TextEncoder().encode(files[path]);
  const { contentLength, stream } = buildZip(Object.keys(files).map((path) => ({ path, size: bytes(path).length })), async ({ path }) => bytes(path));
  expect(contentLength).toBe(zipLength(Object.keys(files).map((path) => ({ path, size: bytes(path).length }))));
  const zip = new Uint8Array(await new Response(stream).arrayBuffer());
  expect(zip.byteLength).toBe(contentLength);
  expect(Object.fromEntries(await Promise.all((await readSite(zip)).map(async (e) => [e.path, await served(zip, e)])))).toEqual(files);
  for (const read of [async () => null, async () => new Uint8Array(2)]) {
    await expect(new Response(buildZip([{ path: "a.txt", size: 3 }], read).stream).arrayBuffer()).rejects.toThrow("missing or has another size");
  }

  // Prefetch never exceeds 6 concurrent files or 8 MiB of buffered bytes, and cancellation aborts & cancels active readers.
  let live = 0, peakLive = 0, liveBytes = 0, peakBytes = 0;
  const bigFiles = Array.from({ length: 12 }, (_, i) => ({ path: `f${i}.bin`, size: 3 * 1024 * 1024 }));
  await new Response(buildZip(bigFiles, async (file) => {
    live++; liveBytes += file.size;
    peakLive = Math.max(peakLive, live);
    peakBytes = Math.max(peakBytes, liveBytes);
    await new Promise((r) => setTimeout(r, 1));
    live--; liveBytes -= file.size;
    return new Uint8Array(file.size);
  }).stream).arrayBuffer();
  expect(peakLive).toBeLessThanOrEqual(6);
  expect(peakBytes).toBeLessThanOrEqual(8 * 1024 * 1024);

  let smallLive = 0, smallPeak = 0;
  const tinyFiles = Array.from({ length: 20 }, (_, i) => ({ path: `t${i}.txt`, size: 4 }));
  await new Response(buildZip(tinyFiles, async () => {
    smallLive++;
    smallPeak = Math.max(smallPeak, smallLive);
    await new Promise((r) => setTimeout(r, 2));
    smallLive--;
    return new Uint8Array(4);
  }).stream).arrayBuffer();
  expect(smallPeak).toBe(6);

  let cancelledStreams = 0;
  const cancellable = buildZip(tinyFiles.slice(0, 10), async (file, signal) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new ReadableStream<Uint8Array>({
      pull(out) { return new Promise((r) => { timer = setTimeout(() => { out.enqueue(new Uint8Array(file.size)); out.close(); r(); }, 40); }); },
      cancel() { clearTimeout(timer); cancelledStreams++; },
    });
    return readStreamBytes(slow, file.size, signal);
  });
  const reader = cancellable.stream.getReader();
  const pendingRead = reader.read();
  await new Promise((r) => setTimeout(r, 4));
  await reader.cancel();
  await pendingRead;
  expect(cancelledStreams).toBeGreaterThan(0);

  let rejectedAborts = 0;
  const failing = buildZip(tinyFiles.slice(0, 6), async (file, signal) => {
    if (file.path === "t0.txt") throw new Error("r2 read failed");
    signal.addEventListener("abort", () => rejectedAborts++, { once: true });
    await new Promise((r) => setTimeout(r, 20));
    return new Uint8Array(file.size);
  });
  await expect(new Response(failing.stream).arrayBuffer()).rejects.toThrow("r2 read failed");
  expect(rejectedAborts).toBeGreaterThan(0);

  // Out-of-order rejection immediately cancels locked sibling streams, preserves the error, and starts no further reads.
  let outOfOrderStarted = 0, outOfOrderCancelled = 0;
  const outOfOrder = buildZip(tinyFiles.slice(0, 10), async (file, signal) => {
    outOfOrderStarted++;
    if (file.path === "t1.txt") {
      await new Promise((r) => setTimeout(r, 2));
      throw new Error("second read failed");
    }
    const pending = new ReadableStream<Uint8Array>({
      pull() { return new Promise(() => {}); },
      cancel() { outOfOrderCancelled++; },
    });
    return readStreamBytes(pending, file.size, signal);
  });
  await expect(new Response(outOfOrder.stream).arrayBuffer()).rejects.toThrow("second read failed");
  expect(outOfOrderStarted).toBe(6);
  expect(outOfOrderCancelled).toBe(5);
});
