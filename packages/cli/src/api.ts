import { gzipSync } from "node:zlib";
import { sealCapabilityPop } from "./capability.js";
import { CliError, exitCodeFor } from "./errors.js";
import { readVerifiedCasBlob, type CasFolderRef, type Content } from "./files.js";
import { userAgent } from "./useragent.js";
import { writeZip } from "./zip.js";

const TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_META_HEADER_BYTES = 8192;
const COMPACT_CAS_HEADERS = { "x-htmlgate-compact-cas": "1" };
const LEGACY_CHECK_BATCH = 250;
const LEGACY_CHECK_MESSAGE = "hashes must be an array of 1 to 1000 SHA-256 digests.";
const DEC = new TextDecoder();
const STATUS_CODES: Record<number, string> = { 401: "unauthorized", 403: "forbidden", 404: "not_found", 412: "precondition_failed", 413: "html_too_large", 429: "rate_limited" };

export interface Share {
  slug: string;
  title: string;
  description: string | null;
  url: string;
  public: boolean;
  visibility: ShareSettings["visibility"];
  latest_version: number;
  metadata: Record<string, string>;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
}

export interface Fields {
  title?: string;
  description?: string;
  metadata?: Record<string, string>;
  expires_at?: number | null;
  provenance?: Record<string, unknown>;
}

interface SharePage {
  data: Share[];
  total: number;
  totalPages: number;
}

interface Version {
  n: number;
  kind: "page" | "site" | "site_cas";
  size: number;
  created_at: number;
  token: { id: string | null; name: string | null };
}

export interface DiffEntry {
  path: string;
  sha256: string;
  size: number;
  content_type: string;
  old_sha256?: string | null;
  old_size?: number | null;
}

export interface DiffResult {
  from: number;
  to: number;
  added: DiffEntry[];
  removed: DiffEntry[];
  modified: DiffEntry[];
  unchangedCount: number;
}

interface Token {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface ShareSettings {
  visibility: "private" | "public" | "restricted" | "gated";
  tags: Record<string, string>;
  emails: string[];
}

export const isVisibility = (value: unknown): value is ShareSettings["visibility"] =>
  value === "private" || value === "public" || value === "restricted" || value === "gated";

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringRecord = (v: unknown): v is Record<string, string> =>
  isObj(v) && Object.values(v).every((item) => typeof item === "string");
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

const MAX_TIME_MS = 8.64e15;
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_TIME_MS;

const UNSAFE_URL_CHARS = /[\s\\\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const HTTP_ORIGIN = /^https?:\/\//i;

function normalizeShareUrl(raw: string, origin: string): string | null {
  if (!raw || UNSAFE_URL_CHARS.test(raw) || raw.startsWith("//")) return null;
  const absolute = HTTP_ORIGIN.test(raw);
  if (!absolute && !raw.startsWith("/")) return null;
  let u: URL;
  let base: URL;
  try {
    base = new URL(origin);
    u = absolute ? new URL(raw) : new URL(raw, base);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
  if (u.origin !== base.origin) return null;
  return u.href;
}

function asShare(v: unknown, origin: string): Share {
  if (!isObj(v) || typeof v.slug !== "string" || typeof v.url !== "string" || typeof v.title !== "string" || typeof v.public !== "boolean" || !isTime(v.updated_at)) {
    throw badShape("a Share");
  }
  if (v.expires_at !== undefined && v.expires_at !== null && !isTime(v.expires_at)) throw badShape("a Share");
  if (v.metadata !== undefined && !isStringRecord(v.metadata)) throw badShape("a Share");
  if (v.visibility !== undefined && !isVisibility(v.visibility)) throw badShape("a Share");
  const visibility = v.visibility ?? (v.public ? "public" : "gated");
  const normalized = normalizeShareUrl(v.url, origin);
  if (normalized === null) {
    throw new CliError("bad_response", `The Instance returned an unexpected Share URL: ${v.url}`);
  }
  return { ...(v as unknown as Share), url: normalized, visibility };
}

function safeSlugPath(slug: string): string {
  if (!slug || slug === "." || slug === "..") throw new CliError("invalid_slug", `"${slug}" is not a valid Share slug.`);
  return encodeURIComponent(slug);
}

function badShape(what: string): CliError {
  return new CliError("bad_response", `The Instance did not answer with ${what}.`, {
    hint: "Check that the URL is your htmlgate Instance and not a page in front of it.",
  });
}

async function readBounded(res: Response, origin: string): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE_BYTES) break;
      chunks.push(chunk);
    }
  } catch (e) {
    throw new CliError("network_error", `${origin} stopped answering mid-response.`, { cause: e });
  }
  if (size > MAX_RESPONSE_BYTES) throw new CliError("bad_response", `${origin} sent more than ${MAX_RESPONSE_BYTES} bytes, which no API answer needs.`);
  return DEC.decode(Buffer.concat(chunks, size));
}

