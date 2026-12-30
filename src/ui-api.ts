// What the Author's own pages read and change: the API's twin for a signed-in browser, which holds no token.
import { MAX_TAGS, parseSettings, readBody, TAG_KEY } from "./api";
import { purgeShareCache } from "./cache";
import { fail, HttpError, json } from "./http";
import { POSITIVE } from "./ids";
import { shareVisibility } from "./share-visibility";
import { dayFrom, type Store, type UiSharesQuery, type UiTokensQuery } from "./store";

const MAX_SEARCH_LENGTH = 200;

const invalid = (message: string) => new HttpError(400, "invalid_arg", message);

/** One of `allowed`; the first of them when the query does not name one. */
function choice<T extends string>(p: URLSearchParams, name: string, allowed: readonly T[], message: string): T {
  const value = allowed.find((each) => each === (p.get(name) ?? allowed[0]));
  if (value === undefined) throw invalid(message);
  return value;
}

/** What every list takes: a page, its size, an order and a search. */
function listQuery<S extends string>(p: URLSearchParams, columns: readonly S[]) {
  const page = p.get("page") ?? "1";
  const pageSize = p.get("pageSize") ?? "25";
  const q = p.get("q") ?? "";
  if (!POSITIVE.test(page)) throw invalid("page must be a positive integer.");
  if (!POSITIVE.test(pageSize) || Number(pageSize) > 100) throw invalid("pageSize must be from 1 to 100.");
  if (q.length > MAX_SEARCH_LENGTH) throw invalid("Search query is too long.");
  return {
    page: Number(page), pageSize: Number(pageSize), q,
    sortBy: choice(p, "sortBy", columns, "Invalid sortBy column."),
    sortDir: choice(p, "sortDir", ["desc", "asc"], "sortDir must be asc or desc."),
  };
}

export function parseUiSharesQuery({ searchParams: p }: URL): UiSharesQuery {
  const tags = p.getAll("tag").map((raw): [string, string | null] => {
    const eq = raw.indexOf("=");
    const key = eq < 0 ? raw : raw.slice(0, eq);
    if (!TAG_KEY.test(key)) throw invalid(`Tag key '${key}' is not valid.`);
    return [key, eq < 0 ? null : raw.slice(eq + 1)];
  });
  if (tags.length > MAX_TAGS) throw invalid(`Filter on at most ${MAX_TAGS} tags.`);
  return {
    ...listQuery(p, ["updated_at", "created_at", "title", "latest_version", "views_recent", "views_total", "visibility"]),
    visibility: choice(p, "visibility", ["all", "private", "restricted", "gated", "public"], "Invalid visibility filter."),
    tags,
    sinceDay: dayFrom(Date.now(), -29),
  };
}

export const parseUiTokensQuery = ({ searchParams: p }: URL): UiTokensQuery => ({
  ...listQuery(p, ["created_at", "last_used_at", "name", "status"]),
  status: choice(p, "status", ["all", "active", "revoked", "expired"], "Invalid token status filter."),
});

const pagination = ({ page, pageSize }: { page: number; pageSize: number }, total: number) =>
  ({ page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });

async function listShares(url: URL, author: string, store: Store): Promise<Response> {
  const query = parseUiSharesQuery(url);
  const { shares, total, publicTotal, filteredTotal, allTags } = await store.uiSharesPage(author, query);
  return json(200, {
    shares: shares.map((s) => ({
      slug: s.slug,
      title: s.title,
      visibility: shareVisibility(s),
      tags: s.tags,
      latest_version: s.latest_version,
      updated_at: s.updated_at,
      changed_by_name: s.changed_by_name,
      views_recent: s.views_recent,
      views_total: s.views_total,
    })),
    total, publicTotal, filteredTotal, allTags,
    pagination: pagination(query, filteredTotal),
  });
}

async function listTokens(url: URL, author: string, store: Store): Promise<Response> {
  const query = parseUiTokensQuery(url);
  const { tokens, total, activeTotal, revokedTotal, expiredTotal, filteredTotal } = await store.uiTokensPage(author, query);
  return json(200, { tokens, total, activeTotal, revokedTotal, expiredTotal, filteredTotal, pagination: pagination(query, filteredTotal) });
}

function parsePatch({ expectedRevision: raw, ...settings }: Record<string, unknown>) {
  if (raw === undefined) return { expectedRevision: undefined, fields: parseSettings(settings) };
  const expectedRevision = typeof raw === "string" && /^[0-9]{1,16}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(expectedRevision)) throw invalid("Invalid expectedRevision.");
  return { expectedRevision, fields: parseSettings(settings) };
}

/** Null when the path is not one of these. */
export async function handleUiApi(
  req: Request,
  url: URL,
  author: string,
  issuedAt: number,
  sameOrigin: boolean,
  store: Store,
  ctx?: ExecutionContext,
  bodyCacheEnabled = false,
): Promise<Response | null> {
  try {
    if (url.pathname === "/ui/api/shares" && req.method === "GET") return await listShares(url, author, store);
    if (url.pathname === "/ui/api/tokens" && req.method === "GET") return await listTokens(url, author, store);

    const slug = /^\/ui\/api\/shares\/([A-Za-z0-9]{12})\/settings$/.exec(url.pathname)?.[1];
    if (!slug) return null;
    if (req.method === "GET") {
      const data = await store.getSettingsWithMeta(author, slug);
      if (!data) return fail(404, "not_found", "No such Share.");
      const { title, settings: { visibility, emails, tags }, suggestedTags, revision } = data;
      return json(200, { slug, title, visibility, emails, tags, suggestedTags, revision });
    }
    if (req.method !== "PATCH") return null;
    if (!sameOrigin) return fail(403, "refused", "This change did not come from this Instance's own page.");
    if (!Number.isFinite(issuedAt) || issuedAt <= 0) return fail(403, "stale_sign_in", "Sign in again to save settings.");
    const { expectedRevision, fields } = parsePatch(await readBody(req, true));
    if ((fields.visibility !== undefined || fields.emails !== undefined) && expectedRevision === undefined) {
      return fail(400, "invalid_arg", "expectedRevision is required for access changes.");
    }
    const result = await store.updateSettingsAtomic(author, slug, fields, issuedAt, Date.now(), expectedRevision);
    if (result.status === "saved") {
      purgeShareCache(ctx, slug, bodyCacheEnabled);
      return json(200, { ...result.settings, revision: result.revision });
    }
    if (result.status === "stale") return fail(403, "stale_sign_in", "Sign in again to save settings.");
    if (result.status === "conflict") {
      return json(409, {
        error: { code: "conflict", message: "Settings changed in another session." },
        current: result.current,
        revision: result.revision,
      });
    }
    return fail(404, "not_found", "No such Share.");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message);
    throw e;
  }
}
