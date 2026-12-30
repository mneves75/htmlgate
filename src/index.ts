// Entry point. Routes are matched exactly: Access matches its public paths loosely (issue #18),
// so anything that is not one of these exact shapes gets the same not-found answer.
import { WorkerEntrypoint } from "cloudflare:workers";
import { guest, person } from "./access";
import { handleApi, parseSettings } from "./api";
import { MAX_CACHE_PURGE_TAGS, purgeShareCache } from "./cache";
import { isTokenRole, mintCapabilityRoot, parseTokenTtlMs, type TokenRole } from "./capability";
import { readConfig, type Config, type Env, type Language } from "./config";
import { foldEmail } from "./email";
import { bytes, contentTypeFor, copyResponse, fail, HttpError, notModified, readCapped, readStreamText, redirect, stream, text } from "./http";
import { serveShareSettings } from "./share-settings";
import { POSITIVE, SLUG, newToken, randomHex, sha256Hex } from "./ids";
import ogPoster from "../site/public/media/htmlgate-15s.jpg";
import { SHARE_SANDBOX, HOME_SHARES, homePage, metricsPage, notFoundPage, tokensPage, viewerPage, type HomeNote, type PageResult, type Visitor } from "./pages";
import { CLEANUP_BATCH, dayFrom, Store, type ShareReader } from "./store";
import { importTicketKey, openTicket, sealTicket, TICKET_TTL_MS, type Ticket } from "./ticket";
import { handleUiApi } from "./ui-api";
import { UI_ASSETS } from "./ui/generated-assets";
import { decodeCasEntry, decodeEntry, SITE_LIMITS, siteRequestPath } from "./zip";

async function html(status: number, page: PageResult | Promise<PageResult>): Promise<Response> {
  const p = await page;
  return text(status, p.body, "text/html; charset=utf-8", { "content-security-policy": p.csp, "x-frame-options": "DENY" });
}

const notFound = (lang: Language, opts: { signInPath?: string; home?: "author" | "viewer" } = {}) => html(404, notFoundPage(lang, opts));

const ROBOTS = "User-agent: *\nAllow: /p/\nDisallow: /\n";
const CONTENT_ROBOTS = "User-agent: *\nDisallow: /\n";

const CARD_IMAGE = /^\/p\/([A-Za-z0-9]{12})\/card\.jpg$/;
const OG_IMAGE_TYPE = "image/jpeg";
const VIEW = /^\/(s|p)\/([A-Za-z0-9]{12})(\/raw|\/pdf)?$/;
const SETTINGS = /^\/shares\/([A-Za-z0-9]{12})\/settings$/;
type ShareMode = "viewer" | "raw" | "pdf";
const shareMode = (suffix: string | undefined): ShareMode => (suffix === "/pdf" ? "pdf" : suffix === "/raw" ? "raw" : "viewer");
const METRICS_SHARES = 500;
const PUBLIC_FILE = /^\/p\/([A-Za-z0-9]{12})\/([1-9][0-9]{0,8})\/(.*)$/;
const TICKET_FILE = /^\/f\/([A-Za-z0-9_-]{40,1536})\/(.*)$/;
const TICKET_RAW = /^\/c\/([A-Za-z0-9_-]{40,1536})\/raw$/;
const MAX_FORM_BYTES = 4 * 1024;
const TICKET_REDIRECT_GRACE_MS = 24 * 60 * 60 * 1000;
const PRINT_TICKET_TTL_MS = 2 * 60 * 1000;
const CTX_BY_URL = new WeakMap<URL, ExecutionContext>();
const CTX_BY_READER = new WeakMap<ShareReader, ExecutionContext>();
type ExportsWithCache = {
  BodyCache?: {
    fetch(req: Request): Promise<Response>;
    purgeShare?(slugs: string[]): Promise<{ ok: boolean; errors?: string[] }>;
  };
};

export class BodyCache extends WorkerEntrypoint<Env> {
  async purgeShare(slugs: string[]): Promise<{ ok: boolean; errors?: string[] }> {
    const purgeFn = this.ctx?.cache?.purge;
    if (!purgeFn) return { ok: true };
    const clean = [...new Set(slugs)].filter((s) => typeof s === "string" && SLUG.test(s));
    if (clean.length === 0) return { ok: true };
    const errors: string[] = [];
    for (let i = 0; i < clean.length; i += MAX_CACHE_PURGE_TAGS) {
      const tags = clean.slice(i, i + MAX_CACHE_PURGE_TAGS).map((s) => `share-${s}`);
      try {
        const res = (await purgeFn.call(this.ctx.cache, { tags })) as { ok?: boolean; success?: boolean; errors?: unknown[] } | undefined;
        if (res && typeof res === "object" && (res.ok === false || res.success === false)) {
          errors.push(`chunk@${i}: ${JSON.stringify(res.errors ?? res)}`);
        }
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    if (errors.length > 0) {
      console.error("cache purge", errors, "Cached bodies stay until they expire; D1 still decides who reads them.");
      return { ok: false, errors };
    }
    return { ok: true };
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "GET" || url.pathname !== "/v1/body") {
      return fail(404, "not_found", "Unknown BodyCache endpoint.");
    }
    const slug = url.searchParams.get("slug") ?? "";
    const key = url.searchParams.get("key") ?? "";
    const ct = url.searchParams.get("ct") || "application/octet-stream";
    const offsetParam = url.searchParams.get("offset");
    const lengthParam = url.searchParams.get("length");
    const usizeParam = url.searchParams.get("usize");
    const methodParam = url.searchParams.get("method");
    if (!SLUG.test(slug) || (!key.startsWith(`bodies/${slug}/`) && !key.startsWith("blobs/"))) {
      return fail(400, "invalid_arg", "Invalid BodyCache key.");
    }
    const store = new Store(this.env.DB, this.env.BODIES);
    let body: ReadableStream<Uint8Array> | null;
    if (offsetParam !== null && lengthParam !== null && usizeParam !== null && methodParam !== null) {
      const offset = Number(offsetParam);
      const csize = Number(lengthParam);
      const size = Number(usizeParam);
      const method = Number(methodParam);
      if (
        !Number.isSafeInteger(offset) || offset < 0
        || !Number.isSafeInteger(csize) || csize < 0
        || !Number.isSafeInteger(size) || size < 0
        || (method !== 0 && method !== 8)
      ) {
        return fail(400, "invalid_arg", "Invalid site entry slice.");
      }
      body = await store.siteBytes({ key, entry: { path: "index.html", offset, csize, size, method } });
    } else {
      const sizeParam = url.searchParams.get("size");
      const size = sizeParam !== null ? Number(sizeParam) : undefined;
      body = await store.siteBytes({ key, ...(size !== undefined && Number.isSafeInteger(size) && size >= 0 ? { size } : {}) });
    }
    if (!body) return fail(404, "not_found", "Missing object.");
    return stream(body, ct, {
      "cache-control": "public, max-age=31536000, immutable",
      "cache-tag": `share-${slug}`,
    });
  }
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    CTX_BY_URL.set(url, ctx);
    let res: Response;
    try {
      res = await route(req, env, ctx, url);
    } catch (e) {
      console.error("unhandled", e);
      res = fail(500, "internal_error", "Something went wrong on this Instance.");
    }
    return url.pathname.startsWith("/f/") || url.pathname.startsWith("/c/") ? noReferrer(res) : res;
  },

