import { useMemo, type KeyboardEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import type { SettingsDict } from "../settings-i18n";
import type { TagFacet } from "../types";
import { CloseIcon, PlusIcon, TagIcon } from "./Icons";

const TAG_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_TAGS = 10;
const MAX_TAG_VALUE = 256;

export function encodeTagToken(key: string, value: string): string {
  return value === "" ? key : `${key}:${value}`;
}

export function decodeTagToken(raw: string): { key: string; value: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.indexOf(":");
  const eqIdx = trimmed.indexOf("=");
  const sepIdx =
    colonIdx !== -1 && eqIdx !== -1
      ? Math.min(colonIdx, eqIdx)
      : colonIdx !== -1
        ? colonIdx
        : eqIdx;

  if (sepIdx === -1) {
    return { key: trimmed, value: "" };
  }
  return {
    key: trimmed.slice(0, sepIdx).trim(),
    value: trimmed.slice(sepIdx + 1).trim(),
  };
}

export function cloneTagMap(src: Record<string, string>): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(src)) out[k] = v;
  return out;
}

export function parseTagInputDraft(
  raw: string,
  current: Record<string, string>,
  dict: SettingsDict,
): { ok: true; next: Record<string, string> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, next: current };

  const next = cloneTagMap(current);

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { ok: false, error: dict.tagInvalidKey(trimmed) };
      }
      for (const [k, v] of Object.entries(parsed)) {
        if (!TAG_KEY_RE.test(k)) return { ok: false, error: dict.tagInvalidKey(k) };
        if (typeof v !== "string" || v.length > MAX_TAG_VALUE) return { ok: false, error: dict.tagInvalidValue };
        if (!Object.hasOwn(next, k) && Object.keys(next).length >= MAX_TAGS) return { ok: false, error: dict.tagLimit };
        next[k] = v;
      }
      return { ok: true, next };
    } catch {
      return { ok: false, error: dict.tagInvalidKey(trimmed) };
    }
  }

  const parts = trimmed
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const parsed = decodeTagToken(part);
    if (!parsed) continue;
    if (!TAG_KEY_RE.test(parsed.key)) return { ok: false, error: dict.tagInvalidKey(parsed.key) };
    if (parsed.value.length > MAX_TAG_VALUE) return { ok: false, error: dict.tagInvalidValue };
    if (!Object.hasOwn(next, parsed.key) && Object.keys(next).length >= MAX_TAGS) return { ok: false, error: dict.tagLimit };
    next[parsed.key] = parsed.value;
  }
  return { ok: true, next };
}

interface TagInputProps {
  tags: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  draft: string;
  onDraftChange: (next: string) => void;
  error: string | null;
  onErrorChange: (next: string | null) => void;
  suggestedTags: TagFacet[];
  dict: SettingsDict;
  disabled?: boolean;
}

export function TagInput({
  tags,
  onChange,
  draft,
  onDraftChange,
  error,
  onErrorChange,
  suggestedTags,
  dict,
  disabled = false,
}: TagInputProps) {
  const entries = useMemo(() => Object.entries(tags), [tags]);

  const suggestionTokens = useMemo(() => {
    const seen = new Set<string>();
    const out: { value: string; label: string }[] = [];
    for (const facet of suggestedTags) {
      const token = encodeTagToken(facet.key, facet.value);
      if (seen.has(token) || Object.hasOwn(tags, facet.key) && tags[facet.key] === facet.value) continue;
      seen.add(token);
      out.push({ value: token, label: facet.value ? `${facet.key}: ${facet.value}` : facet.key });
    }
    return out;
  }, [suggestedTags, tags]);

  const commitQuery = (raw: string) => {
    const result = parseTagInputDraft(raw, tags, dict);
    if (!result.ok) {
      onErrorChange(result.error);
      return;
    }
    onErrorChange(null);
    onChange(result.next);
    onDraftChange("");
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.key === "Enter" || e.key === ",") && draft.trim() !== "") {
      e.preventDefault();
      commitQuery(draft);
    } else if (e.key === "Backspace" && draft === "" && entries.length > 0) {
      const next = cloneTagMap(tags);
      delete next[entries[entries.length - 1]![0]];
      onChange(next);
      onErrorChange(null);
    }
  };

  const tagCount = entries.length;

  return (
    <Field className="hg-field" invalid={error ? true : undefined}>
      <div className="hg-field-head">
        <FieldLabel className="hg-field-label">{dict.tagsLabel}</FieldLabel>
        <div className="hg-field-meta">
          <span className="hg-counter">{dict.tagCount(tagCount)}</span>
          <Button
            type="button"
            className="hg-text-btn"
            disabled={disabled || tagCount === 0}
            onClick={() => {
              onChange(Object.create(null) as Record<string, string>);
              onErrorChange(null);
            }}
          >
            {dict.clearTags}
          </Button>
        </div>
      </div>

      <FieldDescription className="hg-field-desc">{dict.tagsHint}</FieldDescription>

      <div className="hg-tag-composer">
        <div className="hg-tags-box">
          <span className="hg-input-lead" aria-hidden="true">
            <TagIcon />
          </span>
          <Input
            id="settings-tags-input"
            className="hg-tags-inline-input"
            disabled={disabled}
            value={draft}
            list={suggestionTokens.length > 0 ? "hg-tag-suggestions" : undefined}
            placeholder={tagCount === 0 ? dict.tagsPlaceholder : ""}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="done"
            onValueChange={(value) => {
              onDraftChange(value);
              if (error) onErrorChange(null);
            }}
            onKeyDown={handleKeyDown}
          />
          {suggestionTokens.length > 0 ? (
            <datalist id="hg-tag-suggestions">
              {suggestionTokens.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </datalist>
          ) : null}
        </div>
        <Button
          type="button"
          className="hg-btn-secondary"
          disabled={disabled}
          onClick={() => commitQuery(draft)}
        >
          <PlusIcon />
          {dict.addTag}
        </Button>
      </div>

      {error && (
        <FieldError match className="hg-field-error">{error}</FieldError>
      )}
      {tagCount ? (
        <ul className="hg-chip-list" aria-label={dict.tagsLabel}>
          {entries.map(([k, v]) => {
            const label = v ? `${k}: ${v}` : k;
            return (
              <li key={k} className="hg-chip hg-chip-tag">
                <span className="hg-chip-text">
                  {v ? (
                    <>
                      <span className="hg-tag-k">{k}</span>
                      <span className="hg-tag-sep">:</span>
                      <span className="hg-tag-v">{v}</span>
                    </>
                  ) : (
                    k
                  )}
                </span>
                <button
                  type="button"
                  className="hg-chip-remove"
                  disabled={disabled}
                  aria-label={dict.removeTag(label)}
                  onClick={() => {
                    const next = cloneTagMap(tags);
                    delete next[k];
                    onChange(next);
                    onErrorChange(null);
                  }}
                >
                  <CloseIcon />
                </button>
              </li>
            );
          })}
        </ul>
      ) : !error && (
        <p className="hg-empty-inline">{dict.tagsEmpty}</p>
      )}
    </Field>
  );
}
