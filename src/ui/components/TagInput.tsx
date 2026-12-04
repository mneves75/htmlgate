import { useMemo, useState, type KeyboardEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import {
  Combobox,
  ComboboxChip,
  ComboboxChipRemove,
  ComboboxChips,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
  ComboboxValue,
} from "@ui-sdk/react/combobox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import type { UiDict } from "../i18n";
import type { TagFacet } from "../types";
import { CheckIcon, CloseIcon, PlusIcon, TagIcon } from "./Icons";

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
  dict: UiDict["settings"],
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
  dict: UiDict["settings"];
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
  const [open, setOpen] = useState(false);

  const existingByToken = useMemo(() => {
    const map = new Map<string, { key: string; value: string }>();
    for (const [k, v] of Object.entries(tags)) map.set(encodeTagToken(k, v), { key: k, value: v });
    return map;
  }, [tags]);

  const suggestionByToken = useMemo(() => {
    const map = new Map<string, { key: string; value: string }>();
    for (const f of suggestedTags) map.set(encodeTagToken(f.key, f.value), { key: f.key, value: f.value });
    return map;
  }, [suggestedTags]);

  const selectedTokens = useMemo(
    () => Object.entries(tags).map(([k, v]) => encodeTagToken(k, v)),
    [tags],
  );

  const suggestionItems = useMemo(() => {
    const seen = new Set<string>();
    const out: { value: string; label: string; count?: number }[] = [];
    for (const facet of suggestedTags) {
      const token = encodeTagToken(facet.key, facet.value);
      if (seen.has(token)) continue;
      seen.add(token);
      out.push({ value: token, label: facet.value ? `${facet.key}: ${facet.value}` : facet.key, count: facet.count });
    }
    return out;
  }, [suggestedTags]);

  const matchingSuggestions = useMemo(() => {
    const q = draft.trim().toLowerCase();
    if (!q) return suggestionItems;
    return suggestionItems.filter(
      (item) => item.label.toLowerCase().includes(q) || item.value.toLowerCase().includes(q),
    );
  }, [suggestionItems, draft]);

  const hasSuggestions = matchingSuggestions.length > 0;

  const applyTokens = (tokens: string[]) => {
    const next = Object.create(null) as Record<string, string>;
    for (const token of tokens) {
      // Preserve exact stored or suggested values instead of re-parsing & trimming existing chips.
      const parsed = existingByToken.get(token) ?? suggestionByToken.get(token) ?? decodeTagToken(token);
      if (!parsed) continue;
      if (!TAG_KEY_RE.test(parsed.key)) {
        onErrorChange(dict.tagInvalidKey(parsed.key));
        return false;
      }
      if (parsed.value.length > MAX_TAG_VALUE) {
        onErrorChange(dict.tagInvalidValue);
        return false;
      }
      if (!Object.hasOwn(next, parsed.key) && Object.keys(next).length >= MAX_TAGS) {
        onErrorChange(dict.tagLimit);
        return false;
      }
      next[parsed.key] = parsed.value;
    }
    onErrorChange(null);
    onChange(next);
    return true;
  };

  const commitQuery = (raw: string) => {
    const result = parseTagInputDraft(raw, tags, dict);
    if (!result.ok) {
      onErrorChange(result.error);
      return;
    }
    onErrorChange(null);
    onChange(result.next);
    onDraftChange("");
    setOpen(false);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.key === "Enter" || e.key === ",") && draft.trim() !== "") {
      const exactMatch = suggestionItems.some((item) => item.value.toLowerCase() === draft.trim().toLowerCase());
      if (!exactMatch || e.key === ",") {
        e.preventDefault();
        commitQuery(draft);
      }
    }
  };

  const tagCount = Object.keys(tags).length;

  return (
    <Field className="hg-field" invalid={error ? true : undefined}>
      <div className="hg-field-head">
        <FieldLabel className="hg-field-label">{dict.tagsLabel}</FieldLabel>
        <div className="hg-field-meta">
          <span className="hg-counter">{dict.tagCount(tagCount)}</span>
          {tagCount > 0 ? (
            <Button
              type="button"
              className="hg-text-btn"
              disabled={disabled}
              onClick={() => {
                onChange(Object.create(null) as Record<string, string>);
                onErrorChange(null);
              }}
            >
              {dict.clearTags}
            </Button>
          ) : null}
        </div>
      </div>

      <FieldDescription className="hg-field-desc">{dict.tagsHint}</FieldDescription>

      <div className="hg-tag-composer">
        <Combobox
          multiple
          disabled={disabled}
          open={!disabled && hasSuggestions && open}
          onOpenChange={(nextOpen) => setOpen(hasSuggestions && nextOpen)}
          value={selectedTokens}
          query={draft}
          onQueryChange={(val, details) => {
            if (details.reason === "outside-press" || details.reason === "focus-out" || details.reason === "window-blur") {
              details.cancel();
              return;
            }
            onDraftChange(val);
            if (error) onErrorChange(null);
          }}
          onValueChange={(nextValue) => {
            const list = Array.isArray(nextValue) ? nextValue : nextValue ? [nextValue] : [];
            applyTokens(list);
          }}
          itemToLabel={(val) => {
            const parsed = decodeTagToken(val);
            return parsed ? (parsed.value ? `${parsed.key}: ${parsed.value}` : parsed.key) : val;
          }}
        >
          <ComboboxChips className="hg-tags-box">
            <span className="hg-input-lead" aria-hidden="true">
              <TagIcon />
            </span>
            <ComboboxValue>
              {(state) =>
                (state.value as string[]).map((token, index) => {
                  const label = state.labels[index] ?? token;
                  const parsed = decodeTagToken(token);
                  return (
                    <ComboboxChip key={token} value={token} className="hg-chip hg-chip-tag">
                      <span className="hg-chip-text">
                        {parsed && parsed.value ? (
                          <>
                            <span className="hg-tag-k">{parsed.key}</span>
                            <span className="hg-tag-sep">:</span>
                            <span className="hg-tag-v">{parsed.value}</span>
                          </>
                        ) : (
                          label
                        )}
                      </span>
                      <ComboboxChipRemove
                        className="hg-chip-remove"
                        aria-label={dict.removeTag(label)}
                      >
                        <CloseIcon />
                      </ComboboxChipRemove>
                    </ComboboxChip>
                  );
                })
              }
            </ComboboxValue>
            <ComboboxInput
              id="settings-tags-input"
              className="hg-tags-inline-input"
              placeholder={tagCount === 0 ? dict.tagsPlaceholder : ""}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              onKeyDown={handleKeyDown}
            />
          </ComboboxChips>
          {hasSuggestions ? (
            <ComboboxContent className="hg-popup hg-tag-popup" sideOffset={6}>
              <ComboboxEmpty className="hg-popup-empty">
                {draft.trim() ? (
                  <button
                    type="button"
                    className="hg-create-tag-btn"
                    onClick={() => commitQuery(draft)}
                  >
                    <PlusIcon />
                    {dict.addTag}: <code>{draft.trim()}</code>
                  </button>
                ) : (
                  dict.tagsEmptySuggestions
                )}
              </ComboboxEmpty>
              <ComboboxList className="hg-popup-list">
                {matchingSuggestions.map((item) => (
                  <ComboboxItem key={item.value} value={item.value} label={item.label} className="hg-popup-item">
                    <span className="hg-popup-item-label">{item.label}</span>
                    <span className="hg-popup-item-right">
                      {item.count !== undefined ? <span className="hg-item-count">{item.count}</span> : null}
                      <ComboboxItemIndicator className="hg-item-check">
                        <CheckIcon />
                      </ComboboxItemIndicator>
                    </span>
                  </ComboboxItem>
                ))}
              </ComboboxList>
            </ComboboxContent>
          ) : null}
        </Combobox>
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

      {error ? (
        <FieldError match className="hg-field-error">
          {error}
        </FieldError>
      ) : null}
    </Field>
  );
}
