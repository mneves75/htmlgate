// Narrows a token without asking the Instance, and signs each request with one, so that the token itself is never sent.
// The Instance checks every link: src/capability.ts has the format.
import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { CliError } from "./errors.ts";

interface Caveats {
  role?: "full" | "publisher" | "slug_writer" | undefined;
  slug?: string | undefined;
  exp?: number | undefined;
  maxExpiryDays?: number | undefined;
  allowPublicWrite?: boolean | undefined;
}
interface Link { d: string; s: string }
interface Delegatable { v: 1; id: string; sk: string; chain: Link[] }

const TOKEN_ID = /^[0-9a-f]{12}$/;
const SLUG = /^[A-Za-z0-9]{12}$/;
const MAX_TOKEN = 4096;
const MAX_LINKS = 4;
/** What PKCS #8 puts before the 32 bytes of an Ed25519 key: which algorithm it is for, and how long it is. */
const PKCS8 = Buffer.from("MC4CAQAwBQYDK2VwBCIEIA==", "base64");

const encode = (data: string | Uint8Array) => Buffer.from(data).toString("base64url");
/** The bytes of a base64url part, or null when it is not exactly what encoding them gives. */
function decode(part: unknown): Buffer | null {
  const bytes = Buffer.from(String(part), "base64url");
  return bytes.length && encode(bytes) === part ? bytes : null;
}
function json(part: unknown): unknown {
  try {
    return JSON.parse(String(decode(part)));
  } catch {
    return null;
  }
}

const isChain = (chain: unknown): chain is Link[] =>
  Array.isArray(chain) && chain.length <= MAX_LINKS && chain.every((link: Partial<Link> | null) => decode(link?.d) && decode(link?.s)?.length === 64);

function delegatable(token: string): Delegatable | null {
  if (token.length > MAX_TOKEN || !token.startsWith("hgcap1d.")) return null;
  const { v, id, sk, chain } = (json(token.slice("hgcap1d.".length)) ?? {}) as Partial<Delegatable>;
  return v === 1 && typeof id === "string" && TOKEN_ID.test(id) && sk && decode(sk)?.length === 32 && isChain(chain) ? { v, id, sk, chain } : null;
}

export function isValidCapabilityToken(token: string): boolean {
  const [kind, id = "", chain, seal, ...rest] = token.split(".");
  if (kind !== "hgcap1b") return delegatable(token) !== null;
  return token.length <= MAX_TOKEN && !rest.length && TOKEN_ID.test(id) && isChain(json(chain)) && decode(seal)?.length === 64;
}

function privateKeyOf(key: string): KeyObject {
  return createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(key, "base64url")]), format: "der", type: "pkcs8" });
}

function signed(key: string | KeyObject, ...lines: (string | number)[]): string {
  const privateKey = typeof key === "string" ? privateKeyOf(key) : key;
  return encode(sign(null, Buffer.from(lines.join("\n")), privateKey));
}

let cachedPop: { token: string; id: string; chain: string; key: KeyObject } | undefined;

/** What a request carries: this token's signature of that one request, good for a few minutes, or a token that cannot sign as it is. */
export function sealCapabilityPop(token: string, method: string, pathname: string, now = Date.now()): string {
  let prepared = cachedPop?.token === token ? cachedPop : undefined;
  if (!prepared) {
    const held = delegatable(token);
    if (!held) return token;
    prepared = cachedPop = { token, id: held.id, chain: encode(JSON.stringify(held.chain)), key: privateKeyOf(held.sk) };
  }
  return `hgcap1p.${prepared.id}.${prepared.chain}.${now}.${signed(prepared.key, "htmlgate-pop-v1", prepared.id, prepared.chain, method, pathname, now)}`;
}

export function attenuateCapability(parent: string, { bearer = false, ...caveats }: Caveats & { bearer?: boolean }): string {
  const held = delegatable(parent);
  if (!held) throw new CliError("invalid_token", "Only delegatable hgcap1d capability tokens can be attenuated.");
  const { id, chain } = held;
  if (chain.length >= MAX_LINKS) throw new CliError("invalid_arg", `Capability delegation depth limit (${MAX_LINKS}) reached.`);
  if (caveats.slug !== undefined && !SLUG.test(caveats.slug)) throw new CliError("invalid_slug", `"${caveats.slug}" is not a valid 12-character Share slug.`);
  // Further down the chain, a link before this one may have named the Share.
  if (caveats.role === "slug_writer" && caveats.slug === undefined && !chain.length) throw new CliError("invalid_arg", "--role slug_writer requires --slug <slug>.");
  const { x: pk, d: sk } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" }) as { x: string; d: string };
  const d = encode(JSON.stringify({ pk, ...caveats }));
  const next = [...chain, { d, s: signed(held.sk, "htmlgate-link-v1", id, chain.length, chain.at(-1)?.s ?? "root", d) }];
  const links = encode(JSON.stringify(next));
  const token = bearer
    ? `hgcap1b.${id}.${links}.${signed(sk, "htmlgate-bearer-v1", id, links)}`
    : `hgcap1d.${encode(JSON.stringify({ v: 1, id, sk, chain: next }))}`;
  if (token.length > MAX_TOKEN) throw new CliError("invalid_arg", "Attenuated capability exceeds maximum size.");
  return token;
}
