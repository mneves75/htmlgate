import { purgeShareCache } from "./cache";
import { parseCapabilityHeader, verifyCapabilityChain, type ParsedCapabilityHeader, type TokenScope } from "./capability";
import type { Config, Env } from "./config";
import { foldEmail } from "./email";
import { contentTypeFor, fail, HttpError, json, noContent, readCapped, readCappedBytes, readStreamBytes, readStreamText, stream } from "./http";
import { EMAIL, POSITIVE, PUBLISH_KEY, SHA256, SLUG, TOKEN, TOKEN_ID, newSlug, sha256Hex, sha256HexBytes } from "./ids";
import { shareVisibility } from "./share-visibility";
import { KEEP_VERSIONS, Store, type Body, type EffectiveToken, type Expiry, type ShareRow, type TokenLookup, type TokenRow, type VersionMetaRow } from "./store";
import type { ShareSettings } from "./share-settings";
import {
  encodeIndex,
  inflateUpload,
  listIndex,
  readSite,
  SITE_LIMITS,
  SiteError,
  validateCasManifest,
  streamStoreZip,
  type CasFileEntry,
  type SiteEntry,
} from "./zip";

export const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 500;
export const MAX_TAGS = 10;
export const TAG_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
export const MAX_TAG_VALUE = 256;
// JSON escaping can make a body up to six times longer (\u0001 for one byte), plus the other fields.
const MAX_REQUEST_BYTES = 6 * MAX_HTML_BYTES + 64 * 1024;
const MAX_FIELDS_BYTES = 64 * 1024;
const MAX_PROVENANCE_BYTES = 1024;
const MAX_META_HEADER_BYTES = 8192;
const MAX_CAS_MANIFEST_STRUCT = 10_000;
const MAX_GZIP_CAS_BYTES = 4 * 1024 * 1024;
const COMPACT_CAS_HEADER = "x-htmlgate-compact-cas";
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_EXPIRY_MS = 60 * 1000;
const MAX_EXPIRY_MS = 3650 * DAY_MS;

type Fields = {
  html?: string | Uint8Array;
  kind?: "site_cas";
  files?: CasFileEntry[];
  provenance?: string | null;
  title?: string;
  description?: string | null;
  metadata?: Record<string, string>;
  expires_at?: number | null;
};

type ParsedPublish = {
  f: Fields;
  body?: (Body & { size: number });
  casFiles?: CasFileEntry[];
};

type IfMatchTag = { slug: string | null; version: number };
type IfMatch = { kind: "any" } | { kind: "tags"; tags: IfMatchTag[] } | { kind: "none" };

/** One request from a live token. */
interface Call {
  req: Request;
  url: URL;
  store: Store;
  cfg: Config;
  ctx: ExecutionContext;
  token: EffectiveToken;
  /** The values in the path, in order. On a Share's requests the first is its slug. */
  at: string[];
}

/** What a request needs from the database, read in the same round trip as its token. */
type Read<R> = (store: Store, lookup: TokenLookup, author: string, at: string[], now: number, url: URL) => Promise<R & { token: TokenRow | null }>;

const inPath = (whole: RegExp) => `(${whole.source.slice(1, -1)})`;
const VALUES: Record<string, string> = { ":slug": inPath(SLUG), ":n": inPath(POSITIVE), ":id": inPath(TOKEN_ID) };

/** A request the API takes. `says` is what /api/onboard prints for it, and starts with the method and path it answers. */
function route<R>(says: string, read: Read<R>, run: (c: Call, found: R) => Response | Promise<Response>) {
  const [, method, path] = /^(\S+) ([^\s?]+)/.exec(says) as unknown as [string, string, string];
  return {
    says, method,
    path: new RegExp(`^${path.replace(/:\w+/g, (name) => VALUES[name] ?? "([^/]*)")}$`),
    ofShare: path.includes(":slug"),
    async open(...args: Parameters<Read<R>>) {
      const got = await read(...args);
      return { row: got.token, run: async (c: Call) => run(c, got) };
    },
  };
}

const tokenOnly: Read<unknown> = async (store, lookup, _author, _at, now) => ({ token: await store.useToken(lookup, now) });
const withShare: Read<{ share: ShareRow | null }> = (store, lookup, author, [slug], now) => store.useTokenWithShare(lookup, author, slug!, now);
const withVersion: Read<Found> = (store, lookup, author, [slug, n], now) => store.useTokenWithVersionMeta(lookup, author, slug!, Number(n), now);

