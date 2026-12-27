/*
 * This oracle owns signed site ticket sealing and opening plus HTTP stream-cap
 * and MIME lookup promises, checked on the values returned by `isTicketKey`,
 * `importTicketKey`, `sealTicket`, `openTicket`, `readCappedBytes`,
 * `readCapped`, `readStreamText`, and `contentTypeFor`. It owns
 * `src/ticket.ts#isTicketKey`, `src/ticket.ts#importTicketKey`,
 * `src/ticket.ts#sealTicket`, `src/ticket.ts#openTicket`,
 * `src/http.ts#readCappedBytes`, `src/http.ts#readCapped`,
 * `src/http.ts#readStreamText`, and `src/http.ts#contentTypeFor`.
 *
 * ```ts
 * openTicket(key, aud, await sealTicket(key, aud, validTicket))
 *   // → validTicket, including valid multi-byte UTF-8 emails up to 254 chars
 * openTicket(key, aud, tamperedOrWrongAudOrNonCanonical) // → null
 * openTicket(key, aud, await sealTicket(key, aud, { ...t, exp: 0 })) // → null
 * readCappedBytes(req, max) // → exact bytes when length <= max; null when > max
 * contentTypeFor("dir/.html") // → "application/octet-stream"
 * ```
 *
 * A 239-character three-byte UTF-8 email (`"中".repeat(234) + "@x.co"`) is
 * accepted by `EMAIL` and `parseSettings`, yet its AES-GCM base64url envelope
 * is 1,027 characters long. With a 1,024-character regex ceiling in
 * `openTicket`, the Worker rejects the ticket it just sealed. Similarly,
 * `dot > path.lastIndexOf("/")` matches index `0` for `".html"`, classifying a
 * hidden dotfile as `text/html`.
 *
 * Four moving parts govern these boundaries: the canonical base64url envelope
 * (key format and sealed ticket length), the authenticated ticket payload
 * (`slug`, `n`, `email`, `exp` bound to `aud` as AAD), the chunked byte cap
 * (header fast-reject plus cumulative stream byte count), and the
 * null-prototype extension table (strictly after a non-empty filename stem).
 *
 * For every valid 32-byte key, audience string, and valid `Ticket` (12-char
 * alphanumeric `slug`, positive safe integer `n`, valid `EMAIL` up to 254 UTF-16
 * code units, and positive safe integer `exp`), `sealTicket` followed by
 * `openTicket` never throws and returns an equal `Ticket` (`README.md:14`,
 * `src/api.ts:340`; Decision by Marcus Neves (GitHub mneves75), 2026-12-04:
 * `openTicket` rejects `exp <= 0`). For every sealed ticket, flipping any byte,
 * mutating the audience or key, altering length, or using non-canonical
 * base64url makes `openTicket` return `null`, and `isTicketKey` accepts only
 * canonical 32-byte base64url strings (`AGENTS.md:29`, `src/ticket.ts:27-89`).
 * For every byte payload split across arbitrary chunks and non-negative cap
 * `max`, `readCappedBytes`, `readCapped`, and `readStreamText` return the exact
 * payload when `length <= max` (reconstructing multi-byte UTF-8 across chunk
 * boundaries) and `null` when `length > max` or a numeric `Content-Length`
 * exceeds `max` (`src/http.ts:67-116`). For every path, `contentTypeFor` is
 * case-insensitive on extensions, ignores dots in parent folders, classifies
 * leading-dot filenames without a stem as `application/octet-stream`, never
 * resolves `Object.prototype` keys, and defaults unknown extensions to
 * `application/octet-stream` (`CHANGELOG.md:111`; Decision by Marcus Neves
 * (GitHub mneves75), 2026-12-04: dotfiles return `application/octet-stream`).
 *
 * The model computes expected ticket acceptance, byte-cap outcomes, and MIME
 * types directly from the raw inputs without calling production helpers.
 * Constructed histories drive multi-byte 254-char UTF-8 emails, non-positive
 * expiry timestamps, non-canonical base64url trailing bits, multi-chunk UTF-8
 * boundaries, lying `Content-Length` headers, and dotfile/prototype filenames.
 *
 * Limit: wall-clock expiry comparison against `Date.now()` is owned by the
 * route handler in `src/index.ts`, not by `openTicket`, which only validates
 * structural integrity and `exp > 0`.
 */
