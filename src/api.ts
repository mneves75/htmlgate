import { parseCapabilityHeader, verifyCapabilityChain, type TokenScope } from "./capability";
import type { Config, Env } from "./config";
import { fail, HttpError, json, noContent, readCapped, readCappedBytes, stream } from "./http";
import { EMAIL, POSITIVE, SLUG, TOKEN, TOKEN_ID, newSlug, sha256Hex } from "./ids";
import { shareVisibility } from "./share-visibility";
import { KEEP_VERSIONS, Store, type Body, type EffectiveToken, type Expiry, type ShareRow, type TokenLookup, type TokenRow, type VersionMetaRow } from "./store";
import type { ShareSettings } from "./share-settings";
import { encodeIndex, listIndex, readSite, SITE_LIMITS, SiteError, type SiteEntry } from "./zip";

export const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 500;
export const MAX_TAGS = 10;
export const TAG_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
export const MAX_TAG_VALUE = 256;
// JSON escaping can make a body up to six times longer (\u0001 for one byte), plus the other fields.
const MAX_REQUEST_BYTES = 6 * MAX_HTML_BYTES + 64 * 1024;
const MAX_FIELDS_BYTES = 64 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_EXPIRY_MS = 60 * 1000;
const MAX_EXPIRY_MS = 3650 * DAY_MS;

type Fields = { html?: string; title?: string; description?: string | null; metadata?: Record<string, string>; expires_at?: number | null };

type Prefetched = {
  settings?: ShareSettings | null;
  share?: ShareRow | null;
  list?: { total: number; rows: ShareRow[] };
  versions?: Awaited<ReturnType<Store["versions"]>>;
  version?: { shareFound: boolean; version: VersionMetaRow | null };
  tokens?: Awaited<ReturnType<Store["listTokens"]>>;
};

async function prefetchForRequest(
  store: Store,
  cfg: Config,
  lookup: TokenLookup,
  method: string,
  url: URL,
  parts: string[],
  now: number,
): Promise<{ token: TokenRow | null; prefetched: Prefetched }> {
  const [a, b, c, d] = parts;
  const prefetched: Prefetched = {};
  if (method === "GET" && a === "shares" && b === undefined) {
    const q = parseListQuery(url);
    if (q instanceof HttpError) return { token: await store.useToken(lookup, now), prefetched };
    const r = await store.useTokenWithShares(lookup, cfg.author, q, now);
    prefetched.list = { total: r.total, rows: r.rows };
    return { token: r.token, prefetched };
  }
  if (method === "GET" && a === "tokens" && b === undefined) {
    const r = await store.useTokenWithTokens(lookup, cfg.author, now);
    prefetched.tokens = r.tokens;
    return { token: r.token, prefetched };
  }
  if (a === "shares" && b !== undefined && SLUG.test(b)) {
    if (method === "GET" && c === "settings" && parts.length === 3) {
      const r = await store.useTokenWithSettings(lookup, cfg.author, b, now);
      prefetched.settings = r.settings;
      return { token: r.token, prefetched };
    }
    if ((method === "GET" || method === "PUT") && c === undefined) {
      const r = await store.useTokenWithShare(lookup, cfg.author, b, now);
      prefetched.share = r.share;
      return { token: r.token, prefetched };
    }
    if (method === "GET" && c === "versions" && d === undefined) {
      const r = await store.useTokenWithVersions(lookup, cfg.author, b, now);
      prefetched.share = r.share;
      prefetched.versions = r.versions;
      return { token: r.token, prefetched };
    }
    if (
      method === "GET" && c === "versions" && d !== undefined && POSITIVE.test(d)
      && (parts.length === 4 || (parts.length === 5 && parts[4] === "zip"))
    ) {
      const r = await store.useTokenWithVersionMeta(lookup, cfg.author, b, Number(d), now, parts.length === 4);
      prefetched.version = { shareFound: r.shareFound, version: r.version };
      return { token: r.token, prefetched };
    }
  }
  return { token: await store.useToken(lookup, now), prefetched };
}

