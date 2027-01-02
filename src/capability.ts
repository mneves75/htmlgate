// A token its holder can narrow without asking anyone: a root key, then links, each signed by the key before it.
// The CLI makes them (packages/cli/src/capability.ts); this reads one off a request and decides what it still allows.
import { MAX_EXPIRY_DAYS } from "./config.ts";
import { fromBase64url, sha256Hex, SLUG, toBase64url, TOKEN_ID } from "./ids.ts";

export type TokenRole = "full" | "publisher" | "slug_writer";

export interface TokenScope {
  role: TokenRole;
  expiresAt: number | null;
  shareSlug: string | null;
  maxExpiryDays: number | null;
  allowPublicWrite: boolean;
  ownerTokenOnly: boolean;
}

interface LinkBody {
  pk: string;
  role?: TokenRole;
  slug?: string;
  exp?: number;
  maxExpiryDays?: number;
  allowPublicWrite?: boolean;
}

export interface Capability {
  kind: "pop" | "bearer";
  id: string;
  chainB64: string;
  chain: { d: string; s: string; sig: Uint8Array<ArrayBuffer>; body: LinkBody }[];
  sig: Uint8Array<ArrayBuffer>;
  /** When a proof of possession was signed. */
  ts?: number;
}

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const MAX_TOKEN = 4096;
const MAX_LINKS = 4;
const POP_SKEW_MS = 300_000;
const MAX_TIME_MS = 8.64e15;
const RANK: Record<TokenRole, number> = { slug_writer: 0, publisher: 1, full: 2 };

export const isTokenRole = (v: unknown): v is TokenRole => v === "full" || v === "publisher" || v === "slug_writer";

const TTL_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Parses `<N>m`, `<N>h`, or `<N>d` up to MAX_EXPIRY_DAYS into milliseconds, or null if invalid. */
export function parseTokenTtlMs(raw: string): number | null {
  const m = /^([1-9][0-9]{0,5})([mhd])$/i.exec(raw.trim());
  if (!m) return null;
  const ms = Number(m[1]) * TTL_MS[m[2]!.toLowerCase()]!;
  return ms <= MAX_EXPIRY_DAYS * TTL_MS.d! ? ms : null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, max: number) => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= max;

/** The JSON in a part of a token, or null. A key that could reach a prototype makes it null. */
function plainJson(part: string): unknown {
  try {
    return JSON.parse(DEC.decode(fromBase64url(part)!), (key, value) => {
      if (key === "__proto__" || key === "constructor" || key === "prototype") throw new SyntaxError(key);
      return value;
    });
  } catch {
    return null;
  }
}

const LINK_FIELDS: Record<keyof LinkBody, (v: unknown) => boolean> = {
  pk: (v) => typeof v === "string" && fromBase64url(v)?.length === 32,
  role: isTokenRole,
  slug: (v) => typeof v === "string" && SLUG.test(v),
  exp: (v) => isInt(v, MAX_TIME_MS),
  maxExpiryDays: (v) => isInt(v, MAX_EXPIRY_DAYS),
  allowPublicWrite: (v) => typeof v === "boolean",
};
const isLinkBody = (v: unknown): v is LinkBody =>
  isObject(v) && "pk" in v && Object.entries(v).every(([k, value]) => Object.hasOwn(LINK_FIELDS, k) && LINK_FIELDS[k as keyof LinkBody](value));

function parseChain(part: string): Capability["chain"] | null {
  const links = plainJson(part);
  if (!Array.isArray(links) || links.length > MAX_LINKS) return null;
  const chain: Capability["chain"] = [];
  for (const link of links) {
    if (!isObject(link) || Object.keys(link).length !== 2 || typeof link.d !== "string" || typeof link.s !== "string") return null;
    const sig = fromBase64url(link.s);
    const body = plainJson(link.d);
    if (sig?.length !== 64 || !isLinkBody(body)) return null;
    chain.push({ d: link.d, s: link.s, sig, body });
  }
  return chain;
}

/** Reads a capability off a request. Nothing in it is trusted until `verifyCapability`. */
export function parseCapability(raw: string, now: number): Capability | null {
  if (raw.length > MAX_TOKEN) return null;
  const [prefix, id = "", chainB64 = "", ...rest] = raw.split(".");
  const kind = prefix === "hgcap1b" ? "bearer" : prefix === "hgcap1p" ? "pop" : null;
  if (!kind || rest.length !== (kind === "bearer" ? 1 : 2) || !TOKEN_ID.test(id)) return null;
  const chain = parseChain(chainB64);
  const sig = fromBase64url(rest.at(-1)!);
  if (!chain || sig?.length !== 64) return null;
  if (kind === "bearer") return { kind, id, chainB64, chain, sig };
  const ts = /^[0-9]{10,16}$/.test(rest[0]!) ? Number(rest[0]) : NaN;
  return Math.abs(now - ts) <= POP_SKEW_MS ? { kind, id, chainB64, chain, sig, ts } : null;
}

