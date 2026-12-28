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
  MAX_EXPIRY_DAYS?: string;
  DEFAULT_VISIBILITY?: string;
  BODY_CACHE_ENABLED?: string;
  CONTENT_DOMAIN?: string;
  PRIMARY_DOMAIN?: string;
}

export type Language = "en" | "pt-BR";
export type DefaultVisibility = "gated" | "private";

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
  maxExpiryDays?: number;
  defaultVisibility: DefaultVisibility;
  bodyCacheEnabled?: boolean;
  contentDomain?: string;
  primaryDomain?: string;
}

const DEFAULT_STORAGE_LIMIT = 5 * 1000 * 1000 * 1000;
const DEFAULT_EXPIRY_DAYS = 30;
const MAX_EXPIRY_DAYS = 3650;
const TEAM_URL = /^(https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+|http:\/\/(127\.0\.0\.1|localhost)(:[0-9]{1,5})?)$/i;
const HOSTNAME = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// The fold src/access.ts applies to a sign-in's email, ASCII letters only, so both sides spell an address alike.
const fold = (email: string) => email.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());

let cachedEnv: readonly [
  string | undefined, string | undefined, string | undefined, string | undefined,
  string | undefined, string | undefined, string | undefined, string | undefined,
  string | undefined, string | undefined, string | undefined,
  string | undefined, string | undefined, string | undefined,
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
    && env.MAX_EXPIRY_DAYS === cachedEnv[9]
    && env.DEFAULT_VISIBILITY === cachedEnv[10]
    && env.BODY_CACHE_ENABLED === cachedEnv[11]
    && env.CONTENT_DOMAIN === cachedEnv[12]
    && env.PRIMARY_DOMAIN === cachedEnv[13]
  ) {
    return cachedConfig;
  }
  const parsed = parseConfig(env);
  cachedEnv = [
    env.ACCESS_TEAM_URL, env.ACCESS_AUD, env.AUTHOR_EMAIL, env.ALLOWLIST,
    env.STORAGE_LIMIT_BYTES, env.LANGUAGE, env.TICKET_KEY, env.EXPIRY_DAYS, env.ACCESS_GUEST_AUD,
    env.MAX_EXPIRY_DAYS, env.DEFAULT_VISIBILITY,
    env.BODY_CACHE_ENABLED, env.CONTENT_DOMAIN, env.PRIMARY_DOMAIN,
  ];
  cachedConfig = parsed;
  return parsed;
}

function validHost(raw: string | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  const h = raw.trim().toLowerCase();
  if (!h || h.length > 253 || !HOSTNAME.test(h)) return null;
  return h;
}

function parseAllowlist(author: string, rawList: string | undefined): Set<string> | null {
  const allowlist = new Set<string>([author]);
  for (const raw of (rawList ?? "").split(",")) {
    const e = fold(raw);
    if (!e) continue;
    if (!EMAIL.test(e)) return null;
    allowlist.add(e);
  }
  return allowlist;
}

function parseExpiry(env: Env): { expiryDays: number; maxExpiryDays?: number } | null {
  let maxExpiryDays: number | undefined;
  if (env.MAX_EXPIRY_DAYS !== undefined) {
    const rawMax = env.MAX_EXPIRY_DAYS.trim();
    if (!/^[1-9][0-9]*$/.test(rawMax)) return null;
    maxExpiryDays = Number(rawMax);
    if (!Number.isSafeInteger(maxExpiryDays) || maxExpiryDays > MAX_EXPIRY_DAYS) return null;
  }
  const rawDays = env.EXPIRY_DAYS?.trim();
  const fallback = maxExpiryDays !== undefined ? Math.min(DEFAULT_EXPIRY_DAYS, maxExpiryDays) : DEFAULT_EXPIRY_DAYS;
  const expiryDays = rawDays ? Number(rawDays) : fallback;
  if (!/^[0-9]+$/.test(rawDays ?? "0") || !Number.isSafeInteger(expiryDays) || expiryDays < 0 || expiryDays > MAX_EXPIRY_DAYS) return null;
  if (maxExpiryDays !== undefined && (expiryDays === 0 || expiryDays > maxExpiryDays)) return null;
  return { expiryDays, ...(maxExpiryDays !== undefined ? { maxExpiryDays } : {}) };
}

function parseDomains(env: Env): { contentDomain?: string; primaryDomain?: string } | null {
  const contentDomain = validHost(env.CONTENT_DOMAIN);
  const primaryDomain = validHost(env.PRIMARY_DOMAIN);
  if (contentDomain === null || primaryDomain === null) return null;
  if (contentDomain !== undefined && (primaryDomain === undefined || contentDomain === primaryDomain)) return null;
  return { ...(contentDomain !== undefined ? { contentDomain } : {}), ...(primaryDomain !== undefined ? { primaryDomain } : {}) };
}

function parseConfig(env: Env): Config | null {
  const teamUrl = env.ACCESS_TEAM_URL?.trim().replace(/\/+$/, "");
  const aud = env.ACCESS_AUD?.trim();
  const author = env.AUTHOR_EMAIL === undefined ? undefined : fold(env.AUTHOR_EMAIL);
  if (!teamUrl || !TEAM_URL.test(teamUrl) || !URL.canParse(teamUrl) || !aud || !author || !EMAIL.test(author)) return null;
  const allowlist = parseAllowlist(author, env.ALLOWLIST);
  const limit = env.STORAGE_LIMIT_BYTES ? Number(env.STORAGE_LIMIT_BYTES) : DEFAULT_STORAGE_LIMIT;
  const language = env.LANGUAGE ?? "en";
  if (language !== "en" && language !== "pt-BR") return null;
  const ticketKey = env.TICKET_KEY?.trim() ?? "";
  if (!isTicketKey(ticketKey)) return null;
  const expiry = parseExpiry(env);
  if (!allowlist || !Number.isSafeInteger(limit) || limit <= 0 || !expiry) return null;
  let defaultVisibility: DefaultVisibility = "gated";
  if (env.DEFAULT_VISIBILITY !== undefined) {
    const rawDefaultVis = env.DEFAULT_VISIBILITY.trim();
    if (rawDefaultVis !== "gated" && rawDefaultVis !== "private") return null;
    defaultVisibility = rawDefaultVis;
  }
  const rawCache = env.BODY_CACHE_ENABLED?.trim();
  if (rawCache !== undefined && rawCache !== "0" && rawCache !== "1") return null;
  const domains = parseDomains(env);
  const guestAud = env.ACCESS_GUEST_AUD?.trim();
  if (!domains) return null;
  if (guestAud === aud) return null;
  return {
    teamUrl, aud, guestAud: guestAud || undefined, author, allowlist, storageLimit: limit, language, ticketKey,
    ...expiry, defaultVisibility, bodyCacheEnabled: rawCache === "1", ...domains,
  };
}