  /**
   * Hourly (wrangler.jsonc triggers): purge expired Shares, drain pending erase sweeps, then delete due bodies.
   * Each run handles two expiry batches, one pass of up to ten erase sweeps and six trash
   * batches so normal runs stay within the 50-subrequest Workers Free ceiling. R2 pagination and the
   * number of keys in each sweep affect the total binding calls.
   * A failed step is logged and the other steps still run. Pending work is retried next hour.
   */
  async scheduled(_controller: ScheduledController, env: Env, ctx?: ExecutionContext): Promise<void> {
    const store = new Store(env.DB, env.BODIES);
    const trackCache = env.BODY_CACHE_ENABLED?.trim() === "1";
    const expiredSlugs = new Set<string>();
    const steps: [string, () => Promise<void>][] = [
      ["expire", () => drain(() => store.expire(Date.now(), trackCache ? expiredSlugs : undefined), 2)],
      ["erase-sweeps", async () => { await store.drainEraseSweeps(); }],
      ["trash", () => drain(() => store.emptyTrash(), 6)],
    ];
    const failures: unknown[] = [];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (e) {
        console.error("scheduled", name, e, "The other cleanup steps still run, and the next hour tries again.");
        failures.push(e);
      }
    }
    if (expiredSlugs.size > 0) purgeShareCache(ctx, expiredSlugs, trackCache);
    if (failures.length) throw failures[0];
  },
} satisfies ExportedHandler<Env>;

async function drain(step: () => Promise<number>, rounds: number): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if ((await step()) < CLEANUP_BATCH) return;
  }
}

async function route(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const path = url.pathname;

  const insecure = cleartext(req, url);
  if (insecure) return insecure;

  if (path === "/robots.txt" && (req.method === "GET" || req.method === "HEAD")) {
    const isContentHost = Boolean(env.CONTENT_DOMAIN && url.hostname.toLowerCase() === env.CONTENT_DOMAIN.trim().toLowerCase());
    return text(200, req.method === "HEAD" ? "" : isContentHost ? CONTENT_ROBOTS : ROBOTS, "text/plain; charset=utf-8");
  }

  const cfg = readConfig(env);
  if (!cfg) return fail(503, "server_misconfigured", "This Instance is missing its settings. The Operator must run setup.");

  if (cfg.contentDomain && url.hostname.toLowerCase() === cfg.contentDomain) {
    return handleContentDomain(req, env, ctx, cfg, url);
  }

  const card = CARD_IMAGE.exec(path);
  if (card && (req.method === "GET" || req.method === "HEAD")) {
    const share = await new Store(env.DB, env.BODIES).viewableVersion(cfg.author, card[1]!, true, null);
    if (!share) return notFound(cfg.language, { signInPath: `/s/${card[1]}` });
    return bytes(ogPoster, OG_IMAGE_TYPE, { "cache-control": "public, max-age=31536000, immutable", "cross-origin-resource-policy": "cross-origin" });
  }


  if (path === "/api" || path.startsWith("/api/")) return handleApi(req, env, ctx, cfg, url);

  return handlePeople(req, env, ctx, cfg, url);
}

async function handleContentDomain(req: Request, env: Env, ctx: ExecutionContext, cfg: Config, url: URL): Promise<Response> {
  const path = url.pathname;
  if (path === "/robots.txt" && (req.method === "GET" || req.method === "HEAD")) {
    return text(200, req.method === "HEAD" ? "" : CONTENT_ROBOTS, "text/plain; charset=utf-8");
  }
  if (req.method !== "GET") return notFound(cfg.language);
  const ticket = TICKET_FILE.exec(path);
  if (ticket) return await serveTicketFile(req, env, cfg, ticket[1]!, ticket[2]!, ctx);
  const ticketRaw = TICKET_RAW.exec(path);
  if (ticketRaw) return await serveTicketRaw(env, cfg, ticketRaw[1]!, ctx);
  const pub = PUBLIC_FILE.exec(path);
  if (pub) return (await serveSiteFile(env, cfg, pub[1]!, Number(pub[2]), pub[3]!, true, undefined, ctx)) ?? notFound(cfg.language);
  const view = VIEW.exec(path);
  if (view && view[1] === "p" && view[3] === "/raw") {
    return (await serveShare(env, cfg, url, "p", view[2]!, "raw", null)) ?? notFound(cfg.language);
  }
  return notFound(cfg.language);
}

