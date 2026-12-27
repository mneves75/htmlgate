import {
  abortZipBatch,
  createZipInflateBatch,
  isZipBatchAborted,
  registerZipReader,
  releaseZipReader,
  type ZipInflateBatchState,
} from "./state-machines";

export const SITE_LIMITS = {
  zipBytes: 10 * 1024 * 1024,
  files: 1000,
  fileBytes: 5 * 1024 * 1024,
  totalBytes: 25 * 1024 * 1024,
  pathBytes: 512,
} as const;

export interface SiteEntry {
  path: string;
  offset: number;
  csize: number;
  size: number;
  method: 0 | 8;
}

export interface CasFileEntry {
  path: string;
  sha256: string;
  size: number;
  contentType: string;
  r2Key?: string;
}

export type CasStoredEntry = [r2Key: string, size: number, contentType: string];

export function encodeIndex(entries: SiteEntry[]): string {
  return JSON.stringify(Object.fromEntries(entries.map((e) => [e.path, [e.offset, e.csize, e.size, e.method]])));
}

export function encodeCasIndex(entries: { path: string; r2Key: string; size: number; contentType: string }[]): string {
  return JSON.stringify(Object.fromEntries(entries.map((e) => [e.path, [e.r2Key, e.size, e.contentType]])));
}

export function decodeEntry(path: string, stored: string): SiteEntry {
  const [offset, csize, size, method] = JSON.parse(stored) as [number, number, number, 0 | 8];
  return { path, offset, csize, size, method };
}

export function decodeCasEntry(stored: string): CasStoredEntry {
  return JSON.parse(stored) as CasStoredEntry;
}

export function listIndex(stored: string): { path: string; size: number }[] {
  return Object.entries(JSON.parse(stored) as Record<string, [number, ...number[]]>).map(([path, e]) => ({
    path,
    size: typeof e[0] === "string" ? e[1]! : e[2]!,
  }));
}

export function listCasManifest(stored: string): { path: string; r2Key: string; size: number; contentType: string }[] {
  return Object.entries(JSON.parse(stored) as Record<string, CasStoredEntry>).map(([path, [r2Key, size, contentType]]) => ({
    path,
    r2Key,
    size,
    contentType,
  }));
}

export class SiteError extends Error {
  constructor(public code: "site_invalid" | "site_too_large", message: string) {
    super(message);
  }
}

const invalid = (message: string) => new SiteError("site_invalid", message);
const tooLarge = (message: string) => new SiteError("site_too_large", message);

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const DATA_DESC = 0x08074b50;
const ZIP64_LOCATOR = 0x07064b50;
const FULL16 = 0xffff;
const FULL32 = 0xffffffff;
const EXTRA_ZIP64 = 0x0001;
const EXTRA_UNICODE_PATH = 0x7075;
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const enc = new TextEncoder();

const quoted = (name: string) => JSON.stringify(name.length > 80 ? name.slice(0, 80) + "…" : name);

function checkExtra(view: DataView, start: number, length: number, raw: string): void {
  const end = start + length;
  let pos = start;
  while (pos < end) {
    if (pos + 4 > end) throw invalid(`${quoted(raw)} has a damaged extra header.`);
    const id = view.getUint16(pos, true);
    const size = view.getUint16(pos + 2, true);
    if (pos + 4 + size > end) throw invalid(`${quoted(raw)} has a damaged extra header.`);
    if (id === EXTRA_ZIP64) throw invalid(`${quoted(raw)} needs ZIP64, which is not accepted.`);
    if (id === EXTRA_UNICODE_PATH) throw invalid(`${quoted(raw)} uses an alternate Unicode path header, which is not accepted.`);
    pos += 4 + size;
  }
}

type ZipFound = SiteEntry & { start: number; end: number; isDir: boolean; skip: boolean; crc: number };