function metaQuery(qs: URLSearchParams, metadata?: Record<string, string>): string {
  for (const [k, v] of Object.entries(metadata ?? {})) qs.append(`metadata.${k}`, v);
  return qs.toString();
}

function httpError(status: number, parsed: unknown): CliError {
  const err = isObj(parsed) && isObj(parsed.error) ? parsed.error : undefined;
  let code = typeof err?.code === "string" ? err.code : (STATUS_CODES[status] ?? (status >= 500 ? "server_error" : "bad_response"));
  if (status >= 500 && exitCodeFor(code) === 1) code = "server_error";
  const message = typeof err?.message === "string" ? err.message : `HTTP ${status}`;
  return new CliError(code, message, { details: { status } });
}

function parseBlobCheckResponse(checkRes: unknown, batch: string[], missingSet: Set<string>): boolean {
  if (!isObj(checkRes)) throw badShape("blob check response");
  const { missing, missing_indexes: indexes } = checkRes;
  if (indexes !== undefined) {
    if (!Array.isArray(indexes) || missing !== undefined) throw badShape("blob check response");
    let previous = -1;
    for (const index of indexes) {
      if (!isNonNegInt(index) || index <= previous || index >= batch.length) throw badShape("blob check response");
      missingSet.add(batch[index]!);
      previous = index;
    }
    return true;
  }
  if (Array.isArray(missing) && missing.every((h) => typeof h === "string")) {
    for (const h of missing) missingSet.add(h);
    return false;
  }
  throw badShape("blob check response");
}

function retryAfterDelayMs(res: Response): number {
  const raRaw = res.headers.get("retry-after")?.trim() ?? "";
  const raSec = /^[0-9]+$/.test(raRaw) ? Number(raRaw) : 60;
  return raSec === 0 ? 0 : Math.min(120, Math.max(1, raSec)) * 1000;
}

export class InstanceApi {
  constructor(private readonly origin: string, private readonly token: string) {}

