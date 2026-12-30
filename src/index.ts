// Entry point. Routes are matched exactly: Access matches its public paths loosely (issue #18),
// so anything that is not one of these exact shapes gets the same not-found answer.
import { guest, person } from "./access";
import { handleApi } from "./api";
import { purgeShares } from "./cache";
import { isTokenRole, mintCapabilityRoot, parseTokenTtlMs } from "./capability";
import { readConfig, type Config, type Env, type Incoming } from "./config";
import { fail, html, ok, readCapped, redirect, sameOrigin } from "./http";
import { newToken, POSITIVE, randomHex, sha256Hex, SLUG } from "./ids";
import ogPoster from "../site/public/media/htmlgate-15s.jpg";
import { HOME_SHARES, homePage, metricsPage, notFoundPage, tokensPage, type HomeNote, type TokenError, type Visitor } from "./pages";
import { serveShare, serveSiteFile, serveTicketFile, serveTicketRaw } from "./serve";
import { serveShareSettings } from "./share-settings";
import { CLEANUP_BATCH, dayFrom, Store, type UiSharesQuery } from "./store";
import { handleUiApi } from "./ui-api";
import { UI_ASSETS } from "./ui/generated-assets";

export { BodyCache } from "./cache";

const ROBOTS = "User-agent: *\nAllow: /p/\nDisallow: /\n";
const CONTENT_ROBOTS = "User-agent: *\nDisallow: /\n";

const VIEW = /^\/(s|p)\/([A-Za-z0-9]{12})(\/raw|\/pdf)?$/;
const CARD_IMAGE = /^\/p\/([A-Za-z0-9]{12})\/card\.jpg$/;
const PUBLIC_FILE = /^\/p\/([A-Za-z0-9]{12})\/([1-9][0-9]{0,8})\/(.*)$/;
const TICKET_FILE = /^\/f\/([A-Za-z0-9_-]{40,1536})\/(.*)$/;
const TICKET_RAW = /^\/c\/([A-Za-z0-9_-]{40,1536})\/raw$/;
const SETTINGS = /^\/shares\/([A-Za-z0-9]{12})\/settings$/;
const REVOKE = /^\/tokens\/([0-9a-f]{12})\/revoke$/;
/** What a person may paste into the erase form: a Share's slug, or any of its links. */
const SHARE_INPUT = /^(?:(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s]+)?\/[sp]\/)?([A-Za-z0-9]{12})(?:\/(?:raw|pdf))?\/?(?:[?#]\S*)?$/;

const METRICS_SHARES = 500;
const MAX_FORM_BYTES = 4 * 1024;
const newest = (pageSize: number): UiSharesQuery =>
  ({ page: 1, pageSize, q: "", visibility: "all", tags: [], sortBy: "updated_at", sortDir: "desc", sinceDay: dayFrom(Date.now(), -29) });
const reads = (req: Request) => req.method === "GET" || req.method === "HEAD";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    let res: Response;
    try {
      res = await route(req, env, ctx, url);
    } catch (e) {
      console.error("unhandled", e);
      res = fail(500, "internal_error", "Something went wrong on this Instance.");
    }
    // The address of a ticket opens the Share, so it goes nowhere, not even from an error page.
    if (/^\/[fc]\//.test(url.pathname)) res.headers.set("referrer-policy", "no-referrer");
    return res;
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
    const expired: string[] = [];
    const steps: [string, () => Promise<unknown>][] = [
      ["expire", () => drain(async () => {
        const slugs = await store.expire(Date.now());
        expired.push(...slugs);
        return slugs.length;
      }, 2)],
      ["erase-sweeps", () => store.drainEraseSweeps()],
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
    const cfg = readConfig(env);
    if (cfg && ctx) purgeShares(ctx, cfg, expired);
    if (failures.length) throw failures[0];
  },
} satisfies ExportedHandler<Env>;

async function drain(step: () => Promise<number>, rounds: number): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if ((await step()) < CLEANUP_BATCH) return;
  }
}

async function route(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const insecure = cleartext(req, url);
  if (insecure) return insecure;
  const cfg = readConfig(env);
  if (!cfg) return fail(503, "server_misconfigured", "This Instance is missing its settings. The Operator must run setup.");

  const q: Incoming = { req, url, env, ctx, cfg, store: new Store(env.DB, env.BODIES) };
  const path = url.pathname;
  const onContentHost = url.hostname === cfg.contentDomain;
  if (path === "/robots.txt" && reads(req)) return ok(req.method === "HEAD" ? "" : onContentHost ? CONTENT_ROBOTS : ROBOTS, "text/plain; charset=utf-8");
  if (onContentHost) return (await contentHost(q)) ?? html(404, notFoundPage(cfg.language));
  if (path === "/api" || path.startsWith("/api/")) return handleApi(q);
  return (await openToAnyone(q)) ?? people(q);
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function cleartext(req: Request, url: URL): Response | null {
  if (url.protocol !== "http:" || LOOPBACK.has(url.hostname)) return null;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/") || !reads(req)) {
    return fail(403, "https_required", "This Instance answers API requests and changes over https only.");
  }
  // To the default https port: Cloudflare's other plain http ports (8080, 8880, ...) are not https ports.
  const secure = new URL(url);
  secure.protocol = "https:";
  secure.port = "";
  return redirect(secure.href, 301);
}

