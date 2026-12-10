import { SLUG, TOKEN_ID, sha256Hex } from "./ids";

export type TokenRole = "full" | "publisher" | "slug_writer";

export interface TokenScope {
  role: TokenRole;
  expiresAt: number | null;
  shareSlug: string | null;
  maxExpiryDays: number | null;
  allowPublicWrite: boolean;
}

export interface CapabilityLink {
  d: string;
  s: string;
}

export interface ParsedCapabilityHeader {
  kind: "pop" | "bearer";
  id: string;
  chainB64: string;
  chain: CapabilityLink[];
  ts?: number;
  sigBytes: Uint8Array<ArrayBuffer>;
  minClaimedRole: TokenRole | null;
  minClaimedSlug: string | null;
}

export interface DelegatableCredential {
  v: 1;
  id: string;
  sk: string;
  chain: CapabilityLink[];
}

interface CaveatLinkBody {
  pk: string;
  role?: TokenRole;
  slug?: string;
  exp?: number;
  maxExpiryDays?: number;
  allowPublicWrite?: boolean;
}

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const B64URL = /^[A-Za-z0-9_-]+$/;
const PKCS8_ED25519_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

export const MAX_CAP_TOKEN_LEN = 4096;
export const MAX_CAP_CHAIN_DEPTH = 4;
export const POP_SKEW_MS = 300_000;
const MAX_TIME_MS = 8.64e15;
const ROLE_RANK: Record<TokenRole, number> = { slug_writer: 0, publisher: 1, full: 2 };

export function isTokenRole(v: unknown): v is TokenRole {
  return v === "full" || v === "publisher" || v === "slug_writer";
}

const TTL_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Parses `<N>m`, `<N>h`, or `<N>d` up to 3650 days into milliseconds, or null if invalid. */
export function parseTokenTtlMs(raw: string): number | null {
  const m = /^([1-9][0-9]{0,5})([mhd])$/i.exec(raw.trim());
  if (!m) return null;
  const ms = Number(m[1]) * TTL_MS[m[2]!.toLowerCase()]!;
  if (!Number.isSafeInteger(ms) || ms < 60_000 || ms > 3650 * 86_400_000) return null;
  return ms;
}

function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(str: string): Uint8Array<ArrayBuffer> | null {
  if (!str || !B64URL.test(str) || str.length % 4 === 1) return null;
  try {
    const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function parsePlainJson(raw: string): unknown | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      const checkKeys = (obj: unknown): boolean => {
        if (typeof obj !== "object" || obj === null) return true;
        if (Array.isArray(obj)) return obj.every(checkKeys);
        for (const k of Object.keys(obj)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype") return false;
          if (!checkKeys((obj as Record<string, unknown>)[k])) return false;
        }
        return true;
      };
      if (!checkKeys(parsed)) return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function importRawPublicKey(pkB64: string): Promise<CryptoKey | null> {
  const bytes = fromB64Url(pkB64);
  if (!bytes || bytes.length !== 32) return null;
  try {
    return await crypto.subtle.importKey("raw", bytes, { name: "Ed25519" }, true, ["verify"]);
  } catch {
    return null;
  }
}

async function importSeedPrivateKey(skB64: string): Promise<CryptoKey | null> {
  const seed = fromB64Url(skB64);
  if (!seed || seed.length !== 32) return null;
  const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.length + seed.length);
  pkcs8.set(PKCS8_ED25519_PREFIX, 0);
  pkcs8.set(seed, PKCS8_ED25519_PREFIX.length);
  try {
    return await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  } catch {
    return null;
  }
}

function validateLinkBody(body: unknown): CaveatLinkBody | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const rec = body as Record<string, unknown>;
  const allowed = new Set(["pk", "role", "slug", "exp", "maxExpiryDays", "allowPublicWrite"]);
  for (const k of Object.keys(rec)) if (!allowed.has(k)) return null;
  if (typeof rec.pk !== "string") return null;
  const pkBytes = fromB64Url(rec.pk);
  if (!pkBytes || pkBytes.length !== 32) return null;
  if (rec.role !== undefined && !isTokenRole(rec.role)) return null;
  if (rec.slug !== undefined && (typeof rec.slug !== "string" || !SLUG.test(rec.slug))) return null;
  if (rec.exp !== undefined && (typeof rec.exp !== "number" || !Number.isSafeInteger(rec.exp) || rec.exp <= 0 || rec.exp > MAX_TIME_MS)) {
    return null;
  }
  if (rec.maxExpiryDays !== undefined && (typeof rec.maxExpiryDays !== "number" || !Number.isSafeInteger(rec.maxExpiryDays) || rec.maxExpiryDays < 1 || rec.maxExpiryDays > 3650)) {
    return null;
  }
  if (rec.allowPublicWrite !== undefined && typeof rec.allowPublicWrite !== "boolean") return null;
  return rec as unknown as CaveatLinkBody;
}