import * as fc from "fast-check";
import { differs, oracleProperty, pass, type Observation } from "@tanstack/oracles";
import { importTicketKey, isTicketKey, openTicket, sealTicket, type Ticket } from "../src/ticket";
import { contentTypeFor, readCapped, readCappedBytes, readStreamText } from "../src/http";

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function toB64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function makeSlug(seedBytes: ReadonlyArray<number>): string {
  let out = "";
  for (let i = 0; i < 12; i++) out += ALNUM[(seedBytes[i] ?? i) % ALNUM.length]!;
  return out;
}

const KNOWN_MIME: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8", xml: "application/xml; charset=utf-8", svg: "image/svg+xml; charset=utf-8",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  ico: "image/x-icon", bmp: "image/bmp", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4", webm: "video/webm", pdf: "application/pdf",
  wasm: "application/wasm",
});

// Independent model for MIME lookup: requires a non-empty stem before the final dot in the basename.
function modelMime(path: string): string {
  const slash = path.lastIndexOf("/");
  const base = path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "application/octet-stream";
  const ext = base.slice(dot + 1).toLowerCase();
  return Object.hasOwn(KNOWN_MIME, ext) ? KNOWN_MIME[ext]! : "application/octet-stream";
}

type TicketHistory = {
  keyByte: number;
  slugSeed: ReadonlyArray<number>;
  n: number;
  emailKind: "ascii" | "utf8-2b" | "utf8-3b" | "utf8-4b";
  localLen: number;
  exp: number;
  aud: string;
};

const ticketArb: fc.Arbitrary<TicketHistory> = fc.record({
  keyByte: fc.integer({ min: 0, max: 255 }),
  slugSeed: fc.array(fc.integer({ min: 0, max: 61 }), { minLength: 12, maxLength: 12 }),
  n: fc.integer({ min: 1, max: 1000 }),
  emailKind: fc.constantFrom<"ascii" | "utf8-2b" | "utf8-3b" | "utf8-4b">("ascii", "utf8-2b", "utf8-3b", "utf8-4b"),
  localLen: fc.integer({ min: 1, max: 245 }),
  exp: fc.integer({ min: -5, max: 2_000_000_000_000 }),
  aud: fc.constantFrom("aud-main", "aud-guest", "aud-very-long-audience-tag-0123456789"),
});

function buildEmail(kind: TicketHistory["emailKind"], localLen: number): string {
  const suffix = "@x.co";
  const ch = kind === "ascii" ? "a" : kind === "utf8-2b" ? "é" : kind === "utf8-3b" ? "中" : "😀";
  const maxUnits = Math.min(localLen, 254 - suffix.length);
  const count = Math.max(1, Math.floor(maxUnits / ch.length));
  return ch.repeat(count) + suffix;
}

function resolveTicket(h: TicketHistory) {
  const rawBytes = new Uint8Array(32).fill(h.keyByte);
  const keyB64 = toB64Url(rawBytes);
  const ticket: Ticket = {
    slug: makeSlug(h.slugSeed),
    n: h.n,
    email: buildEmail(h.emailKind, h.localLen),
    exp: h.exp,
  };
  return { keyB64, aud: h.aud, ticket };
}

