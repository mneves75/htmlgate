// A site's files: the zip they arrive in, the list a folder is published from, the index a Version keeps of them, and the
// zip an Instance builds back. A zip is read whole, and refused unless each of its bytes belongs to one entry and both of
// an entry's headers say the same, so that no other tool finds other files in it. How far it was compressed has no limit
// of its own: SITE_LIMITS bounds what it holds once unzipped.
import { concatChunks, contentTypeFor, HttpError } from "./http.ts";
import { SHA256 } from "./ids.ts";

export const SITE_LIMITS = {
  zipBytes: 10 * 1024 * 1024,
  files: 1000,
  fileBytes: 5 * 1024 * 1024,
  totalBytes: 25 * 1024 * 1024,
  pathBytes: 512,
} as const;

/** A file inside a Version's zip. */
export interface SiteEntry {
  path: string;
  offset: number;
  csize: number;
  size: number;
  method: 0 | 8;
}

/** A file of a published folder, which is kept apart from its Version, under its digest. */
export interface CasFileEntry {
  path: string;
  sha256: string;
  size: number;
  contentType: string;
}

const invalid = (message: string) => new HttpError(400, "site_invalid", message);
const tooLarge = (message: string) => new HttpError(413, "site_too_large", message);
const quoted = (name: string) => JSON.stringify(name.length > 80 ? name.slice(0, 80) + "…" : name);
const ENC = new TextEncoder();
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// The index of a Version's files, by path.

export const encodeIndex = (entries: SiteEntry[]): string =>
  JSON.stringify(Object.fromEntries(entries.map((e) => [e.path, [e.offset, e.csize, e.size, e.method]])));

export function decodeEntry(path: string, stored: string): SiteEntry {
  const [offset, csize, size, method] = JSON.parse(stored) as [number, number, number, 0 | 8];
  return { path, offset, csize, size, method };
}

/** A folder's index has [object, size, type] for each file. */
export const listIndex = (stored: string): { path: string; size: number }[] =>
  Object.entries(JSON.parse(stored) as Record<string, [string, number] | [number, number, number]>)
    .map(([path, e]) => ({ path, size: typeof e[0] === "string" ? e[1] : e[2]! }));

// What every site must be, whichever way its files arrive.

function checkPath(path: string, raw: string): void {
  if (path.includes("\\")) throw invalid(`${quoted(raw)} has a backslash in its path. Use / between folders.`);
  if (/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u.test(path)) throw invalid(`${quoted(raw)} has a control character in its name.`);
  if (path.split("/").some((part) => part === "" || part === "." || part === "..")) throw invalid(`${quoted(raw)} points outside the site, or has an empty, "." or ".." part.`);
}

function checkSizes(files: { path: string; size: number }[]): void {
  let total = 0;
  for (const { path, size } of files) {
    if (size > SITE_LIMITS.fileBytes) throw tooLarge(`${quoted(path)} is ${size} bytes; a site's file is at most ${SITE_LIMITS.fileBytes}.`);
    total += size;
  }
  if (total > SITE_LIMITS.totalBytes) throw tooLarge(`A site's files are at most ${SITE_LIMITS.totalBytes} bytes together; these are ${total}.`);
}

function checkFiles(paths: string[], where: "zip" | "site manifest"): void {
  if (paths.length > SITE_LIMITS.files) throw tooLarge(`A site has at most ${SITE_LIMITS.files} files; this one has ${paths.length}.`);
  const seen = new Set<string>();
  for (const path of paths) {
    if (seen.has(path)) throw invalid(`${quoted(path)} is in the ${where} twice.`);
    seen.add(path);
    if (ENC.encode(path).length > SITE_LIMITS.pathBytes) throw invalid(`${quoted(path)} is too long: a path is at most ${SITE_LIMITS.pathBytes} bytes.`);
  }
  if (!seen.has("index.html")) throw invalid(`A site needs an index.html at the top of the ${where}.`);
  for (const path of paths) {
    for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
      if (seen.has(path.slice(0, slash))) throw invalid(`${quoted(path.slice(0, slash))} is both a file and a folder in the ${where}.`);
    }
  }
}