const ROUTES = [
  route("GET /api/shares?page&pageSize&sortBy=updated_at|created_at&public=true|false&metadata.<key>=<value>", readList, list),
  route("POST /api/shares {html, title, description?, metadata?, expires_at?, provenance?} or {kind:'site_cas', files, title, ...} or raw text/html + X-Htmlgate-Meta -> 201 Share, with default_visibility\nPOST /api/shares?title=&description=&metadata.<key>=&expires_at=<ms>|never with Content-Type: application/zip -> 201 Share (a site)", tokenOnly, create),
  route("POST /api/shares/blobs/check {hashes} -> {missing}", tokenOnly, checkBlobs),
  route("PUT /api/shares/blobs/:sha256 (binary bytes) -> 200|201 blob receipt", tokenOnly, putBlob),
  route("PUT /api/shares/by-key/:key -> 200 updated or 201 created live Share for publish key", tokenOnly, upsertByKey),
  route("GET /api/shares/:slug", withShare, (c, { share }) => shareJson(found(share), c.url)),
  route("PUT /api/shares/:slug (optional If-Match: \"<slug>-v<n>\") -> new Version or 412 precondition_failed\nPUT /api/shares/:slug?title=&... with Content-Type: application/zip -> new Version (a site)", withShare, replace),
  route("PATCH /api/shares/:slug {title?, description?, metadata?, expires_at?}", tokenOnly, patch),
  route("DELETE /api/shares/:slug -> 204 (soft delete)", tokenOnly, remove),
  route("GET /api/shares/:slug/settings -> {visibility, emails, tags}",
    (store, lookup, author, [slug], now) => store.useTokenWithSettings(lookup, author, slug!, now), (c, { settings }) => settingsJson(c, found(settings))),
  route("PATCH /api/shares/:slug/settings {visibility?: private|restricted|gated|public, emails?, tags?}", tokenOnly, changeSettings),
  route("POST /api/shares/:slug/visibility {public: true|false}", tokenOnly, visibility),
  route("POST /api/shares/:slug/clone {version?, title?, description?, metadata?, expires_at?, provenance?} -> 201 cloned Share, with default_visibility", tokenOnly, clone),
  route("GET /api/shares/:slug/diff?from=<a>&to=<b> -> added/removed/modified CAS file diff", tokenOnly, diff),
  route("GET /api/shares/:slug/versions",
    (store, lookup, author, [slug], now) => store.useTokenWithVersions(lookup, author, slug!, now), versions),
  route("GET /api/shares/:slug/versions/:n -> includes html (a page) or files (a site)", withVersion, version),
  route("GET /api/shares/:slug/versions/:n/zip -> a site's zip", withVersion, versionZip),
  route("GET /api/tokens",
    (store, lookup, author, _at, now) => store.useTokenWithTokens(lookup, author, now), (c, { tokens }) => { mayManageTokens(c); return json(200, { data: tokens }); }),
  route("DELETE /api/tokens/:id -> 204", tokenOnly, revokeToken),
];
const UNKNOWN = {
  ...route("ANY /", tokenOnly, (c) => fail(404, "not_found", /^\/api\/shares\/[^/]*$/.test(c.url.pathname) ? "No such Share." : "No such request. See /api/onboard.")),
  path: /^/,
};

export async function handleApi(req: Request, env: Env, ctx: ExecutionContext, cfg: Config, url: URL): Promise<Response> {
  if (url.pathname === "/api/onboard" && req.method === "GET") return onboard(url, cfg);
  const store = new Store(env.DB, env.BODIES);
  const now = Date.now();
  const sent = await credential(req, now);
  if ("refused" in sent) return fail(401, "unauthorized", sent.refused);

  const asked = ROUTES.find((r) => r.method === req.method && r.path.test(url.pathname)) ?? UNKNOWN;
  const at = asked.path.exec(url.pathname)!.slice(1);
  const { row, run } = await asked.open(store, sent.lookup, cfg.author, at, now, url);
  if (!row) return fail(401, "unauthorized", "Send a valid token as 'Authorization: Bearer hg_...'.");
  if (row.author !== cfg.author) return fail(401, "unauthorized", "This token belongs to no Author on this Instance.");
  const scope = await scopeOf(row, sent.cap, req.method, url.pathname, now, store, ctx);
  if (!scope) return fail(401, "unauthorized", "This token is invalid or has expired.");

  const c: Call = { req, url, store, cfg, ctx, at, token: { id: row.id, author: row.author, name: row.name, ...scope } };
  const answer = async () => {
    try {
      // To a token pinned to one Share, every other Share does not exist.
      if (asked.ofShare && isPinned(c.token) && at[0] !== c.token.shareSlug) throw notFound();
      return await run(c);
    } catch (e) {
      if (e instanceof HttpError) return fail(e.status, e.code, e.message);
      throw e;
    }
  };
  return req.method === "GET" ? answer() : write(env, c, answer);
}

/**
 * Each write decides at commit whether its token is live. One that did not land answers 401 if the token is now revoked or
 * expired, whatever else went wrong, so an invalid token learns nothing else; if that check fails, 503.
 */
async function write(env: Env, c: Call, answer: () => Promise<Response>): Promise<Response> {
  let failure: () => Response;
  try {
    let res: Response;
    if (!env.WRITE_LIMIT) res = fail(503, "server_misconfigured", "This Instance is missing its write limit. The Operator must run setup.");
    else if (!(await env.WRITE_LIMIT.limit({ key: c.token.id })).success) res = fail(429, "rate_limited", "Too many changes from this token. Wait a minute.", { "retry-after": "60" });
    else {
      try {
        res = await answer();
      } finally {
        c.ctx.waitUntil(c.store.emptyTrash().catch((e) => console.error("trash", e, "The hourly cleanup deletes these bodies instead.")));
      }
      if (res.ok || res.status === 401) return res;
    }
    failure = () => res;
  } catch (e) {
    failure = () => { throw e; };
  }
  const live = await c.store.tokenLive(c.token.id).catch(() => null);
  if (live === null) return fail(503, "busy", "The Instance could not check this token. Try again.");
  if (!live || (c.token.expiresAt !== null && c.token.expiresAt <= Date.now())) return fail(401, "unauthorized", "This token was revoked.");
  return failure();
}

/** The token a request carries: a secret, or a capability signed offline that names its root token. */
async function credential(req: Request, now: number): Promise<{ lookup: TokenLookup; cap?: ParsedCapabilityHeader } | { refused: string }> {
  const raw = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
  if (TOKEN.test(raw)) return { lookup: { kind: "digest", digest: await sha256Hex(raw) } };
  const cap = parseCapabilityHeader(raw, now);
  if (cap.ok) {
    const { id, minClaimedRole, minClaimedSlug, claimedOwnerOnly } = cap.value;
    return { lookup: { kind: "id", id, claimedRole: minClaimedRole, claimedSlug: minClaimedSlug, claimedOwnerOnly }, cap: cap.value };
  }
  return {
    refused: cap.delegatableRefused
      ? "Refusing raw delegatable capability key on the wire; sign PoP (hgcap1p) or seal a bearer (hgcap1b)."
      : "Send a valid token as 'Authorization: Bearer hg_...'.",
  };
}