function narrowScope(parent: TokenScope, link: CaveatLinkBody, now: number): TokenScope | null {
  let role = parent.role;
  if (link.role !== undefined) {
    if (ROLE_RANK[link.role] > ROLE_RANK[parent.role]) return null;
    role = link.role;
  }

  let allowPublicWrite = parent.allowPublicWrite;
  if (link.allowPublicWrite === true && !parent.allowPublicWrite) return null;
  if (link.role !== undefined && parent.role === "full" && link.role !== "full") {
    allowPublicWrite = link.allowPublicWrite === true && parent.allowPublicWrite;
  } else if (link.allowPublicWrite === false) {
    allowPublicWrite = false;
  }

  let shareSlug = parent.shareSlug;
  if (link.slug !== undefined) {
    if (shareSlug !== null && link.slug !== shareSlug) return null;
    shareSlug = link.slug;
  }

  let expiresAt = parent.expiresAt;
  if (link.exp !== undefined) {
    if (expiresAt !== null && link.exp > expiresAt) return null;
    expiresAt = expiresAt === null ? link.exp : Math.min(expiresAt, link.exp);
  }
  if (expiresAt !== null && expiresAt <= now) return null;

  let maxExpiryDays = parent.maxExpiryDays;
  if (link.maxExpiryDays !== undefined) {
    if (maxExpiryDays !== null && link.maxExpiryDays > maxExpiryDays) return null;
    maxExpiryDays = maxExpiryDays === null ? link.maxExpiryDays : Math.min(maxExpiryDays, link.maxExpiryDays);
  }

  return { role, expiresAt, shareSlug, maxExpiryDays, allowPublicWrite };
}

function decodeChain(chainB64: string): { chain: CapabilityLink[]; bodies: CaveatLinkBody[] } | null {
  const bytes = fromB64Url(chainB64);
  if (!bytes) return null;
  const parsed = parsePlainJson(DEC.decode(bytes));
  if (!Array.isArray(parsed) || parsed.length > MAX_CAP_CHAIN_DEPTH) return null;
  const chain: CapabilityLink[] = [];
  const bodies: CaveatLinkBody[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length !== 2 || typeof rec.d !== "string" || typeof rec.s !== "string") return null;
    const linkBytes = fromB64Url(rec.d);
    const sigBytes = fromB64Url(rec.s);
    if (!linkBytes || !sigBytes || sigBytes.length !== 64) return null;
    const body = validateLinkBody(parsePlainJson(DEC.decode(linkBytes)));
    if (!body) return null;
    chain.push({ d: rec.d, s: rec.s });
    bodies.push(body);
  }
  return { chain, bodies };
}