/** The second hostname serves bodies and nothing else, so no sign-in cookie ever goes with one. */
async function contentHost(q: Incoming): Promise<Response | null> {
  if (q.req.method !== "GET") return null;
  const path = q.url.pathname;
  const ticket = TICKET_FILE.exec(path);
  if (ticket) return serveTicketFile(q, ticket[1]!, ticket[2]!);
  const raw = TICKET_RAW.exec(path);
  if (raw) return serveTicketRaw(q, raw[1]!);
  const file = PUBLIC_FILE.exec(path);
  if (file) return serveSiteFile(q, file[1]!, Number(file[2]), file[3]!, null);
  const view = VIEW.exec(path);
  return view?.[1] === "p" && view[3] === "/raw" ? serveShare(q, view[2]!, "raw", null) : null;
}

/** Answers every address under /p/ and /f/, which Access lets through without a sign-in. Null for any other. */
async function openToAnyone(q: Incoming): Promise<Response | null> {
  const { req, url, cfg, store } = q;
  const path = url.pathname;
  if (!/^\/(?:p(?:\/|$)|f\/)/.test(path)) return null;
  const view = VIEW.exec(path);
  const card = CARD_IMAGE.exec(path);
  const file = PUBLIC_FILE.exec(path);
  const ticket = TICKET_FILE.exec(path);
  let found: Response | null = null;
  if (card && reads(req)) {
    const share = await store.viewableVersion(cfg.author, card[1]!, null, null);
    found = share && ok(ogPoster, "image/jpeg", { "cache-control": "public, max-age=31536000, immutable", "cross-origin-resource-policy": "cross-origin" });
  } else if (req.method === "GET") {
    if (view) found = await serveShare(q, view[2]!, mode(view[3]), null);
    else if (file) found = await serveSiteFile(q, file[1]!, Number(file[2]), file[3]!, null);
    else if (ticket) found = await serveTicketFile(q, ticket[1]!, ticket[2]!);
  }
  const slug = view?.[2] ?? card?.[1] ?? file?.[1];
  return found ?? html(404, notFoundPage(cfg.language, slug ? { signInPath: `/s/${slug}` } : {}));
}

const mode = (suffix: string | undefined) => (suffix === "/pdf" ? "pdf" : suffix === "/raw" ? "raw" : "viewer");

/** Everything behind the sign-in: Shares for whoever may read them, and the Author's own pages. */
async function people(q: Incoming): Promise<Response> {
  const { req, url, cfg, store } = q;
  const path = url.pathname;
  const signedIn = await person(req, cfg);
  const view = VIEW.exec(path);
  if (view && req.method === "GET") {
    const viewer = signedIn ?? await guest(req, cfg);
    const reader = viewer && { email: viewer.email, member: signedIn !== null || cfg.allowlist.has(viewer.email), own: signedIn !== null };
    return (reader && await serveShare(q, view[2]!, mode(view[3]), reader))
      ?? html(404, notFoundPage(cfg.language, { home: viewer?.email === cfg.author ? "author" : "viewer" }));
  }

  const isAuthor = signedIn?.email === cfg.author;
  const lost = () => html(404, notFoundPage(cfg.language, { home: isAuthor ? "author" : "viewer" }));
  if (!signedIn) return lost();
  const { email, issuedAt } = signedIn;
  const visitor: Visitor = { email, isAuthor, origin: url.origin, lang: cfg.language };
  if (path === "/" && req.method === "GET") return home(q, visitor);
  if (!isAuthor) return lost();

  const asset = reads(req) && UI_ASSETS[path];
  if (asset) {
    return ok(req.method === "HEAD" ? "" : asset.body, asset.contentType, {
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    });
  }
  if (path.startsWith("/ui/api/")) return (await handleUiApi(q, issuedAt)) ?? lost();
  const settings = SETTINGS.exec(path);
  if (settings) return (await serveShareSettings(q, visitor, settings[1]!, issuedAt)) ?? lost();
  if (path === "/metrics" && req.method === "GET") return html(200, metricsPage(visitor, await store.uiSharesPage(cfg.author, newest(METRICS_SHARES))));
  if (path === "/erase" && req.method === "POST") return erase(q, visitor, issuedAt);
  if (path === "/tokens" || path.startsWith("/tokens/")) return (await tokens(q, visitor, issuedAt)) ?? lost();
  return lost();
}