function findZipDirectory(
  zip: Uint8Array,
  u16: (at: number) => number,
  u32: (at: number) => number,
  within: (at: number, length: number) => boolean,
): { count: number; cdSize: number; cdStart: number } {
  let eocd = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - FULL16); at--) {
    if (u32(at) === EOCD && at + 22 + u16(at + 20) === zip.length) { eocd = at; break; }
  }
  if (eocd < 0) throw invalid("This is not a zip file.");
  if (eocd >= 20 && u32(eocd - 20) === ZIP64_LOCATOR) throw invalid("ZIP64 archives are not accepted.");
  if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0) throw invalid("Zips split across several files are not accepted.");
  const count = u16(eocd + 10);
  const cdSize = u32(eocd + 12);
  const cdStart = u32(eocd + 16);
  if (count === FULL16 || cdSize === FULL32 || cdStart === FULL32) throw invalid("ZIP64 archives are not accepted.");
  if (u16(eocd + 8) !== count || !within(cdStart, cdSize) || cdStart + cdSize > eocd) throw invalid("The zip's directory is damaged.");
  if (cdStart + cdSize < eocd) throw invalid("The zip has data between its directory and its end record.");
  if (count > 2 * SITE_LIMITS.files) throw tooLarge(`A site's zip has at most ${2 * SITE_LIMITS.files} entries; this one has ${count}.`);
  return { count, cdSize, cdStart };
}

function decodeZipName(nameBytes: Uint8Array): string {
  try {
    return utf8.decode(nameBytes);
  } catch {
    throw invalid("A file name in the zip is not UTF-8. Zip it again with a tool that writes UTF-8 names.");
  }
}

function verifyLocalEntry(
  zip: Uint8Array,
  view: DataView,
  u16: (at: number) => number,
  u32: (at: number) => number,
  within: (at: number, length: number) => boolean,
  cdStart: number,
  spec: { raw: string; nameBytes: Uint8Array; flags: number; method: number; crc: number; csize: number; size: number; start: number },
): { dataStart: number; entryEnd: number } {
  const { raw, nameBytes, flags, method, crc, csize, size, start } = spec;
  if (!within(start, 30) || u32(start) !== LOCAL) throw invalid(`${quoted(raw)} has no local header where the directory says.`);
  const localFlags = u16(start + 6);
  const localNameLength = u16(start + 26);
  const localExtraLength = u16(start + 28);
  const dataStart = start + 30 + localNameLength + localExtraLength;
  if (!within(start, 30 + localNameLength + localExtraLength) || dataStart > cdStart) {
    throw invalid(`${quoted(raw)} runs into the zip's directory.`);
  }
  const localName = zip.subarray(start + 30, start + 30 + localNameLength);
    if (u16(start + 8) !== method || localName.length !== nameBytes.length || !localName.every((b, k) => b === nameBytes[k])) {
      throw invalid(`${quoted(raw)}: its local header disagrees with the zip's directory.`);
    }
  if ((localFlags & 0x41) !== 0 || localFlags !== flags) {
    throw invalid(`${quoted(raw)}: its local header disagrees with the zip's directory.`);
  }
  const lCrc = u32(start + 14), lCsize = u32(start + 18), lSize = u32(start + 22);
  const deferred = (flags & 0x08) !== 0;
  const headerMismatch = deferred
    ? (lCrc !== 0 && lCrc !== crc) || (lCsize !== 0 && lCsize !== csize) || (lSize !== 0 && lSize !== size)
    : lCrc !== crc || lCsize !== csize || lSize !== size;
  if (headerMismatch) throw invalid(`${quoted(raw)}: its local header disagrees with the zip's directory.`);
  checkExtra(view, start + 30 + localNameLength, localExtraLength, raw);
  if (dataStart + csize > cdStart) throw invalid(`${quoted(raw)} runs into the zip's directory.`);
  let entryEnd = dataStart + csize;
  if (deferred) {
    const signed = entryEnd + 16 <= cdStart && u32(entryEnd) === DATA_DESC
      && u32(entryEnd + 4) === crc && u32(entryEnd + 8) === csize && u32(entryEnd + 12) === size;
    const unsigned = !signed && entryEnd + 12 <= cdStart
      && u32(entryEnd) === crc && u32(entryEnd + 4) === csize && u32(entryEnd + 8) === size;
    if (!signed && !unsigned) throw invalid(`${quoted(raw)}: its data descriptor disagrees with the zip's directory.`);
    entryEnd += signed ? 16 : 12;
  }
  return { dataStart, entryEnd };
}

