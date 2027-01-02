// What a Share answers: its page, its raw HTML, its print view and a site's files, to a person who signed in, to the bearer
// of a sealed ticket, or, when it is Public, to anyone. Each returns null when there is nothing for this reader.
import type { Config, Incoming } from "./config.ts";
import { foldEmail } from "./email.ts";
import { contentTypeFor, ok, page, readStreamText, redirect } from "./http.ts";
import { POSITIVE } from "./ids.ts";
import { SHARE_SANDBOX, viewerPage } from "./pages.ts";
import { withPrintHelper } from "./print.ts";
import { dayFrom, type Kind, type ShareReader, type StoredBody } from "./store.ts";
import { importTicketKey, openTicket, sealTicket, TICKET_TTL_MS, type Ticket } from "./ticket.ts";
import { SITE_LIMITS, siteRequestPath } from "./zip.ts";

/** A person who signed in; `own` when at the Instance's own gate rather than the guests'. */
interface Reader extends ShareReader { own: boolean }

const PRINT_TICKET_TTL_MS = 2 * 60 * 1000;
const TICKET_REDIRECT_GRACE_MS = 24 * 60 * 60 * 1000;
const HTML = "text/html; charset=utf-8";

const RAW_HEADERS = {
  "content-security-policy": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,
  "referrer-policy": "no-referrer",
};

// The only view that may open a dialog, which is how a page saves itself as a PDF. Nothing may frame it.
const PRINT_HEADERS = {
  "content-security-policy": `sandbox ${SHARE_SANDBOX} allow-modals; frame-ancestors 'none'`,
  "referrer-policy": "no-referrer",
};

// A site's files. The document loading them runs in an opaque origin, so every load is cross-origin; the URL
// itself is the permission (a ticket, or a Public Share's), so letting any origin read the answer grants nothing more.
// The sandbox is on every file, so an HTML or SVG file opened on its own is sandboxed too.
const SITE_HEADERS = {
  "content-security-policy": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,
  "cross-origin-resource-policy": "cross-origin",
  "access-control-allow-origin": "*",
  "referrer-policy": "no-referrer",
};

const contentOrigin = (cfg: Config) => (cfg.contentDomain ? `https://${cfg.contentDomain}` : "");

/** On a content host the page that frames a body is on another origin. */
const framed = (headers: Record<string, string>, cfg: Config) =>
  cfg.contentDomain ? { ...headers, "content-security-policy": `${headers["content-security-policy"]} https://${cfg.primaryDomain}` } : headers;

/** Tickets sealed for guests and for the Allowlist do not open each other's gate. */
const audience = (cfg: Config, own: boolean) => (own ? cfg.aud : `${cfg.aud} guest ${cfg.guestAud}`);

const objectsOf = (slug: string) => `bodies/${slug}/`;
const OBJECT_NAME = /^[0-9a-f]{32}$/;

/** Where a browser loads a Version from: a Share's own address, or a ticket only this reader was given. */
async function bodyUrl(cfg: Config, slug: string, { n, kind, key }: { n: number; kind: Kind; key: string }, reader: Reader | null, ttlMs = TICKET_TTL_MS): Promise<string> {
  const host = contentOrigin(cfg);
  const object = `o=${key.slice(objectsOf(slug).length)}`;
  if (kind === "page" && !(reader && host)) return `${host}/${reader ? "s" : "p"}/${slug}/raw?v=${n}&${object}`;
  if (!reader) return `${host}/p/${slug}/${n}/`;
  const ticketKey = (await importTicketKey(cfg.ticketKey))!;
  const sealed = await sealTicket(ticketKey, audience(cfg, reader.own), { slug, n, email: reader.email, exp: Date.now() + ttlMs });
  return kind === "page" ? `${host}/c/${sealed}/raw?${object}` : `${host}/f/${sealed}/`;
}

/**
 * The page that frames a body names its object, so R2 is asked while D1 decides who may read. The name can only be of this
 * Share's own objects, and what it brings is dropped unless D1 gives the same one.
 */
function early({ req, url, env }: Incoming, slug: string): { key: string; body: Promise<ReadableStream | null> } | null {
  const name = url.searchParams.get("o");
  if (!name || req.headers.has("if-none-match") || !OBJECT_NAME.test(name)) return null;
  const key = objectsOf(slug) + name;
  return { key, body: env.BODIES.get(key).then((object) => object?.body ?? null, () => null) };
}