export async function handleApi(req: Request, env: Env, ctx: ExecutionContext, cfg: Config, url: URL): Promise<Response> {
  const parts = url.pathname.split("/").slice(2);
  const method = req.method;

  if (parts.length === 1 && parts[0] === "onboard" && method === "GET") return onboard(url, cfg);

  const store = new Store(env.DB, env.BODIES);
  const now = Date.now();
  const auth = await parseAuth(req, now);
  if (!auth.ok) {
    return fail(401, "unauthorized", auth.message);
  }

  const { token, prefetched } = await prefetchForRequest(store, cfg, auth.lookup, method, url, parts, now);

  if (!token) return fail(401, "unauthorized", "Send a valid token as 'Authorization: Bearer hg_...'.");
  if (token.author !== cfg.author) return fail(401, "unauthorized", "This token belongs to no Author on this Instance.");

  const rootScope: TokenScope = {
    role: token.role,
    expiresAt: token.expires_at,
    shareSlug: token.share_slug,
    maxExpiryDays: token.max_expiry_days,
    allowPublicWrite: token.allow_public_write === 1,
  };
  let effectiveScope: TokenScope | null;
  if (auth.cap) {
    effectiveScope = await verifyCapabilityChain(auth.cap, token.public_key, rootScope, method, url.pathname, now);
    if (effectiveScope) {
      ctx.waitUntil(store.touchToken(token.id, now).catch(() => {}));
    }
  } else {
    if (token.public_key !== null || (rootScope.expiresAt !== null && rootScope.expiresAt <= now) || (rootScope.role === "slug_writer" && rootScope.shareSlug === null)) {
      effectiveScope = null;
    } else {
      effectiveScope = rootScope;
    }
  }
  if (!effectiveScope) return fail(401, "unauthorized", "This token is invalid or has expired.");

  const effectiveToken: EffectiveToken = {
    id: token.id,
    author: token.author,
    name: token.name,
    ...effectiveScope,
  };

  if (method === "GET") {
    try {
      return await route(req, store, cfg, effectiveToken, url, parts, prefetched);
    } catch (e) {
      if (e instanceof HttpError) return fail(e.status, e.code, e.message);
      throw e;
    }
  }

  let answer: Response | undefined;
  let error: unknown;
  try {
    if (!env.WRITE_LIMIT) answer = fail(503, "server_misconfigured", "This Instance is missing its write limit. The Operator must run setup.");
    else if (!(await env.WRITE_LIMIT.limit({ key: token.id })).success) answer = fail(429, "rate_limited", "Too many changes from this token. Wait a minute.", { "retry-after": "60" });
    else {
      try {
        answer = await route(req, store, cfg, effectiveToken, url, parts, prefetched);
      } finally {
        ctx.waitUntil(store.emptyTrash().catch((e) => console.error("trash", e)));
      }
    }
  } catch (e) {
    if (e instanceof HttpError) answer = fail(e.status, e.code, e.message);
    else error = e;
  }
  // Each write decides at commit whether its token is live. A write that did not land answers 401 if the token is now
  // revoked or expired, whatever else went wrong, so an invalid token learns nothing else; if that check fails, 503.
  if (answer?.ok !== true && answer?.status !== 401) {
    const dbLive = await store.tokenLive(token.id).catch(() => null);
    const live = dbLive === null ? null : dbLive && (effectiveToken.expiresAt === null || effectiveToken.expiresAt > Date.now());
    if (live === null) return fail(503, "busy", "The Instance could not check this token. Try again.");
    if (!live) return fail(401, "unauthorized", "This token was revoked.");
  }
  if (answer) return answer;
  throw error;
}

async function routeShareMember(
  req: Request,
  store: Store,
  cfg: Config,
  token: EffectiveToken,
  url: URL,
  slug: string,
  c: string | undefined,
  d: string | undefined,
  partCount: number,
  prefetched: Prefetched,
): Promise<Response> {
  if (token.role === "slug_writer" && slug !== token.shareSlug) throw notFound();
  const method = req.method;
  if (c === undefined) {
    if (method === "GET") {
      const share = prefetched.share !== undefined ? prefetched.share : await store.share(cfg.author, slug, token);
      if (!share) throw notFound();
      return shareJson(share, url);
    }
    if (method === "PUT") return await replace(req, store, cfg, token, slug, url, prefetched.share);
    if (method === "PATCH") return await patch(req, store, cfg, token, slug, url);
    if (method === "DELETE") {
      if (token.role !== "full") throw new HttpError(403, "forbidden", "Only full-role tokens can delete a Share.");
      return await remove(store, cfg, token, slug);
    }
    return fail(404, "not_found", "No such request. See /api/onboard.");
  }
  if (c === "settings" && partCount === 3) {
    if (method === "GET") {
      if (!prefetched.settings) throw notFound();
      return json(200, token.role === "full" ? prefetched.settings : { ...prefetched.settings, emails: [] });
    }
    if (method === "PATCH") {
      const fields = parseSettings(await readBody(req, true));
      if (token.role !== "full" && (fields.visibility !== undefined || fields.emails !== undefined)) {
        throw new HttpError(403, "forbidden", "Only full-role tokens can change Share visibility or recipient emails.");
      }
      const settings = await store.updateSettings(cfg.author, slug, fields, { kind: "token", id: token.id, token }, Date.now());
      if (!settings) throw notFound();
      return json(200, token.role === "full" ? settings : { ...settings, emails: [] });
    }
    return fail(404, "not_found", "No such request. See /api/onboard.");
  }
  if (c === "versions" && d === undefined && method === "GET") {
    let rows: Awaited<ReturnType<Store["versions"]>>;
    if (prefetched.share !== undefined && prefetched.versions !== undefined) {
      if (!prefetched.share) throw notFound();
      rows = prefetched.versions;
    } else {
      await mustShare(store, cfg, slug, token);
      rows = await store.versions(cfg.author, slug, token);
    }
    return json(200, { data: rows.map((v) => ({ n: v.n, kind: v.kind, size: v.size, created_at: v.created_at, token: { id: v.token_id, name: v.token_name } })) });
  }
  if (c === "versions" && d !== undefined && POSITIVE.test(d) && method === "GET") {
    const v = await versionMeta(store, cfg, slug, Number(d), prefetched.version, token);
    if (!v) return fail(404, "version_not_found", "That Version does not exist or is no longer kept.");
    const common = { n: v.n, kind: v.kind, size: v.size, created_at: v.created_at, token_id: v.token_id };
    if (v.kind === "site") return json(200, { ...common, files: listIndex(v.files ?? "{}") });
    const body = await store.body(v.body_key);
    if (body === null) {
      console.error("missing body", v.body_key);
      return fail(404, "version_not_found", "That Version does not exist or is no longer kept.");
    }
    return json(200, { ...common, html: body });
  }
  if (c === "visibility" && d === undefined && method === "POST") {
    if (token.role !== "full") throw new HttpError(403, "forbidden", "Only full-role tokens can change Share visibility.");
    return await visibility(req, store, cfg, token, slug, url);
  }
  return fail(404, "not_found", "No such request. See /api/onboard.");
}

