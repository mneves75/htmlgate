import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Config } from "./config.ts";
import { foldEmail, type Email } from "./email.ts";

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keys(teamUrl: string) {
  let set = keySets.get(teamUrl);
  if (!set) {
    set = createRemoteJWKSet(new URL(`${teamUrl}/cdn-cgi/access/certs`));
    keySets.set(teamUrl, set);
  }
  return set;
}

const CALLER_CAUSED = /^ERR_(JWT_|JWS_|JOSE_ALG_NOT_ALLOWED$|JOSE_NOT_SUPPORTED$|JWKS_NO_MATCHING_KEY$|JWKS_MULTIPLE_MATCHING_KEYS$)/;

const MAX_JWT_BYTES = 8192;

type Person = { email: Email; issuedAt: number };
type Verified = Person & { aud: string | string[] | undefined };

const matchesAud = (aud: string | string[] | undefined, expected: string) =>
  Array.isArray(aud) ? aud.includes(expected) : aud === expected;

/**
 * The signed-in person on the Allowlist and when Access issued their sign-in (ms; 0 without an iat), or null.
 * Only a verified Cf-Access-Jwt-Assertion counts. ctx.access, cookies and unverified headers can all be
 * present without a sign-in on Access's public paths (issue #18), so none of them is read.
 */
export async function person(req: Request, cfg: Config): Promise<Person | null> {
  const signed = await signedPerson(req, cfg, cfg.aud);
  return signed && cfg.allowlist.has(signed.email) ? signed : null;
}

/**
 * Verifies a reader of a Share once against both the Allowlist gate and the guests' gate when guests are enabled.
 * `own` is true only when the token carries the Instance's own audience and the reader is on the Allowlist.
 */
export async function viewer(req: Request, cfg: Config): Promise<(Person & { own: boolean }) | null> {
  if (!cfg.guestAud) {
    const signed = await person(req, cfg);
    return signed && { ...signed, own: true };
  }
  const signed = await signedPerson(req, cfg, [cfg.aud, cfg.guestAud]);
  if (!signed) return null;
  if (matchesAud(signed.aud, cfg.aud) && cfg.allowlist.has(signed.email)) return { email: signed.email, issuedAt: signed.issuedAt, own: true };
  if (matchesAud(signed.aud, cfg.guestAud)) return { email: signed.email, issuedAt: signed.issuedAt, own: false };
  return null;
}

async function signedPerson(req: Request, cfg: Config, audience: string | string[]): Promise<Verified | null> {
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token || token.length > MAX_JWT_BYTES) return null;
  try {
    const { payload } = await jwtVerify(token, keys(cfg.teamUrl), {
      issuer: cfg.teamUrl,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "email"],
    });
    if (payload.type !== undefined && payload.type !== "app") return null;
    const email = typeof payload.email === "string" ? foldEmail(payload.email) : null;
    // jose has checked that iat, when present, is a number. Without one the sign-in counts as issued at 0, the oldest.
    const issuedAt = typeof payload.iat === "number" ? payload.iat * 1000 : 0;
    return email ? { email, issuedAt: Number.isFinite(issuedAt) && issuedAt > 0 ? issuedAt : 0, aud: payload.aud } : null;
  } catch (e) {
    const code = String((e as { code?: unknown } | null)?.code ?? "");
    if (!CALLER_CAUSED.test(code)) {
      console.error("access", code || (e instanceof Error ? e.name : "error"), e instanceof Error ? e.message : "", "Nobody can sign in until the team's keys can be read.");
    }
    return null;
  }
}