async function scopeOf(row: TokenRow, cap: ParsedCapabilityHeader | undefined, method: string, pathname: string, now: number, store: Store, ctx: ExecutionContext): Promise<TokenScope | null> {
  const root: TokenScope = {
    role: row.role, expiresAt: row.expires_at, shareSlug: row.share_slug, maxExpiryDays: row.max_expiry_days,
    allowPublicWrite: row.allow_public_write === 1, ownerTokenOnly: row.role === "publisher",
  };
  if (cap) {
    const scope = await verifyCapabilityChain(cap, row.public_key, root, method, pathname, now);
    if (scope && (row.last_used_at === null || row.last_used_at < now - 60_000)) ctx.waitUntil(store.touchToken(row.id, now).catch(() => {}));
    return scope;
  }
  const refused = row.public_key !== null || (root.expiresAt !== null && root.expiresAt <= now) || (root.role === "slug_writer" && root.shareSlug === null);
  return refused ? null : root;
}

const isPinned = (token: EffectiveToken) => token.role === "slug_writer" || token.shareSlug !== null;

function notPinned({ token }: Call) {
  if (isPinned(token)) throw new HttpError(403, "forbidden", "Slug-scoped tokens can only update their assigned Share.");
}

function onlyFull({ token }: Call, what: string) {
  if (token.role !== "full") throw new HttpError(403, "forbidden", `Only full-role tokens can ${what}.`);
}

/** The row, or the answer for a Share this token cannot see. */
function found<T>(row: T | null | undefined): T {
  if (!row) throw notFound();
  return row;
}

const purge = ({ ctx, cfg }: Call, slug: string) => purgeShareCache(ctx, slug, cfg.bodyCacheEnabled === true);

/** Why a change to fields found nothing: a Public Share this token may not touch, or no Share. */
async function whyUnchanged({ store, cfg, token }: Call, slug: string): Promise<HttpError> {
  const share = await store.share(cfg.author, slug, token);
  return share?.public === 1 && !token.allowPublicWrite ? new HttpError(403, "forbidden", "This token cannot update a Public Share.") : notFound();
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
    requests: ROUTES.flatMap(({ says }) => says.split("\n")),
    errors: '{"error": {"code": string, "message": string}}',
  });
}

function viewerUrl(url: URL, slug: string, isPublic: boolean) {
  return `${url.origin}/${isPublic ? "p" : "s"}/${slug}`;
}

function shareEtag(slug: string, version: number): string {
  return `"${slug}-v${version}"`;
}

function shareJson(d: ShareRow, url: URL, status = 200): Response {
  return json(status, shareObject(d, url), { etag: shareEtag(d.slug, d.latest_version) });
}

function parseIfMatch(header: string | null): IfMatch | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (trimmed === "") return { kind: "none" };
  if (trimmed === "*") return { kind: "any" };
  const tags: IfMatchTag[] = [];
  for (const part of trimmed.split(",")) {
    const member = part.trim();
    const scoped = /^"([A-Za-z0-9]{12})-v([1-9][0-9]*)"$/.exec(member);
    if (scoped) {
      tags.push({ slug: scoped[1]!, version: Number(scoped[2]) });
      continue;
    }
    const legacy = /^"v([1-9][0-9]*)"$/.exec(member);
    if (legacy) tags.push({ slug: null, version: Number(legacy[1]) });
  }
  return tags.length > 0 ? { kind: "tags", tags } : { kind: "none" };
}

function matchesIfMatch(im: IfMatch, slug: string, currentVersion: number, requireSlug: boolean): boolean {
  if (im.kind === "any") return true;
  if (im.kind === "tags") {
    return im.tags.some((t) => t.version === currentVersion && (t.slug === slug || (!requireSlug && t.slug === null)));
  }
  return false;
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

const MAX_JSON_DEPTH = 8;
const MAX_JSON_STRUCT = 1000;

export function checkJsonShape(raw: string, maxStruct = MAX_JSON_STRUCT): void {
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
      if (depth > MAX_JSON_DEPTH || tokens > maxStruct) {
        throw new HttpError(400, "invalid_json", "The JSON body is too deeply nested or complex.");
      }
    } else if (ch === 125 || ch === 93) { // } or ]
      depth--;
      tokens++;
      if (depth < 0 || tokens > maxStruct) {
        throw new HttpError(400, "invalid_json", "The body is not valid JSON.");
      }
    } else if (ch === 44 || ch === 58) { // , or :
      tokens++;
      if (tokens > maxStruct) {
        throw new HttpError(400, "invalid_json", "The JSON body is too deeply nested or complex.");
      }
    }
  }
}

export async function readBody(req: Request, fieldsOnly = false, maxStruct = MAX_JSON_STRUCT): Promise<Record<string, unknown>> {
  const raw = await readCapped(req, fieldsOnly ? MAX_FIELDS_BYTES : MAX_REQUEST_BYTES);
  if (raw === null) {
    throw fieldsOnly
      ? new HttpError(413, "body_too_large", `This request is at most ${MAX_FIELDS_BYTES} bytes.`)
      : new HttpError(413, "html_too_large", `A Share is at most ${MAX_HTML_BYTES} bytes.`);
  }
  return parseJsonBody(raw, fieldsOnly, maxStruct);
}

function parseJsonBody(raw: string, fieldsOnly: boolean, maxStruct: number): Record<string, unknown> {
  checkJsonShape(raw, maxStruct);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid_json", "The body is not valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "invalid_json", "The body must be a JSON object.");
  const rec = body as Record<string, unknown>;
  if (!fieldsOnly && rec.kind !== "site_cas" && maxStruct > MAX_JSON_STRUCT) {
    checkJsonShape(raw, MAX_JSON_STRUCT);
  }
  return rec;
}

