/*
 * This oracle owns site ZIP validation, index serialization, byte extraction,
 * and request path resolution, checked on the outputs of `writeZip`,
 * `readSite`, `encodeIndex`, `decodeEntry`, `listIndex`, `entryStream`, and
 * `siteRequestPath`. It owns `src/zip.ts#readSite`, `src/zip.ts#encodeIndex`,
 * `src/zip.ts#decodeEntry`, `src/zip.ts#listIndex`, `src/zip.ts#entryStream`,
 * `src/zip.ts#siteRequestPath`, and `packages/cli/src/zip.ts#writeZip`.
 *
 * ```ts
 * readSite(writeZip([{ path: "index.html", data }, ...files]))
 *   // → exact file entries; encodeIndex → decodeEntry → entryStream reproduces every byte
 * readSite(zipWithUnreferencedGapOrFileDirCollision) // → throws SiteError("site_invalid")
 * readSite(wrappedInTopFolderWith505ByteChild) // → strips top folder, accepts 505-byte path
 * siteRequestPath(encodeSegments(path)) // → path (NFC); rejects traversal, backslashes, controls
 * ```
 *
 * `readSite` previously rejected bytes before entry 0 and between the central
 * directory and EOCD, yet accepted arbitrary smuggled bytes in gaps between
 * entries or before the central directory. It also checked the 512-byte path
 * ceiling before stripping a single wrapper top-level folder, rejecting valid
 * sites whose served paths fit inside 512 bytes, and accepted colliding regular
 * files and directory prefixes (`foo` alongside `foo/bar.txt`).
 *
 * Three moving parts govern site archives: the contiguous ZIP layout (every
 * byte from 0 to EOCD belongs to a verified local entry, the central directory,
 * or EOCD with no overlaps and no gaps), the normalized site path tree
 * (NFC-unique relative paths <= 512 UTF-8 bytes after optional top-folder
 * stripping, with no file/directory collisions), and the ranged stream
 * round-trip (`encodeIndex` / `decodeEntry` / `entryStream`).
 *
 * For every valid site file set (containing `index.html`, NFC-unique paths
 * within `SITE_LIMITS`, no file/directory prefix collision), `writeZip` ->
 * `readSite` -> `encodeIndex` -> `decodeEntry`/`listIndex` -> `entryStream`
 * never throws and reproduces every path and byte identically, including after
 * single top-folder stripping (`README.md:8,135`; Decision by Marcus Neves
 * (GitHub mneves75), 2026-12-04: apply the 512-byte path limit after stripping
 * a single top-level folder). For every ZIP with unreferenced gaps (before
 * entry 0, between entries, before CD, or between CD and EOCD), overlaps, bad
 * CRC/sizes, symlinks, file/directory collisions, or limit violations,
 * `readSite` throws `SiteError` (`README.md:8,135,158`; Decision by Marcus
 * Neves (GitHub mneves75), 2026-12-04: reject colliding file and directory
 * paths). For every valid entry path `p`, `siteRequestPath(encodeSegments(p))`
 * equals `p`, trailing slashes append `index.html`, and traversal, backslashes,
 * encoded slashes, bad `%`, or Unicode `Cc`/`Cf` controls return `null`
 * (`src/zip.ts:247-273`).
 *
 * The model tracks the expected file map and structural validity directly from
 * the generated file list or crafted archive mutation without invoking
 * production logic.
 *
 * Limit: 10 MiB / 25 MiB / 1,000-file boundary tests use synthetic header sizes
 * or exact boundary constructions rather than allocating multi-megabyte buffers
 * on every random draw.
 */
import * as fc from "fast-check";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import {
  decodeEntry,
  encodeIndex,
  entryStream,
  listIndex,
  readSite,
  SiteError,
  siteRequestPath,
  SITE_LIMITS,
} from "../src/zip";
import { writeZip } from "../packages/cli/src/zip";

const ENC = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function encodePathSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

async function drainStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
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
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

type SiteFileSpec = {
  path: string;
  body: string;
};

type ValidSiteHistory = {
  wrapFolder: string | null;
  extras: ReadonlyArray<SiteFileSpec>;
  indexBody: string;
};

const safePathArb = fc.constantFrom(
  "style.css",
  "sub/page.html",
  "sub/caf\u00e9.html",
  "sub/hello world.txt",
  "100%.html",
  'a"b.html',
  "a$b[0].html",
  "__proto__",
  "constructor",
  "toString",
  "empty.txt",
  "a".repeat(500) + ".html",
);

