// Entry point. Routes are matched exactly: Access matches its public paths loosely (issue #18),
// so anything that is not one of these exact shapes gets the same not-found answer.
import { person, viewer } from "./access.ts";
import { handleApi } from "./api.ts";
import { address, asked, board, BOARDS, pageCount, type Ask } from "./board.ts";
import { isTokenRole, mintCapabilityRoot, parseTokenTtlMs } from "./capability.ts";
import { MAX_EXPIRY_DAYS, readConfig, type Env, type Incoming } from "./config.ts";
import type { Safe } from "./html.ts";
import { compressed, fail, ok, page, readCapped, redirect, sameOrigin, SEALED } from "./http.ts";
import { newToken, POSITIVE, randomHex, sha256Hex, SLUG } from "./ids.ts";
import ogPoster from "../site/public/media/htmlgate-15s.jpg";
import { homePage, metricsPage, notFoundPage, readerPage, tokensPage, type EraseError, type HomeNote, type Page, type TokenError, type Visitor } from "./pages.ts";
import { serveShare, serveSiteFile, serveTicketFile, serveTicketRaw } from "./serve.ts";
import { serveShareSettings } from "./share-settings.ts";
import { CLEANUP_BATCH, dayFrom, Store } from "./store.ts";
import { tagOf } from "./tags.ts";
import { UI_ASSETS } from "./ui/generated-assets.ts";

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

const MAX_FORM_BYTES = 4 * 1024;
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
    return compressed(req, res);
  },

  /**
   * Hourly (wrangler.jsonc triggers): purge expired Shares, drain pending erase sweeps, then delete due bodies.
   * Each run handles two expiry batches, one pass of up to ten erase sweeps and six trash
   * batches so normal runs stay within the 50-subrequest Workers Free ceiling. R2 pagination and the
   * number of keys in each sweep affect the total binding calls.
   * A failed step is logged and the other steps still run. Pending work is retried next hour.
   */
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const store = new Store(env.DB, env.BODIES);
    const steps: [string, () => Promise<unknown>][] = [
      ["expire", () => drain(async () => (await store.expire(Date.now())).length, 2)],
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
  if (onContentHost) return (await contentHost(q)) ?? page(404, notFoundPage(cfg.language));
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
  return found ?? page(404, notFoundPage(cfg.language, slug ? { signInPath: `/s/${slug}` } : {}));
}

const mode = (suffix: string | undefined) => (suffix === "/pdf" ? "pdf" : suffix === "/raw" ? "raw" : "viewer");

/** Everything behind the sign-in: Shares for whoever may read them, and the Author's own pages. */
async function people(q: Incoming): Promise<Response> {
  const { req, url, cfg } = q;
  const path = url.pathname;
  const view = VIEW.exec(path);
  if (view && req.method === "GET") {
    const signed = await viewer(req, cfg);
    const reader = signed && { email: signed.email, member: signed.own || cfg.allowlist.has(signed.email), own: signed.own };
    return (reader && await serveShare(q, view[2]!, mode(view[3]), reader))
      ?? page(404, notFoundPage(cfg.language, { home: signed?.email === cfg.author ? "author" : "viewer" }));
  }

  const signedIn = await person(req, cfg);
  const isAuthor = signedIn?.email === cfg.author;
  const lost = () => page(404, notFoundPage(cfg.language, { home: isAuthor ? "author" : "viewer" }));
  if (!signedIn) return lost();
  const { email, issuedAt } = signedIn;
  const visitor: Visitor = { email, isAuthor, origin: url.origin, lang: cfg.language };
  if (path === "/" && req.method === "GET") return home(q, visitor);
  if (!isAuthor) return lost();

  const asset = reads(req) && UI_ASSETS[path];
  if (asset) {
    return ok(req.method === "HEAD" ? "" : asset.body, asset.type, { "cache-control": "private, max-age=31536000, immutable", "content-security-policy": SEALED });
  }
  const settings = SETTINGS.exec(path);
  if (settings) return (await serveShareSettings(q, visitor, settings[1]!, issuedAt)) ?? lost();
  if (path === "/metrics" && req.method === "GET") {
    const list = await sharesBoard(q, "metrics");
    return answer(req, list, () => metricsPage(visitor, list));
  }
  if (path === "/erase" && req.method === "POST") return erase(q, visitor, issuedAt);
  if (path === "/tokens" || path.startsWith("/tokens/")) return (await tokens(q, visitor, issuedAt)) ?? lost();
  return lost();
}

/** A board's script takes the parts that its question changes, and everyone else the page. */
const inParts = (req: Request) => req.method === "GET" && req.headers.get("sec-fetch-dest") === "empty";
const answer = (req: Request, list: { board: Safe }, whole: () => Page) => page(200, inParts(req) ? { body: list.board.s } : whole());

/**
 * What is asked of a list. The answer to a form shows the list that stood beside the form. The browser names the page it
 * was sent from, whose address has that, unless that page answered a form too: then the form itself has it.
 */
const asks = (req: Request, url: URL, path: string) => {
  const from = req.method === "POST" && URL.parse(req.headers.get("referer") ?? "");
  return (from && from.pathname === path ? from : url).searchParams;
};

/** Reads the page that is asked for, or the last one when there are not so many. */
async function listed<L extends { filteredTotal: number }>(ask: Ask, read: (clamped?: boolean) => Promise<L>): Promise<L> {
  const list = await read(false);
  const last = pageCount(ask, list.filteredTotal);
  if (ask.page <= last) return list;
  ask.page = last;
  return read(true);
}