// Law 1: Ticket round-trip and exp > 0 enforcement.
oracleProperty({
  id: "ticket-roundtrip-and-expiry",
  owns: ["src/ticket.ts#isTicketKey", "src/ticket.ts#importTicketKey", "src/ticket.ts#sealTicket", "src/ticket.ts#openTicket"],
  law: {
    statement: "For every canonical 32-byte key, audience, and valid Ticket (including multi-byte UTF-8 emails up to 254 chars), sealTicket -> openTicket returns the exact Ticket iff exp > 0 and never throws.",
    authority: "README.md:14, src/api.ts:340; Decision by Marcus Neves (GitHub mneves75), 2026-12-04: openTicket rejects exp <= 0.",
    limits: "Wall-clock comparison against Date.now() is enforced by route handlers in src/index.ts, not openTicket.",
  },
  histories: {
    arbitrary: ticketArb,
    states: ["long-utf8-email", "non-positive-exp", "ascii-valid"],
    runs: 80,
    fixedSeeds: [42],
    constructed: [
      {
        name: "long-utf8-3byte-email",
        enters: ["long-utf8-email"],
        build: (base): TicketHistory => ({ ...base, emailKind: "utf8-3b", localLen: 245, exp: 1_800_000_000_000 }),
      },
      {
        name: "zero-expiry",
        enters: ["non-positive-exp"],
        build: (base): TicketHistory => ({ ...base, emailKind: "ascii", localLen: 10, exp: 0 }),
      },
      {
        name: "negative-expiry",
        enters: ["non-positive-exp"],
        build: (base): TicketHistory => ({ ...base, emailKind: "ascii", localLen: 10, exp: -1 }),
      },
      {
        name: "ascii-valid-ticket",
        enters: ["ascii-valid"],
        build: (base): TicketHistory => ({ ...base, emailKind: "ascii", localLen: 12, exp: 1_800_000_000_000 }),
      },
    ],
  },
  resolve: resolveTicket,
  // Model: valid tickets with exp > 0 round-trip identically; exp <= 0 must be rejected with null.
  model: (plan) => ({
    keyAccepted: true,
    opened: plan.ticket.exp > 0 ? plan.ticket : null,
  }),
  driver: async (plan, observe) => {
    const emailBytes = new TextEncoder().encode(plan.ticket.email).length;
    if (emailBytes > 700 && plan.ticket.exp > 0) observe("reach", "long-utf8-email");
    if (plan.ticket.exp <= 0) observe("reach", "non-positive-exp");
    if (emailBytes <= 254 && plan.ticket.exp > 0) observe("reach", "ascii-valid");
    try {
      const validKey = isTicketKey(plan.keyB64);
      observe("keyAccepted", validKey);
      const key = await importTicketKey(plan.keyB64);
      if (!key) {
        observe("opened", null);
        return;
      }
      const sealed = await sealTicket(key, plan.aud, plan.ticket);
      const opened = await openTicket(key, plan.aud, sealed);
      observe("opened", opened);
    } catch (err) {
      observe("error", err instanceof Error ? err.message : String(err));
    }
  },
  check: (_plan, observations, expected) => {
    const err = observations.find((o) => o.checkpoint === "error");
    if (err) return differs("error", "ticket-no-throw", err.value, undefined) ?? pass;
    const keyAccepted = observations.find((o) => o.checkpoint === "keyAccepted")?.value;
    const opened = observations.find((o) => o.checkpoint === "opened")?.value;
    return (
      differs("keyAccepted", "ticket-key-valid", keyAccepted, expected.keyAccepted) ??
      differs("opened", "ticket-roundtrip", opened, expected.opened) ??
      pass
    );
  },
  calibrations: [
    {
      name: "rejects-dropped-ticket",
      law: "ticket-roundtrip",
      history: { constructed: "ascii-valid-ticket" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "opened" ? { ...o, value: null } : o)),
    },
  ],
});

type TamperHistory = {
  keyByte: number;
  slugSeed: ReadonlyArray<number>;
  n: number;
  tamperKind:
    | "wrong-aud"
    | "wrong-key"
    | "flip-char"
    | "truncate"
    | "non-canonical-key"
    | "bad-format"
    | "mod4-len1"
    | "bad-slug"
    | "bad-email"
    | "bad-n"
    | "bad-shape";
  flipPos: number;
};

const tamperArb: fc.Arbitrary<TamperHistory> = fc.record({
  keyByte: fc.integer({ min: 0, max: 254 }),
  slugSeed: fc.array(fc.integer({ min: 0, max: 61 }), { minLength: 12, maxLength: 12 }),
  n: fc.integer({ min: 1, max: 50 }),
  tamperKind: fc.constantFrom<TamperHistory["tamperKind"]>(
    "wrong-aud",
    "wrong-key",
    "flip-char",
    "truncate",
    "non-canonical-key",
    "bad-format",
    "mod4-len1",
    "bad-slug",
    "bad-email",
    "bad-n",
    "bad-shape",
  ),
  flipPos: fc.integer({ min: 0, max: 120 }),
});

