const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const MAX_UNBIASED_BYTE = 256 - (256 % ALPHABET.length);
const ENC = new TextEncoder();

function randomAlnum(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < MAX_UNBIASED_BYTE && out.length < length) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return out;
}

export function randomHex(bytes: number): string {
  return crypto.getRandomValues(new Uint8Array(bytes)).toHex();
}

export const toBase64url = (bytes: Uint8Array): string => bytes.toBase64({ alphabet: "base64url", omitPadding: true });

/** The bytes, or null unless `s` is the one way to write them: no padding, no spaces, no stray bits at the end. */
export function fromBase64url(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bytes = Uint8Array.fromBase64(s, { alphabet: "base64url" });
    return toBase64url(bytes) === s ? bytes : null;
  } catch {
    return null;
  }
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf)).toHex();
}

export async function sha256Hex(value: string): Promise<string> {
  return sha256HexBytes(ENC.encode(value));
}

export const SLUG = /^[A-Za-z0-9]{12}$/;
export const EMAIL = /^[^\s@,]+@[^\s@,]+$/;
export const TOKEN_ID = /^[0-9a-f]{12}$/;
export const SHA256 = /^[0-9a-f]{64}$/;
export const PUBLISH_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const POSITIVE = /^[1-9][0-9]{0,8}$/;
export const TOKEN = /^hg_[A-Za-z0-9]{40}$/;
export const newSlug = () => randomAlnum(12);
export const newToken = () => "hg_" + randomAlnum(40);
