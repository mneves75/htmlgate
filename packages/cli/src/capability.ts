import { webcrypto } from "node:crypto";
import { TextEncoder } from "node:util";
import { CliError } from "./errors.js";

export type CapRole = "full" | "publisher" | "slug_writer";

interface CapLink {
  d: string;
  s: string;
}

interface DelegatablePayload {
  v: 1;
  id: string;
  sk: string;
  chain: CapLink[];
}

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const B64URL = /^[A-Za-z0-9_-]+$/;
const TOKEN_ID = /^[0-9a-f]{12}$/;
const SLUG = /^[A-Za-z0-9]{12}$/;
const MAX_CAP_TOKEN_LEN = 4096;
const MAX_CAP_CHAIN_DEPTH = 4;
const PKCS8_ED25519_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

function toB64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function fromB64Url(str: string): Uint8Array | null {
  if (!str || !B64URL.test(str) || str.length % 4 === 1) return null;
  try {
    return new Uint8Array(Buffer.from(str, "base64url"));
  } catch {
    return null;
  }
}

function parsePlainJson(raw: string): unknown | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const check = (v: unknown): boolean => {
      if (typeof v !== "object" || v === null) return true;
      if (Array.isArray(v)) return v.every(check);
      for (const k of Object.keys(v)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") return false;
        if (!check((v as Record<string, unknown>)[k])) return false;
      }
      return true;
    };
    return check(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseDelegatable(rawToken: string): DelegatablePayload | null {
  if (!rawToken.startsWith("hgcap1d.") || rawToken.length > MAX_CAP_TOKEN_LEN) return null;
  const bytes = fromB64Url(rawToken.slice("hgcap1d.".length));
  if (!bytes) return null;
  const parsed = parsePlainJson(DEC.decode(bytes));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const p = parsed as Record<string, unknown>;
  if (p.v !== 1 || typeof p.id !== "string" || !TOKEN_ID.test(p.id) || typeof p.sk !== "string") return null;
  const seed = fromB64Url(p.sk);
  if (!seed || seed.length !== 32) return null;
  if (!Array.isArray(p.chain) || p.chain.length > MAX_CAP_CHAIN_DEPTH) return null;
  for (const link of p.chain) {
    if (typeof link !== "object" || link === null || Array.isArray(link)) return null;
    const rec = link as Record<string, unknown>;
    if (typeof rec.d !== "string" || typeof rec.s !== "string") return null;
    const sig = fromB64Url(rec.s);
    if (!fromB64Url(rec.d) || !sig || sig.length !== 64) return null;
  }
  return p as unknown as DelegatablePayload;
}

export function isValidCapabilityToken(raw: string): boolean {
  if (raw.length > MAX_CAP_TOKEN_LEN) return false;
  if (raw.startsWith("hgcap1d.")) return parseDelegatable(raw) !== null;
  if (raw.startsWith("hgcap1b.")) {
    const parts = raw.split(".");
    if (parts.length !== 4) return false;
    const [, id, chainB64, sigB64] = parts;
    if (!id || !TOKEN_ID.test(id) || !chainB64 || !sigB64) return false;
    const chainBytes = fromB64Url(chainB64);
    const sigBytes = fromB64Url(sigB64);
    if (!chainBytes || !sigBytes || sigBytes.length !== 64) return false;
    const parsed = parsePlainJson(DEC.decode(chainBytes));
    return Array.isArray(parsed) && parsed.length <= MAX_CAP_CHAIN_DEPTH;
  }
  return false;
}

async function importSeedPrivateKey(skB64: string): Promise<webcrypto.CryptoKey> {
  const seed = fromB64Url(skB64);
  if (!seed || seed.length !== 32) throw new CliError("invalid_token", "Malformed Ed25519 capability key.");
  const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.length + seed.length);
  pkcs8.set(PKCS8_ED25519_PREFIX, 0);
  pkcs8.set(seed, PKCS8_ED25519_PREFIX.length);
  return webcrypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
}

