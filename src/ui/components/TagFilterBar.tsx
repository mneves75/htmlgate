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
  ComboboxTrigger,
  ComboboxValue,
} from "@ui-sdk/react/combobox";
import type { BoardDict } from "../board-i18n";
import { CheckIcon, ChevronDownIcon, CloseIcon, TagIcon } from "./Icons";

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
  if (tagOptions.length === 0 && selectedTags.length === 0) return null;

  return (
    <div className="hg-toolbar-tags">
      <Combobox
        multiple
        value={selectedTags}
        onValueChange={(nextValue) => {
          const list = Array.isArray(nextValue) ? nextValue : nextValue ? [nextValue] : [];
          onTagsChange(list);
        }}
        itemToLabel={tagLabelOf}
      >
        <div className="hg-tag-filter-row">
          <ComboboxChips className="hg-tag-filter-chips">
            <span className="hg-input-lead" aria-hidden="true">
              <TagIcon />
            </span>
            <ComboboxValue>
              {(state) =>
                (state.value as string[]).map((val, idx) => (
                  <ComboboxChip key={val} value={val} className="hg-chip hg-chip-filter">
                    <span className="hg-chip-text">{state.labels[idx] ?? tagLabelOf(val)}</span>
                    <ComboboxChipRemove
                      className="hg-chip-remove"
                      aria-label={t.removeTagFilter(state.labels[idx] ?? tagLabelOf(val))}
                    >
                      <CloseIcon />
                    </ComboboxChipRemove>
                  </ComboboxChip>
                ))
              }
            </ComboboxValue>
            <ComboboxInput
              className="hg-tags-inline-input"
              aria-label={t.tagsFilterLabel}
              placeholder={selectedTags.length === 0 ? t.tagsFilterPlaceholder : ""}
            />
          </ComboboxChips>
          <ComboboxTrigger className="hg-combo-trigger" aria-label={t.tagsFilterLabel}>
            <ChevronDownIcon />
          </ComboboxTrigger>
        </div>
        <ComboboxContent className="hg-popup" sideOffset={6}>
          <ComboboxEmpty className="hg-popup-empty">{t.tagsFilterEmpty}</ComboboxEmpty>
          <ComboboxList className="hg-popup-list">
            {tagOptions.map((opt) => (
              <ComboboxItem key={opt.value} value={opt.value} label={opt.label} className="hg-popup-item">
                <span className="hg-popup-item-label">{opt.label}</span>
                <span className="hg-popup-item-right">
                  <span className="hg-item-count">{opt.count}</span>
                  <ComboboxItemIndicator className="hg-item-check">
                    <CheckIcon />
                  </ComboboxItemIndicator>
                </span>
              </ComboboxItem>
            ))}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {errorText ? <p className="hg-field-error" role="status">{errorText}</p> : null}
    </div>
  );
}
