// The settings page of one Share, for a browser without script. The page's own script saves through /ui/api instead.
import { checkJsonShape, parseSettings } from "./api";
import { purgeShares } from "./cache";
import type { Incoming } from "./config";
import { html, HttpError, readCappedBytes, redirect, sameOrigin } from "./http";
import { shareSettingsPage, type Visitor } from "./pages";
import type { ShareVisibility } from "./share-visibility";
import type { SettingsNow } from "./store";

export interface ShareSettings {
  visibility: ShareVisibility;
  emails: string[];
  tags: Record<string, string>;
}

// The shared settings validator owns email normalization and metadata constraints.
export async function readShareSettingsForm(req: Request): Promise<{
  visibility: string;
  emails: string[];
  tags: Record<string, unknown>;
  revision: string;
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
  const revision = fields.get("revision")!;
  if (!/^[0-9]{1,16}$/.test(revision) || !Number.isSafeInteger(Number(revision))) return 400;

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

const STATUS = { saved: 200, invalid: 400, stale: 403, conflict: 409, large: 413 } as const;

/** Null when the Author has no such Share. */
export async function serveShareSettings(q: Incoming, visitor: Visitor, slug: string, issuedAt: number): Promise<Response | null> {
  const { req, url, cfg, store } = q;
  const posted = req.method === "POST";
  if (posted ? !sameOrigin(req, url) : req.method !== "GET") return null;
  const { note, found } = posted ? await save(q, slug, issuedAt) : { note: url.searchParams.get("saved") === "1" ? "saved" as const : undefined };
  if (note === "missing") return null;
  if (posted && note === "saved") return redirect(`/shares/${slug}/settings?saved=1`);
  const now = found ?? await store.getSettingsWithMeta(cfg.author, slug);
  return now && html(note ? STATUS[note] : 200, shareSettingsPage(visitor, slug, now.settings, note, now));
}

/** What to tell the Author, and the Share as the write found it when the write read it. */
async function save({ req, ctx, cfg, store }: Incoming, slug: string, issuedAt: number): Promise<{ note: keyof typeof STATUS | "missing"; found?: SettingsNow }> {
  const form = await readShareSettingsForm(req);
  if (typeof form === "number") return { note: form === 413 ? "large" : "invalid" };
  const { revision, ...rest } = form;
  try {
    const answer = await store.updateSettingsAtomic(cfg.author, slug, parseSettings(rest), issuedAt, Date.now(), Number(revision));
    if (answer.status === "saved") purgeShares(ctx, cfg, [slug]);
    return { note: answer.status, ...("settings" in answer && { found: answer }) };
  } catch (e) {
    if (e instanceof HttpError && e.status === 400) return { note: "invalid" };
    throw e;
  }
}