async function readGzipCasManifest(req: Request): Promise<Record<string, unknown>> {
  const encoded = await readCappedBytes(req, MAX_GZIP_CAS_BYTES);
  let raw: string | null = null;
  if (encoded !== null) {
    try {
      const stream = inflateUpload(encoded, "gzip");
      raw = await readStreamText(stream, MAX_GZIP_CAS_BYTES);
    } catch {
      throw new HttpError(400, "invalid_json", "The CAS manifest is not valid gzip.");
    }
  }
  if (raw === null) throw new HttpError(413, "body_too_large", "A gzip CAS manifest is at most 4 MiB before and after decoding.");
  const body = parseJsonBody(raw, false, MAX_CAS_MANIFEST_STRUCT);
  if (body.kind !== "site_cas") throw new HttpError(400, "invalid_arg", "A gzip CAS manifest requires kind 'site_cas'.");
  return body;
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
      const email = foldEmail(item);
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

function parseHtmlMetaHeader(raw: string): Record<string, unknown> {
  if (raw.length === 0 || raw.length > 10_940 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new HttpError(400, "invalid_arg", "X-Htmlgate-Meta must be non-empty base64url JSON.");
  }
  const b64 = raw.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((raw.length + 3) % 4);
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new HttpError(400, "invalid_arg", "X-Htmlgate-Meta is not valid base64url.");
  }
  if (bin.length > MAX_META_HEADER_BYTES) {
    throw new HttpError(400, "invalid_arg", `X-Htmlgate-Meta is at most ${MAX_META_HEADER_BYTES} bytes.`);
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new HttpError(400, "invalid_arg", "X-Htmlgate-Meta must be valid UTF-8.");
  }
  checkJsonShape(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "X-Htmlgate-Meta is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "invalid_json", "X-Htmlgate-Meta must decode to a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

async function readHtmlPublish(req: Request, url: URL, policy: ExpiryPolicy): Promise<ParsedPublish> {
  const hasMeta = req.headers.has("x-htmlgate-meta");
  if (hasMeta && [...url.searchParams].length > 0) {
    throw new HttpError(400, "invalid_arg", "Send metadata either in X-Htmlgate-Meta or query parameters, not both.");
  }
  const metaObj = hasMeta
    ? parseHtmlMetaHeader(req.headers.get("x-htmlgate-meta")!)
    : queryFields(url);
  const f = parseFields(metaObj, ["title", "description", "metadata", "expires_at", "provenance"], policy);
  const rawBytes = await readCappedBytes(req, MAX_HTML_BYTES);
  if (rawBytes === null) throw new HttpError(413, "html_too_large", `A Share is at most ${MAX_HTML_BYTES} bytes.`);
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawBytes);
  } catch {
    throw new HttpError(400, "invalid_arg", "text/html body must be valid UTF-8.");
  }
  return { f, body: { body: rawBytes, kind: "page", files: null, size: rawBytes.byteLength } };
}

async function readJsonOrCasPublish(req: Request, type: string, policy: ExpiryPolicy): Promise<ParsedPublish> {
  const compact = req.headers.get(COMPACT_CAS_HEADER) === "1";
  const rawBody = compact && type === "application/gzip"
    ? await readGzipCasManifest(req)
    : await readBody(req, false, MAX_CAS_MANIFEST_STRUCT);
  if (rawBody.kind === "site_cas") {
    if (compact && Array.isArray(rawBody.files)) {
      rawBody.files = rawBody.files.map((file: unknown) => Array.isArray(file) && file.length === 3
        ? { path: file[0], sha256: file[1], size: file[2] }
        : file);
    }
    const f = parseFields(rawBody, ["kind", "files", "title", "description", "metadata", "expires_at", "provenance"], policy);
    if (f.files === undefined) throw new HttpError(400, "site_invalid", "files is required for kind 'site_cas'.");
    return { f, casFiles: f.files };
  }
  const f = parseFields(rawBody, ["html", "title", "description", "metadata", "expires_at", "provenance"], policy);
  return { f, body: f.html === undefined ? undefined : { body: f.html, kind: "page", files: null, size: f.size! } };
}

async function readZipPublish(req: Request, url: URL, policy: ExpiryPolicy): Promise<ParsedPublish> {
  const zip = await readCappedBytes(req, SITE_LIMITS.zipBytes);
  if (zip === null) throw new HttpError(413, "site_too_large", `A site's zip is at most ${SITE_LIMITS.zipBytes} bytes.`);
  const f = parseFields(queryFields(url), ["title", "description", "metadata", "expires_at", "provenance"], policy);
  let entries: SiteEntry[];
  try {
    entries = await readSite(zip);
  } catch (e) {
    if (e instanceof SiteError) throw new HttpError(e.code === "site_too_large" ? 413 : 400, e.code, e.message);
    throw e;
  }
  return { f, body: { body: zip, kind: "site", files: encodeIndex(entries), size: zip.length } };
}

async function readPublish({ req, url, cfg, token }: Call): Promise<ParsedPublish> {
  const policy = effectiveExpiryPolicy(cfg, token);
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "text/html") return readHtmlPublish(req, url, policy);
  if (type === "application/zip") return readZipPublish(req, url, policy);
  return readJsonOrCasPublish(req, type, policy);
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

type ExpiryPolicy = { expiryDays: number; maxExpiryDays?: number };