async function handlePreAuth(req: Request, env: Env, ctx: ExecutionContext, cfg: Config, url: URL, path: string, view: RegExpExecArray | null): Promise<Response | null> {
  if (view && view[1] === "p") {
    if (req.method !== "GET") return notFound(cfg.language, { signInPath: `/s/${view[2]}` });
    const mode = shareMode(view[3]);
    const res = await serveShare(env, cfg, url, "p", view[2]!, mode, null);
    return res === null ? notFound(cfg.language, { signInPath: `/s/${view[2]}` }) : counted(req, env, ctx, view[2]!, mode !== "viewer", res);
  }
  const pub = PUBLIC_FILE.exec(path);
  if (pub) {
    if (req.method !== "GET") return notFound(cfg.language, { signInPath: `/s/${pub[1]}` });
    return (await serveSiteFile(env, cfg, pub[1]!, Number(pub[2]), pub[3]!, true, undefined, ctx)) ?? notFound(cfg.language, { signInPath: `/s/${pub[1]}` });
  }
  if (path === "/p" || path.startsWith("/p/") || path === "/robots.txt") return notFound(cfg.language);
  const ticket = TICKET_FILE.exec(path);
  if (ticket) return req.method === "GET" ? await serveTicketFile(req, env, cfg, ticket[1]!, ticket[2]!, ctx) : await notFound(cfg.language);
  if (path.startsWith("/f/")) return notFound(cfg.language);
  return null;
}

function serveSettingsRoute(req: Request, visitor: Visitor, slug: string, issuedAt: number, url: URL, author: string, store: Store, ctx?: ExecutionContext, bodyCacheEnabled = false): Promise<Response> {
  return serveShareSettings(req, visitor, slug, issuedAt, sameOrigin(req, url), {
    read: () => store.getSettingsWithMeta(author, slug),
    write: async (form, currentIssuedAt) => {
      const { revision, ...rest } = form;
      let fields;
      try {
        fields = parseSettings(rest);
      } catch (error) {
        if (error instanceof HttpError && error.status === 400) return "invalid";
        throw error;
      }
      const expectedRev = revision !== undefined ? Number(revision) : undefined;
      const res = await store.updateSettingsAtomic(author, slug, fields, currentIssuedAt, Date.now(), expectedRev, true);
      if (res.status === "saved") purgeShareCache(ctx, slug, bodyCacheEnabled);
      if ((res.status === "conflict" || res.status === "stale") && res.current) {
        return {
          status: res.status,
          current: {
            title: res.title ?? slug,
            settings: res.current,
            suggestedTags: res.suggestedTags ?? [],
            revision: res.revision ?? "",
          },
        };
      }
      return res.status;
    },
  });
}

async function renderEraseFailure(
  store: Store,
  author: string,
  visitor: Visitor,
  issuedAt: number,
  status: number,
  note: HomeNote,
  prefetchedRecent?: Awaited<ReturnType<Store["recentSharesWithViews"]>>,
): Promise<Response> {
  const sinceDay = dayFrom(Date.now(), -29);
  if (status === 413 && await store.isSignInStale(issuedAt)) {
    const recent = await store.recentSharesWithViews(author, HOME_SHARES, sinceDay);
    return html(403, homePage(visitor, recent, { error: "stale-sign-in" }, recent.views));
  }
  const recent = prefetchedRecent ?? await store.recentSharesWithViews(author, HOME_SHARES, sinceDay);
  return html(status, homePage(visitor, recent, note, recent.views));
}

type TokenCreateInput = {
  name: string;
  role: TokenRole;
  shareSlug: string | null;
  expiresAt: number | null;
  maxExpiryDays: number | null;
  allowPublicWrite: boolean;
  attenuatable: boolean;
};

function parseAllowPublicWriteFlag(raw: string | null, role: TokenRole): boolean | null {
  const flag = raw === null ? "" : raw.trim();
  if (flag === "" || flag === "auto") return role === "full";
  if (flag === "1" || flag === "on" || flag === "true") return true;
  if (flag === "0" || flag === "off" || flag === "false") return false;
  return null;
}

function parseTokenCreateInput(params: URLSearchParams, cfg: Config, now: number): TokenCreateInput | "bad-name" | "bad-scope" {
  const name = (params.get("name") ?? "").trim();
  if (!name || name.length > 64 || /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u.test(name)) {
    return "bad-name";
  }
  const roleRaw = (params.get("role") ?? "full").trim() || "full";
  if (!isTokenRole(roleRaw)) return "bad-scope";
  const role: TokenRole = roleRaw;
  const rawSlug = (params.get("share_slug") ?? "").trim();
  if ((role === "slug_writer" && !SLUG.test(rawSlug)) || (role !== "slug_writer" && rawSlug !== "")) return "bad-scope";

  const expiresRaw = (params.get("expires_in") ?? "").trim();
  let expiresAt: number | null = null;
  if (expiresRaw !== "") {
    const ttlMs = parseTokenTtlMs(expiresRaw);
    if (ttlMs === null) return "bad-scope";
    expiresAt = now + ttlMs;
  }

  const maxExpRaw = (params.get("max_expiry_days") ?? "").trim();
  let maxExpiryDays: number | null = null;
  if (maxExpRaw !== "") {
    if (!/^[1-9][0-9]{0,3}$/.test(maxExpRaw)) return "bad-scope";
    maxExpiryDays = Number(maxExpRaw);
    if (maxExpiryDays < 1 || maxExpiryDays > 3650 || (cfg.maxExpiryDays !== undefined && maxExpiryDays > cfg.maxExpiryDays)) {
      return "bad-scope";
    }
  }

  const allowPublicWrite = parseAllowPublicWriteFlag(params.get("allow_public_write"), role);
  if (allowPublicWrite === null) return "bad-scope";
  const attenuatableFlag = params.get("attenuatable");
  return {
    name,
    role,
    shareSlug: role === "slug_writer" ? rawSlug : null,
    expiresAt,
    maxExpiryDays,
    allowPublicWrite,
    attenuatable: attenuatableFlag === "1" || attenuatableFlag === "on" || attenuatableFlag === "true",
  };
}