async function sharesBoard({ req, url, cfg, store }: Incoming, name: "home" | "metrics") {
  const b = BOARDS[cfg.language][name];
  const ask = asked(b, asks(req, url, b.path));
  const whole = !inParts(req);
  let keptTags: Awaited<ReturnType<Store["uiSharesPage"]>>["allTags"] | undefined;
  const list = await listed(ask, async (clamped) => {
    const got = await store.uiSharesPage(cfg.author, {
      ...ask, visibility: ask.filter || "all", tags: ask.tags.map(tagOf), sinceDay: dayFrom(Date.now(), -29),
      withTags: whole && !clamped, withTotalViews: name === "metrics",
    });
    if (!clamped) keptTags = got.allTags;
    return clamped && keptTags ? { ...got, allTags: keptTags } : got;
  });
  return { ...list, query: address(b, ask), board: board(b, ask, list.shares, list.filteredTotal, list.allTags, whole) };
}

async function home(q: Incoming, visitor: Visitor): Promise<Response> {
  const { req, url, cfg, store } = q;
  if (!visitor.isAuthor) return page(200, readerPage(visitor));
  const slug = url.searchParams.get("erased") ?? "";
  const [list, erased] = await Promise.all([sharesBoard(q, "home"), SLUG.test(slug) ? store.eraseTarget(cfg.author, slug, 0) : undefined]);
  return answer(req, list, () => homePage(visitor, list, erased?.title === null ? { erased: slug } : undefined));
}

/** The home's form names a Share, the Author confirms it, and it goes for good. */
async function erase(q: Incoming, visitor: Visitor, issuedAt: number): Promise<Response> {
  const { req, url, ctx, cfg, store } = q;
  const own = sameOrigin(req, url);
  const form = own ? await readCapped(req, MAX_FORM_BYTES) : "";
  const fields = new URLSearchParams(form ?? "");
  const typed = fields.get("share") ?? "";
  const slug = SHARE_INPUT.exec(typed.trim())?.[1];
  const say = async (status: number, note: HomeNote) => page(status, homePage(visitor, await sharesBoard(q, "home"), note));
  const refuse = (status: number, error: EraseError) => say(status, { error, typed });
  if (!own) return refuse(403, "refused");
  const { stale, title } = await store.eraseTarget(cfg.author, slug ?? "", issuedAt);
  if (stale) return refuse(403, "stale-sign-in");
  if (form === null) return refuse(413, "too-large");
  if (!slug) return refuse(400, "bad-share");
  if (title === null) return refuse(404, "no-share");
  if (fields.get("confirm") !== "1") return say(200, { confirm: { slug, title } });
  const erased = await store.eraseShare(cfg.author, slug, issuedAt);
  if (erased === "stale-sign-in") return refuse(403, "stale-sign-in");
  if (erased !== "erased") return refuse(404, "no-share");
  ctx.waitUntil(store.eraseBodies(slug).catch((e) => console.error("erase cleanup", e, "The hourly cleanup deletes these bodies instead.")));
  // An address with no fragment of its own takes the form's, and the home would open at its foot.
  return redirect(`/?erased=${slug}#top`);
}

/** What the form on /tokens asks for, or what is wrong with it. */
function readTokenForm(form: URLSearchParams, maxDays: number) {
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
    || (days && !(POSITIVE.test(days) && Number(days) <= maxDays)) || !["", "auto", "0", "1"].includes(publicWrite)) return "bad-scope";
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
  const maxDays = cfg.maxExpiryDays ?? MAX_EXPIRY_DAYS;
  const b = BOARDS[cfg.language].tokens;
  const ask = asked(b, asks(req, url, b.path));
  const query = () => ({ ...ask, status: ask.filter || "all" as const });
  const show = ({ total, filteredTotal, tokens }: Awaited<ReturnType<Store["uiTokensPage"]>>) => ({ total, maxDays, query: address(b, ask), board: board(b, ask, tokens, filteredTotal, undefined, !inParts(req)) });
  const read = async () => show(await listed(ask, () => store.uiTokensPage(cfg.author, query())));
  if (req.method === "GET" && path === "/tokens") {
    const list = await read();
    return answer(req, list, () => tokensPage(visitor, list));
  }
  if (req.method !== "POST") return null;
  const refuse = async (status: number, error: TokenError, typed?: URLSearchParams) => page(status, tokensPage(visitor, await read(), { error, typed }));
  if (!sameOrigin(req, url)) return refuse(403, "refused");
  const revoke = REVOKE.exec(path);
  if (revoke) {
    return await store.revokeTokenFromSignIn(cfg.author, revoke[1]!, Date.now(), issuedAt) === "stale-sign-in" ? refuse(403, "stale-sign-in") : redirect("/tokens");
  }
  if (path !== "/tokens/new") return null;
  const form = await readCapped(req, MAX_FORM_BYTES);
  if (form === null) return refuse(413, "too-large");
  const typed = new URLSearchParams(form);
  const wanted = readTokenForm(typed, maxDays);
  if (typeof wanted === "string") return refuse(400, wanted, typed);

  const id = randomHex(6);
  const root = wanted.attenuatable ? await mintCapabilityRoot(id) : null;
  const token = root?.token ?? newToken();
  const all = await store.createToken(id, cfg.author, wanted.name, root?.digest ?? await sha256Hex(token), Date.now(), issuedAt, { ...wanted.scope, publicKey: root?.publicKey }, query());
  return all ? page(200, tokensPage(visitor, show(all), { created: wanted.name, token })) : refuse(403, "stale-sign-in", typed);
}