  private shareCall(method: Method, path: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<Share> {
    return this.call(method, path, body, false, extraHeaders).then((v) => asShare(v, this.origin));
  }

  publish(content: Content, fields: Fields & { title: string }): Promise<Share> {
    return this.send("POST", "/api/shares", content, fields);
  }

  getShare(slug: string): Promise<Share> {
    return this.shareCall("GET", `/api/shares/${safeSlugPath(slug)}`);
  }

  replace(slug: string, content: Content, fields: Fields, ifMatch?: string): Promise<Share> {
    return this.send("PUT", `/api/shares/${safeSlugPath(slug)}`, content, fields, ifMatch);
  }

  upsertByKey(key: string, content: Content, fields: Fields, ifMatch?: string): Promise<{ share: Share; created: boolean }> {
    const path = `/api/shares/by-key/${encodeURIComponent(key)}`;
    return this.sendWithStatus("PUT", path, content, fields, ifMatch);
  }

  clone(slug: string, opts: Fields & { version?: number } = {}): Promise<Share> {
    return this.shareCall("POST", `/api/shares/${safeSlugPath(slug)}/clone`, opts);
  }

  async diff(slug: string, from: number, to: number): Promise<DiffResult> {
    const v = await this.call("GET", `/api/shares/${safeSlugPath(slug)}/diff?from=${from}&to=${to}`);
    if (!isObj(v) || !Array.isArray(v.added) || !Array.isArray(v.removed) || !Array.isArray(v.modified) || !isNonNegInt(v.unchangedCount)) {
      throw badShape("a Version diff");
    }
    return v as unknown as DiffResult;
  }

  private buildMetaHeader(fields: Fields): string | undefined {
    const payload: Record<string, unknown> = Object.create(null);
    if (fields.title !== undefined) payload.title = fields.title;
    if (fields.description !== undefined) payload.description = fields.description;
    if (fields.metadata !== undefined) payload.metadata = fields.metadata;
    if (fields.expires_at !== undefined) payload.expires_at = fields.expires_at;
    if (fields.provenance !== undefined) payload.provenance = fields.provenance;
    if (Object.keys(payload).length === 0) return undefined;
    const raw = Buffer.from(JSON.stringify(payload), "utf8");
    if (raw.byteLength > MAX_META_HEADER_BYTES) return undefined;
    return raw.toString("base64url");
  }

  private async negotiateMissingBlobs(
    hashes: string[],
    missingSet: Set<string>,
  ): Promise<{ ok: true; compact: boolean } | { ok: false }> {
    let compact = false;
    const check = async (batch: string[], packed?: string) => {
      const body = packed === undefined ? { hashes: batch } : { hashes_b64: packed };
      const checkRes = await this.call("POST", "/api/shares/blobs/check", body, false, COMPACT_CAS_HEADERS, true);
      compact = parseBlobCheckResponse(checkRes, batch, missingSet);
      if (packed !== undefined && !compact) throw badShape("blob check response");
    };
    let mode: "packed" | "json" | "batched" = hashes.length > LEGACY_CHECK_BATCH ? "packed" : "json";
    for (;;) {
      try {
        if (mode === "batched") {
          for (let i = 0; i < hashes.length; i += LEGACY_CHECK_BATCH) {
            await check(hashes.slice(i, i + LEGACY_CHECK_BATCH));
          }
        } else {
          const packed = mode === "packed"
            ? Buffer.concat(hashes.map((hash) => Buffer.from(hash, "hex"))).toString("base64")
            : undefined;
          await check(hashes, packed);
        }
        return { ok: true, compact };
      } catch (e) {
        if (!(e instanceof CliError)) throw e;
        // Negotiate only on the read-only check. Never retry a publish to guess its format.
        if (e.code === "not_found") return { ok: false };
        if (mode === "packed" && e.details?.status === 400 && e.code === "invalid_arg" && e.message === LEGACY_CHECK_MESSAGE) {
          mode = "json";
        } else if (mode !== "batched" && hashes.length > LEGACY_CHECK_BATCH && e.details?.status === 413) {
          mode = "batched";
        } else {
          throw e;
        }
      }
    }
  }

  private async prepareCasManifest(content: Extract<Content, { kind: "site_cas" }>, fields: Fields): Promise<{ manifest: Obj; compact: boolean } | Uint8Array> {
    const uniqueByHash = new Map<string, CasFolderRef>();
    for (const f of content.files) {
      if (!uniqueByHash.has(f.sha256)) uniqueByHash.set(f.sha256, f);
    }
    const missingSet = new Set<string>();
    const negotiated = await this.negotiateMissingBlobs([...uniqueByHash.keys()], missingSet);
    if (!negotiated.ok) {
      const fallbackFiles = await Promise.all(content.files.map(async (f) => ({ path: f.path, data: await readVerifiedCasBlob(f) })));
      return writeZip(fallbackFiles);
    }
    const missing = [...missingSet];
    const CONCURRENCY = 4;
    for (let i = 0; i < missing.length; i += CONCURRENCY) {
      await Promise.all(
        missing.slice(i, i + CONCURRENCY).map(async (hash) => {
          const ref = uniqueByHash.get(hash);
          if (!ref) throw new CliError("unknown", `Server requested unknown hash ${hash}.`);
          const data = await readVerifiedCasBlob(ref);
          await this.call("PUT", `/api/shares/blobs/${hash}`, data, false, { "content-type": "application/octet-stream" }, true);
        }),
      );
    }
    const manifest = {
      kind: "site_cas",
      files: negotiated.compact
        ? content.files.map((f) => [f.path, f.sha256, f.size])
        : content.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size })),
      ...fields,
    };
    return { manifest, compact: negotiated.compact };
  }

  private async send(method: "POST" | "PUT", path: string, content: Content, fields: Fields, ifMatch?: string): Promise<Share> {
    return (await this.sendWithStatus(method, path, content, fields, ifMatch)).share;
  }

  private async sendPage(method: "POST" | "PUT", path: string, html: string, fields: Fields, matchHeader: Record<string, string>): Promise<{ share: Share; created: boolean }> {
    const metaHeader = this.buildMetaHeader(fields);
    const hasFields = fields.title !== undefined || fields.description !== undefined || fields.metadata !== undefined || fields.expires_at !== undefined || fields.provenance !== undefined;
    if (metaHeader !== undefined || !hasFields) {
      try {
        const r = await this.callWithStatus(method, path, html, false, {
          "content-type": "text/html; charset=utf-8",
          ...(metaHeader !== undefined ? { "x-htmlgate-meta": metaHeader } : {}),
          ...matchHeader,
        });
        return { share: asShare(r.body, this.origin), created: r.status === 201 };
      } catch (e) {
        // Automatic JSON fallback if speaking to an older server without raw text/html publish.
        if (!(e instanceof CliError) || (e.details?.status !== 415 && e.code !== "invalid_json")) throw e;
      }
    }
    const r = await this.callWithStatus(method, path, { html, ...fields }, false, matchHeader);
    return { share: asShare(r.body, this.origin), created: r.status === 201 };
  }

  private async sendCas(method: "POST" | "PUT", path: string, content: Extract<Content, { kind: "site_cas" }>, fields: Fields, ifMatch: string | undefined, matchHeader: Record<string, string>): Promise<{ share: Share; created: boolean }> {
    const prepared = await this.prepareCasManifest(content, fields);
    if (prepared instanceof Uint8Array) {
      return this.sendWithStatus(method, path, { kind: "site", zip: prepared }, fields, ifMatch);
    }
    let body: Obj | Buffer = prepared.manifest;
    const headers = { ...matchHeader };
    if (prepared.compact) {
      Object.assign(headers, COMPACT_CAS_HEADERS);
      const raw = Buffer.from(JSON.stringify(prepared.manifest));
      const gzip = gzipSync(raw, { level: 1 });
      body = gzip.length < raw.length ? gzip : raw;
      headers["content-type"] = body === gzip ? "application/gzip" : "application/json";
    }
    const r = await this.callWithStatus(method, path, body, false, headers, true);
    return { share: asShare(r.body, this.origin), created: r.status === 201 };
  }

  private async sendWithStatus(method: "POST" | "PUT", path: string, content: Content, fields: Fields, ifMatch?: string): Promise<{ share: Share; created: boolean }> {
    const matchHeader: Record<string, string> = ifMatch !== undefined ? { "if-match": ifMatch } : {};
    if (content.kind === "page") return this.sendPage(method, path, content.html, fields, matchHeader);
    if (content.kind === "site_cas") return this.sendCas(method, path, content, fields, ifMatch, matchHeader);
    const qs = new URLSearchParams();
    if (fields.title !== undefined) qs.set("title", fields.title);
    if (fields.description !== undefined) qs.set("description", fields.description);
    if (fields.expires_at !== undefined) qs.set("expires_at", fields.expires_at === null ? "never" : String(fields.expires_at));
    if (fields.provenance !== undefined) qs.set("provenance", JSON.stringify(fields.provenance));
    const query = metaQuery(qs, fields.metadata);
    const r = await this.callWithStatus(method, query ? `${path}?${query}` : path, content.zip, false, matchHeader);
    return { share: asShare(r.body, this.origin), created: r.status === 201 };
  }

  patch(slug: string, body: Fields): Promise<Share> {
    return this.shareCall("PATCH", `/api/shares/${safeSlugPath(slug)}`, body);
  }

  async remove(slug: string): Promise<void> {
    await this.call("DELETE", `/api/shares/${safeSlugPath(slug)}`);
  }

  async settings(slug: string, patch?: Partial<ShareSettings>): Promise<ShareSettings> {
    const value = await this.call(patch ? "PATCH" : "GET", `/api/shares/${safeSlugPath(slug)}/settings`, patch, true);
    if (!isObj(value) || !isVisibility(value.visibility) || !isStringRecord(value.tags) || !isStringList(value.emails)) {
      throw badShape("Share settings");
    }
    return { visibility: value.visibility, tags: value.tags, emails: value.emails };
  }

  setPublic(slug: string, isPublic: boolean): Promise<Share> {
    return this.shareCall("POST", `/api/shares/${safeSlugPath(slug)}/visibility`, { public: isPublic });
  }

  async listShares(q: { page?: number; pageSize?: number; metadata?: Record<string, string>; public?: boolean } = {}): Promise<SharePage> {
    const qs = new URLSearchParams();
    if (q.page) qs.set("page", String(q.page));
    if (q.pageSize) qs.set("pageSize", String(q.pageSize));
    qs.set("sortBy", "updated_at");
    if (q.public !== undefined) qs.set("public", String(q.public));
    const body = await this.call("GET", `/api/shares?${metaQuery(qs, q.metadata)}`);
    if (!isObj(body) || !Array.isArray(body.data) || !isObj(body.pagination) || !isNonNegInt(body.pagination.total_pages)) {
      throw badShape("a list of Shares");
    }
    const total = isNonNegInt(body.pagination.total) ? body.pagination.total : body.data.length;
    return { data: body.data.map((v) => asShare(v, this.origin)), total, totalPages: body.pagination.total_pages };
  }

  async versions(slug: string): Promise<Version[]> {
    const body = await this.call("GET", `/api/shares/${safeSlugPath(slug)}/versions`);
    if (!isObj(body) || !Array.isArray(body.data) || !body.data.every((v) => isObj(v) && typeof v.n === "number" && typeof v.size === "number" && isTime(v.created_at) && isObj(v.token) && (v.token.name === null || typeof v.token.name === "string"))) {
      throw badShape("a list of Versions");
    }
    return body.data as Version[];
  }

  async tokens(): Promise<Token[]> {
    const body = await this.call("GET", "/api/tokens");
    if (!isObj(body) || !Array.isArray(body.data) || !body.data.every((t) => isObj(t) && typeof t.id === "string" && typeof t.name === "string" && (t.last_used_at == null || isTime(t.last_used_at)))) {
      throw badShape("a list of tokens");
    }
    return body.data as Token[];
  }

  async revokeToken(id: string): Promise<void> {
    await this.call("DELETE", `/api/tokens/${encodeURIComponent(id)}`);
  }

  private async call(method: Method, path: string, body?: unknown, omitServerError = false, extraHeaders: Record<string, string> = {}, retryRateLimit = false): Promise<unknown> {
    return (await this.callWithStatus(method, path, body, omitServerError, extraHeaders, retryRateLimit)).body;
  }

  private async decodeResponse(res: Response, omitServerError: boolean): Promise<{ status: number; body: unknown }> {
    if (res.status >= 300 && res.status < 400) {
      throw new CliError("redirected", `${this.origin} answered with a redirect (HTTP ${res.status}). The CLI does not follow redirects.`, {
        hint: "Use the Instance's own address. A redirect to a sign-in page means the URL is not the Instance's API.",
      });
    }
    if (res.status === 204) return { status: 204, body: undefined };
    const text = await readBounded(res, this.origin);
    let parsed: unknown;
    try {
      parsed = (res.headers.get("content-type") ?? "").includes("application/json") ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (res.status >= 400) {
      if (omitServerError && (res.status === 400 || res.status === 422)) {
        throw new CliError("invalid_arg", `The Instance rejected the Share settings (HTTP ${res.status}).`);
      }
      throw httpError(res.status, omitServerError ? undefined : parsed);
    }
    if (parsed === undefined) throw badShape("JSON");
    return { status: res.status, body: parsed };
  }

  private async callWithStatus(method: Method, path: string, body?: unknown, omitServerError = false, extraHeaders: Record<string, string> = {}, retryRateLimit = false): Promise<{ status: number; body: unknown }> {
    const rawBytes = body instanceof Uint8Array ? body : undefined;
    const rawString = typeof body === "string" ? body : undefined;
    const reqUrl = new URL(path, this.origin);
    const defaultContentType = rawBytes ? "application/zip" : "application/json";
    const MAX_RATE_LIMIT_RETRIES = 4;
    for (let attempt = 0; ; attempt++) {
      const bearer = this.token.startsWith("hgcap1d.")
        ? await sealCapabilityPop(this.token, method, reqUrl.pathname)
        : this.token;
      let res: Response;
      try {
        res = await fetch(reqUrl.href, {
          method,
          ...(body !== undefined ? { body: rawBytes ?? rawString ?? JSON.stringify(body) } : {}),
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            "user-agent": userAgent(),
            authorization: `Bearer ${bearer}`,
            ...(body !== undefined ? { "content-type": defaultContentType } : {}),
            ...extraHeaders,
          },
        });
      } catch (e) {
        throw new CliError("network_error", `Could not reach ${this.origin}.`, { cause: e });
      }
      if (res.status === 429 && retryRateLimit && attempt < MAX_RATE_LIMIT_RETRIES) {
        await res.body?.cancel().catch(() => {});
        const delayMs = retryAfterDelayMs(res);
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      return this.decodeResponse(res, omitServerError);
    }
  }
}