function normalizeZipPath(raw: string, mode: number, isDir: boolean): string {
  // A zip made from "." (macOS tar, `zip -r site.zip ./`) names its entries "./index.html": read them from the top.
  const name = raw.replace(/^(?:\.\/)+/, "");
  const topFolder = isDir && name === "";
    if (mode !== 0) {
      const type = mode & S_IFMT;
      if (type === S_IFLNK) throw invalid(`${quoted(raw)} is a symbolic link. A site holds regular files only.`);
      if (type !== S_IFREG && !(type === S_IFDIR && isDir) && type !== 0) throw invalid(`${quoted(raw)} is not a regular file.`);
    }
  const path = (isDir ? name.slice(0, -1) : name).normalize("NFC");
  if (!topFolder) checkPath(path, raw, false);
  return path;
}

function parseCentralEntry(
  zip: Uint8Array,
  view: DataView,
  u16: (at: number) => number,
  u32: (at: number) => number,
  within: (at: number, length: number) => boolean,
  at: number,
  cdStart: number,
  cdSize: number,
): { entry: ZipFound; nextAt: number } {
  if (!within(at, 46) || u32(at) !== CENTRAL) throw invalid("The zip's directory is damaged.");
  const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16);
  const csize = u32(at + 20), size = u32(at + 24);
  const nameLength = u16(at + 28), extraLength = u16(at + 30);
  const recordLength = 46 + nameLength + extraLength + u16(at + 32);
  const diskStart = u16(at + 34), mode = u32(at + 38) >>> 16, start = u32(at + 42);
  if (!within(at, recordLength) || at + recordLength > cdStart + cdSize) throw invalid("The zip's directory is damaged.");
  const nameBytes = zip.subarray(at + 46, at + 46 + nameLength);
  const raw = decodeZipName(nameBytes);
  if (diskStart !== 0) throw invalid("Zips split across several files are not accepted.");
  if (csize === FULL32 || size === FULL32 || start === FULL32) throw invalid(`${quoted(raw)} needs ZIP64, which is not accepted.`);
    if (flags & 0x41) throw invalid(`${quoted(raw)} is encrypted. Zip the site without a password.`);
  if (method !== 0 && method !== 8) throw invalid(`${quoted(raw)} uses compression method ${method}; only stored and deflate are accepted.`);
  checkExtra(view, at + 46 + nameLength, extraLength, raw);

  const isDir = raw.endsWith("/");
  const path = normalizeZipPath(raw, mode, isDir);
  const { dataStart, entryEnd } = verifyLocalEntry(zip, view, u16, u32, within, cdStart, { raw, nameBytes, flags, method, crc, csize, size, start });
  if (method === 0 && csize !== size) throw invalid(`${quoted(raw)} is stored, but its two sizes differ.`);
  const segments = path.split("/");
  const skip = isDir || segments[0] === "__MACOSX" || segments[segments.length - 1] === ".DS_Store";
  if (isDir && (size !== 0 || (csize !== 0 && !(method === 8 && csize === 2)))) throw invalid(`${quoted(raw)} is a folder with content.`);
  return { entry: { path, offset: dataStart, csize, size, method: method as 0 | 8, start, end: entryEnd, isDir, skip, crc }, nextAt: at + recordLength };
}

function checkZipLayoutAndTotals(found: ZipFound[], cdStart: number): void {
  const byStart = [...found].sort((a, b) => a.start - b.start);
  if ((byStart.length === 0 ? cdStart : byStart[0]!.start) !== 0) throw invalid("The zip has data before its first entry.");
  for (let i = 1; i < byStart.length; i++) {
    if (byStart[i]!.start < byStart[i - 1]!.end) throw invalid(`${quoted(byStart[i]!.path)} and ${quoted(byStart[i - 1]!.path)} overlap in the zip.`);
    if (byStart[i]!.start > byStart[i - 1]!.end) throw invalid("The zip has unreferenced data between its entries.");
  }
  if (byStart.length > 0 && byStart[byStart.length - 1]!.end < cdStart) {
    throw invalid("The zip has unreferenced data before its directory.");
  }
  let total = 0;
  for (const e of found) {
    if (e.isDir) continue;
    if (e.size > SITE_LIMITS.fileBytes) throw tooLarge(`${quoted(e.path)} is ${e.size} bytes; a site's file is at most ${SITE_LIMITS.fileBytes}.`);
    total += e.size;
  }
  if (total > SITE_LIMITS.totalBytes) throw tooLarge(`A site holds at most ${SITE_LIMITS.totalBytes} bytes once unzipped; this one holds ${total}.`);
}

