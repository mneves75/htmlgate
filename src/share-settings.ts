import { checkJsonShape } from "./api";
import { readCappedBytes, redirect, text } from "./http";
import { notFoundPage, shareSettingsPage, type Visitor } from "./pages";

import type { ShareVisibility } from "./share-visibility";
import type { TagFacet } from "./store";

export interface ShareSettings {
  visibility: ShareVisibility;
  emails: string[];
  tags: Record<string, string>;
}

export type ShareSettingsRead =
  | ShareSettings
  | { title?: string; settings: ShareSettings; suggestedTags?: TagFacet[]; revision?: string };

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

type FormFields = Exclude<Awaited<ReturnType<typeof readShareSettingsForm>>, number>;

type SettingsWriteOutcome = "saved" | "invalid" | "stale" | "conflict" | "missing" | { status: "stale" | "conflict"; current: ShareSettingsRead };

async function applySettingsPost(
  req: Request,
  issuedAt: number,
  write: (fields: FormFields, issuedAt: number) => Promise<SettingsWriteOutcome>,
): Promise<{ status: number; note: Parameters<typeof shareSettingsPage>[3]; prefetched?: ShareSettingsRead } | "saved" | "missing"> {
  const form = await readShareSettingsForm(req);
  if (typeof form === "number") return { status: form, note: form === 413 ? "large" : "invalid" };
  const result = await write(form, issuedAt);
  const outcome = typeof result === "string" ? result : result.status;
  if (outcome === "saved" || outcome === "missing") return outcome;
  return {
    status: outcome === "stale" ? 403 : outcome === "conflict" ? 409 : 400,
    note: outcome,
    ...(typeof result !== "string" ? { prefetched: result.current } : {}),
  };
}

export async function serveShareSettings(
  req: Request,
  visitor: Visitor,
  slug: string,
  issuedAt: number,
  sameOrigin: boolean,
  settings: {
    read: () => Promise<ShareSettingsRead | null>;
    write: (fields: FormFields, issuedAt: number) => Promise<SettingsWriteOutcome>;
  },
): Promise<Response> {
  const page = async (status: number, result: ReturnType<typeof shareSettingsPage>) => {
    const { body, csp } = await result;
    return text(status, body, "text/html; charset=utf-8", { "content-security-policy": csp, "x-frame-options": "DENY" });
  };
  const missing = () => page(404, notFoundPage(visitor.lang));
  if (!visitor.isAuthor || (req.method !== "GET" && req.method !== "POST")) return missing();
  if (req.method === "POST" && !sameOrigin) return missing();

  let status = 200;
  let note: Parameters<typeof shareSettingsPage>[3];
  let prefetched: ShareSettingsRead | undefined;
  if (req.method === "POST") {
    if (!Number.isFinite(issuedAt) || issuedAt <= 0) {
      status = 403;
      note = "stale";
    } else {
      const post = await applySettingsPost(req, issuedAt, settings.write);
      if (post === "saved") return redirect(`/shares/${encodeURIComponent(slug)}/settings?saved=1`);
      if (post === "missing") return missing();
      status = post.status;
      note = post.note;
      prefetched = post.prefetched;
    }
  } else if (new URL(req.url).searchParams.get("saved") === "1") {
    note = "saved";
  }
  const current = prefetched ?? await settings.read();
  if (!current) return missing();
  if ("settings" in current) {
    return page(status, shareSettingsPage(visitor, slug, current.settings, note, { title: current.title, suggestedTags: current.suggestedTags, revision: current.revision }));
  }
  return page(status, shareSettingsPage(visitor, slug, current, note));
}
