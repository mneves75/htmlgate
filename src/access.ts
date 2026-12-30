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

/**
 * The signed-in person on the Allowlist and when Access issued their sign-in (ms; 0 without an iat), or null.
 * Only a verified Cf-Access-Jwt-Assertion counts. ctx.access, cookies and unverified headers can all be
 * present without a sign-in on Access's public paths (issue #18), so none of them is read.
 */
export async function person(req: Request, cfg: Config): Promise<Person | null> {
  const signed = await signedPerson(req, cfg, cfg.aud);
  return signed && cfg.allowlist.has(signed.email) ? signed : null;
}

export async function guest(req: Request, cfg: Config): Promise<Person | null> {
  return cfg.guestAud ? signedPerson(req, cfg, cfg.guestAud) : null;
}

async function signedPerson(req: Request, cfg: Config, audience: string): Promise<Person | null> {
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
    return email ? { email, issuedAt: Number.isFinite(issuedAt) && issuedAt > 0 ? issuedAt : 0 } : null;
  } catch (e) {
    const code = String((e as { code?: unknown } | null)?.code ?? "");
    if (!CALLER_CAUSED.test(code)) {
      console.error("access", code || (e instanceof Error ? e.name : "error"), e instanceof Error ? e.message : "", "Nobody can sign in until the team's keys can be read.");
    }
    return null;
  }
}