async function routeShares(req: Request, store: Store, cfg: Config, token: EffectiveToken, url: URL, parts: string[], prefetched: Prefetched): Promise<Response> {
  const method = req.method;
  const [, b, c, d] = parts;
  if (b === undefined) {
    if (method === "GET") return await list(store, cfg, url, prefetched.list, token);
    if (method === "POST") {
      if (token.role === "slug_writer") throw new HttpError(403, "forbidden", "slug_writer tokens can only update their assigned Share.");
      return await create(req, store, cfg, token, url);
    }
  } else if (SLUG.test(b) && parts.length === 5 && c === "versions" && d !== undefined && POSITIVE.test(d) && parts[4] === "zip" && method === "GET") {
    return await zipOf(store, cfg, b, Number(d), prefetched.version, token);
  } else if (SLUG.test(b) && parts.length <= 4) {
    return await routeShareMember(req, store, cfg, token, url, b, c, d, parts.length, prefetched);
  } else if (parts.length === 2) {
    return fail(404, "not_found", "No such Share.");
  }
  return fail(404, "not_found", "No such request. See /api/onboard.");
}

async function routeTokens(method: string, store: Store, cfg: Config, token: EffectiveToken, b: string | undefined, c: string | undefined, prefetched: Prefetched): Promise<Response> {
  if (token.role !== "full") return fail(403, "forbidden", "Only full-role tokens can manage Instance tokens.");
  if (b === undefined && method === "GET") {
    return json(200, { data: prefetched.tokens ?? await store.listTokens(cfg.author) });
  }
  if (b !== undefined && TOKEN_ID.test(b) && c === undefined && method === "DELETE") {
    if (await store.revokeToken(cfg.author, b, Date.now(), token.id, undefined, token.expiresAt)) return noContent();
    throw new HttpError(404, "not_found", "No live token has that id.");
  }
  return fail(404, "not_found", "No such request. See /api/onboard.");
}

async function route(req: Request, store: Store, cfg: Config, token: EffectiveToken, url: URL, parts: string[], prefetched: Prefetched): Promise<Response> {
  if (parts[0] === "shares") return await routeShares(req, store, cfg, token, url, parts, prefetched);
  if (parts[0] === "tokens") return await routeTokens(req.method, store, cfg, token, parts[1], parts[2], prefetched);
  return fail(404, "not_found", "No such request. See /api/onboard.");
}

async function parseAuth(
  req: Request,
  now: number,
): Promise<{ ok: true; lookup: TokenLookup; cap?: ReturnType<typeof parseCapabilityHeader> & { ok: true } extends { value: infer V } ? V : never } | { ok: false; message: string }> {
  const m = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return { ok: false, message: "Send a valid token as 'Authorization: Bearer hg_...'." };
  const raw = m[1]!;
  if (TOKEN.test(raw)) return { ok: true, lookup: { kind: "digest", digest: await sha256Hex(raw) } };
  const cap = parseCapabilityHeader(raw, now);
  if (cap.ok) {
    return {
      ok: true,
      lookup: { kind: "id", id: cap.value.id, claimedRole: cap.value.minClaimedRole, claimedSlug: cap.value.minClaimedSlug },
      cap: cap.value,
    };
  }
  if (cap.delegatableRefused) {
    return { ok: false, message: "Refusing raw delegatable capability key on the wire; sign PoP (hgcap1p) or seal a bearer (hgcap1b)." };
  }
  return { ok: false, message: "Send a valid token as 'Authorization: Bearer hg_...'." };
}

