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
  | { title?: string; settings: ShareSettings; suggestedTags?: TagFacet[] };

// The shared settings validator owns email normalization and metadata constraints.
export async function readShareSettingsForm(req: Request): Promise<{
  visibility: string;
  emails: string[];
  tags: Record<string, unknown>;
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
  const names = ["visibility", "emails", "tags"];
  if ([...fields].length !== names.length || names.some((name) => fields.getAll(name).length !== 1)) return 400;

  let tags: unknown;
  try {
    tags = JSON.parse(fields.get("tags")!.trim() || "{}");
  } catch {
    return 400;
  }
  if (typeof tags !== "object" || tags === null || Array.isArray(tags)) return 400;
  return {
    visibility: fields.get("visibility")!,
    emails: fields.get("emails")!.split(/\r\n|\r|\n/).filter((line) => /[^ \t]/.test(line)),
    tags: tags as Record<string, unknown>,
  };
}

type FormFields = Exclude<Awaited<ReturnType<typeof readShareSettingsForm>>, number>;

export async function serveShareSettings(
  req: Request,
  visitor: Visitor,
  slug: string,
  issuedAt: number,
  sameOrigin: boolean,
  settings: {
    read: () => Promise<ShareSettingsRead | null>;
    write: (fields: FormFields, issuedAt: number) => Promise<"saved" | "invalid" | "stale" | "missing">;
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
  if (req.method === "POST") {
    if (!Number.isFinite(issuedAt) || issuedAt <= 0) {
      status = 403;
      note = "stale";
    } else {
      const form = await readShareSettingsForm(req);
      if (typeof form === "number") {
        status = form;
        note = form === 413 ? "large" : "invalid";
      } else {
        const result = await settings.write(form, issuedAt);
        if (result === "saved") return redirect(`/shares/${encodeURIComponent(slug)}/settings?saved=1`);
        if (result === "missing") return missing();
        status = result === "stale" ? 403 : 400;
        note = result;
      }
    }
  } else if (new URL(req.url).searchParams.get("saved") === "1") {
    note = "saved";
  }
  const current = await settings.read();
  if (!current) return missing();
  if ("settings" in current) {
    return page(status, shareSettingsPage(visitor, slug, current.settings, note, { title: current.title, suggestedTags: current.suggestedTags }));
  }
  return page(status, shareSettingsPage(visitor, slug, current, note));
}