/** Releases an early R2 stream that was not served, so the isolate never leaks an unconsumed body. */
function dropEarly(ctx: ExecutionContext, begun: ReturnType<typeof early>): void {
  if (begun) ctx.waitUntil(begun.body.then((body) => body?.cancel()).catch(() => {}));
}

/** What a ticket opens and for whom. One sealed at the Instance's own gate ends with its reader's place on the Allowlist. */
async function openShareTicket(cfg: Config, sealed: string): Promise<{ t: Ticket; reader: ShareReader } | null> {
  const key = (await importTicketKey(cfg.ticketKey))!;
  const own = await openTicket(key, audience(cfg, true), sealed);
  const t = own ?? (cfg.guestAud ? await openTicket(key, audience(cfg, false), sealed) : null);
  if (!t) return null;
  const email = foldEmail(t.email);
  const member = cfg.allowlist.has(email);
  return own && !member ? null : { t, reader: { email, member } };
}

export async function serveShare(q: Incoming, slug: string, mode: "viewer" | "raw" | "pdf", reader: Reader | null): Promise<Response | null> {
  const { cfg, store, url } = q;
  const v = url.searchParams.get("v");
  if (v !== null && !POSITIVE.test(v)) return null;
  const asked = v === null ? null : Number(v);

  if (mode === "viewer") {
    const found = await store.viewableWithVersions(cfg.author, slug, reader);
    const shown = found?.versions.find(({ n }) => n === (asked ?? found.share.latest_version));
    if (!found || !shown) return null;
    const settings = reader?.email === cfg.author;
    const view = viewerPage(cfg.language, {
      prefix: reader ? "s" : "p", share: found.share, n: shown.n, versions: found.versions.map(({ n }) => n), origin: url.origin,
      frame: await bodyUrl(cfg, slug, shown, reader), frames: contentOrigin(cfg) || undefined,
      settings, erase: settings && reader.own,
    });
    countView(q, slug);
    return page(200, view);
  }

  const begun = mode === "raw" ? early(q, slug) : null;
  let version: Awaited<ReturnType<typeof store.viewableVersion>>;
  try {
    version = await store.viewableVersion(cfg.author, slug, asked, reader);
  } catch (e) {
    dropEarly(q.ctx, begun);
    throw e;
  }
  if (!version) {
    dropEarly(q.ctx, begun);
    return null;
  }
  const isPage = version.kind === "page";
  const address = { ...version, key: version.at.key };
  if (mode === "raw") {
    if (isPage) return stored(q, { ...version, type: HTML }, RAW_HEADERS, reader, begun);
    dropEarly(q.ctx, begun);
    return redirect(await bodyUrl(cfg, slug, address, reader));
  }

  // A site's print view answers here, not at the ticket's address, which browsers print in the page's footer.
  const [baseRes, bodyRes] = await Promise.allSettled([
    isPage ? Promise.resolve(undefined) : bodyUrl(cfg, slug, address, reader, PRINT_TICKET_TTL_MS),
    store.siteBytes(version.at),
  ]);
  if (baseRes.status === "rejected" || bodyRes.status === "rejected") {
    if (bodyRes.status === "fulfilled" && bodyRes.value) q.ctx.waitUntil(bodyRes.value.cancel().catch(() => {}));
    throw baseRes.status === "rejected" ? baseRes.reason : (bodyRes as PromiseRejectedResult).reason;
  }
  const base = baseRes.value, body = bodyRes.value;
  const doc = body && await readStreamText(body, SITE_LIMITS.fileBytes);
  return doc === null ? null : ok(withPrintHelper(doc, base), HTML, PRINT_HEADERS);
}

/**
 * A body as it was published. A Public one may stay in the browser that read it, which asks again before each use: an
 * unchanged page then costs no bytes, and a Share that is taken back still closes at once. No copy of a gated one is kept.
 */