function effectiveExpiryPolicy(cfg: Config, token: EffectiveToken): ExpiryPolicy {
  const maxExpiryDays = token.maxExpiryDays !== null
    ? (cfg.maxExpiryDays !== undefined ? Math.min(cfg.maxExpiryDays, token.maxExpiryDays) : token.maxExpiryDays)
    : cfg.maxExpiryDays;
  const expiryDays = maxExpiryDays !== undefined
    ? (cfg.expiryDays > 0 ? Math.min(cfg.expiryDays, maxExpiryDays) : maxExpiryDays)
    : cfg.expiryDays;
  return { expiryDays, ...(maxExpiryDays !== undefined ? { maxExpiryDays } : {}) };
}

function expiryOf(f: Fields, policy: ExpiryPolicy, now: number): Expiry {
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

function parseProvenanceField(raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "invalid_arg", "provenance must be a valid JSON object.");
    }
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new HttpError(400, "invalid_arg", "provenance must be a JSON object.");
  }
  const encoded = JSON.stringify(raw);
  if (new TextEncoder().encode(encoded).byteLength > MAX_PROVENANCE_BYTES) {
    throw new HttpError(400, "invalid_arg", `provenance is at most ${MAX_PROVENANCE_BYTES} bytes.`);
  }
  return encoded;
}

function parseCasFilesField(files: unknown): CasFileEntry[] {
  try {
    return validateCasManifest(files, contentTypeFor);
  } catch (e) {
    if (e instanceof SiteError) throw new HttpError(e.code === "site_too_large" ? 413 : 400, e.code, e.message);
    throw e;
  }
}

function parseTitleField(title: unknown): string {
  if (typeof title !== "string" || title.trim() === "") throw new HttpError(400, "title_required", "title must be a non-empty string.");
  if (title.length > MAX_TITLE) throw new HttpError(400, "title_too_long", `title is at most ${MAX_TITLE} characters.`);
  if (BAD_TITLE_CHARS.test(title)) throw new HttpError(400, "invalid_arg", "title cannot contain control or formatting characters.");
  return title;
}

function parseDescriptionField(description: unknown): string | null {
  if (description === null) return null;
  if (typeof description !== "string") throw new HttpError(400, "invalid_arg", "description must be a string.");
  if (description.length > MAX_DESCRIPTION) throw new HttpError(400, "description_too_long", `description is at most ${MAX_DESCRIPTION} characters.`);
  if (BAD_DESC_CHARS.test(description)) throw new HttpError(400, "invalid_arg", "description cannot contain control or formatting characters.");
  return description;
}

function parseFields(body: Record<string, unknown>, allowed: (keyof Fields)[], cfg?: Pick<Config, "maxExpiryDays">): Fields & { size?: number } {
  rejectDisallowedKeys(body, allowed);
  const out: Fields & { size?: number } = {};
  if (body.kind !== undefined) {
    if (body.kind !== "site_cas") throw new HttpError(400, "invalid_arg", "kind must be 'site_cas'.");
    out.kind = "site_cas";
  }
  if (body.files !== undefined) out.files = parseCasFilesField(body.files);
  if (body.provenance !== undefined) out.provenance = parseProvenanceField(body.provenance);
  if (body.html !== undefined) {
    if (typeof body.html !== "string") throw new HttpError(400, "invalid_arg", "html must be a string.");
    const size = new TextEncoder().encode(body.html).length;
    if (size > MAX_HTML_BYTES) throw new HttpError(413, "html_too_large", `A Share is at most ${MAX_HTML_BYTES} bytes; this one is ${size}.`);
    out.html = body.html;
    out.size = size;
  }
  if (body.title !== undefined) out.title = parseTitleField(body.title);
  if (body.description !== undefined) out.description = parseDescriptionField(body.description);
  if (body.metadata !== undefined) out.metadata = parseMetadataField(body.metadata);
  if (body.expires_at !== undefined) out.expires_at = parseExpiryField(body.expires_at, cfg);
  return out;
}

const notFound = () => new HttpError(404, "not_found", "No such Share.");
/** The write passed its checks and then changed nothing: the Share, the token or the blobs went while it ran. */
const tooSlow = () => new HttpError(503, "busy", "The upload took too long. Try again.");
const noRoom = () =>
  new HttpError(507, "quota_exceeded", "This Instance has no room left for Shares. Deleted Shares count until they expire: tell the Operator.");

async function commitNewShare({ store, cfg, token, url }: Call, { f, body, casFiles }: ParsedPublish, publishKey?: string): Promise<Response | "full" | "gone"> {
  if (body === undefined && casFiles === undefined) throw new HttpError(400, "html_required", "html is required.");
  if (f.title === undefined) throw new HttpError(400, "title_required", "title is required.");
  const slug = newSlug();
  const now = Date.now();
  const expiry = expiryOf(f, effectiveExpiryPolicy(cfg, token), now);
  const readScope = cfg.defaultVisibility === "private" ? "private" : null;
  const share = {
    slug, author: cfg.author, title: f.title, description: f.description ?? null, tags: JSON.stringify(f.metadata ?? {}), tokenId: token.id, now,
    limit: cfg.storageLimit, expiry, readScope, tokenExpiresAt: token.expiresAt, role: token.role, provenance: f.provenance ?? null, publishKey,
  } as const;
  const created = casFiles
    ? await store.createCasShare({ ...share, token, cas: await heldBlobs({ store, cfg, token }, casFiles) })
    : await store.createShare({ ...body!, ...share, shareSlug: token.shareSlug });
  if (created !== "written") return created;
  return shareJson({
    slug, author: cfg.author, title: share.title, description: share.description, tags: share.tags, public: 0, read_scope: readScope,
    latest_version: 1, created_at: now, updated_at: now, changed_by: token.id, changed_by_name: token.name, changed_at: now, expires_at: expiry.at,
  }, url, 201);
}