/** A path as it is kept: from the top, though a zip made from "." names its entries "./index.html". */
const fromTop = (raw: string) => raw.replace(/^(?:\.\/)+/, "").normalize("NFC");

const SAFE_CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}(?:[ \t]*;[ \t]*charset=[a-z0-9._-]+)?$/i;

/** The files of a folder, from the list its publisher sent. */
export function readManifest(files: unknown): CasFileEntry[] {
  if (!Array.isArray(files) || files.length === 0) throw invalid("files must be a non-empty array of site entries.");
  const entries = files.map((file: unknown): CasFileEntry => {
    if (typeof file !== "object" || file === null || Array.isArray(file)) throw invalid("Each site file entry must be an object.");
    const { path: raw, sha256, size, contentType } = file as Record<string, unknown>;
    if (typeof raw !== "string" || raw === "") throw invalid("Each site file needs a non-empty path.");
    const path = fromTop(raw);
    checkPath(path, raw);
    if (typeof sha256 !== "string" || !SHA256.test(sha256)) throw invalid(`${quoted(path)} needs a lowercase 64-character hex sha256.`);
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw invalid(`${quoted(path)} needs a valid byte size.`);
    if (contentType === undefined) return { path, sha256, size, contentType: contentTypeFor(path) };
    if (typeof contentType !== "string" || contentType.length > 128 || !SAFE_CONTENT_TYPE.test(contentType)) throw invalid(`${quoted(path)} has an invalid contentType.`);
    return { path, sha256, size, contentType };
  });
  checkSizes(entries);
  checkFiles(entries.map((e) => e.path), "site manifest");
  return entries;
}

/** The file a request asks for, from the rest of its address as the browser sent it. */
export function siteRequestPath(rest: string): string | null {
  const parts = rest.split("/");
  if (parts.at(-1) === "") parts[parts.length - 1] = "index.html";
  try {
    const decoded = parts.map((part) => decodeURIComponent(part));
    if (decoded.some((part) => part.includes("/"))) return null;
    const path = decoded.join("/").normalize("NFC");
    checkPath(path, path);
    return path;
  } catch {
    return null;
  }
}

// Reading a zip.

const END = 0x06054b50;
const RECORD = 0x02014b50;
const LOCAL = 0x04034b50;
const DESCRIPTOR = 0x08074b50;
const ZIP64_LOCATOR = 0x07064b50;
const FULL16 = 0xffff;
const FULL32 = 0xffffffff;
const EXTRA_ZIP64 = 0x0001;
const EXTRA_UNICODE_PATH = 0x7075;
const REGULAR = 0o100000;
const FOLDER = 0o040000;
const LINK = 0o120000;
/** What macOS adds to a zip or a folder. */
const EXTRAS = /^__MACOSX(?:\/|$)|(?:^|\/)\.DS_Store$/;

const damaged = () => invalid("The zip's directory is damaged.");
const stray = () => invalid("The zip has bytes that belong to none of its entries.");

/** An entry as the directory records it. From `start` to `end` are its own header and its data. */
interface Entry extends SiteEntry { start: number; end: number; crc: number; isDir: boolean }

/** The zip's numbers, little-endian. One that would be past its end was never there. */
function numbers(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const within = (at: number, size: number) => {
    if (at + size > zip.length) throw damaged();
    return at;
  };
  return { u16: (at: number) => view.getUint16(within(at, 2), true), u32: (at: number) => view.getUint32(within(at, 4), true) };
}
type Numbers = ReturnType<typeof numbers>;
type Directory = { count: number; start: number; end: number };

