import { EMAIL } from "./ids";
import { isTicketKey } from "./ticket";

export interface Env {
  DB: D1Database;
  BODIES: R2Bucket;
  WRITE_LIMIT?: RateLimit;
  VIEW_LIMIT?: RateLimit;
  ACCESS_TEAM_URL?: string;
  ACCESS_AUD?: string;
  ACCESS_GUEST_AUD?: string;
  AUTHOR_EMAIL?: string;
  ALLOWLIST?: string;
  STORAGE_LIMIT_BYTES?: string;
  LANGUAGE?: string;
  TICKET_KEY?: string;
  EXPIRY_DAYS?: string;
}

export type Language = "en" | "pt-BR";

export interface Config {
  teamUrl: string;
  aud: string;
  guestAud?: string;
  author: string;
  allowlist: Set<string>;
  storageLimit: number;
  language: Language;
  ticketKey: string;
  expiryDays: number;
}

const DEFAULT_STORAGE_LIMIT = 5 * 1000 * 1000 * 1000;
const DEFAULT_EXPIRY_DAYS = 30;
const MAX_EXPIRY_DAYS = 3650;
const TEAM_URL = /^(https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+|http:\/\/(127\.0\.0\.1|localhost)(:[0-9]{1,5})?)$/i;

// The fold src/access.ts applies to a sign-in's email, ASCII letters only, so both sides spell an address alike.
const fold = (email: string) => email.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());

let cachedEnv: readonly [
  string | undefined, string | undefined, string | undefined, string | undefined,
  string | undefined, string | undefined, string | undefined, string | undefined,
  string | undefined,
] | undefined;
let cachedConfig: Config | null = null;

export function readConfig(env: Env): Config | null {
  if (
    cachedEnv !== undefined
    && env.ACCESS_TEAM_URL === cachedEnv[0]
    && env.ACCESS_AUD === cachedEnv[1]
    && env.AUTHOR_EMAIL === cachedEnv[2]
    && env.ALLOWLIST === cachedEnv[3]
    && env.STORAGE_LIMIT_BYTES === cachedEnv[4]
    && env.LANGUAGE === cachedEnv[5]
    && env.TICKET_KEY === cachedEnv[6]
    && env.EXPIRY_DAYS === cachedEnv[7]
    && env.ACCESS_GUEST_AUD === cachedEnv[8]
  ) {
    return cachedConfig;
  }
  const parsed = parseConfig(env);
  cachedEnv = [
    env.ACCESS_TEAM_URL, env.ACCESS_AUD, env.AUTHOR_EMAIL, env.ALLOWLIST,
    env.STORAGE_LIMIT_BYTES, env.LANGUAGE, env.TICKET_KEY, env.EXPIRY_DAYS, env.ACCESS_GUEST_AUD,
  ];
  cachedConfig = parsed;
  return parsed;
}

function parseConfig(env: Env): Config | null {
  const teamUrl = env.ACCESS_TEAM_URL?.trim().replace(/\/+$/, "");
  const aud = env.ACCESS_AUD?.trim();
  const author = env.AUTHOR_EMAIL === undefined ? undefined : fold(env.AUTHOR_EMAIL);
  if (!teamUrl || !TEAM_URL.test(teamUrl) || !URL.canParse(teamUrl) || !aud || !author || !EMAIL.test(author)) return null;
  const allowlist = new Set<string>([author]);
  for (const raw of (env.ALLOWLIST ?? "").split(",")) {
    const e = fold(raw);
    if (!e) continue;
    if (!EMAIL.test(e)) return null;
    allowlist.add(e);
  }
  const limit = env.STORAGE_LIMIT_BYTES ? Number(env.STORAGE_LIMIT_BYTES) : DEFAULT_STORAGE_LIMIT;
  if (!Number.isSafeInteger(limit) || limit <= 0) return null;
  const language = env.LANGUAGE ?? "en";
  if (language !== "en" && language !== "pt-BR") return null;
  const ticketKey = env.TICKET_KEY?.trim() ?? "";
  if (!isTicketKey(ticketKey)) return null;
  const rawDays = env.EXPIRY_DAYS?.trim();
  const expiryDays = rawDays ? Number(rawDays) : DEFAULT_EXPIRY_DAYS;
  if (!/^[0-9]+$/.test(rawDays ?? "0") || !Number.isSafeInteger(expiryDays) || expiryDays < 0 || expiryDays > MAX_EXPIRY_DAYS) return null;
  const guestAud = env.ACCESS_GUEST_AUD?.trim();
  if (guestAud === aud) return null;
  return { teamUrl, aud, guestAud: guestAud || undefined, author, allowlist, storageLimit: limit, language, ticketKey, expiryDays };
}