async function heldBlobs({ store, cfg, token }: Pick<Call, "store" | "cfg" | "token">, files: CasFileEntry[]) {
  const resolved = await store.resolveCasBlobs(cfg.author, files, token);
  if (!resolved.ok) throw new HttpError(400, "blob_missing", `Missing or expired blob(s): ${resolved.missing.slice(0, 5).join(", ")}.`);
  return resolved;
}

async function create(c: Call) {
  notPinned(c);
  const out = await commitNewShare(c, await readPublish(c));
  if (typeof out === "string") throw out === "full" ? noRoom() : tooSlow();
  return out;
}

function failPrecondition(slug: string | null, currentVersion: number | null): Response {
  const extra: Record<string, string> = slug !== null && currentVersion !== null ? { etag: shareEtag(slug, currentVersion) } : {};
  return json(
    412,
    {
      error: {
        code: "precondition_failed",
        message: currentVersion !== null
          ? `Share ${slug ?? ""} is at version ${currentVersion}, which does not match If-Match.`.replace("  ", " ")
          : "No live Share matched the If-Match precondition.",
        ...(slug !== null ? { current_slug: slug } : {}),
        ...(currentVersion !== null ? { current_version: currentVersion } : {}),
      },
    },
    extra,
  );
}

function assertWritableAndIfMatch(share: ShareRow, token: EffectiveToken, im: IfMatch | null, requireSlug: boolean): Response | undefined {
  if (share.public === 1 && !token.allowPublicWrite) {
    throw new HttpError(403, "forbidden", "This token cannot publish new versions to a Public Share.");
  }
  if (im && !matchesIfMatch(im, share.slug, share.latest_version, requireSlug)) {
    return failPrecondition(share.slug, share.latest_version);
  }
  return undefined;
}

async function replace(c: Call, { share }: { share: ShareRow | null }) {
  const im = parseIfMatch(c.req.headers.get("if-match"));
  const current = found(share);
  const denied = assertWritableAndIfMatch(current, c.token, im, false);
  if (denied) return denied;
  const sent = await readPublish(c);
  if (sent.body === undefined && sent.casFiles === undefined) throw new HttpError(400, "html_required", "PUT needs html or a zip. Use PATCH to change only fields.");
  return commitVersionUpdate(c, current.slug, sent, im?.kind === "tags" ? current.latest_version : undefined);
}

async function commitVersionUpdate(c: Call, slug: string, { f, body, casFiles }: ParsedPublish, expectedVersion?: number, publishKey?: string): Promise<Response> {
  const { store, cfg, token, url } = c;
  const now = Date.now();
  const out: { share?: ShareRow } = {};
  const version = {
    author: cfg.author, slug, title: f.title, description: f.description, tags: f.metadata !== undefined ? JSON.stringify(f.metadata) : undefined,
    tokenId: token.id, now, limit: cfg.storageLimit, expiry: expiryOf(f, effectiveExpiryPolicy(cfg, token), now), out, token,
    provenance: f.provenance ?? null, expectedVersion, publishKey,
  };
  const added = casFiles ? await store.addCasVersion({ ...version, cas: await heldBlobs(c, casFiles) }) : await store.addVersion({ ...body!, ...version });
  if (added === "full") throw noRoom();
  if (added === "gone") {
    const after = found(await store.share(cfg.author, slug, token));
    const why = assertWritableAndIfMatch(after, token, expectedVersion === undefined ? null : { kind: "tags", tags: [{ slug: null, version: expectedVersion }] }, false);
    if (why) return why;
    throw tooSlow();
  }
  purge(c, slug);
  return shareJson(out.share ?? found(await store.share(cfg.author, slug, token)), url);
}

async function patch(c: Call) {
  const { store, cfg, token, at: [slug = ""] } = c;
  const policy = effectiveExpiryPolicy(cfg, token);
  const f = parseFields(await readBody(c.req, true), ["title", "description", "metadata", "expires_at"], policy);
  if (Object.keys(f).length === 0) throw new HttpError(400, "invalid_arg", "PATCH needs title, description, metadata or expires_at.");
  const out: { share?: ShareRow; tokenName: string } = { tokenName: token.name };
  const now = Date.now();
  const changed = await store.updateFields(cfg.author, slug, {
    title: f.title, description: f.description,
    tags: f.metadata !== undefined ? JSON.stringify(f.metadata) : undefined,
    expiresAt: f.expires_at,
    ...(policy.maxExpiryDays !== undefined ? { maxExpiryAt: now + policy.maxExpiryDays * DAY_MS } : {}),
  }, token.id, now, out, token);
  if (!changed) throw await whyUnchanged(c, slug);
  purge(c, slug);
  return shareJson(out.share ?? found(await store.share(cfg.author, slug, token)), c.url);
}

const settingsJson = ({ token }: Call, settings: ShareSettings) => json(200, token.role === "full" ? settings : { ...settings, emails: [] });

async function changeSettings(c: Call) {
  const { store, cfg, token, at: [slug = ""] } = c;
  const fields = parseSettings(await readBody(c.req, true));
  if (fields.visibility !== undefined || fields.emails !== undefined) onlyFull(c, "change Share visibility or recipient emails");
  const settings = await store.updateSettings(cfg.author, slug, fields, { kind: "token", id: token.id, token }, Date.now());
  if (!settings) throw await whyUnchanged(c, slug);
  purge(c, slug);
  return settingsJson(c, settings);
}

type VersionRows = Awaited<ReturnType<Store["useTokenWithVersions"]>>["versions"];

function versions(_: Call, { share, versions: rows }: { share: ShareRow | null; versions: VersionRows }) {
  found(share);
  return json(200, { data: rows.map((v) => ({ n: v.n, kind: v.kind, size: v.size, created_at: v.created_at, token: { id: v.token_id, name: v.token_name } })) });
}

type Found = { shareFound: boolean; version: VersionMetaRow | null };