async function handleTokenPost(req: Request, url: URL, path: string, cfg: Config, visitor: Visitor, store: Store, issuedAt: number, lost: () => Promise<Response>): Promise<Response> {
  if (!sameOrigin(req, url)) return html(403, tokensPage(visitor, await store.listTokens(cfg.author), undefined, "refused"));
  if (path === "/tokens") {
    const raw = await readCapped(req, MAX_FORM_BYTES);
    if (raw === null) return html(413, tokensPage(visitor, await store.listTokens(cfg.author), undefined, "too-large"));
    const now = Date.now();
    const spec = parseTokenCreateInput(new URLSearchParams(raw), cfg, now);
    if (typeof spec === "string") return html(400, tokensPage(visitor, await store.listTokens(cfg.author), undefined, spec));
    const id = randomHex(6);
    const minted = spec.attenuatable ? await mintCapabilityRoot(id) : null;
    const token = minted ? minted.token : newToken();
    const digest = minted ? minted.digest : await sha256Hex(token);
    const out: { tokens?: Awaited<ReturnType<Store["listTokens"]>> } = {};
    if (!(await store.createToken(id, cfg.author, spec.name, digest, now, issuedAt, out, {
      role: spec.role,
      expiresAt: spec.expiresAt,
      shareSlug: spec.shareSlug,
      maxExpiryDays: spec.maxExpiryDays,
      allowPublicWrite: spec.allowPublicWrite,
      publicKey: minted ? minted.publicKey : null,
    }))) {
      return html(403, tokensPage(visitor, out.tokens ?? await store.listTokens(cfg.author), undefined, "stale-sign-in"));
    }
    return html(200, tokensPage(visitor, out.tokens ?? await store.listTokens(cfg.author), { name: spec.name, token }));
  }
  const m = /^\/tokens\/([0-9a-f]{12})\/revoke$/.exec(path);
  if (!m) return lost();
  const revoked = await store.revokeTokenFromSignIn(cfg.author, m[1]!, Date.now(), issuedAt);
  if (revoked === "stale-sign-in") {
    return html(403, tokensPage(visitor, await store.listTokens(cfg.author), undefined, "stale-sign-in"));
  }
  return redirect("/tokens");
}

// RFC 9110 §13.1.2 uses weak comparison. Commas and asterisks inside a quoted opaque tag are data, never list separators.
function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  const list = ifNoneMatch?.trim();
  if (!list) return false;
  if (list === "*" || list === etag) return true;
  // Sticky scans cannot skip malformed members to find a later match.
  const member = /[ \t,]*(?:W\/)?("[^"]*")[ \t]*/y;
  for (let match = member.exec(list); match; match = member.exec(list)) {
    if (match[1] === etag) return true;
    if (list[member.lastIndex] !== ",") break;
  }
  return false;
}

function serveUiAsset(method: "GET" | "HEAD", req: Request, path: string): Response | null {
  const asset = Object.hasOwn(UI_ASSETS, path) ? UI_ASSETS[path] : undefined;
  if (!asset) return null;
  const headers = {
    "cache-control": "private, max-age=31536000, immutable",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    etag: asset.etag,
  };
  if (matchesEtag(req.headers.get("if-none-match"), asset.etag)) return notModified(headers);
  return text(200, method === "HEAD" ? "" : asset.body, asset.contentType, headers);
}

async function handleAuthorHomeGet(url: URL, cfg: Config, visitor: Visitor, isAuthor: boolean, store: Store): Promise<Response> {
  const erased = url.searchParams.get("erased");
  const asked = isAuthor && erased !== null && SLUG.test(erased);
  const [target, recent] = asked
    ? await store.homeWithErased(cfg.author, HOME_SHARES, dayFrom(Date.now(), -29), erased)
    : [null, await (isAuthor ? store.recentSharesWithViews(cfg.author, HOME_SHARES, dayFrom(Date.now(), -29)) : null)];
  return html(200, homePage(visitor, recent, asked && !target ? { erased } : undefined, recent?.views, true));
}

async function prepareEraseTarget(
  store: Store,
  author: string,
  fields: URLSearchParams,
  issuedAt: number,
): Promise<
  | { status: number; note: HomeNote; recent?: Awaited<ReturnType<Store["recentSharesWithViews"]>> }
  | { slug: string; title: string; keys: string[]; recent?: Awaited<ReturnType<Store["recentSharesWithViews"]>> }
> {
  const slug = shareSlug(fields.get("share") ?? "");
  const sinceDay = dayFrom(Date.now(), -29);
  if (slug === null) {
    const check = await store.eraseStep1(author, "", issuedAt, HOME_SHARES, sinceDay);
    return { status: check.stale ? 403 : 400, note: { error: check.stale ? "stale-sign-in" : "bad-share" }, recent: check.recent };
  }
  if (fields.get("confirm") !== "1") {
    const check = await store.eraseStep1(author, slug, issuedAt, HOME_SHARES, sinceDay);
    if (check.stale) return { status: 403, note: { error: "stale-sign-in" }, recent: check.recent };
    if (!check.target) return { status: 404, note: { error: "no-share" }, recent: check.recent };
    return { slug, title: check.target.title, keys: [], recent: check.recent };
  }
  const pre = await store.erasePreflight(author, slug, issuedAt);
  if (pre.stale) return { status: 403, note: { error: "stale-sign-in" } };
  if (!pre.target) return { status: 404, note: { error: "no-share" } };
  return { slug, title: "", keys: pre.target.keys };
}

async function serveViewRequest(req: Request, env: Env, ctx: ExecutionContext, cfg: Config, url: URL, slug: string, rawMode: string | undefined, signedIn: Awaited<ReturnType<typeof person>>): Promise<Response> {
  const viewer = signedIn ?? await guest(req, cfg);
  const lost = () => notFound(cfg.language, { home: viewer?.email === cfg.author ? "author" : "viewer" });
  if (!viewer) return lost();
  const reader = { email: viewer.email, member: signedIn !== null || cfg.allowlist.has(viewer.email) };
  const mode = shareMode(rawMode);
  const res = await serveShare(env, cfg, url, "s", slug, mode, reader, signedIn !== null);
  return res === null ? lost() : counted(req, env, ctx, slug, mode !== "viewer", res);
}