/** The directory ends at the end record, and that is the last thing in a zip but for its comment. */
function findDirectory(zip: Uint8Array, { u16, u32 }: Numbers): Directory {
  let at = zip.length - 22;
  const first = Math.max(0, at - FULL16);
  while (at >= first && !(u32(at) === END && at + 22 + u16(at + 20) === zip.length)) at--;
  if (at < first) throw invalid("This is not a zip file.");
  const count = u16(at + 10), size = u32(at + 12), start = u32(at + 16);
  if (count === FULL16 || size === FULL32 || start === FULL32 || (at >= 20 && u32(at - 20) === ZIP64_LOCATOR)) throw invalid("ZIP64 archives are not accepted.");
  if (u16(at + 4) !== 0 || u16(at + 6) !== 0) throw invalid("Zips split across several files are not accepted.");
  if (u16(at + 8) !== count || start + size > at) throw damaged();
  if (start + size < at) throw stray();
  if (count > 2 * SITE_LIMITS.files) throw tooLarge(`A site's zip has at most ${2 * SITE_LIMITS.files} entries; this one has ${count}.`);
  return { count, start, end: at };
}

function decodeName(bytes: Uint8Array): string {
  try {
    return UTF8.decode(bytes);
  } catch {
    throw invalid("A file name in the zip is not UTF-8. Zip it again with a tool that writes UTF-8 names.");
  }
}

/** Extra fields that some tools read a path or a size from, and others do not, are refused. */
function checkExtra({ u16 }: Numbers, from: number, length: number, name: string): void {
  const end = from + length;
  for (let at = from; at < end; at += 4 + u16(at + 2)) {
    if (at + 4 > end || at + 4 + u16(at + 2) > end) throw invalid(`${name} has a damaged extra header.`);
    if (u16(at) === EXTRA_ZIP64) throw invalid(`${name} needs ZIP64, which is not accepted.`);
    if (u16(at) === EXTRA_UNICODE_PATH) throw invalid(`${name} uses an alternate Unicode path header, which is not accepted.`);
  }
}

/** The entry whose record is at `at`, with its own header checked against that record. */
function readEntry(zip: Uint8Array, read: Numbers, at: number, dir: Directory): { entry: Entry; next: number } {
  const { u16, u32 } = read;
  const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16), csize = u32(at + 20), size = u32(at + 24), start = u32(at + 42);
  const nameLength = u16(at + 28), extraLength = u16(at + 30), next = at + 46 + nameLength + extraLength + u16(at + 32);
  if (u32(at) !== RECORD || next > dir.end) throw damaged();
  const nameBytes = zip.subarray(at + 46, at + 46 + nameLength);
  const raw = decodeName(nameBytes), name = quoted(raw);
  if (u16(at + 34) !== 0) throw invalid("Zips split across several files are not accepted.");
  if (csize === FULL32 || size === FULL32 || start === FULL32) throw invalid(`${name} needs ZIP64, which is not accepted.`);
  if (flags & 0x41) throw invalid(`${name} is encrypted. Zip the site without a password.`);
  if (method !== 0 && method !== 8) throw invalid(`${name} uses compression method ${method}; only stored and deflate are accepted.`);
  if (method === 0 && csize !== size) throw invalid(`${name} is stored, but its two sizes differ.`);
  checkExtra(read, at + 46 + nameLength, extraLength, name);

  // An entry whose data was written before its size was known has its sizes and checksum after it, and may have 0 here.
  const later = (flags & 8) !== 0;
  const same = u32(start) === LOCAL && u16(start + 6) === flags && u16(start + 8) === method && u16(start + 26) === nameLength
    && nameBytes.every((byte, i) => zip[start + 30 + i] === byte)
    && ([[14, crc], [18, csize], [22, size]] as const).every(([field, value]) => u32(start + field) === value || (later && u32(start + field) === 0));
  if (!same) throw invalid(`${name}: its local header disagrees with the zip's directory.`);
  const offset = start + 30 + nameLength + u16(start + 28);
  checkExtra(read, start + 30 + nameLength, u16(start + 28), name);
  let end = offset + csize;
  if (end > dir.start) throw invalid(`${name} runs into the zip's directory.`);
  if (later) {
    const follows = (from: number) => from + 12 <= dir.start && u32(from) === crc && u32(from + 4) === csize && u32(from + 8) === size;
    const signed = u32(end) === DESCRIPTOR && follows(end + 4);
    if (!signed && !follows(end)) throw invalid(`${name}: its data descriptor disagrees with the zip's directory.`);
    end += signed ? 16 : 12;
  }

  const isDir = raw.endsWith("/");
  const type = u16(at + 40) & 0o170000;
  if (type === LINK) throw invalid(`${name} is a symbolic link. A site holds regular files only.`);
  if (type !== 0 && type !== REGULAR && !(isDir && type === FOLDER)) throw invalid(`${name} is not a regular file.`);
  if (isDir && (size !== 0 || (csize !== 0 && csize !== 2))) throw invalid(`${name} is a folder with content.`);
  const whole = fromTop(raw), path = isDir ? whole.slice(0, -1) : whole;
  // "./" is the folder that the zip was made from.
  if (whole !== "" || !isDir) checkPath(path, raw);
  return { entry: { path, offset, csize, size, method, start, end, crc, isDir }, next };
}