function onboard(url: URL, cfg: Config): Response {
  const maxDays = cfg.maxExpiryDays;
  const expiryRule = maxDays !== undefined
    ? `A Share expires default_days after its latest publish, unless a Publisher sets expires_at: milliseconds since the epoch, 1 minute to ${maxDays} days ahead (never is refused on this Instance). A set date stays until changed, except PUT or PATCH to /api/shares/:slug without expires_at shortens any existing expiry beyond ${maxDays} days (or never) to the ceiling. `
    : "A Share expires default_days after its latest publish (never when 0), unless a Publisher sets expires_at: milliseconds since the epoch, 1 minute to 3650 days ahead, or null for never. A set date stays until changed. ";
  return json(200, {
    name: "htmlgate",
    api_url: url.origin,
    default_visibility: cfg.defaultVisibility,
    token_format: "hg_ followed by 40 letters and digits",
    capability_token_format: "hgcap1p.<id>.<chain>.<ts>.<sig> or hgcap1b.<id>.<chain>.<sig> (attenuated from hgcap1d)",
    auth: "Authorization: Bearer <token>. Tokens come from the Author's /tokens page or the Operator's `pnpm run token create`.",
    limits: {
      html_bytes: MAX_HTML_BYTES, title: MAX_TITLE, description: MAX_DESCRIPTION, tags: MAX_TAGS, versions_kept: KEEP_VERSIONS,
      site_zip_bytes: SITE_LIMITS.zipBytes, site_files: SITE_LIMITS.files, site_file_bytes: SITE_LIMITS.fileBytes,
      site_total_bytes: SITE_LIMITS.totalBytes, site_path_bytes: SITE_LIMITS.pathBytes,
    },
    expiry: {
      default_days: cfg.expiryDays,
      ...(maxDays !== undefined ? { max_days: maxDays } : {}),
      rule: expiryRule
        + "An expired Share answers 404 everywhere immediately. When scheduled cleanup is enabled, it deletes bodies in bounded hourly batches. "
        + "Backlog or failures can delay physical deletion. There is no guaranteed deletion deadline.",
    },
    requests: [
      `POST /api/shares {html, title, description?, metadata?, expires_at?} -> 201 Share (starts ${cfg.defaultVisibility})`,
      `POST /api/shares?title=&description=&metadata.<key>=&expires_at=<ms>${maxDays === undefined ? "|never" : ""} with Content-Type: application/zip -> 201 Share (a site)`,
      "GET /api/shares?page&pageSize&sortBy=updated_at|created_at&public=true|false&metadata.<key>=<value>",
      "GET /api/shares/:slug",
      "PUT /api/shares/:slug {html, title?, description?, metadata?, expires_at?} -> new Version",
      "PUT /api/shares/:slug?title=&... with Content-Type: application/zip -> new Version (a site)",
      "PATCH /api/shares/:slug {title?, description?, metadata?, expires_at?}",
      "DELETE /api/shares/:slug -> 204 (soft delete)",
      "POST /api/shares/:slug/visibility {public: true|false}",
      "GET /api/shares/:slug/versions",
      "GET /api/shares/:slug/versions/:n -> includes html (a page) or files (a site)",
      "GET /api/shares/:slug/versions/:n/zip -> a site's zip",
      "GET /api/tokens",
      "DELETE /api/tokens/:id -> 204",
    ],
    errors: '{"error": {"code": string, "message": string}}',
  });
}

function viewerUrl(url: URL, slug: string, isPublic: boolean) {
  return `${url.origin}/${isPublic ? "p" : "s"}/${slug}`;
}

function shareJson(d: ShareRow, url: URL, status = 200): Response {
  return json(status, shareObject(d, url));
}

function shareObject(d: ShareRow, url: URL) {
  return {
    slug: d.slug,
    title: d.title,
    description: d.description,
    url: viewerUrl(url, d.slug, d.public === 1),
    public: d.public === 1,
    visibility: shareVisibility(d),
    latest_version: d.latest_version,
    metadata: JSON.parse(d.tags),
    expires_at: d.expires_at,
    created_at: d.created_at,
    updated_at: d.updated_at,
    changed_by: { id: d.changed_by, name: d.changed_by_name },
    changed_at: d.changed_at,
  };
}

async function mustShare(store: Store, cfg: Config, slug: string, token?: Pick<EffectiveToken, "id" | "role" | "shareSlug">): Promise<ShareRow> {
  const d = await store.share(cfg.author, slug, token);
  if (!d) throw new HttpError(404, "not_found", "No such Share.");
  return d;
}

const MAX_JSON_DEPTH = 8;
const MAX_JSON_STRUCT = 1000;

