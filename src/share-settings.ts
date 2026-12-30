// The settings page of one Share. A browser without script posts its form; the page's own script sends the same change as
// JSON, so that what is typed stays on the screen whatever the answer is.
import { checkJsonShape, parseSettings, readBody } from "./api";
import { purgeShares } from "./cache";
import type { Incoming } from "./config";
import { fail, HttpError, json, page, readCappedBytes, redirect, sameOrigin } from "./http";
import { shareSettingsPage, type SettingsNote, type Visitor } from "./pages";
import type { ShareVisibility } from "./share-visibility";
import type { SettingsNow } from "./store";

export interface ShareSettings {
  visibility: ShareVisibility;
  emails: string[];
  tags: Record<string, string>;
}

/** The number of the change that made the settings what the page shows, or null when that is not what this is. */
const revisionOf = (raw: unknown) => (typeof raw === "string" && /^[0-9]{1,16}$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null);

// The shared settings validator owns email normalization and metadata constraints.
export async function readShareSettingsForm(req: Request): Promise<{
  visibility: string;
  emails: string[];
  tags: Record<string, unknown>;
  revision: number;
} | 400 | 413> {
  if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") return 400;
  const raw = await readCappedBytes(req, 102_400);
  if (raw === null) return 413;
  let encoded: string;
  try {
    encoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(raw);
    decodeURIComponent(encoded);
  } catch {
    return 400;
  }
  const fields = new URLSearchParams(encoded);
  const names = ["visibility", "emails", "tags", "revision"];
  if ([...fields].length !== names.length || names.some((name) => fields.getAll(name).length !== 1)) return 400;
  const revision = revisionOf(fields.get("revision"));
  if (revision === null) return 400;

  let tags: unknown;
  try {
    const rawTags = fields.get("tags")!.trim() || "{}";
    checkJsonShape(rawTags);
    tags = JSON.parse(rawTags);
  } catch {
    return 400;
  }
  if (typeof tags !== "object" || tags === null || Array.isArray(tags)) return 400;
  return {
    visibility: fields.get("visibility")!,
    emails: fields.get("emails")!.split(/\r\n|\r|\n/).filter((line) => /[^ \t]/.test(line)),
    tags: tags as Record<string, unknown>,
    revision,
  };
}

const STATUS: Record<SettingsNote, number> = { saved: 200, invalid: 400, stale: 403, conflict: 409, large: 413 };

/** Null when the Author has no such Share. */
export async function serveShareSettings(q: Incoming, visitor: Visitor, slug: string, issuedAt: number): Promise<Response | null> {
  const { req, url, cfg, store } = q;
  if (req.method === "PATCH") return patch(q, slug, issuedAt);
  const posted = req.method === "POST";
  if (posted ? !sameOrigin(req, url) : req.method !== "GET") return null;
  const { note, found } = posted ? await save(q, slug, issuedAt) : { note: url.searchParams.get("saved") === "1" ? "saved" as const : undefined };
  if (note === "missing") return null;
  if (posted && note === "saved") return redirect(`/shares/${slug}/settings?saved=1`);
  const now = found ?? await store.settings(cfg.author, slug);
  return now && page(note ? STATUS[note] : 200, shareSettingsPage(visitor, slug, now, note));
}

/** What to tell the Author, and the Share as the write found it when the write read it. */
async function save({ req, ctx, cfg, store }: Incoming, slug: string, issuedAt: number): Promise<{ note: SettingsNote | "missing"; found?: SettingsNow }> {
  const form = await readShareSettingsForm(req);
  if (typeof form === "number") return { note: form === 413 ? "large" : "invalid" };
  const { revision, ...rest } = form;
  try {
    const answer = await store.saveSettings(cfg.author, slug, parseSettings(rest), issuedAt, Date.now(), revision);
    if (answer.status === "saved") purgeShares(ctx, cfg, [slug]);
    return { note: answer.status, ...("settings" in answer && { found: answer }) };
  } catch (e) {
    if (e instanceof HttpError && e.status === 400) return { note: "invalid" };
    throw e;
  }
}

/** Changes only what is named. A change of who may read says which settings it was made to; one of the tags need not. */
async function patch({ req, url, ctx, cfg, store }: Incoming, slug: string, issuedAt: number): Promise<Response> {
  if (!sameOrigin(req, url)) return fail(403, "refused", "This change did not come from this Instance's own page.");
  try {
    const { expectedRevision, ...named } = await readBody(req, true);
    const fields = parseSettings(named);
    const revision = revisionOf(expectedRevision) ?? undefined;
    if (revision === undefined && (expectedRevision !== undefined || fields.visibility !== undefined || fields.emails !== undefined)) {
      return fail(400, "invalid_arg", "A change of who may read needs the expectedRevision it was made to.");
    }
    const answer = await store.saveSettings(cfg.author, slug, fields, issuedAt, Date.now(), revision);
    if (answer.status === "missing") return fail(404, "not_found", "No such Share.");
    if (answer.status === "stale") return fail(403, "stale_sign_in", "Sign in again to save settings.");
    if (answer.status === "saved") purgeShares(ctx, cfg, [slug]);
    return json(answer.status === "saved" ? 200 : 409, { ...answer.settings, revision: answer.revision });
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message);
    throw e;
  }
}