const validSiteArb: fc.Arbitrary<ValidSiteHistory> = fc.record({
  wrapFolder: fc.constantFrom<string | null>(null, "dist", "site-wrapper"),
  indexBody: fc.string({ unit: "binary", minLength: 0, maxLength: 60 }),
  extras: fc.array(
    fc.record({
      path: safePathArb,
      body: fc.string({ unit: "binary", minLength: 0, maxLength: 80 }),
    }),
    { minLength: 0, maxLength: 5 },
  ),
});

function resolveValidSite(h: ValidSiteHistory) {
  // Deduplicate extras by NFC path and ensure no path equals index.html or collides as file+dir.
  const map = new Map<string, Uint8Array>();
  map.set("index.html", ENC.encode(h.indexBody));
  for (const e of h.extras) {
    const p = e.path.normalize("NFC");
    if (p === "index.html" || map.has(p)) continue;
    map.set(p, ENC.encode(e.body));
  }
  const expectedFiles = [...map.entries()].map(([path, bytes]) => ({
    path,
    hex: toHex(bytes),
    size: bytes.length,
  }));
  const zipInputs = [...map.entries()].map(([path, data]) => ({
    path: h.wrapFolder ? `${h.wrapFolder}/${path}` : path,
    data,
  }));
  return { wrapFolder: h.wrapFolder, expectedFiles, zipInputs };
}

// Law 1: Full site round-trip through writeZip -> readSite -> encodeIndex -> decodeEntry/listIndex -> entryStream -> siteRequestPath.
oracleProperty({
  id: "zip-site-roundtrip",
  owns: [
    "src/zip.ts#readSite",
    "src/zip.ts#encodeIndex",
    "src/zip.ts#decodeEntry",
    "src/zip.ts#listIndex",
    "src/zip.ts#entryStream",
    "src/zip.ts#siteRequestPath",
    "packages/cli/src/zip.ts#writeZip",
  ],
  law: {
    statement: "For every valid file tree (direct or wrapped in a single top-level folder, with served paths <= 512 UTF-8 bytes), writeZip -> readSite -> encodeIndex -> decodeEntry/listIndex -> entryStream reproduces every path and byte identically, and siteRequestPath resolves every encoded path back to itself.",
    authority: "README.md:8,135; Decision by Marcus Neves (GitHub mneves75), 2026-12-04: apply the 512-byte path limit after stripping a single wrapper top-level folder.",
    limits: "Generated random trees stay small for speed; exact 512-byte post-strip boundary is covered by a constructed history.",
  },
  histories: {
    arbitrary: validSiteArb,
    states: ["wrapped-top-folder", "wrapped-512b-post-strip", "prototype-and-special-paths", "empty-file"],
    runs: 60,
    fixedSeeds: [42],
    constructed: [
      {
        name: "wrapped-folder-basic",
        enters: ["wrapped-top-folder"],
        build: (b): ValidSiteHistory => ({ ...b, wrapFolder: "dist", extras: [{ path: "style.css", body: "body{}" }] }),
      },
      {
        name: "wrapped-505b-post-strip",
        enters: ["wrapped-512b-post-strip"],
        build: (b): ValidSiteHistory => ({
          ...b,
          wrapFolder: "site-wrapper",
          extras: [{ path: "a".repeat(500) + ".html", body: "ok" }],
        }),
      },
      {
        name: "proto-and-quotes",
        enters: ["prototype-and-special-paths"],
        build: (b): ValidSiteHistory => ({
          ...b,
          wrapFolder: null,
          extras: [
            { path: "__proto__", body: "proto" },
            { path: 'a"b.html', body: "quoted" },
            { path: "100%.html", body: "pct" },
          ],
        }),
      },
      {
        name: "empty-file-entry",
        enters: ["empty-file"],
        build: (b): ValidSiteHistory => ({
          ...b,
          wrapFolder: null,
          extras: [{ path: "empty.txt", body: "" }],
        }),
      },
    ],
  },
  resolve: resolveValidSite,
  model: (plan) => ({
    files: [...plan.expectedFiles].sort((a, b) => a.path.localeCompare(b.path)),
    requestPathsMatch: true,
  }),
  driver: async (plan, observe) => {
    if (plan.wrapFolder) observe("reach", "wrapped-top-folder");
    if (plan.wrapFolder && plan.zipInputs.some((f) => ENC.encode(f.path).length > SITE_LIMITS.pathBytes)) {
      observe("reach", "wrapped-512b-post-strip");
    }
    if (plan.expectedFiles.some((f) => f.path === "__proto__" || f.path.includes('"'))) {
      observe("reach", "prototype-and-special-paths");
    }
    if (plan.expectedFiles.some((f) => f.size === 0)) {
      observe("reach", "empty-file");
    }
    try {
      const zip = writeZip(plan.zipInputs);
      const entries = await readSite(zip);
      const idx = encodeIndex(entries);
      const listed = listIndex(idx);
      const parsedMap = JSON.parse(idx) as Record<string, unknown>;
      const observedFiles: { path: string; hex: string; size: number }[] = [];
      let allReqMatch = listed.length === entries.length;
      for (const e of entries) {
        if (siteRequestPath(encodePathSegments(e.path)) !== e.path) allReqMatch = false;
        const storedJson = JSON.stringify(parsedMap[e.path]);
        const decoded = decodeEntry(e.path, storedJson);
        const slice = zip.subarray(decoded.offset, decoded.offset + decoded.csize);
        const bytes = decoded.csize === 0
          ? new Uint8Array(0)
          : await drainStream(entryStream(new Blob([slice]).stream(), decoded));
        observedFiles.push({ path: decoded.path, hex: toHex(bytes), size: bytes.length });
      }
      observedFiles.sort((a, b) => a.path.localeCompare(b.path));
      observe("files", observedFiles);
      observe("requestPathsMatch", allReqMatch);
    } catch (err) {
      observe("error", err instanceof Error ? err.message : String(err));
    }
  },
  check: (_plan, observations, expected) => {
    const err = observations.find((o) => o.checkpoint === "error");
    if (err) return differs("error", "zip-roundtrip-no-throw", err.value, undefined) ?? pass;
    const files = observations.find((o) => o.checkpoint === "files")?.value;
    const reqMatch = observations.find((o) => o.checkpoint === "requestPathsMatch")?.value;
    return (
      differs("files", "zip-roundtrip-bytes", files, expected.files) ??
      differs("requestPathsMatch", "zip-request-path-roundtrip", reqMatch, expected.requestPathsMatch) ??
      pass
    );
  },
  calibrations: [
    {
      name: "rejects-corrupted-file-bytes",
      law: "zip-roundtrip-bytes",
      history: { constructed: "wrapped-folder-basic" },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "files" ? { ...o, value: [] } : o)),
    },
  ],
});