async function handleAuthorMetrics(cfg: Config, visitor: Visitor, store: Store): Promise<Response> {
  const recent = await store.recentSharesWithViews(cfg.author, METRICS_SHARES, dayFrom(Date.now(), -29));
  return html(200, metricsPage(visitor, recent.shares, recent.views, { total: recent.total, publicTotal: recent.publicTotal, allTags: recent.allTags, interactive: true }));
}

async function handleNonEraseRoute(
  req: Request,
  ctx: ExecutionContext,
  cfg: Config,
  url: URL,
  path: string,
  visitor: Visitor,
  isAuthor: boolean,
  store: Store,
  issuedAt: number,
  lost: () => Promise<Response>,
): Promise<Response | null> {
  if (isAuthor && (req.method === "GET" || req.method === "HEAD")) {
    const assetRes = serveUiAsset(req.method, req, path);
    if (assetRes) return assetRes;
  }
  if (path.startsWith("/ui/api/")) {
    if (!isAuthor) return lost();
    return (await handleUiApi(req, url, cfg.author, issuedAt, sameOrigin(req, url), store, ctx, cfg.bodyCacheEnabled === true)) ?? lost();
  }
  const settings = SETTINGS.exec(path);
  if (settings) return serveSettingsRoute(req, visitor, settings[1]!, issuedAt, url, cfg.author, store, ctx, cfg.bodyCacheEnabled === true);
  if (path === "/" && req.method === "GET") return handleAuthorHomeGet(url, cfg, visitor, isAuthor, store);
  if (path === "/metrics") {
    if (!isAuthor) return lost();
    if (req.method !== "GET") return lost();
    return handleAuthorMetrics(cfg, visitor, store);
  }
  if (path === "/tokens" || path.startsWith("/tokens/")) {
    if (!isAuthor) return lost();
    if (req.method === "GET" && path === "/tokens") return html(200, tokensPage(visitor, await store.listTokens(cfg.author), undefined, undefined, true));
    if (req.method !== "POST") return lost();
    return handleTokenPost(req, url, path, cfg, visitor, store, issuedAt, lost);
  }
  return null;
}

async function handlePeople(req: Request, env: Env, ctx: ExecutionContext, cfg: Config, url: URL): Promise<Response> {
  const path = url.pathname;
  const view = VIEW.exec(path);
  const preAuth = await handlePreAuth(req, env, ctx, cfg, url, path, view);
  if (preAuth) return preAuth;

  const signedIn = await person(req, cfg);
  if (view && req.method === "GET") return serveViewRequest(req, env, ctx, cfg, url, view[2]!, view[3], signedIn);
  if (!signedIn) return notFound(cfg.language, { home: "viewer" });
  const isAuthor = signedIn.email === cfg.author;
  const visitor: Visitor = { email: signedIn.email, isAuthor, origin: url.origin, lang: cfg.language };
  const store = new Store(env.DB, env.BODIES);
  const lost = () => notFound(cfg.language, { home: isAuthor ? "author" : "viewer" });

  if (path === "/erase") {
    if (!isAuthor || req.method !== "POST") return lost();
    const again = (status: number, note: HomeNote, recent?: Awaited<ReturnType<Store["recentSharesWithViews"]>>) =>
      renderEraseFailure(store, cfg.author, visitor, signedIn.issuedAt, status, note, recent);
    if (!sameOrigin(req, url)) return again(403, { error: "refused" });
    if (!Number.isFinite(signedIn.issuedAt) || signedIn.issuedAt <= 0) return again(403, { error: "stale-sign-in" });
    const form = await readCapped(req, MAX_FORM_BYTES);
    if (form === null) return again(413, { error: "too-large" });
    const fields = new URLSearchParams(form);
    const target = await prepareEraseTarget(store, cfg.author, fields, signedIn.issuedAt);
    if ("note" in target) return again(target.status, target.note, target.recent);
    const { slug } = target;
    if (fields.get("confirm") !== "1") return again(200, { confirm: { slug, title: target.title } });
    const erased = await store.eraseShare(cfg.author, slug, signedIn.issuedAt);
    if (erased === "stale-sign-in") return again(403, { error: "stale-sign-in" });
    if (erased !== "erased") return again(404, { error: "no-share" });
    purgeShareCache(ctx, slug, cfg.bodyCacheEnabled === true);
    ctx.waitUntil(store.eraseBodies(slug, target.keys).catch((e) => console.error("erase cleanup", e, "The hourly cleanup deletes these bodies instead.")));
    return redirect(`/?erased=${slug}`);
  }
  return (await handleNonEraseRoute(req, ctx, cfg, url, path, visitor, isAuthor, store, signedIn.issuedAt, lost)) ?? lost();
}

const SHARE_INPUT = /^(?:(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s]+)?\/[sp]\/)?([A-Za-z0-9]{12})(?:\/(?:raw|pdf))?\/?(?:[?#]\S*)?$/;
const shareSlug = (input: string): string | null => SHARE_INPUT.exec(input.trim())?.[1] ?? null;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function cleartext(req: Request, url: URL): Response | null {
  if (url.protocol !== "http:" || LOOPBACK.has(url.hostname)) return null;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/") || (req.method !== "GET" && req.method !== "HEAD")) {
    return fail(403, "https_required", "This Instance answers API requests and changes over https only.");
  }
  // To the default https port: Cloudflare's other plain http ports (8080, 8880, ...) are not https ports.
  const secure = new URL(url);
  secure.protocol = "https:";
  secure.port = "";
  return redirect(secure.href, 301);
}

/**
 * A change made with the person's sign-in must come from this Instance's own page.
 * Browsers set Sec-Fetch-Site and no page can forge it, so it decides when present: a Share runs in an
 * opaque origin and its requests are "cross-site". Without it, the Origin must be exactly ours.
 */
function sameOrigin(req: Request, url: URL): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  return req.headers.get("origin") === url.origin;
}