function checkLayout(entries: Entry[], end: number): void {
  let at = 0;
  for (const e of [...entries].sort((a, b) => a.start - b.start)) {
    if (e.start < at) throw invalid(`${quoted(e.path)} overlaps another entry of the zip.`);
    if (e.start > at) throw stray();
    at = e.end;
  }
  if (at < end) throw stray();
}

/** The files as a site has them: a folder that holds everything is not part of their paths. */
function withoutTopFolder(files: Entry[]): Entry[] {
  const top = `${files[0]?.path.split("/")[0]}/`;
  return files.every((e) => e.path.startsWith(top)) ? files.map((e) => ({ ...e, path: e.path.slice(top.length) })) : files;
}

/** Checks a stored entry directly without allocating a stream or Promise. */
function verifyStored(zip: Uint8Array, e: Entry): void {
  const stored = zip.subarray(e.offset, e.offset + e.csize);
  if (stored.length !== e.size) throw invalid(`${quoted(e.path)} says it is ${e.size} bytes but is not.`);
  if (crc32(stored) !== e.crc) throw invalid(`${quoted(e.path)} is damaged: its checksum does not match.`);
}

/** Unzips a deflated entry and keeps nothing: its bytes must be as many as its record says, with its checksum. */
async function verifyDeflated(zip: Uint8Array, e: Entry): Promise<void> {
  const stored = zip.subarray(e.offset, e.offset + e.csize);
  let size = 0, sum = 0;
  const reader = inflateUpload(stored, "deflate-raw").getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > e.size) {
        await reader.cancel().catch(() => {});
        break;
      }
      sum = crc32(value, sum);
    }
  } catch {
    throw invalid(`${quoted(e.path)} is damaged: it does not inflate.`);
  } finally {
    reader.releaseLock();
  }
  if (size !== e.size) throw invalid(`${quoted(e.path)} says it is ${e.size} bytes but is not.`);
  if (sum !== e.crc) throw invalid(`${quoted(e.path)} is damaged: its checksum does not match.`);
}

const VERIFY_CONCURRENCY = 8;

/** The files of a zip, once all of it was checked, what a site leaves out of it included. */
export async function readSite(zip: Uint8Array): Promise<SiteEntry[]> {
  const read = numbers(zip);
  const dir = findDirectory(zip, read);
  const entries: Entry[] = [];
  let at = dir.start;
  for (let i = 0; i < dir.count; i++) {
    const { entry, next } = readEntry(zip, read, at, dir);
    entries.push(entry);
    at = next;
  }
  if (at !== dir.end) throw damaged();
  checkLayout(entries, dir.start);
  checkSizes(entries);
  const files = withoutTopFolder(entries.filter((e) => !e.isDir && !EXTRAS.test(e.path)));
  checkFiles(files.map((e) => e.path), "zip");
  const deflated: Entry[] = [];
  for (const e of entries) {
    if (!e.isDir || e.csize > 0) {
      if (e.method === 0) verifyStored(zip, e);
      else deflated.push(e);
    }
  }
  if (deflated.length === 1) {
    await verifyDeflated(zip, deflated[0]!);
  } else if (deflated.length > 1) {
    let next = 0, firstError: unknown;
    const workers = Math.min(VERIFY_CONCURRENCY, deflated.length);
    await Promise.all(Array.from({ length: workers }, async () => {
      while (firstError === undefined && next < deflated.length) {
        try {
          await verifyDeflated(zip, deflated[next++]!);
        } catch (err) {
          firstError ??= err;
        }
      }
    }));
    if (firstError !== undefined) throw firstError;
  }
  return files.map(({ path, offset, csize, size, method }) => ({ path, offset, csize, size, method }));
}

