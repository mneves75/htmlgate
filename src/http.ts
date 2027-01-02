const BASE: Record<string, string> = {
  // no-transform: a zone with Cloudflare's Web Analytics on adds its script to every page a browser opens, Shares included.
  "cache-control": "no-store, no-transform",
  "x-content-type-options": "nosniff",
  // Our own pages send their address to themselves only. A form POST under no-referrer carries
  // Origin: null, which the token page would refuse (found in a real browser on staging).
  "referrer-policy": "same-origin",
  // Without includeSubDomains: the domain can have other hosts that answer on plain http.
  "strict-transport-security": "max-age=31536000",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=(), focus-without-user-activation=()",
};

/** The policy of an answer that is not a document. */
export const SEALED = "default-src 'none'; frame-ancestors 'none'";

const TEXT = /^text\/|[/+](?:json|xml|wasm)\b/;

/** Text goes compressed: the runtime does it for the header alone, and no-transform keeps the edge from doing it. */
export function compressed(req: Request, res: Response): Response {
  // The edge replaces the client's header, and keeps what it said here. A weight of 0 refuses a coding.
  const accepts = new Set(String(req.cf?.clientAcceptEncoding ?? req.headers.get("accept-encoding") ?? "")
    .toLowerCase()
    .split(",")
    .filter((one) => !/;\s*q=0(?:\.0*)?\s*$/.test(one))
    .map((one) => one.split(";")[0]!.trim()));
  const coding = ["br", "gzip"].find((name) => accepts.has(name));
  if (coding && res.body && req.method !== "HEAD" && TEXT.test(res.headers.get("content-type") ?? "")) {
    res.headers.set("content-encoding", coding);
  }
  return res;
}

export function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE, "content-type": "application/json; charset=utf-8", "content-security-policy": SEALED, "x-frame-options": "DENY", ...extra },
  });
}

/** Every code the API answers with. The CLI needs an exit code for each (test/error-codes.ts). */
export type ErrorCode =
  | "unauthorized" | "forbidden" | "not_found" | "version_not_found"
  | "rate_limited" | "quota_exceeded" | "precondition_failed" | "busy"
  | "html_too_large" | "body_too_large" | "site_too_large" | "title_too_long" | "description_too_long"
  | "invalid_arg" | "invalid_json" | "html_required" | "title_required" | "metadata_only_on_patch" | "site_invalid" | "invalid_expiry"
  | "blob_missing" | "sha256_mismatch" | "version_not_cas"
  | "https_required" | "server_misconfigured" | "internal_error";
/** What only the Author's own pages can get. */
type PageErrorCode = "refused" | "stale_sign_in";

export function fail(status: number, code: ErrorCode | PageErrorCode, message: string, extra: Record<string, string> = {}): Response {
  return json(status, { error: { code, message } }, extra);
}

/** One of our own pages, or the parts of one: those load and run nothing by themselves. */
export function page(status: number, { body, csp = SEALED }: { body: string; csp?: string }): Response {
  return new Response(body, { status, headers: { ...BASE, "content-type": "text/html; charset=utf-8", "content-security-policy": csp, "x-frame-options": "DENY" } });
}

/** A body that is neither JSON nor one of our pages. */
export function ok(body: BodyInit | null, contentType: string, extra: Record<string, string> = {}, status: 200 | 304 = 200): Response {
  return new Response(body, { status, headers: { ...BASE, "content-type": contentType, ...extra } });
}

export function redirect(location: string, status: 301 | 303 = 303): Response {
  return new Response(null, { status, headers: { ...BASE, location } });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: BASE });
}

/**
 * A change made with the person's sign-in must come from this Instance's own page.
 * Browsers set Sec-Fetch-Site and no page can forge it, so it decides when present: a Share runs in an
 * opaque origin and its requests are "cross-site". Without it, the Origin must be exactly ours.
 */
export function sameOrigin(req: Request, url: URL): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  return req.headers.get("origin") === url.origin;
}

const TYPES: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8", xml: "application/xml; charset=utf-8", svg: "image/svg+xml; charset=utf-8",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  ico: "image/x-icon", bmp: "image/bmp", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4", webm: "video/webm", pdf: "application/pdf",
  wasm: "application/wasm",
});

export function contentTypeFor(path: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  const ext = dot > slash + 1 ? path.slice(dot + 1).toLowerCase() : "";
  return TYPES[ext] ?? "application/octet-stream";
}

const DEC = new TextDecoder();

export async function readCapped(req: Request, max: number): Promise<string | null> {
  const data = await readCappedBytes(req, max);
  return data === null ? null : DEC.decode(data);
}

export function concatChunks(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return all;
}

export async function readCappedBytes(req: Request, max: number): Promise<Uint8Array | null> {
  const cl = req.headers.get("content-length")?.trim();
  if (cl && /^[0-9]+$/.test(cl) && Number(cl) > max) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.byteLength;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return concatChunks(chunks, size);
}

export async function readStreamBytes(body: ReadableStream<Uint8Array>, max: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  if (signal?.aborted) {
    await body.cancel().catch(() => {});
    return null;
  }
  const reader = body.getReader();
  const onAbort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) return null;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return signal?.aborted ? null : concatChunks(chunks, size);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

export async function readStreamText(body: ReadableStream<Uint8Array>, max: number): Promise<string | null> {
  const bytes = await readStreamBytes(body, max);
  return bytes === null ? null : bytes.byteLength === 0 ? "" : DEC.decode(bytes);
}

export class HttpError extends Error {
  constructor(public status: number, public code: ErrorCode, message: string) {
    super(message);
  }
}