export function checkJsonShape(raw: string): void {
  let depth = 0;
  let tokens = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === 92) escaped = true; // \
      else if (ch === 34) inString = false; // "
      continue;
    }
    if (ch === 34) {
      inString = true;
    } else if (ch === 123 || ch === 91) { // { or [
      depth++;
      tokens++;
      if (depth > MAX_JSON_DEPTH || tokens > MAX_JSON_STRUCT) {
        throw new HttpError(400, "invalid_json", "The JSON body is too deeply nested or complex.");
      }
    } else if (ch === 125 || ch === 93) { // } or ]
      depth--;
      tokens++;
      if (depth < 0 || tokens > MAX_JSON_STRUCT) {
        throw new HttpError(400, "invalid_json", "The body is not valid JSON.");
      }
    } else if (ch === 44 || ch === 58) { // , or :
      tokens++;
      if (tokens > MAX_JSON_STRUCT) {
        throw new HttpError(400, "invalid_json", "The JSON body is too deeply nested or complex.");
      }
    }
  }
}

async function readBody(req: Request, fieldsOnly = false): Promise<Record<string, unknown>> {
  const raw = await readCapped(req, fieldsOnly ? MAX_FIELDS_BYTES : MAX_REQUEST_BYTES);
  if (raw === null) {
    throw fieldsOnly
      ? new HttpError(413, "body_too_large", `This request is at most ${MAX_FIELDS_BYTES} bytes.`)
      : new HttpError(413, "html_too_large", `A Share is at most ${MAX_HTML_BYTES} bytes.`);
  }
  checkJsonShape(raw);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid_json", "The body is not valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "invalid_json", "The body must be a JSON object.");
  return body as Record<string, unknown>;
}

export function parseSettings(body: Record<string, unknown>): Partial<ShareSettings> {
  const keys = Object.keys(body);
  const invalid = () => new HttpError(400, "invalid_arg", "Send valid visibility, emails or tags.");
  if (keys.length === 0 || keys.some((key) => key !== "visibility" && key !== "emails" && key !== "tags")) throw invalid();
  const { visibility, emails, tags } = body;
  const settings: Partial<ShareSettings> = {};
  if (visibility !== undefined) {
    if (visibility !== "private" && visibility !== "restricted" && visibility !== "public" && visibility !== "gated") throw invalid();
    settings.visibility = visibility;
  }
  if (emails !== undefined) {
    if (!Array.isArray(emails) || emails.length > 100) throw invalid();
    const recipients = new Set<string>();
    for (const item of emails) {
      if (typeof item !== "string" || item.length > 254) throw invalid();
      const email = item.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase());
      if (!EMAIL.test(email) || /[\p{Cc}\p{Cf}]/u.test(email)) throw invalid();
      recipients.add(email);
    }
    settings.emails = [...recipients];
  }
  if (tags !== undefined) {
    settings.tags = parseFields({ metadata: tags }, ["metadata"]).metadata;
  }
  if (Object.keys(settings).length === 0) throw invalid();
  return settings;
}

async function readPublish(req: Request, url: URL, cfg: Pick<Config, "maxExpiryDays">): Promise<{ f: Fields; body: (Body & { size: number }) | undefined }> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/zip") {
    const f = parseFields(await readBody(req), ["html", "title", "description", "metadata", "expires_at"], cfg);
    return { f, body: f.html === undefined ? undefined : { body: f.html, kind: "page", files: null, size: f.size! } };
  }
  const zip = await readCappedBytes(req, SITE_LIMITS.zipBytes);
  if (zip === null) throw new HttpError(413, "site_too_large", `A site's zip is at most ${SITE_LIMITS.zipBytes} bytes.`);
  const f = parseFields(queryFields(url), ["title", "description", "metadata", "expires_at"], cfg);
  let entries: SiteEntry[];
  try {
    entries = await readSite(zip);
  } catch (e) {
    if (e instanceof SiteError) throw new HttpError(e.code === "site_too_large" ? 413 : 400, e.code, e.message);
    throw e;
  }
  return { f, body: { body: zip, kind: "site", files: encodeIndex(entries), size: zip.length } };
}

function queryFields(url: URL): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  const metadata: Record<string, string> = Object.create(null);
  for (const [k, v] of url.searchParams) {
    if (k === "html") throw new HttpError(400, "invalid_arg", "A zip publish carries its files in the zip, not html.");
    if (k.startsWith("metadata.")) metadata[k.slice("metadata.".length)] = v;
    else if (Object.hasOwn(out, k)) throw new HttpError(400, "invalid_arg", `'${k}' is given twice.`);
    else if (k === "expires_at") out.expires_at = v === "never" ? null : /^[0-9]{1,16}$/.test(v) ? Number(v) : v;
    else out[k] = v;
  }
  if (Object.keys(metadata).length) out.metadata = metadata;
  return out;
}