const RAW_HEADERS = {
  "content-security-policy": `sandbox ${SHARE_SANDBOX}; frame-ancestors 'self'`,
  "referrer-policy": "no-referrer",
};

// Explicit HTML-to-PDF export view: preserves the opaque sandbox (no allow-same-origin),
// forbids framing, and grants allow-modals ONLY here so window.print() can trigger Save as PDF.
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

const PRINT_HELPER = `<style data-htmlgate-print>@page{margin:12mm}@media print{html,body{height:auto!important;max-height:none!important;overflow:visible!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}h1,h2,h3,h4,h5,h6{break-after:avoid;page-break-after:avoid}thead{display:table-header-group}tr,figure,pre,blockquote{break-inside:avoid}}</style><script data-htmlgate-print id="htmlgate-print-ready">(function(){var d=false,XL="http://www.w3.org/1999/xlink";function cleanBase(){var b=document.querySelector("base[data-htmlgate-base]");if(b)b.remove();var ls=document.querySelectorAll("a,area");for(var i=0;i<ls.length;i++){var el=ls[i],h=typeof el.href==="string"?el.href:(el.href&&el.href.baseVal)||el.getAttribute("href")||el.getAttributeNS(XL,"href")||"",p="";try{p=h?new URL(h,location.href).pathname:""}catch(e){}if(p.indexOf("/f/")===0){el.removeAttribute("href");el.removeAttributeNS(XL,"href")}}}function go(){if(d)return;d=true;var r=document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve();r.then(function(){setTimeout(function(){cleanBase();window.print()},120)},function(){cleanBase();window.print()})}if(document.readyState==="complete")go();else window.addEventListener("load",go,{once:true})})();</script>`;

const HEAD_TAG_RE = /^<head(?:[\t\n\f\r ]|>)/i;
const HEAD_STOP_RE = /^<(?:body|script|style)(?:[\t\n\f\r /]|>)/i;
const BODY_CLOSE_RE = /<\/body[\t\n\f\r ]*>/gi;
const HTML_CLOSE_RE = /<\/html[\t\n\f\r ]*>/gi;

function lastMatchIndex(doc: string, re: RegExp): number {
  re.lastIndex = 0;
  let last = -1;
  for (let m = re.exec(doc); m !== null; m = re.exec(doc)) last = m.index;
  return last;
}

function scanTagEnd(doc: string, start: number): number {
  let quote = "";
  let cursor = start + 1;
  while (cursor < doc.length) {
    const ch = doc[cursor++];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return cursor;
    }
  }
  return cursor;
}

function headInsertOffset(doc: string): number {
  const first = doc.search(/[^\t\n\f\r ]/);
  if (first === -1) return 0;
  let cursor = first;
  const leadingDoctype = /^<!doctype/i.test(doc.slice(first, first + 9));
  let fallback = 0;

  while (cursor < doc.length) {
    const start = doc.indexOf("<", cursor);
    if (start === -1) break;
    if (doc.startsWith("<!--", start)) {
      const end = doc.indexOf("-->", start + 4);
      if (end === -1) break;
      cursor = end + 3;
      continue;
    }

    // Only the tag name and its delimiter matter for classification.
    const prefix = doc.slice(start, start + 9);
    if (HEAD_STOP_RE.test(prefix)) break;
    const head = HEAD_TAG_RE.test(prefix);
    cursor = scanTagEnd(doc, start);
    if (doc[cursor - 1] !== ">") continue;
    if (head) return cursor;
    if (start === first && leadingDoctype) fallback = cursor;
  }
  return fallback;
}

function withPrintHelper(doc: string, baseHref?: string): string {
  let out = doc;
  // A print view may paint before the widest table row arrives. Wait for the
  // helper in supporting browsers without overriding the author's table layout.
  const headTag = baseHref !== undefined
    ? `<base data-htmlgate-base href="${baseHref}">`
    : /<table[\t\n\f\r />]/i.test(doc)
      ? '<link rel="expect" href="#htmlgate-print-ready" blocking="render">'
      : "";
  if (headTag) {
    const at = headInsertOffset(doc);
    out = doc.slice(0, at) + headTag + doc.slice(at);
  }
  const bodyEnd = lastMatchIndex(out, BODY_CLOSE_RE);
  if (bodyEnd !== -1) return out.slice(0, bodyEnd) + PRINT_HELPER + out.slice(bodyEnd);
  const htmlEnd = lastMatchIndex(out, HTML_CLOSE_RE);
  if (htmlEnd !== -1) return out.slice(0, htmlEnd) + PRINT_HELPER + out.slice(htmlEnd);
  return out + PRINT_HELPER;
}

function noReferrer(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("referrer-policy", "no-referrer");
  return copyResponse(res, headers);
}

const guestTicketAudience = (cfg: Config) => cfg.guestAud ? `${cfg.aud} guest ${cfg.guestAud}` : null;
const frameHeaders = (base: Record<string, string>, cfg: Config): Record<string, string> =>
  cfg.contentDomain && cfg.primaryDomain
    ? { ...base, "content-security-policy": `${base["content-security-policy"]} https://${cfg.primaryDomain}` }
    : base;

async function readCachedBody(
  ctx: ExecutionContext | undefined,
  cfg: Config,
  store: Store,
  slug: string,
  spec: { key: string; contentType: string; size?: number; entry?: { offset: number; csize: number; size: number; method: 0 | 8 } },
): Promise<ReadableStream<Uint8Array> | null> {
  const bodyCache = cfg.bodyCacheEnabled === true ? (ctx?.exports as ExportsWithCache | undefined)?.BodyCache : undefined;
  if (bodyCache) {
    const u = new URL("https://body-cache.internal/v1/body");
    u.searchParams.set("slug", slug);
    u.searchParams.set("key", spec.key);
    u.searchParams.set("ct", spec.contentType);
    if (spec.entry) {
      u.searchParams.set("offset", String(spec.entry.offset));
      u.searchParams.set("length", String(spec.entry.csize));
      u.searchParams.set("usize", String(spec.entry.size));
      u.searchParams.set("method", String(spec.entry.method));
    } else if (spec.size !== undefined) {
      u.searchParams.set("size", String(spec.size));
    }
    try {
      const cachedRes = await bodyCache.fetch(new Request(u.href));
      if (cachedRes.status === 200 && cachedRes.body) return cachedRes.body;
      if (cachedRes.status === 404) return null;
    } catch (e) {
      console.error("cache read", e, "The body comes from R2 instead.");
    }
  }
  return spec.entry
    ? store.siteBytes({ key: spec.key, entry: { path: "index.html", ...spec.entry } })
    : store.siteBytes({ key: spec.key, ...(spec.size !== undefined ? { size: spec.size } : {}) });
}

