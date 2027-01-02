import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { sealCapabilityPop } from "./capability.ts";
import { CliError, known, type Code } from "./errors.ts";
import { readUnchanged, type Content, type SiteFile } from "./files.ts";
import { userAgent } from "./useragent.ts";

const gzipAsync = promisify(gzip);
const INCOMPRESSIBLE_EXT = /\.(?:png|jpe?g|webp|avif|gif|woff2?|mp4|webm|mp3|ogg|m4a|gz|br|zst|zip|7z|rar|pdf)$/i;
const TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_META_HEADER_BYTES = 8192;
const UPLOADS_AT_ONCE = 6;
const RATE_LIMIT_RETRIES = 4;
/** Lists of files go as digests in a row, and come back as positions in that row. */
const COMPACT = { "x-htmlgate-compact-cas": "1" };
const STATUS_CODES: Record<number, Code> = { 401: "unauthorized", 403: "forbidden", 404: "not_found", 412: "precondition_failed", 413: "html_too_large", 429: "rate_limited" };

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

interface DiffEntry {
  path: string;
  sha256: string;
  size: number;
  content_type: string;
  old_sha256?: string | null;
  old_size?: number | null;
}

interface DiffResult {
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
  expires_at?: number | null;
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

/** A Share's address as the Instance gives it: whole or from the top of its host, and nowhere but there. */
function shareUrl(raw: string, origin: string): string | null {
  if (UNSAFE_URL_CHARS.test(raw) || !/^(?:https?:\/\/|\/(?!\/))/i.test(raw)) return null;
  const u = URL.parse(raw, origin);
  return u?.origin === origin && !u.username && !u.password ? u.href : null;
}

function asShare(v: unknown, origin: string): Share {
  if (!isObj(v) || typeof v.slug !== "string" || typeof v.url !== "string" || typeof v.title !== "string" || typeof v.public !== "boolean" || !isTime(v.updated_at)
    || (v.expires_at != null && !isTime(v.expires_at)) || (v.visibility !== undefined && !isVisibility(v.visibility))) throw badShape("a Share");
  if (v.metadata !== undefined && !isStringRecord(v.metadata)) throw badShape("a Share");
  const url = shareUrl(v.url, origin);
  if (url === null) throw new CliError("bad_response", `The Instance returned an unexpected Share URL: ${v.url}`);
  return { ...(v as unknown as Share), url, visibility: v.visibility ?? (v.public ? "public" : "gated") };
}

function sharePath(slug: string): string {
  if (!slug || slug === "." || slug === "..") throw new CliError("invalid_slug", `"${slug}" is not a valid Share slug.`);
  return `/api/shares/${encodeURIComponent(slug)}`;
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
  return Buffer.concat(chunks, size).toString("utf8");
}

function metaQuery(metadata: Record<string, string> = {}): URLSearchParams {
  return new URLSearchParams(Object.entries(metadata).map(([k, v]) => [`metadata.${k}`, v]));
}

function fieldsQuery({ title, description, expires_at, provenance, metadata }: Fields): URLSearchParams {
  const qs = metaQuery(metadata);
  if (title !== undefined) qs.set("title", title);
  if (description !== undefined) qs.set("description", description);
  if (expires_at !== undefined) qs.set("expires_at", String(expires_at ?? "never"));
  if (provenance !== undefined) qs.set("provenance", JSON.stringify(provenance));
  return qs;
}

function httpError(status: number, parsed: unknown): CliError {
  const err = isObj(parsed) && isObj(parsed.error) ? parsed.error : undefined;
  const sent = typeof err?.code === "string" ? err.code : (STATUS_CODES[status] ?? (status >= 500 ? "server_error" : "bad_response"));
  const code = status >= 500 && !known(sent) ? "server_error" : sent;
  return new CliError(code as Code, typeof err?.message === "string" ? err.message : `HTTP ${status}`, { details: { status } });
}

/** How long a 429 asks to wait. */
function retryAfterMs(res: Response): number {
  const seconds = res.headers.get("retry-after")?.trim() ?? "";
  return Math.min(120, /^[0-9]+$/.test(seconds) ? Number(seconds) : 60) * 1000;
}

/** True when a binary buffer starts with an already-compressed container header. */
function alreadyCompressed(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  const b0 = b[0]!, b1 = b[1]!, b2 = b[2]!, b3 = b[3]!;
  return (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) // PNG
    || (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) // JPEG
    || (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) // GIF
    || (b0 === 0x77 && b1 === 0x4f && b2 === 0x46 && (b3 === 0x32 || b3 === 0x46)) // WOFF/WOFF2
    || (b0 === 0x1f && b1 === 0x8b) // gzip
    || (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) // zip
    || (b0 === 0x28 && b1 === 0xb5 && b2 === 0x2f && b3 === 0xfd) // zstd
    || (b.length >= 12 && b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) // WebP
    || (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70); // MP4/AVIF ftyp
}

/** A body in gzip, when that saves a tenth of it or more: skips tiny and already-compressed assets, and runs off the main thread. */
async function smaller(body: string | Uint8Array, path?: string): Promise<Uint8Array | null> {
  const size = typeof body === "string" ? Buffer.byteLength(body) : body.byteLength;
  if (size < 128) return null;
  if (path && INCOMPRESSIBLE_EXT.test(path)) return null;
  if (body instanceof Uint8Array && alreadyCompressed(body)) return null;
  const packed = await gzipAsync(body, { level: 5 });
  return packed.length < 0.9 * size ? packed : null;
}

interface Sending {
  headers?: Record<string, string>;
  /** The same body in fewer bytes, for an Instance that reads gzip. */
  packed?: Uint8Array | null;
  /** Waits and sends again when the Instance says to slow down. */
  patient?: boolean;
  /** Keeps the Instance's own words out of the error: they can name the people a Share is for. */
  quiet?: boolean;
}

export class InstanceApi {
  private readonly origin: string;
  private readonly token: string;
  /** An Instance older than 0.10.0 refuses a page or a file in gzip, and stores nothing of it. */
  private readsGzip = true;

