// What a Share answers: its page, its raw HTML, its print view and a site's files, to a person who signed in, to the bearer
// of a sealed ticket, or, when it is Public, to anyone. Each returns null when there is nothing for this reader.
import { readBody } from "./cache";
import type { Config, Incoming } from "./config";
import { foldEmail } from "./email";
import { contentTypeFor, ok, page, readStreamText, redirect } from "./http";
import { POSITIVE } from "./ids";
import { SHARE_SANDBOX, viewerPage } from "./pages";
import { withPrintHelper } from "./print";
import { dayFrom, type Kind, type ShareReader, type StoredBody } from "./store";
import { importTicketKey, openTicket, sealTicket, TICKET_TTL_MS, type Ticket } from "./ticket";
import { SITE_LIMITS, siteRequestPath } from "./zip";

/** A person who signed in; `own` when at the Instance's own gate rather than the guests'. */
export interface Reader extends ShareReader { own: boolean }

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

/** Where a browser loads a Version from: a Public Share's own address, or a ticket only this reader was given. */
async function bodyUrl(cfg: Config, slug: string, n: number, kind: Kind, reader: Reader | null, ttlMs = TICKET_TTL_MS): Promise<string> {
  const host = contentOrigin(cfg);
  if (!reader) return kind === "page" ? `${host}/p/${slug}/raw?v=${n}` : `${host}/p/${slug}/${n}/`;
  const key = (await importTicketKey(cfg.ticketKey))!;
  const sealed = await sealTicket(key, audience(cfg, reader.own), { slug, n, email: reader.email, exp: Date.now() + ttlMs });
  return kind === "page" ? `${host}/c/${sealed}/raw` : `${host}/f/${sealed}/`;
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
    const n = asked ?? found?.share.latest_version ?? 0;
    const kind = found?.kinds.get(n);
    if (!found || !kind) return null;
    const settings = reader?.email === cfg.author;
    const view = viewerPage(cfg.language, {
      prefix: reader ? "s" : "p", share: found.share, n, versions: [...found.kinds.keys()], origin: url.origin,
      frame: kind === "page" && !cfg.contentDomain ? undefined : await bodyUrl(cfg, slug, n, kind, reader), frames: contentOrigin(cfg) || undefined,
      settings, erase: settings && reader.own,
    });
    countView(q, slug);
    return page(200, view);
  }

  const version = await store.viewableVersion(cfg.author, slug, asked, reader);
  if (!version) return null;
  const isPage = version.kind === "page";
  if (mode === "raw") return isPage ? stored(q, slug, version.n, HTML, version.at, RAW_HEADERS, reader) : redirect(await bodyUrl(cfg, slug, version.n, version.kind, reader));

  // A site's print view answers here, not at the ticket's address, which browsers print in the page's footer.
  const base = isPage ? undefined : await bodyUrl(cfg, slug, version.n, version.kind, reader, PRINT_TICKET_TTL_MS);
  const body = await store.siteBytes(version.at);
  const doc = body && await readStreamText(body, SITE_LIMITS.fileBytes);
  return doc === null ? null : ok(withPrintHelper(doc, base), HTML, PRINT_HEADERS);
}

/**
 * A body as it was published. A Public one may stay in the browser that read it, which asks again before each use: an
 * unchanged page then costs no bytes, and a Share that is taken back still closes at once. No copy of a gated one is kept.
 */
async function stored(q: Incoming, slug: string, n: number, type: string, at: StoredBody, headers: Record<string, string>, reader: ShareReader | null): Promise<Response | null> {
  const etag = `"${n}"`;
  const all = framed(reader ? headers : { ...headers, "cache-control": "private, no-cache, no-transform", etag }, q.cfg);
  if (!reader && q.req.headers.get("if-none-match")?.includes(etag)) return ok(null, type, all, 304);
  const body = await readBody(q, slug, type, at);
  return body && ok(body, type, all);
}

/** `rest` is the file's path in the Version as the browser sent it. */
export async function serveSiteFile(q: Incoming, slug: string, n: number, rest: string, reader: ShareReader | null): Promise<Response | null> {
  const path = siteRequestPath(rest);
  const file = path === null ? null : await q.store.siteFile(q.cfg.author, slug, n, path, reader);
  if (!file) return null;
  const { contentType = contentTypeFor(path!), ...at } = file;
  return stored(q, slug, n, contentType, at, SITE_HEADERS, reader);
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
  const version = await q.store.viewableVersion(q.cfg.author, t.slug, t.n, reader);
  return version?.kind === "page" ? stored(q, t.slug, version.n, HTML, version.at, RAW_HEADERS, reader) : null;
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
