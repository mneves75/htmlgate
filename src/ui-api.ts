import { checkJsonShape, MAX_TAGS, parseSettings, TAG_KEY } from "./api";
import { purgeShareCache } from "./cache";
import { fail, HttpError, json, readCapped } from "./http";
import { POSITIVE, SLUG } from "./ids";
import { shareVisibility } from "./share-visibility";
import type { Store, UiShareSortBy, UiSharesQuery, UiTokenSortBy, UiTokensQuery } from "./store";

const MAX_UI_JSON_BYTES = 64 * 1024;
const MAX_SEARCH_LENGTH = 200;
const VISIBILITY_FILTERS = new Set(["all", "private", "restricted", "gated", "public"]);
const SORT_FIELDS = new Set<UiShareSortBy>(["updated_at", "created_at", "title", "latest_version", "views_recent", "views_total", "visibility"]);
const TOKEN_STATUS_FILTERS = new Set(["all", "active", "revoked", "expired"]);
const TOKEN_SORT_FIELDS = new Set<UiTokenSortBy>(["created_at", "last_used_at", "name", "status"]);

function dayFrom(ms: number, offsetDays: number): string {
  return new Date(ms + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export function parseUiSharesQuery(url: URL): UiSharesQuery | HttpError {
  const p = url.searchParams;
  const rawPage = p.get("page") ?? "1";
  const rawSize = p.get("pageSize") ?? "25";
  if (!POSITIVE.test(rawPage)) return new HttpError(400, "invalid_arg", "page must be a positive integer.");
  if (!POSITIVE.test(rawSize) || Number(rawSize) > 100) return new HttpError(400, "invalid_arg", "pageSize must be from 1 to 100.");
  const visibility = p.get("visibility") ?? "all";
  if (!VISIBILITY_FILTERS.has(visibility)) return new HttpError(400, "invalid_arg", "Invalid visibility filter.");
  const sortBy = (p.get("sortBy") ?? "updated_at") as UiShareSortBy;
  if (!SORT_FIELDS.has(sortBy)) return new HttpError(400, "invalid_arg", "Invalid sortBy column.");
  const sortDir = p.get("sortDir") ?? "desc";
  if (sortDir !== "asc" && sortDir !== "desc") return new HttpError(400, "invalid_arg", "sortDir must be asc or desc.");
  const q = p.get("q") ?? "";
  if (q.length > MAX_SEARCH_LENGTH) return new HttpError(400, "invalid_arg", "Search query is too long.");

  const tags: [string, string | null][] = [];
  for (const raw of p.getAll("tag")) {
    const eq = raw.indexOf("=");
    if (eq === -1) {
      if (!TAG_KEY.test(raw)) return new HttpError(400, "invalid_arg", `Tag key '${raw}' is not valid.`);
      tags.push([raw, null]);
    } else {
      const key = raw.slice(0, eq);
      const value = raw.slice(eq + 1);
      if (!TAG_KEY.test(key)) return new HttpError(400, "invalid_arg", `Tag key '${key}' is not valid.`);
      tags.push([key, value]);
    }
  }
  if (tags.length > MAX_TAGS) return new HttpError(400, "invalid_arg", `Filter on at most ${MAX_TAGS} tags.`);

  return {
    page: Number(rawPage),
    pageSize: Number(rawSize),
    q,
    visibility: visibility as UiSharesQuery["visibility"],
    tags,
    sortBy,
    sortDir,
    sinceDay: dayFrom(Date.now(), -29),
  };
}

export function parseUiTokensQuery(url: URL): UiTokensQuery | HttpError {
  const p = url.searchParams;
  const rawPage = p.get("page") ?? "1";
  const rawSize = p.get("pageSize") ?? "25";
  if (!POSITIVE.test(rawPage)) return new HttpError(400, "invalid_arg", "page must be a positive integer.");
  if (!POSITIVE.test(rawSize) || Number(rawSize) > 100) return new HttpError(400, "invalid_arg", "pageSize must be from 1 to 100.");
  const status = p.get("status") ?? "all";
  if (!TOKEN_STATUS_FILTERS.has(status)) return new HttpError(400, "invalid_arg", "Invalid token status filter.");
  const sortBy = (p.get("sortBy") ?? "created_at") as UiTokenSortBy;
  if (!TOKEN_SORT_FIELDS.has(sortBy)) return new HttpError(400, "invalid_arg", "Invalid sortBy column.");
  const sortDir = p.get("sortDir") ?? "desc";
  if (sortDir !== "asc" && sortDir !== "desc") return new HttpError(400, "invalid_arg", "sortDir must be asc or desc.");
  const q = p.get("q") ?? "";
  if (q.length > MAX_SEARCH_LENGTH) return new HttpError(400, "invalid_arg", "Search query is too long.");
  return {
    page: Number(rawPage),
    pageSize: Number(rawSize),
    q,
    status: status as UiTokensQuery["status"],
    sortBy,
    sortDir,
  };
}

async function handleUiSharesList(url: URL, author: string, store: Store): Promise<Response> {
  const query = parseUiSharesQuery(url);
  if (query instanceof HttpError) return fail(query.status, query.code, query.message);
  const result = await store.uiSharesPage(author, query);
  return json(200, {
    shares: result.shares.map((s) => ({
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
    total: result.total,
    publicTotal: result.publicTotal,
    filteredTotal: result.filteredTotal,
    allTags: result.allTags,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.max(1, Math.ceil(result.filteredTotal / query.pageSize)),
    },
  });
}

async function handleUiTokensList(url: URL, author: string, store: Store): Promise<Response> {
  const query = parseUiTokensQuery(url);
  if (query instanceof HttpError) return fail(query.status, query.code, query.message);
  const result = await store.uiTokensPage(author, query);
  return json(200, {
    tokens: result.tokens,
    total: result.total,
    activeTotal: result.activeTotal,
    revokedTotal: result.revokedTotal,
    expiredTotal: result.expiredTotal,
    filteredTotal: result.filteredTotal,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.max(1, Math.ceil(result.filteredTotal / query.pageSize)),
    },
  });
}

async function readUiPatchObject(req: Request): Promise<Record<string, unknown> | Response> {
  const raw = await readCapped(req, MAX_UI_JSON_BYTES);
  if (raw === null) return fail(413, "body_too_large", "The request is too large.");
  let parsed: unknown;
  try {
    checkJsonShape(raw);
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof HttpError) return fail(error.status, error.code, error.message);
    return fail(400, "invalid_json", "The body is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return fail(400, "invalid_json", "The body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function parseUiPatchFields(record: Record<string, unknown>): {
  expectedRevision: number | undefined;
  fields: ReturnType<typeof parseSettings>;
} | Response {
  let expectedRevision: number | undefined;
  if (Object.hasOwn(record, "expectedRevision")) {
    const revRaw = record.expectedRevision;
    if (typeof revRaw !== "string" || !/^[0-9]{1,16}$/.test(revRaw)) {
      return fail(400, "invalid_arg", "Invalid expectedRevision.");
    }
    try {
      {
        expectedRevision = Number(revRaw);
        if (!Number.isSafeInteger(expectedRevision)) {
          return fail(400, "invalid_arg", "Invalid expectedRevision.");
        }
      }
    } catch (error) {
      throw error;
    }
  }
  const settingsInput: Record<string, unknown> = Object.create(null);
  for (const [k, v] of Object.entries(record)) {
    if (k !== "expectedRevision") settingsInput[k] = v;
  }
  try {
    return { expectedRevision, fields: parseSettings(settingsInput) };
  } catch (error) {
    if (error instanceof HttpError) return fail(error.status, error.code, error.message);
    throw error;
  }
}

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
  const path = url.pathname;
  if (path === "/ui/api/shares" && req.method === "GET") return await handleUiSharesList(url, author, store);
  if (path === "/ui/api/tokens" && req.method === "GET") return await handleUiTokensList(url, author, store);

  const settingsMatch = /^\/ui\/api\/shares\/([A-Za-z0-9]{12})\/settings$/.exec(path);
  if (!settingsMatch) return null;
  const slug = settingsMatch[1]!;
  if (!SLUG.test(slug)) return null;
  if (req.method === "GET") {
    const data = await store.getSettingsWithMeta(author, slug);
    if (!data) return fail(404, "not_found", "No such Share.");
    return json(200, {
      slug,
      title: data.title,
      visibility: data.settings.visibility,
      emails: data.settings.emails,
      tags: data.settings.tags,
      suggestedTags: data.suggestedTags,
      revision: data.revision,
    });
  }
  if (req.method !== "PATCH") return null;
  if (!sameOrigin) return fail(403, "refused", "This change did not come from this Instance's own page.");
  if (!Number.isFinite(issuedAt) || issuedAt <= 0) return fail(403, "stale_sign_in", "Sign in again to save settings.");
  const record = await readUiPatchObject(req);
  if (record instanceof Response) return record;
  const parsed = parseUiPatchFields(record);
  if (parsed instanceof Response) return parsed;
  const { expectedRevision, fields } = parsed;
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
}