// Law 2: Authenticity, audience binding, and canonical base64url rejection.
oracleProperty({
  id: "ticket-authenticity-and-canonical",
  owns: ["src/ticket.ts#isTicketKey", "src/ticket.ts#importTicketKey", "src/ticket.ts#sealTicket", "src/ticket.ts#openTicket"],
  law: {
    statement: "For every sealed ticket, altering any character, length, audience, or key returns null, and non-canonical base64url ticket keys are rejected.",
    authority: "AGENTS.md:29, src/ticket.ts:27-89.",
    limits: "Cryptographic key collision probability for distinct random 256-bit AES keys is assumed negligible.",
  },
  histories: {
    arbitrary: tamperArb,
    states: [
      "wrong-aud",
      "wrong-key",
      "flip-char",
      "truncate",
      "non-canonical-key",
      "bad-format",
      "mod4-len1",
      "bad-slug",
      "bad-email",
      "bad-n",
      "bad-shape",
    ],
    runs: 80,
    fixedSeeds: [42],
    constructed: [
      { name: "wrong-aud-case", enters: ["wrong-aud"], build: (b): TamperHistory => ({ ...b, tamperKind: "wrong-aud" }) },
      { name: "wrong-key-case", enters: ["wrong-key"], build: (b): TamperHistory => ({ ...b, tamperKind: "wrong-key" }) },
      { name: "flip-char-case", enters: ["flip-char"], build: (b): TamperHistory => ({ ...b, tamperKind: "flip-char", flipPos: 10 }) },
      { name: "truncate-case", enters: ["truncate"], build: (b): TamperHistory => ({ ...b, tamperKind: "truncate" }) },
      { name: "non-canon-key-case", enters: ["non-canonical-key"], build: (b): TamperHistory => ({ ...b, tamperKind: "non-canonical-key" }) },
      { name: "bad-format-case", enters: ["bad-format"], build: (b): TamperHistory => ({ ...b, tamperKind: "bad-format" }) },
      { name: "mod4-len1-case", enters: ["mod4-len1"], build: (b): TamperHistory => ({ ...b, tamperKind: "mod4-len1" }) },
      { name: "bad-slug-case", enters: ["bad-slug"], build: (b): TamperHistory => ({ ...b, tamperKind: "bad-slug" }) },
      { name: "bad-email-case", enters: ["bad-email"], build: (b): TamperHistory => ({ ...b, tamperKind: "bad-email" }) },
      { name: "bad-n-case", enters: ["bad-n"], build: (b): TamperHistory => ({ ...b, tamperKind: "bad-n" }) },
      { name: "bad-shape-case", enters: ["bad-shape"], build: (b): TamperHistory => ({ ...b, tamperKind: "bad-shape" }) },
    ],
  },
  model: () => ({ accepted: false }),
  driver: async (plan, observe) => {
    observe("reach", plan.tamperKind);
    try {
      const key1B64 = toB64Url(new Uint8Array(32).fill(plan.keyByte));
      if (plan.tamperKind === "non-canonical-key") {
        const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        const idx = B64.indexOf(key1B64[42]!);
        const nonCanon = key1B64.slice(0, 42) + B64[idx ^ 1]!;
        const valid = isTicketKey(nonCanon) || (await importTicketKey(nonCanon)) !== null;
        observe("accepted", valid);
        return;
      }
      const key1 = (await importTicketKey(key1B64))!;
      const key2 = (await importTicketKey(toB64Url(new Uint8Array(32).fill((plan.keyByte + 1) & 0xff))))!;
      let opened: Ticket | null;
      if (plan.tamperKind === "bad-format") {
        opened = await openTicket(key1, "aud-a", "not-valid-ticket!!");
      } else if (plan.tamperKind === "mod4-len1") {
        opened = await openTicket(key1, "aud-a", "A".repeat(41));
      } else if (plan.tamperKind === "bad-slug") {
        const s = await sealTicket(key1, "aud-a", { slug: "bad", n: 1, email: "reader@example.com", exp: 1_800_000_000_000 });
        opened = await openTicket(key1, "aud-a", s);
      } else if (plan.tamperKind === "bad-email") {
        const s = await sealTicket(key1, "aud-a", { slug: makeSlug(plan.slugSeed), n: 1, email: "not-an-email", exp: 1_800_000_000_000 });
        opened = await openTicket(key1, "aud-a", s);
      } else if (plan.tamperKind === "bad-n") {
        const s = await sealTicket(key1, "aud-a", { slug: makeSlug(plan.slugSeed), n: 0, email: "reader@example.com", exp: 1_800_000_000_000 });
        opened = await openTicket(key1, "aud-a", s);
      } else if (plan.tamperKind === "bad-shape") {
        const iv = new Uint8Array(12);
        const aad = new TextEncoder().encode("htmlgate ticket 1 aud-a");
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key1, new TextEncoder().encode('{"not":"array"}')));
        const raw = new Uint8Array(12 + ct.length);
        raw.set(iv);
        raw.set(ct, 12);
        opened = await openTicket(key1, "aud-a", toB64Url(raw));
      } else {
        const sealed = await sealTicket(key1, "aud-a", {
          slug: makeSlug(plan.slugSeed),
          n: plan.n,
          email: "reader@example.com",
          exp: 1_800_000_000_000,
        });
        if (plan.tamperKind === "wrong-aud") {
          opened = await openTicket(key1, "aud-b", sealed);
        } else if (plan.tamperKind === "wrong-key") {
          opened = await openTicket(key2, "aud-a", sealed);
        } else if (plan.tamperKind === "truncate") {
          opened = await openTicket(key1, "aud-a", sealed.slice(0, -1));
        } else {
          const i = plan.flipPos % sealed.length;
          const flipped = sealed.slice(0, i) + (sealed[i] === "A" ? "B" : "A") + sealed.slice(i + 1);
          opened = await openTicket(key1, "aud-a", flipped);
        }
      }
      observe("accepted", opened !== null);
    } catch (err) {
      observe("error", err instanceof Error ? err.message : String(err));
    }
  },
  check: (_plan, observations, expected) => {
    const err = observations.find((o) => o.checkpoint === "error");
    if (err) return differs("error", "ticket-authenticity", err.value, undefined) ?? pass;
    const accepted = observations.find((o) => o.checkpoint === "accepted")?.value;
    return differs("accepted", "ticket-authenticity", accepted, expected.accepted) ?? pass;
  },
  calibrations: [
    {
      name: "rejects-forged-acceptance",
      law: "ticket-authenticity",
      history: { constructed: "wrong-aud-case" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "accepted" ? { ...o, value: true } : o)),
    },
  ],
});