/**
 * Inflates 1 KiB at a time. Each step can grow a thousandfold in memory before its reader counts it, and once that reader
 * stops, nothing more is inflated.
 */
export function inflateUpload(bytes: Uint8Array, format: "deflate-raw" | "gzip"): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(out) {
      if (at >= bytes.length) return out.close();
      out.enqueue(bytes.subarray(at, at + 1024));
      at += 1024;
    },
  }).pipeThrough(new DecompressionStream(format));
}

/** A file of a zip, from its stored bytes. Nothing past the size it was checked for is served. */
export function entryStream(stored: ReadableStream<Uint8Array>, e: SiteEntry): ReadableStream<Uint8Array> {
  if (e.method === 0) return stored;
  let left = e.size;
  return stored.pipeThrough(new DecompressionStream("deflate-raw")).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      left -= chunk.length;
      if (left < 0) throw new Error("a site file inflated past its size");
      out.enqueue(chunk);
    },
  }));
}

/** CRC-32, sixteen bytes a step (slice-by-16) with aligned 32-bit word loads on little-endian hosts. */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const CRC = Array.from({ length: 16 }, () => new Uint32Array(256));
for (let n = 0; n < 256; n++) {
  let c = n;
  for (const table of CRC) {
    for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
}
const [T0, T1, T2, T3, T4, T5, T6, T7, T8, T9, T10, T11, T12, T13, T14, T15] = CRC as [
  Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array,
  Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array,
];

function crc32(bytes: Uint8Array, before = 0): number {
  let c = ~before, i = 0;
  if (LITTLE_ENDIAN && bytes.length >= 20) {
    const pre = (4 - (bytes.byteOffset & 3)) & 3;
    for (; i < pre; i++) c = T0[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
    const words = (bytes.length - i) >>> 2;
    const u32 = new Uint32Array(bytes.buffer, bytes.byteOffset + i, words);
    let w = 0;
    for (const end = words - 3; w < end; w += 4) {
      const w0 = c ^ u32[w]!, w1 = u32[w + 1]!, w2 = u32[w + 2]!, w3 = u32[w + 3]!;
      c = T15[w0 & 0xff]! ^ T14[(w0 >>> 8) & 0xff]! ^ T13[(w0 >>> 16) & 0xff]! ^ T12[w0 >>> 24]!
        ^ T11[w1 & 0xff]! ^ T10[(w1 >>> 8) & 0xff]! ^ T9[(w1 >>> 16) & 0xff]! ^ T8[w1 >>> 24]!
        ^ T7[w2 & 0xff]! ^ T6[(w2 >>> 8) & 0xff]! ^ T5[(w2 >>> 16) & 0xff]! ^ T4[w2 >>> 24]!
        ^ T3[w3 & 0xff]! ^ T2[(w3 >>> 8) & 0xff]! ^ T1[(w3 >>> 16) & 0xff]! ^ T0[w3 >>> 24]!;
    }
    i += w * 4;
  }
  for (; i < bytes.length; i++) c = T0[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

// Building a zip.

/** An entry's own header or, given where that is, its record in the directory. What they share begins at byte 4 or 6. */
function header(name: Uint8Array, crc: number, size: number, start?: number): Uint8Array {
  const shared = start === undefined ? 4 : 6;
  const out = new Uint8Array((start === undefined ? 30 : 46) + name.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, start === undefined ? LOCAL : RECORD, true);
  view.setUint16(shared, 20, true); // the version of the format
  view.setUint16(shared + 2, 0x0800, true); // the name is UTF-8
  view.setUint16(shared + 8, 0x21, true); // 1 January 1980
  view.setUint32(shared + 10, crc, true);
  view.setUint32(shared + 14, size, true);
  view.setUint32(shared + 18, size, true);
  view.setUint16(shared + 22, name.length, true);
  if (start !== undefined) {
    view.setUint16(4, 0x0314, true); // made on Unix
    view.setUint32(38, (REGULAR | 0o644) << 16, true);
    view.setUint32(42, start, true);
  }
  out.set(name, out.length - name.length);
  return out;
}

const ZIP_PREFETCH_FILES = 6;
const ZIP_PREFETCH_BYTES = 8 * 1024 * 1024;

/** The exact byte length of the stored zip that buildZip will emit for these files. */
export const zipLength = (files: readonly { path: string; size: number }[]): number =>
  files.reduce((sum, file) => sum + 76 + 2 * ENC.encode(file.path).length + file.size, 22);

/** A zip of these files, stored as they are with bounded read-ahead, with the length it will have. */
export function buildZip<T extends { path: string; size: number }>(
  files: readonly T[],
  read: (file: T, signal: AbortSignal) => Promise<Uint8Array | null>,
): { contentLength: number; stream: ReadableStream<Uint8Array> } {
  const names = files.map((file) => ENC.encode(file.path));
  const records: Uint8Array[] = [];
  const pending: { file: T; name: Uint8Array; body: Promise<Uint8Array | null> }[] = [];
  const stop = new AbortController();
  let queued = 0, active = 0, queuedBytes = 0, at = 0, closed = false, failed = false;
  let failure: unknown;

  const abortAll = (err?: unknown) => {
    if (!closed && !failed && err !== undefined) {
      failed = true;
      failure = err;
    }
    closed = true;
    stop.abort();
  };

  const prefetch = () => {
    if (closed) return;
    while (queued < files.length && active + pending.length < ZIP_PREFETCH_FILES
      && (active + pending.length === 0 || queuedBytes + files[queued]!.size <= ZIP_PREFETCH_BYTES)) {
      const file = files[queued]!, name = names[queued++]!;
      const body = read(file, stop.signal);
      body.catch((err) => { abortAll(err); });
      queuedBytes += file.size;
      pending.push({ file, name, body });
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    async pull(out) {
      if (failed) throw failure;
      prefetch();
      const next = pending.shift();
      if (!next) {
        const size = records.reduce((sum, record) => sum + record.length, 0);
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, END, true);
        end.setUint16(8, files.length, true);
        end.setUint16(10, files.length, true);
        end.setUint32(12, size, true);
        end.setUint32(16, at, true);
        out.enqueue(concatChunks([...records, new Uint8Array(end.buffer)], size + 22));
        return out.close();
      }
      const { file, name } = next;
      active++;
      let body: Uint8Array | null;
      try {
        body = await next.body;
      } catch (e) {
        abortAll(e);
        throw e;
      } finally {
        active--;
        queuedBytes -= file.size;
      }
      if (failed) throw failure;
      if (closed) return;
      if (body?.length !== file.size) {
        abortAll();
        throw new Error("a stored site file is missing or has another size");
      }
      prefetch();
      const crc = crc32(body), own = header(name, crc, body.length);
      records.push(header(name, crc, body.length, at));
      at += own.length + body.length;
      out.enqueue(own);
      if (body.length > 0) out.enqueue(body);
    },
    cancel() {
      abortAll();
      pending.length = 0;
    },
  });
  return { contentLength: names.reduce((sum, name, k) => sum + 76 + 2 * name.length + files[k]!.size, 22), stream };
}
