import { useCallback, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import type { BoardDict } from "../board-i18n";
import { CheckIcon, ChevronDownIcon, CloseIcon, TagIcon } from "./Icons";
import { useFloatingDismiss } from "./PopupPrimitives";

export interface TagFilterOption {
  value: string;
  label: string;
  count: number;
}

export interface TagFilterBarProps {
  t: BoardDict;
  selectedTags: string[];
  tagOptions: TagFilterOption[];
  tagLabelOf: (param: string) => string;
  onTagsChange: (next: string[]) => void;
  errorText: string | null;
}

export function TagFilterBar({
  t,
  selectedTags,
  tagOptions,
  tagLabelOf,
  onTagsChange,
  errorText,
}: TagFilterBarProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const rowRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) inputRef.current?.focus({ preventScroll: true });
  }, []);

  const posStyle = useFloatingDismiss(open, close, rowRef, popupRef, "start", 6);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tagOptions;
    return tagOptions.filter((opt) => opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q));
  }, [query, tagOptions]);

  if (tagOptions.length === 0 && selectedTags.length === 0) return null;

  const toggleValue = (val: string) => {
    if (selectedTags.includes(val)) {
      onTagsChange(selectedTags.filter((item) => item !== val));
    } else {
      onTagsChange([...selectedTags, val]);
    }
    setQuery("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActiveIndex(0);
      } else if (filteredOptions.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredOptions.length);
      }
    } else if (e.key === "ArrowUp" && open && filteredOptions.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
    } else if (e.key === "Enter" && open && filteredOptions[activeIndex]) {
      e.preventDefault();
      toggleValue(filteredOptions[activeIndex].value);
    } else if (e.key === "Backspace" && query === "" && selectedTags.length > 0) {
      onTagsChange(selectedTags.slice(0, -1));
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="hg-toolbar-tags">
      <div className="hg-tag-filter-row" ref={rowRef}>
        <div className="hg-tag-filter-chips">
          <span className="hg-input-lead" aria-hidden="true">
            <TagIcon />
          </span>
          {selectedTags.map((val) => {
            const label = tagLabelOf(val);
            return (
              <span key={val} className="hg-chip hg-chip-filter">
                <span className="hg-chip-text">{label}</span>
                <button
                  type="button"
                  className="hg-chip-remove"
                  aria-label={t.removeTagFilter(label)}
                  onClick={() => onTagsChange(selectedTags.filter((item) => item !== val))}
                >
                  <CloseIcon />
                </button>
              </span>
            );
          })}
          <Input
            ref={inputRef}
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={open && filteredOptions[activeIndex] ? `${listId}-opt-${activeIndex}` : undefined}
            className="hg-tags-inline-input"
            aria-label={t.tagsFilterLabel}
            placeholder={selectedTags.length === 0 ? t.tagsFilterPlaceholder : ""}
            value={query}
            onValueChange={(next) => {
              setQuery(next);
              setActiveIndex(0);
              if (!open) setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={handleKeyDown}
          />
        </div>
        <Button
          type="button"
          className="hg-combo-trigger"
          aria-label={t.tagsFilterLabel}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => {
            setOpen((prev) => {
              const next = !prev;
              if (next) inputRef.current?.focus();
              return next;
            });
          }}
        >
          <ChevronDownIcon />
        </Button>
      </div>
      {open && typeof document !== "undefined" ? createPortal(
        <div ref={popupRef} className="hg-popup" style={posStyle}>
          {filteredOptions.length === 0 ? (
            <div className="hg-popup-empty">{t.tagsFilterEmpty}</div>
          ) : (
            <div id={listId} role="listbox" aria-label={t.tagsFilterLabel} className="hg-popup-list">
              {filteredOptions.map((opt, idx) => {
                const isSelected = selectedTags.includes(opt.value);
                const isActive = idx === activeIndex;
                return (
                  <div
                    key={opt.value}
                    id={`${listId}-opt-${idx}`}
                    role="option"
                    aria-selected={isSelected}
                    data-selected={isSelected ? "" : undefined}
                    data-highlighted={isActive ? "" : undefined}
                    className="hg-popup-item"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => toggleValue(opt.value)}
                  >
                    <span className="hg-popup-item-label">{opt.label}</span>
                    <span className="hg-popup-item-right">
                      <span className="hg-item-count">{opt.count}</span>
                      {isSelected ? (
                        <span className="hg-item-check" aria-hidden="true">
                          <CheckIcon />
                        </span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>,
        document.body,
      ) : null}
      {errorText ? <p className="hg-field-error" role="status">{errorText}</p> : null}
    </div>
  );
}