function effectiveExpiryPolicy(cfg: Config, token: Pick<EffectiveToken, "maxExpiryDays">): { expiryDays: number; maxExpiryDays?: number } {
  const maxExpiryDays = token.maxExpiryDays !== null
    ? (cfg.maxExpiryDays !== undefined ? Math.min(cfg.maxExpiryDays, token.maxExpiryDays) : token.maxExpiryDays)
    : cfg.maxExpiryDays;
  const expiryDays = maxExpiryDays !== undefined
    ? (cfg.expiryDays > 0 ? Math.min(cfg.expiryDays, maxExpiryDays) : maxExpiryDays)
    : cfg.expiryDays;
  return { expiryDays, ...(maxExpiryDays !== undefined ? { maxExpiryDays } : {}) };
}

function expiryOf(f: Fields, policy: { expiryDays: number; maxExpiryDays?: number }, now: number): Expiry {
  const maxAt = policy.maxExpiryDays !== undefined ? now + policy.maxExpiryDays * DAY_MS : undefined;
  if (f.expires_at !== undefined) return { at: f.expires_at, set: true, ...(maxAt !== undefined ? { maxAt } : {}) };
  return { at: policy.expiryDays > 0 ? now + policy.expiryDays * DAY_MS : null, set: false, ...(maxAt !== undefined ? { maxAt } : {}) };
}

const BAD_TITLE_CHARS = /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u;
const BAD_DESC_CHARS = /(?![\t\n\r\u200c\u200d])[\p{Cc}\p{Cf}]/u;

function rejectDisallowedKeys(body: Record<string, unknown>, allowed: (keyof Fields)[]): void {
  for (const key of Object.keys(body)) {
    if (key === "public") throw new HttpError(400, "invalid_arg", "Publishing never changes the gate. Use POST /api/shares/:slug/visibility.");
    if (key === "passcode") throw new HttpError(400, "invalid_arg", "htmlgate has no passcodes. Shares are gated; use POST /api/shares/:slug/visibility to make one public.");
    if (key === "html" && !allowed.includes("html")) throw new HttpError(400, "metadata_only_on_patch", "PATCH changes title, description, metadata and expires_at only. Use PUT for new HTML.");
    if (!(allowed as string[]).includes(key)) throw new HttpError(400, "invalid_arg", `Unknown field '${key}'.`);
  }
}

function parseMetadataField(m: unknown): Record<string, string> {
  if (typeof m !== "object" || m === null || Array.isArray(m)) throw new HttpError(400, "invalid_arg", "metadata must be an object of strings.");
  const entries = Object.entries(m);
  if (entries.length > MAX_TAGS) throw new HttpError(400, "invalid_arg", `metadata has at most ${MAX_TAGS} keys.`);
  for (const [k, v] of entries) {
    if (!TAG_KEY.test(k)) throw new HttpError(400, "invalid_arg", `metadata key '${k}' must be 1 to 64 letters, digits, '_', '.' or '-'.`);
    if (typeof v !== "string" || v.length > MAX_TAG_VALUE) throw new HttpError(400, "invalid_arg", `metadata value for '${k}' must be a string of at most ${MAX_TAG_VALUE} characters.`);
  }
  return m as Record<string, string>;
}

function parseExpiryField(at: unknown, cfg?: Pick<Config, "maxExpiryDays">): number | null {
  const now = Date.now();
  const maxDays = cfg?.maxExpiryDays;
  const maxMs = maxDays !== undefined ? maxDays * DAY_MS : MAX_EXPIRY_MS;
  const badNull = at === null && maxDays !== undefined;
  const badRange = at !== null && (typeof at !== "number" || !Number.isSafeInteger(at) || at < now + MIN_EXPIRY_MS || at > now + maxMs);
  if (badNull || badRange) {
    throw new HttpError(
      400,
      "invalid_expiry",
      maxDays !== undefined
        ? `expires_at is milliseconds since the epoch, from 1 minute to ${maxDays} days ahead; never is not allowed on this Instance.`
        : "expires_at is milliseconds since the epoch, from 1 minute to 3650 days ahead, or null for never.",
    );
  }
  return at;
}

function parseFields(body: Record<string, unknown>, allowed: (keyof Fields)[], cfg?: Pick<Config, "maxExpiryDays">): Fields & { size?: number } {
  rejectDisallowedKeys(body, allowed);
  const out: Fields & { size?: number } = {};
  if (body.html !== undefined) {
    if (typeof body.html !== "string") throw new HttpError(400, "invalid_arg", "html must be a string.");
    const size = new TextEncoder().encode(body.html).length;
    if (size > MAX_HTML_BYTES) throw new HttpError(413, "html_too_large", `A Share is at most ${MAX_HTML_BYTES} bytes; this one is ${size}.`);
    out.html = body.html;
    out.size = size;
  }
  if (body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.trim() === "") throw new HttpError(400, "title_required", "title must be a non-empty string.");
    if (body.title.length > MAX_TITLE) throw new HttpError(400, "title_too_long", `title is at most ${MAX_TITLE} characters.`);
    if (BAD_TITLE_CHARS.test(body.title)) throw new HttpError(400, "invalid_arg", "title cannot contain control or formatting characters.");
    out.title = body.title;
  }
  if (body.description === null) {
    out.description = null;
  } else if (body.description !== undefined) {
    if (typeof body.description !== "string") throw new HttpError(400, "invalid_arg", "description must be a string.");
    if (body.description.length > MAX_DESCRIPTION) throw new HttpError(400, "description_too_long", `description is at most ${MAX_DESCRIPTION} characters.`);
    if (BAD_DESC_CHARS.test(body.description)) throw new HttpError(400, "invalid_arg", "description cannot contain control or formatting characters.");
    out.description = body.description;
  }
  if (body.metadata !== undefined) out.metadata = parseMetadataField(body.metadata);
  if (body.expires_at !== undefined) out.expires_at = parseExpiryField(body.expires_at, cfg);
  return out;
}