async function stored(
  q: Incoming, { n, type, at }: { n: number; type: string; at: StoredBody }, headers: Record<string, string>, reader: ShareReader | null, begun: ReturnType<typeof early> = null,
): Promise<Response | null> {
  const etag = `"${n}"`;
  const all = framed(reader ? headers : { ...headers, "cache-control": "private, no-cache, no-transform", etag }, q.cfg);
  if (!reader && q.req.headers.get("if-none-match")?.includes(etag)) {
    dropEarly(q.ctx, begun);
    return ok(null, type, all, 304);
  }
  let body: ReadableStream<Uint8Array> | null = null;
  if (begun?.key === at.key) body = await begun.body;
  else dropEarly(q.ctx, begun);
  body ??= await q.store.siteBytes(at);
  return body && ok(body, type, all);
}

/** `rest` is the file's path in the Version as the browser sent it. */
export async function serveSiteFile(q: Incoming, slug: string, n: number, rest: string, reader: ShareReader | null): Promise<Response | null> {
  const path = siteRequestPath(rest);
  const file = path === null ? null : await q.store.siteFile(q.cfg.author, slug, n, path, reader);
  if (!file) return null;
  const { contentType = contentTypeFor(path!), ...at } = file;
  return stored(q, { n, type: contentType, at }, SITE_HEADERS, reader);
}

export async function serveTicketFile(q: Incoming, sealed: string, rest: string): Promise<Response | null> {
  const { req, url, cfg, store } = q;
  const opened = await openShareTicket(cfg, sealed);
  if (!opened) return null;
  const { t, reader } = opened;
  const now = Date.now();
  if (t.exp > now) return serveSiteFile(q, t.slug, t.n, rest, reader);
  // An expired ticket opens nothing. A person who comes back to its page is sent to the Share, which seals a new one.
  const navigating = req.headers.get("sec-fetch-mode") === "navigate" && req.headers.get("sec-fetch-dest") === "document";
  const recent = now - t.exp <= TICKET_REDIRECT_GRACE_MS && siteRequestPath(rest) !== null;
  if (!navigating || !recent || !(await store.viewableVersion(cfg.author, t.slug, null, reader))) return null;
  return redirect(`${url.hostname === cfg.contentDomain ? `https://${cfg.primaryDomain}` : ""}/s/${t.slug}`);
}

export async function serveTicketRaw(q: Incoming, sealed: string): Promise<Response | null> {
  const opened = await openShareTicket(q.cfg, sealed);
  if (!opened || opened.t.exp <= Date.now()) return null;
  const { t, reader } = opened;
  const begun = early(q, t.slug);
  let version: Awaited<ReturnType<typeof q.store.viewableVersion>>;
  try {
    version = await q.store.viewableVersion(q.cfg.author, t.slug, t.n, reader);
  } catch (e) {
    dropEarly(q.ctx, begun);
    throw e;
  }
  if (version?.kind === "page") return stored(q, { ...version, type: HTML }, RAW_HEADERS, reader, begun);
  dropEarly(q.ctx, begun);
  return null;
}

/** Counts a person who opened a Share's page: once a minute per network, and never a prefetch, a frame or a script. */
function countView({ req, env, ctx, store }: Incoming, slug: string): void {
  const limit = env.VIEW_LIMIT;
  if (!limit || req.headers.get("sec-fetch-dest") !== "document" || req.headers.has("sec-purpose")) return;
  const key = `${network(req.headers.get("cf-connecting-ip") ?? "")} ${slug}`;
  ctx.waitUntil((async () => {
    if ((await limit.limit({ key })).success) await store.countView(slug, dayFrom(Date.now(), 0));
  })().catch((e) => console.error("view count", e, "This view is not counted.")));
}

/** An IPv4 address, or an IPv6 address's /64: the block one subscriber is handed (RFC 6177), so moving inside it is one visitor. */
function network(address: string): string {
  if (!address.includes(":")) return address;
  // The URL parser takes an address in any spelling and writes it in one.
  const host = URL.parse(`http://[${address}]`)?.hostname.slice(1, -1) ?? "";
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(host);
  if (mapped) return mapped.slice(1).map((group) => parseInt(group, 16)).map((n) => `${n >> 8}.${n & 255}`).join(".");
  const [left = [], right = []] = host.split("::").map((half) => half.split(":").filter(Boolean));
  return [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right].slice(0, 4).join(":") + "::/64";
}
