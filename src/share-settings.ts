// The settings page of one Share. A browser without script posts its form; the page's own script sends the same change as
// JSON, so that what is typed stays on the screen whatever the answer is.
import { checkJsonShape, parseSettings, readBody } from "./api";
import type { Incoming } from "./config";
import { fail, HttpError, json, page, readCappedBytes, redirect, sameOrigin } from "./http";
import { shareSettingsPage, type SettingsNote, type Visitor } from "./pages";
import type { ShareVisibility } from "./share-visibility";
import type { SettingsNow } from "./store";
import { parseTagInputDraft, typedEmails } from "./ui/email-tag";
import { SETTINGS_EN } from "./ui/settings-i18n";

export interface ShareSettings {
  visibility: ShareVisibility;
  emails: string[];
  tags: Record<string, string>;
}

/** The number of the change that made the settings what the page shows, or null when that is not what this is. */
const revisionOf = (raw: unknown) => (typeof raw === "string" && /^[0-9]{1,16}$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null);

const FIELDS = ["visibility", "emails", "tags", "revision"];
/** What is typed beside the two lists. The page's script adds it before it saves; where that never came, it is added here. */
const TYPED = ["email", "tag"];

/** What the form asks for, which parseSettings has yet to check, or the status that refuses it. */
function parseForm(fields: URLSearchParams): { visibility: string; emails: string[]; tags: Record<string, unknown>; revision: number } | 400 {
  const names = [...fields.keys()];
  if (names.length !== new Set(names).size || names.some((name) => !FIELDS.includes(name) && !TYPED.includes(name)) || FIELDS.some((name) => !fields.has(name))) return 400;
  const revision = revisionOf(fields.get("revision"));
  if (revision === null) return 400;
  let tags: unknown;
  try {
    const raw = fields.get("tags")!.trim() || "{}";
    checkJsonShape(raw);
    tags = JSON.parse(raw);
  } catch {
    return 400;
  }
  if (typeof tags !== "object" || tags === null || Array.isArray(tags)) return 400;
  const all = parseTagInputDraft(fields.get("tag") ?? "", tags as Record<string, string>, SETTINGS_EN);
  if (!all.ok) return 400;
  const lines = fields.get("emails")!.split(/\r\n|\r|\n/).filter((line) => /[^ \t]/.test(line));
  return { visibility: fields.get("visibility")!, emails: [...lines, ...typedEmails(fields.get("email") ?? "")], tags: all.next, revision };
}

/** `typed` is what a page that refuses the form gives back. */
export async function readShareSettingsForm(req: Request): Promise<{ wants: ReturnType<typeof parseForm> | 413; typed?: URLSearchParams }> {
  if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") return { wants: 400 };
  const raw = await readCappedBytes(req, 102_400);
  if (raw === null) return { wants: 413 };
  let encoded: string;
  try {
    encoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(raw);
    decodeURIComponent(encoded);
  } catch {
    return { wants: 400 };
  }
  const typed = new URLSearchParams(encoded);
  return { wants: parseForm(typed), typed };
}

const STATUS: Record<SettingsNote, number> = { saved: 200, invalid: 400, stale: 403, conflict: 409, large: 413 };

/** Null when the Author has no such Share. */
export async function serveShareSettings(q: Incoming, visitor: Visitor, slug: string, issuedAt: number): Promise<Response | null> {
  const { req, url, cfg, store } = q;
  if (req.method === "PATCH") return patch(q, slug, issuedAt);
  const posted = req.method === "POST";
  if (posted ? !sameOrigin(req, url) : req.method !== "GET") return null;
  const { note, found, typed }: Partial<Saved> = posted ? await save(q, slug, issuedAt) : url.searchParams.get("saved") === "1" ? { note: "saved" } : {};
  if (note === "missing") return null;
  if (posted && note === "saved") return redirect(`/shares/${slug}/settings?saved=1`);
  const now = found ?? await store.settings(cfg.author, slug);
  return now && page(note ? STATUS[note] : 200, shareSettingsPage(visitor, slug, now, note, typed));
}

/** What to tell the Author, the Share as the write found it when the write read it, and what was typed when that is refused. */
interface Saved { note: SettingsNote | "missing"; found?: SettingsNow; typed?: URLSearchParams | undefined }

async function save({ req, cfg, store }: Incoming, slug: string, issuedAt: number): Promise<Saved> {
  const { wants, typed } = await readShareSettingsForm(req);
  if (typeof wants === "number") return { note: wants === 413 ? "large" : "invalid", typed };
  const { revision, ...rest } = wants;
  try {
    const answer = await store.saveSettings(cfg.author, slug, parseSettings(rest), issuedAt, Date.now(), revision);
    return { note: answer.status, ...("settings" in answer && { found: answer }) };
  } catch (e) {
    if (e instanceof HttpError && e.status === 400) return { note: "invalid", typed };
    throw e;
  }
}

/** Changes only what is named. A change of who may read says which settings it was made to; one of the tags need not. */
async function patch({ req, url, cfg, store }: Incoming, slug: string, issuedAt: number): Promise<Response> {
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
    return json(answer.status === "saved" ? 200 : 409, { ...answer.settings, revision: answer.revision });
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message);
    throw e;
  }
}