const notFound = () => new HttpError(404, "not_found", "No such Share.");

/** Why a write that passed its checks changed nothing: its token was revoked while the request ran, or `otherwise`. */
const noRoom = () =>
  new HttpError(507, "quota_exceeded", "This Instance has no room left for Shares. Deleted Shares count until they expire: tell the Operator.");

async function create(req: Request, store: Store, cfg: Config, token: EffectiveToken, url: URL) {
  const policy = effectiveExpiryPolicy(cfg, token);
  const { f, body } = await readPublish(req, url, policy);
  if (body === undefined) throw new HttpError(400, "html_required", "html is required.");
  if (f.title === undefined) throw new HttpError(400, "title_required", "title is required.");
  const slug = newSlug();
  const now = Date.now();
  const tags = JSON.stringify(f.metadata ?? {});
  const expiry = expiryOf(f, policy, now);
  const readScope = cfg.defaultVisibility === "private" ? "private" : null;
  const created = await store.createShare({
    ...body, slug, author: cfg.author, title: f.title, description: f.description ?? null, tags,
    tokenId: token.id, now, limit: cfg.storageLimit, expiry, readScope, tokenExpiresAt: token.expiresAt, role: token.role,
  });
  if (created === "full") throw noRoom();
  if (created === "gone") throw new HttpError(503, "busy", "The upload took too long. Try again.");
  return shareJson({
    slug, author: cfg.author, title: f.title, description: f.description ?? null, tags, public: 0, read_scope: readScope,
    latest_version: 1, created_at: now, updated_at: now, changed_by: token.id, changed_by_name: token.name,
    changed_at: now, expires_at: expiry.at,
  }, url, 201);
}

async function replace(req: Request, store: Store, cfg: Config, token: EffectiveToken, slug: string, url: URL, existing?: ShareRow | null) {
  const current = existing !== undefined ? existing : await store.share(cfg.author, slug, token);
  if (!current) throw notFound();
  if (current.public === 1 && !token.allowPublicWrite) {
    throw new HttpError(403, "forbidden", "This token cannot publish new versions to a Public Share.");
  }
  const policy = effectiveExpiryPolicy(cfg, token);
  const { f, body } = await readPublish(req, url, policy);
  if (body === undefined) throw new HttpError(400, "html_required", "PUT needs html or a zip. Use PATCH to change only fields.");
  const now = Date.now();
  const out: { share?: ShareRow } = {};
  const added = await store.addVersion({
    ...body, author: cfg.author, slug,
    title: f.title,
    description: f.description,
    tags: f.metadata !== undefined ? JSON.stringify(f.metadata) : undefined,
    tokenId: token.id, now, limit: cfg.storageLimit, expiry: expiryOf(f, policy, now), out, token,
  });
  if (added === "full") throw noRoom();
  if (added === "gone") {
    const after = await store.share(cfg.author, slug, token);
    if (!after) throw notFound();
    if (after.public === 1 && !token.allowPublicWrite) {
      throw new HttpError(403, "forbidden", "This token cannot publish new versions to a Public Share.");
    }
    throw new HttpError(503, "busy", "The upload took too long. Try again.");
  }
  return shareJson(out.share ?? await mustShare(store, cfg, slug, token), url);
}

async function patch(req: Request, store: Store, cfg: Config, token: EffectiveToken, slug: string, url: URL) {
  const policy = effectiveExpiryPolicy(cfg, token);
  const f = parseFields(await readBody(req, true), ["title", "description", "metadata", "expires_at"], policy);
  if (Object.keys(f).length === 0) throw new HttpError(400, "invalid_arg", "PATCH needs title, description, metadata or expires_at.");
  const out: { share?: ShareRow; tokenName: string } = { tokenName: token.name };
  const now = Date.now();
  const maxExpiryAt = policy.maxExpiryDays !== undefined ? now + policy.maxExpiryDays * DAY_MS : undefined;
  const changed = await store.updateFields(cfg.author, slug, {
    title: f.title, description: f.description,
    tags: f.metadata !== undefined ? JSON.stringify(f.metadata) : undefined,
    expiresAt: f.expires_at,
    ...(maxExpiryAt !== undefined ? { maxExpiryAt } : {}),
  }, token.id, now, out, token);
  if (!changed) throw notFound();
  return shareJson(out.share ?? await mustShare(store, cfg, slug, token), url);
}

