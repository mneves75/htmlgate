// What is typed into the settings page's two fields, read the way the Worker will read it.
import { foldEmail, isRecipient, MAX_RECIPIENTS } from "../email.ts";
import { MAX_TAGS, MAX_TAG_VALUE, TAG_KEY } from "../tags.ts";
import type { SettingsDict } from "./settings-i18n.ts";

/** The Worker takes an address without a dot in its domain. Typed by hand, one is a slip. */
const isWhole = (email: string) => email.includes(".", email.indexOf("@"));

export const typedEmails = (raw: string) => raw.split(/[\s,;]+/).map(foldEmail).filter(Boolean);

/** What could not be added stays in the field: `remainingDraft`. */
export function parseEmailInputDraft(raw: string, current: string[], dict: SettingsDict): { next: string[]; remainingDraft: string; error: string | null } {
  const parts = typedEmails(raw), next = [...current], invalid: string[] = [], over: string[] = [];
  let duplicate: string | null = null;
  for (const part of parts) {
    if (!isRecipient(part) || !isWhole(part)) invalid.push(part);
    else if (next.includes(part)) duplicate = part;
    else (next.length < MAX_RECIPIENTS ? next : over).push(part);
  }
  const error = over.length > 0 ? dict.emailLimit(MAX_RECIPIENTS) : invalid[0] ? dict.emailInvalid(invalid[0]) : duplicate && parts.length === 1 ? dict.emailDuplicate(duplicate) : null;
  return { next, remainingDraft: [...invalid, ...over].join(", "), error };
}

/** One tag as the field takes it, so that parseTagInputDraft reads the same one: in JSON where its value would end early. */
export const tagInputDraft = (key: string, value: string): string =>
  /[,;\r\n]|^\s|\s$/.test(value) ? JSON.stringify({ [key]: value }) : value ? `${key}:${value}` : key;

/** Reads `key: value` or `key=value` between commas, or one JSON object of them. */
export function parseTagInputDraft(
  raw: string,
  current: Record<string, string>,
): { ok: true; next: Record<string, string> } | { ok: false; error: (t: SettingsDict) => string } {
  const typed = raw.trim();
  let entries: [key: string, value: unknown][];
  if (typed.startsWith("{") && typed.endsWith("}")) {
    try {
      entries = Object.entries(JSON.parse(typed) as object);
    } catch {
      return { ok: false, error: (t) => t.tagInvalidKey(typed) };
    }
  } else {
    entries = typed.split(/[,;\n]+/).map((token) => token.trim()).filter(Boolean).map((token) => {
      const at = token.search(/[:=]/);
      return at < 0 ? [token, ""] : [token.slice(0, at).trim(), token.slice(at + 1).trim()];
    });
  }
  // Without a prototype, so that a tag may be called "__proto__".
  const next: Record<string, string> = Object.assign(Object.create(null), current);
  for (const [key, value] of entries) {
    if (!TAG_KEY.test(key)) return { ok: false, error: (t) => t.tagInvalidKey(key) };
    if (typeof value !== "string" || value.length > MAX_TAG_VALUE) return { ok: false, error: (t) => t.tagInvalidValue(MAX_TAG_VALUE) };
    if (!Object.hasOwn(next, key) && Object.keys(next).length >= MAX_TAGS) return { ok: false, error: (t) => t.tagLimit(MAX_TAGS) };
    next[key] = value;
  }
  return { ok: true, next };
}