export function parseCapabilityHeader(
  rawToken: string,
  now: number,
): { ok: true; value: ParsedCapabilityHeader } | { ok: false; delegatableRefused?: boolean } {
  if (rawToken.startsWith("hgcap1d.")) return { ok: false, delegatableRefused: true };
  if (rawToken.length > MAX_CAP_TOKEN_LEN) return { ok: false };
  const parts = rawToken.split(".");
  if (parts[0] === "hgcap1b") {
    if (parts.length !== 4) return { ok: false };
    const [, id, chainB64, sigB64] = parts;
    if (!id || !TOKEN_ID.test(id) || !chainB64 || !sigB64) return { ok: false };
    const sigBytes = fromB64Url(sigB64);
    const decoded = decodeChain(chainB64);
    if (!sigBytes || sigBytes.length !== 64 || !decoded) return { ok: false };
    const minClaimedRole = decoded.bodies.reduce<TokenRole | null>(
      (acc, b) => (b.role === undefined ? acc : acc === null || ROLE_RANK[b.role] < ROLE_RANK[acc] ? b.role : acc),
      null,
    );
    return {
      ok: true,
      value: {
        kind: "bearer",
        id,
        chainB64,
        chain: decoded.chain,
        sigBytes,
        minClaimedRole,
        minClaimedSlug: decoded.bodies.find((b) => b.slug !== undefined)?.slug ?? null,
      },
    };
  }
  if (parts[0] === "hgcap1p") {
    if (parts.length !== 5) return { ok: false };
    const [, id, chainB64, tsRaw, sigB64] = parts;
    if (!id || !TOKEN_ID.test(id) || !chainB64 || !tsRaw || !sigB64 || !/^[0-9]{10,16}$/.test(tsRaw)) return { ok: false };
    const ts = Number(tsRaw);
    if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > POP_SKEW_MS) return { ok: false };
    const sigBytes = fromB64Url(sigB64);
    const decoded = decodeChain(chainB64);
    if (!sigBytes || sigBytes.length !== 64 || !decoded) return { ok: false };
    const minClaimedRole = decoded.bodies.reduce<TokenRole | null>(
      (acc, b) => (b.role === undefined ? acc : acc === null || ROLE_RANK[b.role] < ROLE_RANK[acc] ? b.role : acc),
      null,
    );
    return {
      ok: true,
      value: {
        kind: "pop",
        id,
        chainB64,
        chain: decoded.chain,
        ts,
        sigBytes,
        minClaimedRole,
        minClaimedSlug: decoded.bodies.find((b) => b.slug !== undefined)?.slug ?? null,
      },
    };
  }
  return { ok: false };
}

export async function verifyCapabilityChain(
  parsed: ParsedCapabilityHeader,
  rootPublicKey: string | null,
  rootScope: TokenScope,
  method: string,
  pathname: string,
  now: number,
): Promise<TokenScope | null> {
  if (!rootPublicKey) return null;
  let currentPk = await importRawPublicKey(rootPublicKey);
  if (!currentPk) return null;

  let scope: TokenScope = { ...rootScope };
  if (scope.expiresAt !== null && scope.expiresAt <= now) return null;

  let prevSig = "root";
  for (let i = 0; i < parsed.chain.length; i++) {
    const link = parsed.chain[i]!;
    const linkSig = fromB64Url(link.s);
    const linkDataBytes = fromB64Url(link.d);
    if (!linkSig || linkSig.length !== 64 || !linkDataBytes) return null;
    const msg = ENC.encode(`htmlgate-link-v1\n${parsed.id}\n${i}\n${prevSig}\n${link.d}`);
    if (!(await crypto.subtle.verify({ name: "Ed25519" }, currentPk, linkSig, msg))) return null;

    const body = validateLinkBody(parsePlainJson(DEC.decode(linkDataBytes)));
    if (!body) return null;
    const narrowed = narrowScope(scope, body, now);
    if (!narrowed) return null;
    scope = narrowed;
    const nextPk = await importRawPublicKey(body.pk);
    if (!nextPk) return null;
    currentPk = nextPk;
    prevSig = link.s;
  }

  if (scope.role === "slug_writer" && scope.shareSlug === null) return null;

  const terminalMsg = parsed.kind === "pop"
    ? ENC.encode(`htmlgate-pop-v1\n${parsed.id}\n${parsed.chainB64}\n${method.toUpperCase()}\n${pathname}\n${parsed.ts}`)
    : ENC.encode(`htmlgate-bearer-v1\n${parsed.id}\n${parsed.chainB64}`);

  if (!(await crypto.subtle.verify({ name: "Ed25519" }, currentPk, parsed.sigBytes, terminalMsg))) return null;
  return scope;
}

export async function mintCapabilityRoot(id: string): Promise<{ token: string; publicKey: string; digest: string }> {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  if (!jwk.x || !jwk.d) throw new Error("Failed to export Ed25519 keypair.");
  const payload: DelegatableCredential = { v: 1, id, sk: jwk.d, chain: [] };
  const token = `hgcap1d.${toB64Url(ENC.encode(JSON.stringify(payload)))}`;
  const digest = await sha256Hex(`ed25519:${jwk.x}`);
  return { token, publicKey: jwk.x, digest };
}