/** Which Shares a capability says it reaches, for the reads that start before its signatures are checked: one, or only those its token made. */
export interface Claims { slug: string | null; ownOnly: boolean }
export const claims = ({ chain }: Capability): Claims => ({
  slug: chain.find(({ body }) => body.slug !== undefined)?.body.slug ?? null,
  ownOnly: chain.some(({ body }) => body.role === "publisher"),
});

/** What one link leaves of the scope before it, or null when it asks for more. */
function narrow(parent: TokenScope, link: LinkBody, now: number): TokenScope | null {
  const role = link.role ?? parent.role;
  const shareSlug = link.slug ?? parent.shareSlug;
  const expiresAt = link.exp ?? parent.expiresAt;
  const maxExpiryDays = link.maxExpiryDays ?? parent.maxExpiryDays;
  if (RANK[role] > RANK[parent.role]) return null;
  if (parent.shareSlug !== null && shareSlug !== parent.shareSlug) return null;
  if (parent.expiresAt !== null && expiresAt! > parent.expiresAt) return null;
  if (expiresAt !== null && expiresAt <= now) return null;
  if (parent.maxExpiryDays !== null && maxExpiryDays! > parent.maxExpiryDays) return null;
  if (link.allowPublicWrite && !parent.allowPublicWrite) return null;
  // A step down from full gives up public writes unless the link says it keeps them.
  const allowPublicWrite = link.allowPublicWrite ?? (parent.allowPublicWrite && !(parent.role === "full" && role !== "full"));
  return { role, expiresAt, shareSlug, maxExpiryDays, allowPublicWrite, ownerTokenOnly: parent.ownerTokenOnly || role === "publisher" };
}

const MAX_CACHED_KEYS = 64;
const keyCache = new Map<string, Promise<CryptoKey | null>>();

function importVerifyKey(publicKey: string): Promise<CryptoKey | null> {
  const cached = keyCache.get(publicKey);
  if (cached) return cached;
  const raw = fromBase64url(publicKey);
  if (raw?.length !== 32) return Promise.resolve(null);
  const imported = crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]).catch(() => {
    keyCache.delete(publicKey);
    return null;
  });
  if (keyCache.size >= MAX_CACHED_KEYS) keyCache.delete(keyCache.keys().next().value!);
  keyCache.set(publicKey, imported);
  return imported;
}

async function signedBy(publicKey: string, sig: Uint8Array<ArrayBuffer>, message: string): Promise<boolean> {
  const key = await importVerifyKey(publicKey);
  return key !== null && crypto.subtle.verify({ name: "Ed25519" }, key, sig, ENC.encode(message));
}

/** What the capability allows, when each link is signed by the key before it and the request by the last; null otherwise. */
export async function verifyCapability(cap: Capability, rootKey: string | null, root: TokenScope, method: string, pathname: string, now: number): Promise<TokenScope | null> {
  let key = rootKey;
  let before = "root";
  let scope: TokenScope | null = root;
  const checks: [publicKey: string, sig: Uint8Array<ArrayBuffer>, message: string][] = [];
  for (const [i, link] of cap.chain.entries()) {
    if (!key) return null;
    scope = narrow(scope, link.body, now);
    if (!scope) return null;
    checks.push([key, link.sig, `htmlgate-link-v1\n${cap.id}\n${i}\n${before}\n${link.d}`]);
    key = link.body.pk;
    before = link.s;
  }
  if (!key || (scope.expiresAt !== null && scope.expiresAt <= now) || (scope.role === "slug_writer" && scope.shareSlug === null)) return null;
  const message = cap.kind === "pop"
    ? `htmlgate-pop-v1\n${cap.id}\n${cap.chainB64}\n${method.toUpperCase()}\n${pathname}\n${cap.ts}`
    : `htmlgate-bearer-v1\n${cap.id}\n${cap.chainB64}`;
  const [leaf, links] = await Promise.all([
    signedBy(key, cap.sig, message),
    Promise.all(checks.map(([pk, sig, msg]) => signedBy(pk, sig, msg))),
  ]);
  return leaf && links.every(Boolean) ? scope : null;
}

export async function mintCapabilityRoot(id: string): Promise<{ token: string; publicKey: string; digest: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { x, d } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as { x: string; d: string };
  return { token: `hgcap1d.${toBase64url(ENC.encode(JSON.stringify({ v: 1, id, sk: d, chain: [] })))}`, publicKey: x, digest: await sha256Hex(`ed25519:${x}`) };
}