async function version({ store }: Call, { shareFound, version: v }: Found) {
  if (!shareFound) throw notFound();
  const gone = () => fail(404, "version_not_found", "That Version does not exist or is no longer kept.");
  if (!v) return gone();
  const about = { n: v.n, kind: v.kind, size: v.size, created_at: v.created_at, token_id: v.token_id, ...(v.provenance ? { provenance: JSON.parse(v.provenance) } : {}) };
  if (v.kind !== "page") return json(200, { ...about, files: listIndex(v.files ?? "{}") });
  const html = await store.body(v.body_key);
  return html === null ? gone() : json(200, { ...about, html });
}

async function versionZip({ store, at: [slug, n] }: Call, { shareFound, version: v }: Found) {
  if (!shareFound) throw notFound();
  if (!v || (v.kind !== "site" && v.kind !== "site_cas")) return fail(404, "version_not_found", "That Version does not exist, is no longer kept, or is a page.");
  const zipHeaders = {
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "content-disposition": `attachment; filename="${slug}-v${n}.zip"`,
  };
  if (v.kind === "site_cas") {
    const entries = Object.entries(JSON.parse(v.files ?? "{}") as Record<string, [string, number, string]>)
      .map(([path, [r2Key, size]]) => ({ path, r2Key, size }));
    for (const e of entries) {
      if (e.size > SITE_LIMITS.fileBytes) {
        return fail(413, "site_too_large", `A site's file is at most ${SITE_LIMITS.fileBytes} bytes.`);
      }
    }
    const { contentLength, stream: zipStream } = streamStoreZip(entries, async (entry) => {
      const s = await store.siteBytes({ key: entry.r2Key, size: entry.size });
      if (!s) return null;
      return readStreamBytes(s, SITE_LIMITS.fileBytes);
    });
    if (contentLength > SITE_LIMITS.zipBytes) {
      return fail(413, "site_too_large", `A site's zip is at most ${SITE_LIMITS.zipBytes} bytes.`);
    }
    return stream(zipStream, "application/zip", { ...zipHeaders, "content-length": String(contentLength) });
  }
  const body = await store.bodyStream(v.body_key);
  if (!body) return fail(404, "version_not_found", "That Version's zip is gone.");
  return stream(body, "application/zip", zipHeaders);
}

async function checkBlobs({ req, store, cfg, token }: Call): Promise<Response> {
  const raw = await readCapped(req, 128 * 1024);
  if (raw === null) throw new HttpError(413, "body_too_large", "This request is at most 131072 bytes.");
  const body = parseJsonBody(raw, true, 2048);
  const compact = req.headers.get(COMPACT_CAS_HEADER) === "1";
  const hashes: string[] = [];
  if (compact && body.hashes_b64 !== undefined) {
    const digestBytes = 32;
    const maxBytes = SITE_LIMITS.files * digestBytes;
    const packed = body.hashes_b64;
    const invalid = () => new HttpError(400, "invalid_arg", `hashes_b64 must encode 1 to ${SITE_LIMITS.files} SHA-256 digests in base64, with no hashes field.`);
    if (body.hashes !== undefined || typeof packed !== "string" || packed.length > 4 * Math.ceil(maxBytes / 3)) throw invalid();
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.fromBase64(packed);
    } catch {
      throw invalid();
    }
    if (bytes.length === 0 || bytes.length > maxBytes || bytes.length % digestBytes !== 0 || bytes.toBase64() !== packed) throw invalid();
    const hex = bytes.toHex();
    for (let i = 0; i < hex.length; i += 64) hashes.push(hex.slice(i, i + 64));
  } else {
    if (!Array.isArray(body.hashes) || body.hashes.length === 0 || body.hashes.length > SITE_LIMITS.files) {
      throw new HttpError(400, "invalid_arg", `hashes must be an array of 1 to ${SITE_LIMITS.files} SHA-256 digests.`);
    }
    for (const h of body.hashes) {
      if (typeof h !== "string" || !SHA256.test(h)) {
        throw new HttpError(400, "invalid_arg", "Each hash must be a 64-character lowercase hex SHA-256 digest.");
      }
      hashes.push(h);
    }
  }
  const missing = await store.checkBlobs(cfg.author, hashes, token);
  if (compact) {
    const remaining = new Set(missing);
    return json(200, { missing_indexes: hashes.flatMap((hash, index) => remaining.delete(hash) ? [index] : []) });
  }
  return json(200, { missing });
}

async function putBlob({ req, store, cfg, token, at: [sha256 = ""] }: Call): Promise<Response> {
  if (!SHA256.test(sha256)) {
    throw new HttpError(400, "invalid_arg", "Blob digest must be 64 lowercase hex characters.");
  }
  const bytes = await readCappedBytes(req, SITE_LIMITS.fileBytes);
  if (bytes === null) {
    throw new HttpError(413, "site_too_large", `A site's file is at most ${SITE_LIMITS.fileBytes} bytes.`);
  }
  const actual = await sha256HexBytes(bytes);
  if (actual !== sha256) {
    throw new HttpError(400, "sha256_mismatch", "Uploaded bytes do not match the requested SHA-256 digest.");
  }
  const res = await store.putBlob(cfg.author, sha256, bytes, cfg.storageLimit, token);
  if (res === "full") throw noRoom();
  if (res === "gone") throw tooSlow();
  return json(res === "created" ? 201 : 200, { sha256, size: bytes.byteLength, status: res });
}