async function sealShareTicket(cfg: Config, slug: string, n: number, reader: ShareReader, instanceSignIn: boolean, ttlMs = TICKET_TTL_MS): Promise<string | null> {
  const key = await importTicketKey(cfg.ticketKey);
  const audience = instanceSignIn ? cfg.aud : guestTicketAudience(cfg);
  if (!key || !audience) return null;
  return sealTicket(key, audience, { slug, n, email: reader.email, exp: Date.now() + ttlMs });
}

async function siteUrl(cfg: Config, slug: string, n: number, reader: ShareReader | null, instanceSignIn: boolean, ttlMs = TICKET_TTL_MS): Promise<string | null> {
  const base = reader === null
    ? `/p/${slug}/${n}/`
    : await (async () => {
        const sealed = await sealShareTicket(cfg, slug, n, reader, instanceSignIn, ttlMs);
        return sealed === null ? null : `/f/${sealed}/`;
      })();
  if (base === null) return null;
  return cfg.contentDomain ? `https://${cfg.contentDomain}${base}` : base;
}

async function rawFrameUrl(cfg: Config, slug: string, n: number, reader: ShareReader | null, instanceSignIn: boolean): Promise<string | null | undefined> {
  if (!cfg.contentDomain) return undefined;
  if (reader === null) return `https://${cfg.contentDomain}/p/${slug}/raw?v=${n}`;
  const sealed = await sealShareTicket(cfg, slug, n, reader, instanceSignIn);
  return sealed === null ? null : `https://${cfg.contentDomain}/c/${sealed}/raw`;
}

async function loadSitePdfParts(
  store: Store,
  cfg: Config,
  slug: string,
  version: { n: number; kind: string; body_key: string; index_entry: string | null },
  reader: ShareReader | null,
  instanceSignIn: boolean,
): Promise<{ doc: string; baseHref: string | null } | null> {
  if (version.index_entry === null) return null;
  const rawBytes = version.kind === "site_cas"
    ? await (() => {
      const [r2Key, size] = decodeCasEntry(version.index_entry!);
      return store.siteBytes({ key: r2Key, size });
    })()
    : await store.siteBytes({ key: version.body_key, entry: decodeEntry("index.html", version.index_entry) });
  if (rawBytes === null) return null;
  const doc = await readStreamText(rawBytes, SITE_LIMITS.fileBytes);
  if (doc === null) return null;
  const baseHref = await siteUrl(cfg, slug, version.n, reader, instanceSignIn, PRINT_TICKET_TTL_MS);
  return baseHref === null ? null : { doc, baseHref };
}

async function serveShareViewer(
  store: Store,
  cfg: Config,
  url: URL,
  prefix: "s" | "p",
  slug: string,
  requestedVersion: number | null,
  reader: ShareReader | null,
  instanceSignIn: boolean,
): Promise<Response | null> {
  const found = await store.viewableWithVersions(cfg.author, slug, prefix === "p", reader ?? undefined);
  if (!found) return null;
  const n = requestedVersion ?? found.share.latest_version;
  if (!found.kept.includes(n)) return null;
  const frameKind = found.kinds.get(n);
  const frame = frameKind === "site" || frameKind === "site_cas"
    ? await siteUrl(cfg, slug, n, reader, instanceSignIn)
    : await rawFrameUrl(cfg, slug, n, reader, instanceSignIn);
  if (frame === null) return null;
  const erase = instanceSignIn && reader?.email === cfg.author;
  const contentOrigin = cfg.contentDomain ? `https://${cfg.contentDomain}` : undefined;
  return html(200, viewerPage(cfg.language, found.share, prefix, n, found.kept, found.share.latest_version, frame, erase, url.origin, reader?.email === cfg.author, contentOrigin));
}

async function serveShare(env: Env, cfg: Config, url: URL, prefix: "s" | "p", slug: string, mode: ShareMode, reader: ShareReader | null, instanceSignIn = false): Promise<Response | null> {
  if (!SLUG.test(slug)) return null;
  const v = url.searchParams.get("v");
  if (v !== null && !POSITIVE.test(v)) return null;
  const store = new Store(env.DB, env.BODIES);
  const requested = v === null ? null : Number(v);
  if (mode === "viewer") return serveShareViewer(store, cfg, url, prefix, slug, requested, reader, instanceSignIn);

  const version = await store.viewableVersion(cfg.author, slug, prefix === "p", requested, reader ?? undefined);
  if (!version) return null;
  const isSite = version.kind === "site" || version.kind === "site_cas";
  if (isSite && mode === "pdf") {
    // Serve site PDF directly at /(s|p)/<slug>/pdf in 1 D1 wave with <base href="..."> so the top-level URL
    // (and any PDF footer/links Chromium prints) stays completely free of bearer tickets.
    const pdf = await loadSitePdfParts(store, cfg, slug, version, reader, instanceSignIn);
    if (!pdf) return null;
    const { doc, baseHref } = pdf;
    return baseHref === null ? null : text(200, withPrintHelper(doc, baseHref), "text/html; charset=utf-8", PRINT_HEADERS);
  }
  if (isSite) {
    const to = await siteUrl(cfg, slug, version.n, reader, instanceSignIn);
    return to === null ? null : redirect(to);
  }
  if (mode === "pdf") {
    const body = await store.body(version.body_key);
    return body === null ? null : text(200, withPrintHelper(body), "text/html; charset=utf-8", PRINT_HEADERS);
  }
  const body = await readCachedBody(CTX_BY_URL.get(url), cfg, store, slug, { key: version.body_key, contentType: "text/html; charset=utf-8" });
  return body === null ? null : stream(body, "text/html; charset=utf-8", frameHeaders(RAW_HEADERS, cfg));
}