function selectSiteFiles(found: ZipFound[]): ZipFound[] {
  let files = found.filter((e) => !e.skip);
  if (files.length > SITE_LIMITS.files) throw tooLarge(`A site has at most ${SITE_LIMITS.files} files; this one has ${files.length}.`);
  const seen = new Set<string>();
  for (const e of files) {
    if (seen.has(e.path)) throw invalid(`${quoted(e.path)} is in the zip twice.`);
    seen.add(e.path);
  }
  if (!seen.has("index.html")) {
    const top = files[0]?.path.split("/")[0];
    if (top !== undefined && files.every((e) => e.path.startsWith(top + "/")) && seen.has(top + "/index.html")) {
      files = files.map((e) => ({ ...e, path: e.path.slice(top.length + 1) }));
    } else {
      throw invalid("A site needs an index.html at the top of the zip.");
    }
  }
  assertSiteFileTree(files.map((e) => e.path), "in the zip");
  return files;
}

async function verifyZipEntries(zip: Uint8Array, found: ZipFound[]): Promise<void> {
  // Verify every non-directory entry (including skipped macOS metadata) and any directory carrying compressed bytes.
  const inflates: Found[] = [];
  for (const e of found) {
    if (!e.isDir || e.csize > 0) {
      if (e.method === 0) verifyBytesSync(zip.subarray(e.offset, e.offset + e.csize), e, e.crc);
      else inflates.push(e);
    }
  }
  const CONCURRENCY = 4;
  for (let i = 0; i < inflates.length; i += CONCURRENCY) {
    const batch = createZipInflateBatch<ReadableStreamDefaultReader<Uint8Array>>();
    const settled = await Promise.allSettled(
      inflates.slice(i, i + CONCURRENCY).map((e) => verifyBytes(zip.subarray(e.offset, e.offset + e.csize), e, e.crc, batch)),
    );
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) throw failed.reason;
  }
}

type Found = ZipFound;

export async function readSite(zip: Uint8Array): Promise<SiteEntry[]> {
  if (zip.length > SITE_LIMITS.zipBytes) throw tooLarge(`A site's zip is at most ${SITE_LIMITS.zipBytes} bytes; this one is ${zip.length}.`);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const within = (at: number, length: number) => at >= 0 && length >= 0 && at + length <= zip.length;
  const { count, cdSize, cdStart } = findZipDirectory(zip, u16, u32, within);

  const found: ZipFound[] = [];
  let at = cdStart;
  for (let i = 0; i < count; i++) {
    const parsed = parseCentralEntry(zip, view, u16, u32, within, at, cdStart, cdSize);
    found.push(parsed.entry);
    at = parsed.nextAt;
  }
  if (at !== cdStart + cdSize) throw invalid("The zip's directory is damaged.");
  checkZipLayoutAndTotals(found, cdStart);
  const files = selectSiteFiles(found);
  await verifyZipEntries(zip, found);
  return files.map(({ path, offset, csize, size, method }) => ({ path, offset, csize, size, method }));
}

function assertSiteFileTree(paths: string[], where: string): Set<string> {
  const finalPaths = new Set<string>();
  for (const p of paths) {
    if (enc.encode(p).length > SITE_LIMITS.pathBytes) {
      throw invalid(`${quoted(p)} is too long: a path is at most ${SITE_LIMITS.pathBytes} bytes.`);
    }
    finalPaths.add(p);
  }
  for (const p of paths) {
    let slash = p.indexOf("/");
    while (slash !== -1) {
      const parent = p.slice(0, slash);
      if (finalPaths.has(parent)) {
        throw invalid(`${quoted(parent)} is both a file and a folder ${where}.`);
      }
      slash = p.indexOf("/", slash + 1);
    }
  }
  return finalPaths;
}

const SAFE_CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}(?:\s*;\s*charset=[a-z0-9._-]+)?$/i;