  constructor(origin: string, token: string) {
    this.origin = origin;
    this.token = token;
  }

  async publish(content: Content, fields: Fields & { title: string }): Promise<Share> {
    return (await this.send("POST", "/api/shares", content, fields)).share;
  }

  async replace(slug: string, content: Content, fields: Fields, ifMatch?: string): Promise<Share> {
    return (await this.send("PUT", sharePath(slug), content, fields, ifMatch)).share;
  }

  upsertByKey(key: string, content: Content, fields: Fields, ifMatch?: string): Promise<{ share: Share; created: boolean }> {
    return this.send("PUT", `/api/shares/by-key/${encodeURIComponent(key)}`, content, fields, ifMatch);
  }

  getShare(slug: string): Promise<Share> {
    return this.share("GET", sharePath(slug));
  }

  patch(slug: string, body: Fields): Promise<Share> {
    return this.share("PATCH", sharePath(slug), body);
  }

  clone(slug: string, opts: Fields & { version?: number } = {}): Promise<Share> {
    return this.share("POST", `${sharePath(slug)}/clone`, opts);
  }

  setPublic(slug: string, isPublic: boolean): Promise<Share> {
    return this.share("POST", `${sharePath(slug)}/visibility`, { public: isPublic });
  }

  async remove(slug: string): Promise<void> {
    await this.call("DELETE", sharePath(slug));
  }

  async diff(slug: string, from: number, to: number): Promise<DiffResult> {
    const { body } = await this.call("GET", `${sharePath(slug)}/diff?from=${from}&to=${to}`);
    if (!isObj(body) || !Array.isArray(body.added) || !Array.isArray(body.removed) || !Array.isArray(body.modified) || !isNonNegInt(body.unchangedCount)) {
      throw badShape("a Version diff");
    }
    return body as unknown as DiffResult;
  }

  async settings(slug: string, patch?: Partial<ShareSettings>): Promise<ShareSettings> {
    const { body } = await this.call(patch ? "PATCH" : "GET", `${sharePath(slug)}/settings`, patch, { quiet: true });
    if (!isObj(body) || !isVisibility(body.visibility) || !isStringRecord(body.tags) || !isStringList(body.emails)) throw badShape("Share settings");
    return { visibility: body.visibility, tags: body.tags, emails: body.emails };
  }

  async listShares(q: { page?: number; pageSize?: number; metadata?: Record<string, string>; public?: boolean } = {}): Promise<SharePage> {
    const qs = metaQuery(q.metadata);
    qs.set("sortBy", "updated_at");
    for (const key of ["page", "pageSize", "public"] as const) if (q[key] !== undefined) qs.set(key, String(q[key]));
    const { body } = await this.call("GET", `/api/shares?${qs}`);
    if (!isObj(body) || !Array.isArray(body.data) || !isObj(body.pagination) || !isNonNegInt(body.pagination.total_pages)) throw badShape("a list of Shares");
    const total = isNonNegInt(body.pagination.total) ? body.pagination.total : body.data.length;
    return { data: body.data.map((v) => asShare(v, this.origin)), total, totalPages: body.pagination.total_pages };
  }

  async versions(slug: string): Promise<Version[]> {
    const { body } = await this.call("GET", `${sharePath(slug)}/versions`);
    if (!isObj(body) || !Array.isArray(body.data) || !body.data.every((v) => isObj(v) && typeof v.n === "number" && typeof v.size === "number" && isTime(v.created_at) && isObj(v.token) && (v.token.name === null || typeof v.token.name === "string"))) {
      throw badShape("a list of Versions");
    }
    return body.data as Version[];
  }

  async tokens(): Promise<Token[]> {
    const { body } = await this.call("GET", "/api/tokens");
    if (!isObj(body) || !Array.isArray(body.data) || !body.data.every((t) => isObj(t) && typeof t.id === "string" && typeof t.name === "string" && (t.last_used_at == null || isTime(t.last_used_at)))) {
      throw badShape("a list of tokens");
    }
    return body.data as Token[];
  }

  async revokeToken(id: string): Promise<void> {
    await this.call("DELETE", `/api/tokens/${encodeURIComponent(id)}`);
  }