async function upsertByKey(c: Call): Promise<Response> {
  const { req, store, cfg, token, at: [key = ""] } = c;
  if (!PUBLISH_KEY.test(key)) throw new HttpError(400, "invalid_arg", "Publish key must be 1 to 128 URL-safe characters.");
  const im = parseIfMatch(req.headers.get("if-match"));
  let sent: ParsedPublish | undefined;
  // The key can be taken between the first look and the write, so that write gets one more look.
  for (let look = 1; look <= 2; look++) {
    const existing = await store.shareByKey(cfg.author, key, token);
    if (existing.state === "forbidden") throw new HttpError(403, "forbidden", "This publish key points to a Share outside this token's scope.");
    if (existing.state === "live") {
      const { share } = existing;
      const denied = assertWritableAndIfMatch(share, token, im, true);
      if (denied) return denied;
      sent ??= await readPublish(c);
      if (sent.body === undefined && sent.casFiles === undefined) throw new HttpError(400, "html_required", "PUT needs html, a zip, or a site_cas manifest.");
      return commitVersionUpdate(c, share.slug, sent, im?.kind === "tags" ? share.latest_version : undefined, key);
    }
    notPinned(c);
    if (im) return failPrecondition(null, null);
    if (sent) break;
    sent = await readPublish(c);
    const out = await commitNewShare(c, sent, key);
    if (typeof out !== "string") return out;
    if (out === "full") throw noRoom();
  }
  throw tooSlow();
}

async function clone(c: Call): Promise<Response> {
  const { req, store, cfg, token, at: [slug = ""] } = c;
  notPinned(c);
  const raw = await readCapped(req, MAX_FIELDS_BYTES);
  if (raw === null) throw new HttpError(413, "body_too_large", `This request is at most ${MAX_FIELDS_BYTES} bytes.`);
  const { version: srcVersion, ...fields } = raw.trim() === "" ? {} as Record<string, unknown> : parseJsonBody(raw, true, MAX_JSON_STRUCT);
  if (srcVersion !== undefined && (typeof srcVersion !== "number" || !Number.isSafeInteger(srcVersion) || srcVersion < 1)) {
    throw new HttpError(400, "invalid_arg", "version must be a positive integer.");
  }
  const policy = effectiveExpiryPolicy(cfg, token);
  const f = parseFields(fields, ["title", "description", "metadata", "expires_at", "provenance"], policy);
  const now = Date.now();
  const res = await store.cloneShare({
    author: cfg.author, srcSlug: slug, srcVersion, titleOverride: f.title, descriptionOverride: f.description,
    tagsOverride: f.metadata !== undefined ? JSON.stringify(f.metadata) : undefined,
    token, now, limit: cfg.storageLimit, expiry: expiryOf(f, policy, now), readScope: cfg.defaultVisibility === "private" ? "private" : null, provenance: f.provenance,
  });
  switch (res.status) {
    case "forbidden": throw new HttpError(403, "forbidden", "slug_writer tokens cannot clone Shares.");
    case "not-found": throw notFound();
    case "full": throw noRoom();
    case "gone": throw tooSlow();
    case "cloned": return shareJson(res.share, c.url, 201);
  }
}

async function diff({ url, store, cfg, token, at: [slug = ""] }: Call): Promise<Response> {
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  if (!POSITIVE.test(from) || !POSITIVE.test(to)) {
    throw new HttpError(400, "invalid_arg", "from and to must be positive version integers.");
  }
  const res = await store.diffVersions(cfg.author, slug, Number(from), Number(to), token);
  if (res.status === "not-found") throw notFound();
  if (res.status === "not-cas") {
    return fail(400, "version_not_cas", "Diff is only supported between content-addressed site versions.");
  }
  return json(200, res.diff);
}

async function remove(c: Call) {
  const { store, cfg, token, at: [slug = ""] } = c;
  onlyFull(c, "delete a Share");
  if (!(await store.deleteShare(cfg.author, slug, token.id, Date.now(), token.expiresAt))) throw notFound();
  purge(c, slug);
  return noContent();
}

function mayManageTokens({ token }: Call) {
  if (token.role !== "full" || token.shareSlug !== null) throw new HttpError(403, "forbidden", "Only full-role tokens can manage Instance tokens.");
}

async function revokeToken(c: Call) {
  const { store, cfg, token, at: [id = ""] } = c;
  mayManageTokens(c);
  if (await store.revokeToken(cfg.author, id, Date.now(), token.id, undefined, token.expiresAt)) return noContent();
  throw new HttpError(404, "not_found", "No live token has that id.");
}

async function visibility(c: Call) {
  const { store, cfg, token, at: [slug = ""] } = c;
  onlyFull(c, "change Share visibility");
  const body = await readBody(c.req, true);
  if (Object.keys(body).length !== 1 || typeof body.public !== "boolean") {
    throw new HttpError(400, "invalid_arg", "Send exactly {\"public\": true} or {\"public\": false}.");
  }
  const out: { share?: ShareRow; tokenName: string } = { tokenName: token.name };
  if (!(await store.setPublic(cfg.author, slug, body.public, token.id, Date.now(), out, token.expiresAt))) throw notFound();
  purge(c, slug);
  return shareJson(out.share ?? found(await store.share(cfg.author, slug, token)), c.url);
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

type ListFound = { invalid: HttpError } | { q: ListQuery; total: number; rows: ShareRow[] };

async function readList(...[store, lookup, author, , now, url]: Parameters<Read<unknown>>): Promise<ListFound & { token: TokenRow | null }> {
  const q = parseListQuery(url);
  if (q instanceof HttpError) return { token: await store.useToken(lookup, now), invalid: q };
  return { ...await store.useTokenWithShares(lookup, author, q, now), q };
}

function list({ url }: Call, read: ListFound) {
  if ("invalid" in read) throw read.invalid;
  const { q, total, rows } = read;
  return json(200, { data: rows.map((r) => shareObject(r, url)), pagination: { page: q.page, page_size: q.pageSize, total, total_pages: Math.max(1, Math.ceil(total / q.pageSize)) } });
}
