// What is typed into the settings page's two fields, read the way the Worker will read it.
import { foldEmail } from "../email";
import { MAX_TAGS, MAX_TAG_VALUE, TAG_KEY } from "../tags";
import type { SettingsDict } from "./settings-i18n";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const MAX_EMAILS = 100;

function validEmail(email: string): boolean {
  return email.length > 0 && email.length <= 254 && EMAIL_RE.test(email) && !CONTROL_RE.test(email);
}

export function parseEmailInputDraft(
  raw: string,
  current: string[],
  dict: SettingsDict,
): { next: string[]; remainingDraft: string; error: string | null } {
  const parts = raw.split(/[\s,;]+/).map(foldEmail).filter(Boolean);
  if (parts.length === 0) return { next: current, remainingDraft: "", error: null };

  const next = [...current];
  const invalid: string[] = [];
  let duplicate: string | null = null;
  let limitHit = false;

  for (const part of parts) {
    if (!validEmail(part)) { invalid.push(part); continue; }
    if (next.includes(part)) { duplicate = part; continue; }
    if (next.length >= MAX_EMAILS) { limitHit = true; break; }
    next.push(part);
  }

  if (limitHit) return { next, remainingDraft: invalid.join(", "), error: dict.emailLimit };
  if (invalid.length > 0) return { next, remainingDraft: invalid.join(", "), error: dict.emailInvalid(invalid[0]!) };
  if (duplicate && parts.length === 1) return { next, remainingDraft: "", error: dict.emailDuplicate(duplicate) };
  return { next, remainingDraft: "", error: null };
}

export function decodeTagToken(raw: string): { key: string; value: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.indexOf(":");
  const eqIdx = trimmed.indexOf("=");
  const sepIdx = colonIdx !== -1 && eqIdx !== -1 ? Math.min(colonIdx, eqIdx) : colonIdx !== -1 ? colonIdx : eqIdx;
  if (sepIdx === -1) return { key: trimmed, value: "" };
  return { key: trimmed.slice(0, sepIdx).trim(), value: trimmed.slice(sepIdx + 1).trim() };
}

function applyTagEntry(next: Record<string, string>, k: string, v: unknown, dict: SettingsDict): string | null {
  if (!TAG_KEY.test(k)) return dict.tagInvalidKey(k);
  if (typeof v !== "string" || v.length > MAX_TAG_VALUE) return dict.tagInvalidValue;
  if (!Object.hasOwn(next, k) && Object.keys(next).length >= MAX_TAGS) return dict.tagLimit;
  next[k] = v;
  return null;
}

export function parseTagInputDraft(
  raw: string,
  current: Record<string, string>,
  dict: SettingsDict,
): { ok: true; next: Record<string, string> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, next: current };
  // Without a prototype, so that a tag may be called "__proto__".
  const next: Record<string, string> = Object.assign(Object.create(null), current);

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { ok: false, error: dict.tagInvalidKey(trimmed) };
      }
      for (const [k, v] of Object.entries(parsed)) {
        const err = applyTagEntry(next, k, v, dict);
        if (err) return { ok: false, error: err };
      }
      return { ok: true, next };
    } catch {
      return { ok: false, error: dict.tagInvalidKey(trimmed) };
    }
  }

  for (const part of trimmed.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean)) {
    const parsed = decodeTagToken(part);
    if (!parsed) continue;
    const err = applyTagEntry(next, parsed.key, parsed.value, dict);
    if (err) return { ok: false, error: err };
  }
  return { ok: true, next };
}