async function versionMeta(
  store: Store,
  cfg: Config,
  slug: string,
  n: number,
  prefetched?: { shareFound: boolean; version: VersionMetaRow | null },
  token?: Pick<EffectiveToken, "id" | "role" | "shareSlug">,
): Promise<VersionMetaRow | null> {
  if (prefetched !== undefined) {
    if (!prefetched.shareFound) throw notFound();
    return prefetched.version;
  }
  await mustShare(store, cfg, slug, token);
  return store.versionMeta(cfg.author, slug, n, token);
}

async function zipOf(
  store: Store,
  cfg: Config,
  slug: string,
  n: number,
  prefetched?: { shareFound: boolean; version: VersionMetaRow | null },
  token?: Pick<EffectiveToken, "id" | "role" | "shareSlug">,
) {
  if (token?.role === "slug_writer" && slug !== token.shareSlug) throw notFound();
  const v = await versionMeta(store, cfg, slug, n, prefetched, token);
  if (!v || v.kind !== "site") return fail(404, "version_not_found", "That Version does not exist, is no longer kept, or is a page.");
  const body = await store.bodyStream(v.body_key);
  if (!body) console.error("missing body", v.body_key);
  if (!body) return fail(404, "version_not_found", "That Version's zip is gone.");
  return stream(body, "application/zip", {
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "content-disposition": `attachment; filename="${slug}-v${n}.zip"`,
  });
}

async function remove(store: Store, cfg: Config, token: EffectiveToken, slug: string) {
  if (!(await store.deleteShare(cfg.author, slug, token.id, Date.now(), token.expiresAt))) throw notFound();
  return noContent();
}

async function visibility(req: Request, store: Store, cfg: Config, token: EffectiveToken, slug: string, url: URL) {
  const body = await readBody(req, true);
  if (Object.keys(body).length !== 1 || typeof body.public !== "boolean") {
    throw new HttpError(400, "invalid_arg", "Send exactly {\"public\": true} or {\"public\": false}.");
  }
  const out: { share?: ShareRow; tokenName: string } = { tokenName: token.name };
  if (!(await store.setPublic(cfg.author, slug, body.public, token.id, Date.now(), out, token.expiresAt))) throw notFound();
  return shareJson(out.share ?? await mustShare(store, cfg, slug, token), url);
}

type ListQuery = { tags: [string, string][]; public?: boolean; sort: "updated_at" | "created_at"; page: number; pageSize: number };

function parseListQuery(url: URL): ListQuery | HttpError {
  const p = url.searchParams;
  const rawPage = p.get("page") ?? "1";
  const rawSize = p.get("pageSize") ?? "50";
  const sort = p.get("sortBy") ?? "updated_at";
  if (!POSITIVE.test(rawPage)) return new HttpError(400, "invalid_arg", "page must be a whole number from 1.");
  if (!POSITIVE.test(rawSize) || Number(rawSize) > 200) return new HttpError(400, "invalid_arg", "pageSize must be from 1 to 200.");
  const page = Number(rawPage);
  const pageSize = Number(rawSize);
  if (sort !== "updated_at" && sort !== "created_at") return new HttpError(400, "invalid_arg", "sortBy must be updated_at or created_at.");
  const tags: [string, string][] = [];
  for (const [k, v] of p) {
    if (!k.startsWith("metadata.")) continue;
    const key = k.slice("metadata.".length);
    if (!TAG_KEY.test(key)) return new HttpError(400, "invalid_arg", `metadata key '${key}' is not valid.`);
    tags.push([key, v]);
  }
  if (tags.length > MAX_TAGS) return new HttpError(400, "invalid_arg", `Filter on at most ${MAX_TAGS} keys.`);
  const pub = p.get("public");
  if (pub !== null && pub !== "true" && pub !== "false") return new HttpError(400, "invalid_arg", "public must be true or false.");
  return { tags, public: pub === null ? undefined : pub === "true", sort, page, pageSize };
}

async function list(
  store: Store,
  cfg: Config,
  url: URL,
  prefetched?: { total: number; rows: ShareRow[] },
  token?: Pick<EffectiveToken, "id" | "role" | "shareSlug">,
) {
  const q = parseListQuery(url);
  if (q instanceof HttpError) throw q;
  const { total, rows } = prefetched ?? await store.listShares(cfg.author, q, token);
  const data = rows.map((r) => shareObject(r, url));
  return json(200, { data, pagination: { page: q.page, page_size: q.pageSize, total, total_pages: Math.max(1, Math.ceil(total / q.pageSize)) } });
}