function counted(req: Request, env: Env, ctx: ExecutionContext, slug: string, raw: boolean, res: Response): Response {
  if (raw || res.status !== 200) return res;
  if (req.headers.get("sec-fetch-dest") !== "document" || req.headers.has("sec-purpose")) return res;
  const limit = env.VIEW_LIMIT;
  if (!limit) return res;
  const store = new Store(env.DB, env.BODIES);
  const key = `${network(req.headers.get("cf-connecting-ip") ?? "")} ${slug}`;
  ctx.waitUntil((async () => {
    if (!(await limit.limit({ key })).success) return;
    await store.countView(slug, dayFrom(Date.now(), 0));
  })().catch((e) => console.error("view count", e, "This view is not counted.")));
  return res;
}

/**
 * The network an address belongs to, for the view limit: an IPv4 address itself, an IPv6 address's /64, the block a
 * single subscriber is handed (RFC 6177), so rotating addresses inside it counts as one visitor.
 */
function network(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("::");
  const groups = (part: string) =>
    part ? part.split(":").flatMap((g) => {
      if (!g.includes(".")) return [g];
      const parts = g.split(".");
      if (parts.length === 4 && parts.every((o) => /^(?:0|[1-9][0-9]{0,2})$/.test(o) && Number(o) <= 255)) {
        const octets = parts.map(Number);
        return [((octets[0]! << 8) | octets[1]!).toString(16), ((octets[2]! << 8) | octets[3]!).toString(16)];
      }
      return ["0", "0"];
    }) : [];
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const all = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  const nums = all.slice(0, 8).map((g) => parseInt(g, 16) || 0);
  if (nums.length === 8 && nums.slice(0, 5).every((n) => n === 0) && nums[5] === 0xffff) {
    return `${(nums[6]! >> 8) & 0xff}.${nums[6]! & 0xff}.${(nums[7]! >> 8) & 0xff}.${nums[7]! & 0xff}`;
  }
  return nums.slice(0, 4).map((n) => n.toString(16)).join(":") + "::/64";
}

async function serveSiteFile(env: Env, cfg: Config, slug: string, n: number, rest: string, publicOnly: boolean, reader?: ShareReader, ctx?: ExecutionContext): Promise<Response | null> {
  const path = siteRequestPath(rest);
  if (path === null) return null;
  const store = new Store(env.DB, env.BODIES);
  const file = await store.siteFile(cfg.author, slug, publicOnly, n, path, reader);
  if (!file) return null;
  const ct = file.kind === "site_cas" ? file.contentType : contentTypeFor(path);
  const activeCtx = ctx ?? (reader ? CTX_BY_READER.get(reader) : undefined);
  const body = await readCachedBody(activeCtx, cfg, store, slug, file.kind === "site_cas"
    ? { key: file.key, contentType: ct, size: file.size }
    : { key: file.key, contentType: ct, entry: file.entry });
  return body === null ? null : stream(body, ct, frameHeaders(SITE_HEADERS, cfg));
}

/** What a sealed ticket opens and for whom, or null. One sealed at the Instance's own sign-in ends with its reader's place on the Allowlist. */
async function openShareTicket(cfg: Config, sealed: string): Promise<{ t: Ticket; reader: ShareReader } | null> {
  const key = await importTicketKey(cfg.ticketKey);
  if (!key) return null;
  const own = await openTicket(key, cfg.aud, sealed);
  const guestAudience = guestTicketAudience(cfg);
  const t = own ?? (guestAudience ? await openTicket(key, guestAudience, sealed) : null);
  if (!t) return null;
  const email = foldEmail(t.email);
  const member = cfg.allowlist.has(email);
  return own && !member ? null : { t, reader: { email, member } };
}

async function serveTicketFile(req: Request, env: Env, cfg: Config, sealed: string, rest: string, ctx?: ExecutionContext): Promise<Response> {
  const opened = await openShareTicket(cfg, sealed);
  if (!opened) return notFound(cfg.language);
  const { t, reader } = opened;
  if (ctx) CTX_BY_READER.set(reader, ctx);
  const now = Date.now();
  if (t.exp <= now) {
    const navigating = req.headers.get("sec-fetch-mode") === "navigate" && req.headers.get("sec-fetch-dest") === "document";
    const recent = now - t.exp <= TICKET_REDIRECT_GRACE_MS && siteRequestPath(rest) !== null;
    const live = navigating && recent ? await new Store(env.DB, env.BODIES).viewableVersion(cfg.author, t.slug, false, null, reader) : null;
    if (!live) return notFound(cfg.language);
    if (cfg.primaryDomain && new URL(req.url).hostname.toLowerCase() === cfg.contentDomain) {
      return redirect(`https://${cfg.primaryDomain}/s/${t.slug}`);
    }
    return redirect(`/s/${t.slug}`);
  }
  return (await serveSiteFile(env, cfg, t.slug, t.n, rest, false, reader)) ?? notFound(cfg.language);
}

async function serveTicketRaw(env: Env, cfg: Config, sealed: string, ctx?: ExecutionContext): Promise<Response> {
  const opened = await openShareTicket(cfg, sealed);
  if (!opened || opened.t.exp <= Date.now()) return notFound(cfg.language);
  const { t, reader } = opened;
  const store = new Store(env.DB, env.BODIES);
  const version = await store.viewableVersion(cfg.author, t.slug, false, t.n, reader);
  if (!version || version.kind !== "page") return notFound(cfg.language);
  const body = await readCachedBody(ctx, cfg, store, t.slug, { key: version.body_key, contentType: "text/html; charset=utf-8" });
  return body === null ? notFound(cfg.language) : stream(body, "text/html; charset=utf-8", frameHeaders(RAW_HEADERS, cfg));
}