export async function attenuateCapability(
  parentToken: string,
  caveat: { role?: TokenRole; slug?: string; exp?: number; maxExpiryDays?: number; allowPublicWrite?: boolean; bearer?: boolean },
): Promise<string> {
  if (!parentToken.startsWith("hgcap1d.")) throw new Error("Only hgcap1d delegatable tokens can be attenuated.");
  const raw = fromB64Url(parentToken.slice("hgcap1d.".length));
  if (!raw) throw new Error("Malformed delegatable capability token.");
  const cred = parsePlainJson(DEC.decode(raw)) as Partial<DelegatableCredential> | null;
  if (!cred || cred.v !== 1 || typeof cred.id !== "string" || !TOKEN_ID.test(cred.id) || typeof cred.sk !== "string" || !Array.isArray(cred.chain)) {
    throw new Error("Invalid delegatable capability structure.");
  }
  if (cred.chain.length >= MAX_CAP_CHAIN_DEPTH) throw new Error(`Capability delegation depth limit (${MAX_CAP_CHAIN_DEPTH}) reached.`);

  const parentSk = await importSeedPrivateKey(cred.sk);
  if (!parentSk) throw new Error("Invalid capability signing key.");

  const childKp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const childJwk = (await crypto.subtle.exportKey("jwk", childKp.privateKey)) as JsonWebKey;
  if (!childJwk.x || !childJwk.d) throw new Error("Failed to derive child Ed25519 key.");

  const body: CaveatLinkBody = {
    pk: childJwk.x,
    ...(caveat.role !== undefined ? { role: caveat.role } : {}),
    ...(caveat.slug !== undefined ? { slug: caveat.slug } : {}),
    ...(caveat.exp !== undefined ? { exp: caveat.exp } : {}),
    ...(caveat.maxExpiryDays !== undefined ? { maxExpiryDays: caveat.maxExpiryDays } : {}),
    ...(caveat.allowPublicWrite !== undefined ? { allowPublicWrite: caveat.allowPublicWrite } : {}),
  };
  const dB64 = toB64Url(ENC.encode(JSON.stringify(body)));
  const prevSig = cred.chain.length === 0 ? "root" : cred.chain[cred.chain.length - 1]!.s;
  const linkMsg = ENC.encode(`htmlgate-link-v1\n${cred.id}\n${cred.chain.length}\n${prevSig}\n${dB64}`);
  const sB64 = toB64Url(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, parentSk, linkMsg)));
  const nextChain = [...cred.chain, { d: dB64, s: sB64 }];

  if (caveat.bearer) {
    const chainB64 = toB64Url(ENC.encode(JSON.stringify(nextChain)));
    const childSk = await importSeedPrivateKey(childJwk.d);
    if (!childSk) throw new Error("Failed to import child signing key.");
    const sealMsg = ENC.encode(`htmlgate-bearer-v1\n${cred.id}\n${chainB64}`);
    const sealSig = toB64Url(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, childSk, sealMsg)));
    const out = `hgcap1b.${cred.id}.${chainB64}.${sealSig}`;
    if (out.length > MAX_CAP_TOKEN_LEN) throw new Error("Attenuated bearer token exceeds maximum length.");
    return out;
  }

  const nextPayload: DelegatableCredential = { v: 1, id: cred.id, sk: childJwk.d, chain: nextChain };
  const out = `hgcap1d.${toB64Url(ENC.encode(JSON.stringify(nextPayload)))}`;
  if (out.length > MAX_CAP_TOKEN_LEN) throw new Error("Attenuated capability token exceeds maximum length.");
  return out;
}

export async function sealCapabilityPop(delegatableToken: string, method: string, pathname: string, now = Date.now()): Promise<string> {
  if (!delegatableToken.startsWith("hgcap1d.")) return delegatableToken;
  const raw = fromB64Url(delegatableToken.slice("hgcap1d.".length));
  if (!raw) throw new Error("Malformed delegatable capability token.");
  const cred = parsePlainJson(DEC.decode(raw)) as Partial<DelegatableCredential> | null;
  if (!cred || cred.v !== 1 || typeof cred.id !== "string" || !TOKEN_ID.test(cred.id) || typeof cred.sk !== "string" || !Array.isArray(cred.chain)) {
    throw new Error("Invalid delegatable capability structure.");
  }
  const sk = await importSeedPrivateKey(cred.sk);
  if (!sk) throw new Error("Invalid capability signing key.");
  const chainB64 = toB64Url(ENC.encode(JSON.stringify(cred.chain)));
  const ts = Math.trunc(now);
  const msg = ENC.encode(`htmlgate-pop-v1\n${cred.id}\n${chainB64}\n${method.toUpperCase()}\n${pathname}\n${ts}`);
  const sig = toB64Url(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, sk, msg)));
  return `hgcap1p.${cred.id}.${chainB64}.${ts}.${sig}`;
}