  private async share(method: Method, path: string, body?: unknown): Promise<Share> {
    return asShare((await this.call(method, path, body)).body, this.origin);
  }

  private async send(method: "POST" | "PUT", path: string, content: Content, fields: Fields, ifMatch?: string): Promise<{ share: Share; created: boolean }> {
    const headers: Record<string, string> = ifMatch === undefined ? {} : { "if-match": ifMatch };
    let body: unknown;
    let packed: Uint8Array | null = null;
    if (content.kind === "page") {
      // The page goes as it is, with its fields in a header; in JSON only when they do not fit there.
      const meta = Buffer.from(JSON.stringify(fields));
      const fits = meta.length <= MAX_META_HEADER_BYTES;
      body = fits ? content.html : { html: content.html, ...fields };
      if (fits) {
        Object.assign(headers, { "content-type": "text/html; charset=utf-8", "x-htmlgate-meta": meta.toString("base64url") });
        packed = await smaller(content.html);
      }
    } else if (content.kind === "site_cas") {
      await this.upload(content.files);
      body = await gzipAsync(JSON.stringify({ kind: "site_cas", files: content.files.map((f) => [f.path, f.sha256, f.size]), ...fields }), { level: 5 });
      Object.assign(headers, COMPACT, { "content-type": "application/gzip" });
    } else {
      const qs = fieldsQuery(fields);
      if (qs.size) path += `?${qs}`;
      body = content.zip;
      headers["content-type"] = "application/zip";
    }
    const answer = await this.call(method, path, body, { headers, packed, patient: content.kind === "site_cas" });
    return { share: asShare(answer.body, this.origin), created: answer.status === 201 };
  }

  /** Sends the files the Instance does not hold yet, each once. */
  private async upload(files: SiteFile[]): Promise<void> {
    const distinct = [...new Map(files.map((f) => [f.sha256, f])).values()];
    const hashes_b64 = Buffer.from(distinct.map((f) => f.sha256).join(""), "hex").toString("base64");
    const { body } = await this.call("POST", "/api/shares/blobs/check", { hashes_b64 }, { headers: COMPACT, patient: true });
    const missing = isObj(body) ? body.missing_indexes : undefined;
    if (!Array.isArray(missing) || !missing.every((i) => isNonNegInt(i) && i < distinct.length)) throw badShape("the files it lacks");
    const queue = new Set<number>(missing).values();
    await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, async () => {
      for (const i of queue) {
        const file = distinct[i]!;
        const bytes = await readUnchanged(file);
        const packed = this.readsGzip ? await smaller(bytes, file.path) : null;
        await this.call("PUT", `/api/shares/blobs/${file.sha256}`, bytes, { headers: { "content-type": "application/octet-stream" }, packed, patient: true });
      }
    }));
  }

  private async call(method: Method, path: string, body?: unknown, { headers = {}, packed = null, patient = false, quiet = false }: Sending = {}): Promise<{ status: number; body: unknown }> {
    const url = new URL(path, this.origin);
    const raw = typeof body === "string" || body instanceof Uint8Array;
    for (let waits = 0; ;) {
      const gzip = this.readsGzip ? packed : null;
      const bearer = sealCapabilityPop(this.token, method, url.pathname);
      let res: Response;
      try {
        res = await fetch(url, {
          method,
          ...(body !== undefined ? { body: gzip ?? (raw ? body : JSON.stringify(body)) } : {}),
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            "user-agent": userAgent(),
            authorization: `Bearer ${bearer}`,
            ...(body !== undefined && !raw ? { "content-type": "application/json" } : {}),
            ...headers,
            ...(gzip ? { "content-encoding": "gzip" } : {}),
          },
        });
      } catch (e) {
        throw new CliError("network_error", `Could not reach ${this.origin}.`, { cause: e });
      }
      // It cannot read gzip. Saying so may have used the last write that it allows for now.
      if (gzip && res.status === 400) {
        this.readsGzip = false;
        patient = true;
      } else if (res.status !== 429 || !patient || waits++ === RATE_LIMIT_RETRIES) return this.answer(res, quiet);
      await res.body?.cancel().catch(() => {});
      if (res.status === 429) await new Promise((r) => setTimeout(r, retryAfterMs(res)));
    }
  }

  private async answer(res: Response, quiet: boolean): Promise<{ status: number; body: unknown }> {
    if (res.status >= 300 && res.status < 400) {
      throw new CliError("redirected", `${this.origin} answered with a redirect (HTTP ${res.status}). The CLI does not follow redirects.`, {
        hint: "Use the Instance's own address. A redirect to a sign-in page means the URL is not the Instance's API.",
      });
    }
    if (res.status === 204) return { status: 204, body: undefined };
    const text = await readBounded(res, this.origin);
    let body: unknown;
    try {
      body = (res.headers.get("content-type") ?? "").includes("application/json") ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (quiet && (res.status === 400 || res.status === 422)) throw new CliError("invalid_arg", `The Instance rejected the Share settings (HTTP ${res.status}).`);
    if (res.status >= 400) throw httpError(res.status, quiet ? undefined : body);
    if (body === undefined) throw badShape("JSON");
    return { status: res.status, body };
  }
}