async function home({ url, cfg, store }: Incoming, visitor: Visitor): Promise<Response> {
  if (!visitor.isAuthor) return html(200, homePage(visitor, null));
  const slug = url.searchParams.get("erased") ?? "";
  const [list, erased] = await Promise.all([store.uiSharesPage(cfg.author, newest(HOME_SHARES)), SLUG.test(slug) ? store.eraseTarget(cfg.author, slug, 0) : undefined]);
  return html(200, homePage(visitor, list, erased?.title === null ? { erased: slug } : undefined, true));
}

/** The home's form names a Share, the Author confirms it, and it goes for good. */
async function erase({ req, url, ctx, cfg, store }: Incoming, visitor: Visitor, issuedAt: number): Promise<Response> {
  const own = sameOrigin(req, url);
  const form = own ? await readCapped(req, MAX_FORM_BYTES) : "";
  const fields = new URLSearchParams(form ?? "");
  const slug = SHARE_INPUT.exec((fields.get("share") ?? "").trim())?.[1];
  const say = async (status: number, note: HomeNote) => html(status, homePage(visitor, await store.uiSharesPage(cfg.author, newest(HOME_SHARES)), note));
  if (!own) return say(403, { error: "refused" });
  const { stale, title } = await store.eraseTarget(cfg.author, slug ?? "", issuedAt);
  if (stale) return say(403, { error: "stale-sign-in" });
  if (form === null) return say(413, { error: "too-large" });
  if (!slug) return say(400, { error: "bad-share" });
  if (title === null) return say(404, { error: "no-share" });
  if (fields.get("confirm") !== "1") return say(200, { confirm: { slug, title } });
  const erased = await store.eraseShare(cfg.author, slug, issuedAt);
  if (erased === "stale-sign-in") return say(403, { error: "stale-sign-in" });
  if (erased !== "erased") return say(404, { error: "no-share" });
  purgeShares(ctx, cfg, [slug]);
  ctx.waitUntil(store.eraseBodies(slug).catch((e) => console.error("erase cleanup", e, "The hourly cleanup deletes these bodies instead.")));
  return redirect(`/?erased=${slug}`);
}

/** What the form on /tokens asks for, or what is wrong with it. */
function readTokenForm(form: URLSearchParams, cfg: Config) {
  const field = (name: string) => (form.get(name) ?? "").trim();
  const name = field("name");
  if (!name || name.length > 64 || /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u.test(name)) return "bad-name";
  const role = field("role") || "full";
  const slug = field("share_slug");
  const lifetime = field("expires_in");
  const ttlMs = lifetime ? parseTokenTtlMs(lifetime) : 0;
  const days = field("max_expiry_days");
  const publicWrite = field("allow_public_write");
  if (!isTokenRole(role) || (role === "slug_writer" ? !SLUG.test(slug) : slug) || ttlMs === null
    || (days && !(POSITIVE.test(days) && Number(days) <= (cfg.maxExpiryDays ?? 3650))) || !["", "auto", "0", "1"].includes(publicWrite)) return "bad-scope";
  return {
    name, attenuatable: field("attenuatable") === "1",
    scope: {
      role, shareSlug: slug || null, expiresAt: ttlMs ? Date.now() + ttlMs : null, maxExpiryDays: days ? Number(days) : null,
      allowPublicWrite: publicWrite === "1" || (publicWrite !== "0" && role === "full"),
    },
  };
}

async function tokens({ req, url, cfg, store }: Incoming, visitor: Visitor, issuedAt: number): Promise<Response | null> {
  const path = url.pathname;
  const list = () => store.listTokens(cfg.author);
  if (req.method === "GET" && path === "/tokens") return html(200, tokensPage(visitor, await list(), undefined, undefined, true));
  if (req.method !== "POST") return null;
  const refuse = async (status: number, error: TokenError) => html(status, tokensPage(visitor, await list(), undefined, error));
  if (!sameOrigin(req, url)) return refuse(403, "refused");
  const revoke = REVOKE.exec(path);
  if (revoke) {
    return await store.revokeTokenFromSignIn(cfg.author, revoke[1]!, Date.now(), issuedAt) === "stale-sign-in" ? refuse(403, "stale-sign-in") : redirect("/tokens");
  }
  if (path !== "/tokens") return null;
  const form = await readCapped(req, MAX_FORM_BYTES);
  if (form === null) return refuse(413, "too-large");
  const asked = readTokenForm(new URLSearchParams(form), cfg);
  if (typeof asked === "string") return refuse(400, asked);

  const id = randomHex(6);
  const root = asked.attenuatable ? await mintCapabilityRoot(id) : null;
  const token = root?.token ?? newToken();
  const all = await store.createToken(id, cfg.author, asked.name, root?.digest ?? await sha256Hex(token), Date.now(), issuedAt, { ...asked.scope, publicKey: root?.publicKey });
  return all ? html(200, tokensPage(visitor, all, { name: asked.name, token })) : refuse(403, "stale-sign-in");
}