/** Validates a CAS site manifest with the same file count, path, size, and `index.html` invariants as `readSite`. */
export function validateCasManifest(
  rawFiles: unknown,
  defaultContentType: (path: string) => string,
): CasFileEntry[] {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    throw invalid("files must be a non-empty array of site entries.");
  }
  if (rawFiles.length > SITE_LIMITS.files) {
    throw tooLarge(`A site has at most ${SITE_LIMITS.files} files; this one has ${rawFiles.length}.`);
  }
  const seen = new Set<string>();
  const entries: CasFileEntry[] = [];
  let total = 0;
  for (const item of rawFiles) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw invalid("Each site file entry must be an object.");
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.path !== "string" || rec.path.length === 0) {
      throw invalid("Each site file needs a non-empty path.");
    }
    const rawPath = rec.path.replace(/^(?:\.\/)+/, "");
    const path = rawPath.normalize("NFC");
    checkPath(path, rec.path, true);
    if (seen.has(path)) throw invalid(`${quoted(path)} is in the site manifest twice.`);
    seen.add(path);
    if (typeof rec.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(rec.sha256)) {
      throw invalid(`${quoted(path)} needs a lowercase 64-character hex sha256.`);
    }
    if (typeof rec.size !== "number" || !Number.isSafeInteger(rec.size) || rec.size < 0) {
      throw invalid(`${quoted(path)} needs a valid byte size.`);
    }
    if (rec.size > SITE_LIMITS.fileBytes) {
      throw tooLarge(`${quoted(path)} is ${rec.size} bytes; a site's file is at most ${SITE_LIMITS.fileBytes}.`);
    }
    total += rec.size;
    if (total > SITE_LIMITS.totalBytes) {
      throw tooLarge(`A site holds at most ${SITE_LIMITS.totalBytes} bytes; this one holds ${total}.`);
    }
    let contentType: string;
    if (rec.contentType !== undefined) {
      if (typeof rec.contentType !== "string" || rec.contentType.length > 128 || !SAFE_CONTENT_TYPE.test(rec.contentType)) {
        throw invalid(`${quoted(path)} has an invalid contentType.`);
      }
      contentType = rec.contentType;
    } else {
      contentType = defaultContentType(path);
    }
    entries.push({ path, sha256: rec.sha256, size: rec.size, contentType });
  }
  if (!seen.has("index.html")) throw invalid("A site needs an index.html at the top of the manifest.");
  assertSiteFileTree(entries.map((e) => e.path), "in the site manifest");
  return entries;
}

export function checkPath(path: string, raw: string, enforceLimit = true): void {
  if (path.includes("\\")) throw invalid(`${quoted(raw)} has a backslash in its path. Use / between folders.`);
  if (/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u.test(path)) throw invalid(`${quoted(raw)} has a control character in its name.`);
  const maxBytes = enforceLimit ? SITE_LIMITS.pathBytes : SITE_LIMITS.pathBytes * 2;
  if (enc.encode(path).length > maxBytes) throw invalid(`${quoted(raw)} is too long: a path is at most ${SITE_LIMITS.pathBytes} bytes.`);
  if (path.startsWith("/") || path.split("/").some((s) => s === "" || s === "." || s === "..")) {
    throw invalid(`${quoted(raw)} points outside the site, or has an empty, "." or ".." part.`);
  }
}

export function siteRequestPath(rest: string): string | null {
  const parts = rest.split("/");
  if (parts[parts.length - 1] === "") parts[parts.length - 1] = "index.html";
  let decoded: string[];
  try {
    decoded = parts.map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
  if (decoded.some((p) => p.includes("/"))) return null;
  const path = decoded.join("/").normalize("NFC");
  try {
    checkPath(path, path);
  } catch {
    return null;
  }
  return path;
}

function assertSizeAndCrc(out: number, sum: number, e: SiteEntry, crc: number): void {
  if (out !== e.size) throw invalid(`${quoted(e.path)} says it is ${e.size} bytes but is not.`);
  if ((sum ^ 0xffffffff) >>> 0 !== crc) throw invalid(`${quoted(e.path)} is damaged: its checksum does not match.`);
}

function verifyBytesSync(stored: Uint8Array, e: SiteEntry, crc: number): void {
  assertSizeAndCrc(stored.byteLength, crc32(0xffffffff, stored), e, crc);
}

function cancelBatchReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  void reader.cancel().catch(() => {});
}

// Each decoder write may expand in memory before the caller can check the output count.
// Feed one small slice per pull so cancellation also stops work on the remaining input.
export function inflateUpload(bytes: Uint8Array, format: "deflate-raw" | "gzip"): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = bytes.subarray(offset, offset + 1024);
      if (chunk.length) controller.enqueue(chunk);
      offset += chunk.length;
      if (offset === bytes.length) controller.close();
    },
  }).pipeThrough(new DecompressionStream(format));
}