export async function sealCapabilityPop(token: string, method: string, pathname: string, now = Date.now()): Promise<string> {
  const cred = parseDelegatable(token);
  if (!cred) return token;
  const sk = await importSeedPrivateKey(cred.sk);
  const chainB64 = toB64Url(ENC.encode(JSON.stringify(cred.chain)));
  const ts = Math.trunc(now);
  const msg = ENC.encode(`htmlgate-pop-v1\n${cred.id}\n${chainB64}\n${method.toUpperCase()}\n${pathname}\n${ts}`);
  const sig = toB64Url(new Uint8Array(await webcrypto.subtle.sign({ name: "Ed25519" }, sk, msg)));
  return `hgcap1p.${cred.id}.${chainB64}.${ts}.${sig}`;
}

export async function attenuateCapability(
  parentToken: string,
  caveat: {
    role?: CapRole;
    slug?: string;
    exp?: number;
    maxExpiryDays?: number;
    allowPublicWrite?: boolean;
    bearer?: boolean;
  },
): Promise<string> {
  const cred = parseDelegatable(parentToken);
  if (!cred) {
    throw new CliError("invalid_token", "Only delegatable hgcap1d capability tokens can be attenuated.");
  }
  if (cred.chain.length >= MAX_CAP_CHAIN_DEPTH) {
    throw new CliError("invalid_arg", `Capability delegation depth limit (${MAX_CAP_CHAIN_DEPTH}) reached.`);
  }
  if (caveat.slug !== undefined && !SLUG.test(caveat.slug)) {
    throw new CliError("invalid_slug", `"${caveat.slug}" is not a valid 12-character Share slug.`);
  }
  if (caveat.role === "slug_writer" && caveat.slug === undefined && cred.chain.length === 0) {
    // Server still enforces non-null slug if parent lacked one; catch obvious CLI mistake early when no chain set.
    throw new CliError("invalid_arg", "--role slug_writer requires --slug <slug>.");
  }
  const parentSk = await importSeedPrivateKey(cred.sk);
  const childKp = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as webcrypto.CryptoKeyPair;
  const childJwk = await webcrypto.subtle.exportKey("jwk", childKp.privateKey);
  if (!childJwk.x || !childJwk.d) throw new CliError("unknown", "Failed to derive child Ed25519 key.");

  const body: Record<string, unknown> = { pk: childJwk.x };
  if (caveat.role !== undefined) body.role = caveat.role;
  if (caveat.slug !== undefined) body.slug = caveat.slug;
  if (caveat.exp !== undefined) body.exp = caveat.exp;
  if (caveat.maxExpiryDays !== undefined) body.maxExpiryDays = caveat.maxExpiryDays;
  if (caveat.allowPublicWrite !== undefined) body.allowPublicWrite = caveat.allowPublicWrite;

  const dB64 = toB64Url(ENC.encode(JSON.stringify(body)));
  const prevSig = cred.chain.length === 0 ? "root" : cred.chain[cred.chain.length - 1]!.s;
  const linkMsg = ENC.encode(`htmlgate-link-v1\n${cred.id}\n${cred.chain.length}\n${prevSig}\n${dB64}`);
  const sB64 = toB64Url(new Uint8Array(await webcrypto.subtle.sign({ name: "Ed25519" }, parentSk, linkMsg)));
  const nextChain: CapLink[] = [...cred.chain, { d: dB64, s: sB64 }];

  if (caveat.bearer) {
    const chainB64 = toB64Url(ENC.encode(JSON.stringify(nextChain)));
    const childSk = await importSeedPrivateKey(childJwk.d);
    const sealMsg = ENC.encode(`htmlgate-bearer-v1\n${cred.id}\n${chainB64}`);
    const sealSig = toB64Url(new Uint8Array(await webcrypto.subtle.sign({ name: "Ed25519" }, childSk, sealMsg)));
    const out = `hgcap1b.${cred.id}.${chainB64}.${sealSig}`;
    if (out.length > MAX_CAP_TOKEN_LEN) throw new CliError("invalid_arg", "Attenuated capability exceeds maximum header size.");
    return out;
  }

  const nextCred: DelegatablePayload = { v: 1, id: cred.id, sk: childJwk.d, chain: nextChain };
  const out = `hgcap1d.${toB64Url(ENC.encode(JSON.stringify(nextCred)))}`;
  if (out.length > MAX_CAP_TOKEN_LEN) throw new CliError("invalid_arg", "Attenuated capability exceeds maximum size.");
  return out;
}
