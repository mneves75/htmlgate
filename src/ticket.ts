import { EMAIL } from "./email.ts";
import { fromBase64url, SLUG, toBase64url } from "./ids.ts";

export const TICKET_TTL_MS = 60 * 60 * 1000;

export interface Ticket {
  slug: string;
  n: number;
  email: string;
  exp: number;
}

const MAX_SEALED = 1536;
const ENC = new TextEncoder();
const DEC = new TextDecoder();
const aad = (aud: string) => ENC.encode(`htmlgate ticket 1 ${aud}`);
let imported: { raw: string; key: Promise<CryptoKey> } | undefined;

const keyBytes = (raw: string) => {
  const bytes = fromBase64url(raw);
  return bytes?.length === 32 ? bytes : null;
};
export const isTicketKey = (raw: string): boolean => keyBytes(raw) !== null;

export async function importTicketKey(raw: string): Promise<CryptoKey | null> {
  if (imported?.raw !== raw) {
    const bytes = keyBytes(raw);
    if (!bytes) return null;
    imported = { raw, key: crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]) };
  }
  return imported.key;
}

export async function sealTicket(key: CryptoKey, aud: string, t: Ticket): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = ENC.encode(JSON.stringify([t.slug, t.n, t.email, t.exp]));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(aud) }, key, plain));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return toBase64url(out);
}

export async function openTicket(key: CryptoKey, aud: string, sealed: string): Promise<Ticket | null> {
  const bytes = sealed.length > MAX_SEALED ? null : fromBase64url(sealed);
  if (!bytes || bytes.length < 12 + 16) return null;
  let v: unknown;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: aad(aud) }, key, bytes.subarray(12));
    v = JSON.parse(DEC.decode(plain));
  } catch {
    return null;
  }
  if (!Array.isArray(v) || v.length !== 4) return null;
  const [slug, n, email, exp] = v as unknown[];
  if (typeof slug !== "string" || !SLUG.test(slug) || typeof email !== "string" || !EMAIL.test(email)) return null;
  if (!Number.isSafeInteger(n) || (n as number) < 1 || !Number.isSafeInteger(exp) || (exp as number) <= 0) return null;
  return { slug, n: n as number, email, exp: exp as number };
}