async function verifyBytes(
  stored: Uint8Array,
  e: SiteEntry,
  crc: number,
  batch: ZipInflateBatchState<ReadableStreamDefaultReader<Uint8Array>>,
): Promise<void> {
  if (isZipBatchAborted(batch)) return;
  let out = 0;
  let sum = 0xffffffff;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = inflateUpload(stored, "deflate-raw").getReader();
    if (!registerZipReader(batch, reader)) {
      await reader.cancel().catch(() => {});
      return;
    }
    for (;;) {
      if (isZipBatchAborted(batch)) {
        await reader.cancel().catch(() => {});
        return;
      }
      const { done, value } = await reader.read();
      if (done || isZipBatchAborted(batch)) break;
      out += value.byteLength;
      if (out > e.size) {
        abortZipBatch(batch, cancelBatchReader);
        throw invalid(`${quoted(e.path)} says it is ${e.size} bytes but is not.`);
      }
      sum = crc32(sum, value);
    }
  } catch (err) {
    if (err instanceof SiteError) throw err;
    if (isZipBatchAborted(batch)) return;
    abortZipBatch(batch, cancelBatchReader);
    throw invalid(`${quoted(e.path)} is damaged: it does not inflate.`);
  } finally {
    if (reader) {
      releaseZipReader(batch, reader);
      reader.releaseLock();
    }
  }
  if (isZipBatchAborted(batch)) return;
  try {
    assertSizeAndCrc(out, sum, e, crc);
  } catch (err) {
    abortZipBatch(batch, cancelBatchReader);
    throw err;
  }
}

const CRC_T0 = new Uint32Array(256);
const CRC_T1 = new Uint32Array(256);
const CRC_T2 = new Uint32Array(256);
const CRC_T3 = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_T0[n] = c >>> 0;
}
for (let n = 0; n < 256; n++) {
  let c = CRC_T0[n]!;
  c = CRC_T0[c & 0xff]! ^ (c >>> 8);
  CRC_T1[n] = c >>> 0;
  c = CRC_T0[c & 0xff]! ^ (c >>> 8);
  CRC_T2[n] = c >>> 0;
  c = CRC_T0[c & 0xff]! ^ (c >>> 8);
  CRC_T3[n] = c >>> 0;
}

function crc32(sum: number, bytes: Uint8Array): number {
  let c = sum;
  let i = 0;
  const end4 = bytes.length - 3;
  while (i < end4) {
    c ^= bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24);
    c = (CRC_T3[c & 0xff]! ^ CRC_T2[(c >>> 8) & 0xff]! ^ CRC_T1[(c >>> 16) & 0xff]! ^ CRC_T0[(c >>> 24) & 0xff]!) >>> 0;
    i += 4;
  }
  while (i < bytes.length) c = CRC_T0[(c ^ bytes[i++]!) & 0xff]! ^ (c >>> 8);
  return c >>> 0;
}

const ZIP_UTF8_FLAG = 0x0800;
const ZIP_MADE_BY_UNIX = (3 << 8) | 20;
const ZIP_REGULAR_FILE = (0o100644 << 16) >>> 0;
const ZIP_DOS_DATE_1980 = (0 << 9) | (1 << 5) | 1;

function writeLocalHeader(view: DataView, target: Uint8Array, at: number, name: Uint8Array, crc: number, size: number): number {
  view.setUint32(at, LOCAL, true);
  view.setUint16(at + 4, 20, true);
  view.setUint16(at + 6, ZIP_UTF8_FLAG, true);
  view.setUint16(at + 12, ZIP_DOS_DATE_1980, true);
  view.setUint32(at + 14, crc, true);
  view.setUint32(at + 18, size, true);
  view.setUint32(at + 22, size, true);
  view.setUint16(at + 26, name.length, true);
  target.set(name, at + 30);
  return at + 30 + name.length;
}

function writeCentralHeader(view: DataView, target: Uint8Array, at: number, name: Uint8Array, crc: number, size: number, localOffset: number): number {
  view.setUint32(at, CENTRAL, true);
  view.setUint16(at + 4, ZIP_MADE_BY_UNIX, true);
  view.setUint16(at + 6, 20, true);
  view.setUint16(at + 8, ZIP_UTF8_FLAG, true);
  view.setUint16(at + 14, ZIP_DOS_DATE_1980, true);
  view.setUint32(at + 16, crc, true);
  view.setUint32(at + 20, size, true);
  view.setUint32(at + 24, size, true);
  view.setUint16(at + 28, name.length, true);
  view.setUint32(at + 38, ZIP_REGULAR_FILE, true);
  view.setUint32(at + 42, localOffset, true);
  target.set(name, at + 46);
  return at + 46 + name.length;
}