type CapHistory = {
  payload: string;
  chunkSize: number;
  max: number;
  clMode: "omit" | "exact" | "lie-over" | "lie-under";
};

const capArb: fc.Arbitrary<CapHistory> = fc.record({
  payload: fc.string({ unit: "binary", minLength: 0, maxLength: 64 }),
  chunkSize: fc.integer({ min: 1, max: 16 }),
  max: fc.integer({ min: 0, max: 80 }),
  clMode: fc.constantFrom<CapHistory["clMode"]>("omit", "exact", "lie-over", "lie-under"),
});

function makeChunkedStream(bytes: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        ctrl.enqueue(bytes.subarray(i, Math.min(bytes.length, i + chunkSize)));
      }
      ctrl.close();
    },
  });
}

// Law 3: Capped byte and text readers across arbitrary chunk splits and Content-Length headers.
oracleProperty({
  id: "http-capped-readers",
  owns: ["src/http.ts#readCappedBytes", "src/http.ts#readCapped", "src/http.ts#readStreamText"],
  law: {
    statement: "For every UTF-8 payload split into arbitrary chunks and every cap max >= 0, readCappedBytes/readCapped/readStreamText return the exact payload iff byteLength <= max (and numeric Content-Length <= max for requests), otherwise null.",
    authority: "src/http.ts:67-116, CHANGELOG.md:56.",
    limits: "Valid UTF-8 strings only; invalid raw byte sequences depend on TextDecoder replacement behavior.",
  },
  histories: {
    arbitrary: capArb,
    states: ["exact-cap", "over-cap", "split-multibyte", "lie-cl-over", "lie-cl-under"],
    runs: 80,
    fixedSeeds: [42],
    constructed: [
      { name: "exact-cap-case", enters: ["exact-cap"], build: (b): CapHistory => ({ ...b, payload: "hello", chunkSize: 2, max: 5, clMode: "exact" }) },
      { name: "over-cap-case", enters: ["over-cap"], build: (b): CapHistory => ({ ...b, payload: "hello!", chunkSize: 2, max: 5, clMode: "omit" }) },
      { name: "split-emoji-case", enters: ["split-multibyte"], build: (b): CapHistory => ({ ...b, payload: "😀ok", chunkSize: 1, max: 6, clMode: "omit" }) },
      { name: "lie-cl-over-case", enters: ["lie-cl-over"], build: (b): CapHistory => ({ ...b, payload: "hi", chunkSize: 1, max: 10, clMode: "lie-over" }) },
      { name: "lie-cl-under-case", enters: ["lie-cl-under"], build: (b): CapHistory => ({ ...b, payload: "hello!", chunkSize: 2, max: 3, clMode: "lie-under" }) },
    ],
  },
  model: (plan) => {
    const bytes = new TextEncoder().encode(plan.payload);
    const streamFits = bytes.length <= plan.max;
    const reqFits = streamFits && plan.clMode !== "lie-over";
    // TextDecoder strips leading UTF-8 BOM (U+FEFF) by spec when ignoreBOM is false.
    const decoded = plan.payload.startsWith("\ufeff") ? plan.payload.slice(1) : plan.payload;
    return {
      reqBytesLen: reqFits ? bytes.length : null,
      reqText: reqFits ? decoded : null,
      streamText: streamFits ? decoded : null,
    };
  },
  driver: async (plan, observe) => {
    const bytes = new TextEncoder().encode(plan.payload);
    if (bytes.length === plan.max && plan.clMode !== "lie-over") observe("reach", "exact-cap");
    if (bytes.length > plan.max) observe("reach", "over-cap");
    if (plan.chunkSize === 1 && bytes.length > plan.payload.length && bytes.length <= plan.max) observe("reach", "split-multibyte");
    if (plan.clMode === "lie-over") observe("reach", "lie-cl-over");
    if (plan.clMode === "lie-under" && bytes.length > plan.max) observe("reach", "lie-cl-under");

    const headers: Record<string, string> = {};
    if (plan.clMode === "exact") headers["content-length"] = String(bytes.length);
    else if (plan.clMode === "lie-over") headers["content-length"] = String(plan.max + 10);
    else if (plan.clMode === "lie-under") headers["content-length"] = "0";

    const mkReq = () =>
      new Request("https://example.test/upload", {
        method: "POST",
        headers,
        body: makeChunkedStream(bytes, plan.chunkSize),
        duplex: "half",
      } as RequestInit);

    try {
      const gotBytes = await readCappedBytes(mkReq(), plan.max);
      const gotText = await readCapped(mkReq(), plan.max);
      const gotStream = await readStreamText(makeChunkedStream(bytes, plan.chunkSize), plan.max);
      observe("reqBytesLen", gotBytes === null ? null : gotBytes.length);
      observe("reqText", gotText);
      observe("streamText", gotStream);
    } catch (err) {
      observe("error", err instanceof Error ? err.message : String(err));
    }
  },
  check: (_plan, observations, expected) => {
    const err = observations.find((o) => o.checkpoint === "error");
    if (err) return differs("error", "http-cap-bytes", err.value, undefined) ?? pass;
    const reqBytesLen = observations.find((o) => o.checkpoint === "reqBytesLen")?.value;
    const reqText = observations.find((o) => o.checkpoint === "reqText")?.value;
    const streamText = observations.find((o) => o.checkpoint === "streamText")?.value;
    return (
      differs("reqBytesLen", "http-cap-bytes", reqBytesLen, expected.reqBytesLen) ??
      differs("reqText", "http-cap-text", reqText, expected.reqText) ??
      differs("streamText", "http-cap-stream", streamText, expected.streamText) ??
      pass
    );
  },
  calibrations: [
    {
      name: "rejects-over-cap-pass",
      law: "http-cap-bytes",
      history: { constructed: "over-cap-case" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "reqBytesLen" ? { ...o, value: 6 } : o)),
    },
  ],
});