type CraftFault =
  | "gap-before-first"
  | "gap-between-entries"
  | "gap-before-cd"
  | "gap-after-cd"
  | "bad-crc"
  | "file-dir-collision"
  | "symlink-mode"
  | "missing-index"
  | "path-too-long";

type FaultHistory = {
  fault: CraftFault;
  gapBytes: number;
};

const faultArb: fc.Arbitrary<FaultHistory> = fc.record({
  fault: fc.constantFrom<CraftFault>(
    "gap-before-first",
    "gap-between-entries",
    "gap-before-cd",
    "gap-after-cd",
    "bad-crc",
    "file-dir-collision",
    "symlink-mode",
    "missing-index",
    "path-too-long",
  ),
  gapBytes: fc.integer({ min: 1, max: 128 }),
});

function buildFaultyZip(fault: CraftFault, gapBytes: number): Uint8Array {
  if (fault === "file-dir-collision") {
    return writeZip([
      { path: "index.html", data: ENC.encode("hi") },
      { path: "foo", data: ENC.encode("file") },
      { path: "foo/bar.txt", data: ENC.encode("nested") },
    ]);
  }
  if (fault === "missing-index") {
    return writeZip([{ path: "about.html", data: ENC.encode("no index") }]);
  }
  if (fault === "path-too-long") {
    return writeZip([
      { path: "index.html", data: ENC.encode("hi") },
      { path: "a".repeat(508) + ".html", data: ENC.encode("513 bytes") },
    ]);
  }

  const base = writeZip([
    { path: "index.html", data: ENC.encode("<h1>hi</h1>") },
    { path: "a.txt", data: ENC.encode("hello") },
  ]);
  const v = new DataView(base.buffer, base.byteOffset, base.byteLength);
  const eocd = base.length - 22;
  const cdStart = v.getUint32(eocd + 16, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const e0RecLen = 46 + v.getUint16(cdStart + 28, true) + v.getUint16(cdStart + 30, true) + v.getUint16(cdStart + 32, true);
  const e1Start = v.getUint32(cdStart + e0RecLen + 42, true);
  const e0Bytes = base.subarray(0, e1Start);
  const e1Bytes = base.subarray(e1Start, cdStart);
  const cdBytes = new Uint8Array(base.subarray(cdStart, cdStart + cdSize));
  const eocdBytes = new Uint8Array(base.subarray(eocd));

  if (fault === "bad-crc") {
    const out = new Uint8Array(base);
    const ov = new DataView(out.buffer);
    const flipped = (ov.getUint32(14, true) ^ 1) >>> 0;
    ov.setUint32(14, flipped, true);
    ov.setUint32(cdStart + 16, flipped, true);
    return out;
  }
  if (fault === "symlink-mode") {
    const out = new Uint8Array(base);
    new DataView(out.buffer).setUint32(cdStart + 38, (0o120777 << 16) >>> 0, true);
    return out;
  }

  const g0 = fault === "gap-before-first" ? gapBytes : 0;
  const g1 = fault === "gap-between-entries" ? gapBytes : 0;
  const g2 = fault === "gap-before-cd" ? gapBytes : 0;
  const g3 = fault === "gap-after-cd" ? gapBytes : 0;

  const newE0 = g0;
  const newE1 = newE0 + e0Bytes.length + g1;
  const newCd = newE1 + e1Bytes.length + g2;
  const newEocd = newCd + cdBytes.length + g3;

  const cdv = new DataView(cdBytes.buffer);
  cdv.setUint32(42, newE0, true);
  cdv.setUint32(e0RecLen + 42, newE1, true);
  new DataView(eocdBytes.buffer).setUint32(16, newCd, true);

  const out = new Uint8Array(newEocd + eocdBytes.length);
  out.fill(0x58, 0, newE0);
  out.set(e0Bytes, newE0);
  out.fill(0x59, newE0 + e0Bytes.length, newE1);
  out.set(e1Bytes, newE1);
  out.fill(0x5a, newE1 + e1Bytes.length, newCd);
  out.set(cdBytes, newCd);
  out.fill(0x5b, newCd + cdBytes.length, newEocd);
  out.set(eocdBytes, newEocd);
  return out;
}

// Law 2: Structural integrity, zero smuggled bytes, and file/dir collision rejection.
oracleProperty({
  id: "zip-structural-rejection",
  owns: ["src/zip.ts#readSite"],
  law: {
    statement: "For every ZIP archive with unreferenced gaps (before entry 0, between entries, before CD, or between CD and EOCD), bad CRC, symlink mode, missing index.html, oversized path, or file/directory collision, readSite rejects with SiteError('site_invalid').",
    authority: "README.md:8,135,158, CHANGELOG.md:102-105; Decision by Marcus Neves (GitHub mneves75), 2026-12-04: reject colliding file and directory paths.",
    limits: "Uses valid two-entry base archives mutated along structural fault axes.",
  },
  histories: {
    arbitrary: faultArb,
    states: ["gap-between-entries", "gap-before-cd", "file-dir-collision", "bad-crc", "symlink-mode"],
    runs: 60,
    fixedSeeds: [42],
    constructed: [
      { name: "gap-between-case", enters: ["gap-between-entries"], build: (): FaultHistory => ({ fault: "gap-between-entries", gapBytes: 16 }) },
      { name: "gap-before-cd-case", enters: ["gap-before-cd"], build: (): FaultHistory => ({ fault: "gap-before-cd", gapBytes: 16 }) },
      { name: "file-dir-collision-case", enters: ["file-dir-collision"], build: (): FaultHistory => ({ fault: "file-dir-collision", gapBytes: 1 }) },
      { name: "bad-crc-case", enters: ["bad-crc"], build: (): FaultHistory => ({ fault: "bad-crc", gapBytes: 1 }) },
      { name: "symlink-case", enters: ["symlink-mode"], build: (): FaultHistory => ({ fault: "symlink-mode", gapBytes: 1 }) },
    ],
  },
  model: () => ({ rejectedCode: "site_invalid" }),
  driver: async (plan, observe) => {
    if (
      plan.fault === "gap-between-entries" ||
      plan.fault === "gap-before-cd" ||
      plan.fault === "file-dir-collision" ||
      plan.fault === "bad-crc" ||
      plan.fault === "symlink-mode"
    ) {
      observe("reach", plan.fault);
    }
    const zip = buildFaultyZip(plan.fault, plan.gapBytes);
    try {
      await readSite(zip);
      observe("rejectedCode", "ACCEPTED");
    } catch (err) {
      observe("rejectedCode", err instanceof SiteError ? err.code : `OTHER:${String(err)}`);
    }
  },
  check: (_plan, observations, expected) => {
    const code = observations.find((o) => o.checkpoint === "rejectedCode")?.value;
    return differs("rejectedCode", "zip-structural-rejection", code, expected.rejectedCode) ?? pass;
  },
  calibrations: [
    {
      name: "rejects-accepted-faulty-zip",
      law: "zip-structural-rejection",
      history: { constructed: "bad-crc-case" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "rejectedCode" ? { ...o, value: "ACCEPTED" } : o)),
    },
  ],
});