function writeEocd(view: DataView, at: number, count: number, cdSize: number, cdOffset: number): void {
  view.setUint32(at, EOCD, true);
  view.setUint16(at + 8, count, true);
  view.setUint16(at + 10, count, true);
  view.setUint32(at + 12, cdSize, true);
  view.setUint32(at + 16, cdOffset, true);
}

/** Single-pass deterministic stored (method 0) ZIP assembly from in-memory entries. */
export function writeStoreZip(files: { path: string; data: Uint8Array }[]): Uint8Array {
  const names = files.map((f) => enc.encode(f.path));
  let cdOffset = 0;
  let cdSize = 0;
  for (let i = 0; i < files.length; i++) {
    cdOffset += 30 + names[i]!.length + files[i]!.data.byteLength;
    cdSize += 46 + names[i]!.length;
  }
  const out = new Uint8Array(cdOffset + cdSize + 22);
  const view = new DataView(out.buffer);
  let localAt = 0;
  let centralAt = cdOffset;
  for (let i = 0; i < files.length; i++) {
    const body = files[i]!.data;
    const name = names[i]!;
    const crc = (crc32(0xffffffff, body) ^ 0xffffffff) >>> 0;
    const offset = localAt;
    localAt = writeLocalHeader(view, out, localAt, name, crc, body.byteLength);
    out.set(body, localAt);
    localAt += body.byteLength;
    centralAt = writeCentralHeader(view, out, centralAt, name, crc, body.byteLength, offset);
  }
  writeEocd(view, cdOffset + cdSize, files.length, cdSize, cdOffset);
  return out;
}

export interface StreamZipEntry {
  path: string;
  size: number;
}

/** Computes exact stored-ZIP Content-Length and streams one entry at a time (O(single file + CD) RAM). */
export function streamStoreZip<T extends StreamZipEntry>(
  entries: readonly T[],
  readEntry: (entry: T) => Promise<Uint8Array | null>,
): { contentLength: number; stream: ReadableStream<Uint8Array> } {
  const names = entries.map((e) => enc.encode(e.path));
  let cdOffset = 0;
  let cdSize = 0;
  for (let i = 0; i < entries.length; i++) {
    cdOffset += 30 + names[i]!.length + entries[i]!.size;
    cdSize += 46 + names[i]!.length;
  }
  const contentLength = cdOffset + cdSize + 22;
  const central = new Uint8Array(cdSize + 22);
  const centralView = new DataView(central.buffer);
  let idx = 0;
  let localAt = 0;
  let centralAt = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (idx >= entries.length) {
        writeEocd(centralView, cdSize, entries.length, cdSize, cdOffset);
        controller.enqueue(central);
        controller.close();
        return;
      }
      const entry = entries[idx]!;
      const name = names[idx]!;
      idx += 1;
      const body = await readEntry(entry);
      if (body === null || body.byteLength !== entry.size) {
        controller.error(new SiteError("site_invalid", "Stored site entry is missing or changed size."));
        return;
      }
      const crc = (crc32(0xffffffff, body) ^ 0xffffffff) >>> 0;
      const header = new Uint8Array(30 + name.length);
      writeLocalHeader(new DataView(header.buffer), header, 0, name, crc, body.byteLength);
      centralAt = writeCentralHeader(centralView, central, centralAt, name, crc, body.byteLength, localAt);
      localAt += header.byteLength + body.byteLength;
      controller.enqueue(header);
      if (body.byteLength > 0) controller.enqueue(body);
    },
  });
  return { contentLength, stream };
}

export function entryStream(stored: ReadableStream<Uint8Array>, e: SiteEntry): ReadableStream<Uint8Array> {
  if (e.method === 0) return stored;
  let left = e.size;
  return stored.pipeThrough(new DecompressionStream("deflate-raw")).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      if (chunk.byteLength > left) {
        out.error(new Error("a site file inflated past its size"));
        return;
      }
      left -= chunk.byteLength;
      out.enqueue(chunk);
    },
  }));
}