type MimeHistory = {
  dir: string;
  stem: string;
  ext: string;
};

const MIME_ENUMERATED: ReadonlyArray<MimeHistory> = [
  ...Object.keys(KNOWN_MIME).map((k) => ({ dir: "", stem: "file", ext: `.${k}` })),
  { dir: "dir/", stem: "", ext: ".html" },
  { dir: "", stem: "", ext: ".css" },
  { dir: "", stem: "file", ext: ".__proto__" },
  { dir: "", stem: "file", ext: ".constructor" },
  { dir: "", stem: "file", ext: ".toString" },
  { dir: "", stem: "index", ext: ".HTML" },
  { dir: "v1.0/sub.dir/", stem: "file", ext: "" },
  { dir: "", stem: "file", ext: "." },
  { dir: "", stem: "file", ext: ".unknown" },
];

// Law 4: Prototype-safe MIME lookup with dotfile protection.
oracleProperty({
  id: "http-content-type-lookup",
  owns: ["src/http.ts#contentTypeFor"],
  law: {
    statement: "For every path, contentTypeFor resolves known extensions case-insensitively after a non-empty filename stem, ignores parent-directory dots, treats dotfiles (.html) and prototype names as application/octet-stream, and never throws.",
    authority: "CHANGELOG.md:111, src/http.ts:48-63; Decision by Marcus Neves (GitHub mneves75), 2026-12-04: leading-dot filenames return application/octet-stream.",
    limits: "Exhaustively enumerates all 30 known MIME extensions plus dotfiles, uppercase, directory dots, and prototype names.",
  },
  histories: {
    enumerated: MIME_ENUMERATED,
    states: ["dotfile", "prototype-ext", "uppercase-ext", "dir-dot-no-ext"],
  },
  label: (h) => `${h.dir}${h.stem}${h.ext}`,
  resolve: (h) => ({ path: `${h.dir}${h.stem}${h.ext}`, h }),
  model: (plan) => ({ mime: modelMime(plan.path) }),
  driver: (plan, observe) => {
    if (plan.h.stem === "" && plan.h.ext.startsWith(".") && plan.h.ext.length > 1) observe("reach", "dotfile");
    if (plan.h.ext === ".__proto__" || plan.h.ext === ".constructor" || plan.h.ext === ".toString") observe("reach", "prototype-ext");
    if (plan.h.stem !== "" && plan.h.ext === ".HTML") observe("reach", "uppercase-ext");
    if (plan.h.dir.includes(".") && plan.h.stem !== "" && !plan.h.stem.includes(".") && plan.h.ext === "") observe("reach", "dir-dot-no-ext");
    try {
      observe("mime", contentTypeFor(plan.path));
    } catch (err) {
      observe("error", err instanceof Error ? err.message : String(err));
    }
  },
  check: (_plan, observations, expected) => {
    const err = observations.find((o) => o.checkpoint === "error");
    if (err) return differs("error", "content-type-lookup", err.value, undefined) ?? pass;
    const mime = observations.find((o) => o.checkpoint === "mime")?.value;
    return differs("mime", "content-type-lookup", mime, expected.mime) ?? pass;
  },
  calibrations: [
    {
      name: "rejects-wrong-mime",
      law: "content-type-lookup",
      history: { enumerated: "index.HTML" },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "mime" ? { ...o, value: "application/octet-stream" } : o)),
    },
  ],
});