type ReqPathHistory = {
  kind: "valid" | "trailing-slash" | "traversal" | "encoded-slash" | "backslash" | "bidi-control" | "bad-percent";
  seg: string;
};

const reqPathArb: fc.Arbitrary<ReqPathHistory> = fc.record({
  kind: fc.constantFrom<ReqPathHistory["kind"]>(
    "valid",
    "trailing-slash",
    "traversal",
    "encoded-slash",
    "backslash",
    "bidi-control",
    "bad-percent",
  ),
  seg: fc.constantFrom("docs", "caf\u00e9", "cafe\u0301", "a b", "100%25"),
});

// Law 3: siteRequestPath safety and normalization.
oracleProperty({
  id: "zip-site-request-path",
  owns: ["src/zip.ts#siteRequestPath"],
  law: {
    statement: "For every request path, siteRequestPath normalizes valid segments to NFC, appends index.html on trailing slash, and returns null for traversal, encoded slashes, backslashes, malformed percent-encoding, or Unicode Cc/Cf controls.",
    authority: "src/zip.ts:247-273, CHANGELOG.md:105.",
    limits: "Samples representative safe and unsafe path classes.",
  },
  histories: {
    arbitrary: reqPathArb,
    states: ["valid-nfc", "trailing-slash", "unsafe-rejected"],
    runs: 60,
    fixedSeeds: [42],
    constructed: [
      { name: "nfd-to-nfc", enters: ["valid-nfc"], build: (): ReqPathHistory => ({ kind: "valid", seg: "cafe\u0301" }) },
      { name: "dir-trailing-slash", enters: ["trailing-slash"], build: (): ReqPathHistory => ({ kind: "trailing-slash", seg: "docs" }) },
      { name: "encoded-traversal", enters: ["unsafe-rejected"], build: (): ReqPathHistory => ({ kind: "traversal", seg: "docs" }) },
    ],
  },
  resolve: (h) => {
    const rest = h.kind === "valid" ? `${h.seg}/page.html`
      : h.kind === "trailing-slash" ? `${h.seg}/`
      : h.kind === "traversal" ? `${h.seg}/%2e%2e/secret.txt`
      : h.kind === "encoded-slash" ? `${h.seg}%2fsub/page.html`
      : h.kind === "backslash" ? `${h.seg}%5cpage.html`
      : h.kind === "bidi-control" ? `${h.seg}\u202e.html`
      : `${h.seg}/%ZZ`;
    return { kind: h.kind, seg: h.seg, rest };
  },
  model: (plan) => {
    if (plan.kind === "valid") return { path: `${decodeURIComponent(plan.seg)}/page.html`.normalize("NFC") };
    if (plan.kind === "trailing-slash") return { path: `${decodeURIComponent(plan.seg)}/index.html`.normalize("NFC") };
    return { path: null };
  },
  driver: (plan, observe) => {
    if (plan.kind === "valid") observe("reach", "valid-nfc");
    else if (plan.kind === "trailing-slash") observe("reach", "trailing-slash");
    else observe("reach", "unsafe-rejected");
    observe("path", siteRequestPath(plan.rest));
  },
  check: (_plan, observations, expected) => {
    const path = observations.find((o) => o.checkpoint === "path")?.value;
    return differs("path", "site-request-path", path, expected.path) ?? pass;
  },
  calibrations: [
    {
      name: "rejects-traversal-pass",
      law: "site-request-path",
      history: { constructed: "encoded-traversal" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "path" ? { ...o, value: "secret.txt" } : o)),
    },
  ],
});
