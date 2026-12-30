import { num, type TagFilterDict } from "./board-i18n";
import { formatTagDisplay, formatTagFilterParam } from "./components/board-utils";
import { bindFloatingDismiss, el, icoCheck, icoClose, icoDown, icoTag, replace, toggleNativePopover, uid } from "./dom";

export interface TagFilterOption {
  value: string;
  label: string;
  count: number;
}

export interface TagFilterController {
  root: HTMLElement;
  update: (selected: string[], options: TagFilterOption[], errorText: string | null) => void;
}

export interface TagSelection {
  readonly selected: string[];
  readonly limitHit: boolean;
  set: (list: string[]) => void;
  toggle: (param: string) => void;
  clear: () => void;
}

export function createTagSelection(onChange: (selected: string[], limitHit: boolean) => void, max = 10): TagSelection {
  let selected: string[] = [];
  let limitHit = false;
  return {
    get selected() { return selected; },
    get limitHit() { return limitHit; },
    set(list) {
      limitHit = list.length > max;
      selected = list.slice(0, max);
      onChange(selected, limitHit);
    },
    toggle(param) {
      if (selected.includes(param)) {
        limitHit = false;
        selected = selected.filter((x) => x !== param);
      } else if (selected.length >= max) {
        limitHit = true;
      } else {
        limitHit = false;
        selected = [...selected, param];
      }
      onChange(selected, limitHit);
    },
    clear() {
      selected = [];
      limitHit = false;
    },
  };
}

/** The first three tags of a row, and a button for the rest: ten of them would bury the row. */
export function rowTags(id: string, tags: Record<string, string>, sel: TagSelection, t: { filterByTag: (tag: string) => string; moreTags: (n: number) => string }, open: Set<string>, redraw: () => void): HTMLElement | null {
  const entries = Object.entries(tags);
  if (entries.length === 0) return null;
  const shown = open.has(id) ? entries : entries.slice(0, 3);
  const rest = entries.length - shown.length;
  return el(
    "div",
    { class: "hg-row-tags-inline" },
    ...shown.map(([k, v]) => {
      const param = formatTagFilterParam(k, v);
      const label = formatTagDisplay(k, v);
      const active = sel.selected.includes(param);
      return el("button", { type: "button", class: `hg-row-tag${active ? " is-active" : ""}`, title: label, "aria-pressed": String(active), "aria-label": t.filterByTag(label), onclick: () => sel.toggle(param) }, label);
    }),
    rest > 0 ? el("button", { type: "button", class: "hg-row-tag hg-row-more", "aria-label": t.moreTags(rest), onclick: () => { open.add(id); redraw(); } }, `+${rest}`) : null,
  );
}

export function createTagFilterBar(
  t: TagFilterDict,
  tagLabelOf: (param: string) => string,
  onTagsChange: (next: string[]) => void,
): TagFilterController {
  const listId = uid("hg-tags");
  let open = false;
  let query = "";
  let active = 0;
  let selected: string[] = [];
  let options: TagFilterOption[] = [];
  let unbind: (() => void) | null = null;

  const chipsWrap = el("div", { class: "hg-tag-filter-chips" });
  const input = el("input", {
    role: "combobox",
    "aria-expanded": "false",
    "aria-autocomplete": "list",
    class: "hg-tags-inline-input",
    "aria-label": t.tagsFilterLabel,
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
  }) as HTMLInputElement;
  const trigger = el(
    "button",
    { type: "button", class: "hg-combo-trigger", "aria-label": t.tagsFilterLabel, "aria-expanded": "false" },
    icoDown(),
  );
  const row = el("div", { class: "hg-tag-filter-row" }, chipsWrap, trigger);
  const popup = el("div", { popover: "auto", class: "hg-popup" }) as HTMLElement & { showPopover?: () => void; hidePopover?: () => void };
  const errEl = el("p", { class: "hg-field-error", role: "status" });
  const root = el("div", { class: "hg-toolbar-tags" }, row, popup, errEl);

  const filtered = () => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : options;
  };

  const renderChips = () => {
    const nodes = [
      el("span", { class: "hg-input-lead", "aria-hidden": "true" }, icoTag()),
      ...selected.map((val) => {
        const label = tagLabelOf(val);
        return el(
          "span",
          { class: "hg-chip hg-chip-filter" },
          el("span", { class: "hg-chip-text" }, label),
          el(
            "button",
            {
              type: "button",
              class: "hg-chip-remove",
              "aria-label": t.removeTagFilter(label),
              onclick: () => onTagsChange(selected.filter((x) => x !== val)),
            },
            icoClose(),
          ),
        );
      }),
      input,
    ];
    input.placeholder = selected.length === 0 ? t.tagsFilterPlaceholder : "";
    replace(chipsWrap, ...nodes);
  };

  const renderPopup = () => {
    const list = filtered();
    if (active >= list.length) active = 0;
    if (list.length === 0) {
      replace(popup, el("div", { class: "hg-popup-empty" }, t.tagsFilterEmpty));
      input.removeAttribute("aria-activedescendant");
      return;
    }
    const listbox = el(
      "div",
      { id: listId, role: "listbox", "aria-label": t.tagsFilterLabel, class: "hg-popup-list" },
      ...list.map((opt, idx) => {
        const isSel = selected.includes(opt.value);
        return el(
          "div",
          {
            id: `${listId}-opt-${idx}`,
            role: "option",
            "aria-selected": String(isSel),
            "data-selected": isSel ? "" : undefined,
            "data-highlighted": idx === active ? "" : undefined,
            class: "hg-popup-item",
            onmouseenter: () => { active = idx; syncHighlight(listbox, list); },
            onmousedown: (e: Event) => e.preventDefault(),
            onclick: () => toggle(opt.value),
          },
          el("span", { class: "hg-popup-item-label" }, opt.label),
          el(
            "span",
            { class: "hg-popup-item-right" },
            el("span", { class: "hg-item-count" }, num(opt.count)),
            isSel ? el("span", { class: "hg-item-check", "aria-hidden": "true" }, icoCheck()) : null,
          ),
        );
      }),
    );
    replace(popup, listbox);
    input.setAttribute("aria-activedescendant", `${listId}-opt-${active}`);
  };

  const syncHighlight = (listbox: Element, list: TagFilterOption[]) => {
    for (let i = 0; i < listbox.children.length; i++) {
      const k = listbox.children[i]!;
      if (i === active) k.setAttribute("data-highlighted", "");
      else k.removeAttribute("data-highlighted");
    }
    if (list[active]) input.setAttribute("aria-activedescendant", `${listId}-opt-${active}`);
  };

  const setOpen = (next: boolean, restoreFocus = false) => {
    if (open === next) return;
    open = next;
    input.setAttribute("aria-expanded", String(open));
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      input.setAttribute("aria-controls", listId);
      trigger.setAttribute("aria-controls", listId);
      renderPopup();
      unbind = bindFloatingDismiss(row, popup, "start", (r) => setOpen(false, r));
      toggleNativePopover(popup, true);
    } else {
      input.removeAttribute("aria-controls");
      trigger.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
      unbind?.();
      unbind = null;
      toggleNativePopover(popup, false);
      popup.textContent = "";
      if (restoreFocus) input.focus({ preventScroll: true });
    }
  };

  const toggle = (val: string) => {
    query = "";
    input.value = "";
    onTagsChange(selected.includes(val) ? selected.filter((x) => x !== val) : [...selected, val]);
  };

  input.addEventListener("input", () => {
    query = input.value;
    active = 0;
    if (!open) setOpen(true);
    else renderPopup();
  });
  input.addEventListener("focus", () => setOpen(true));
  input.addEventListener("keydown", (e) => {
    const list = filtered();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) { active = 0; setOpen(true); }
      else if (list.length > 0) {
        active = (active + 1) % list.length;
        const lb = popup.firstElementChild;
        if (lb) syncHighlight(lb, list);
      }
    } else if (e.key === "ArrowUp" && open && list.length > 0) {
      e.preventDefault();
      active = (active - 1 + list.length) % list.length;
      const lb = popup.firstElementChild;
      if (lb) syncHighlight(lb, list);
    } else if (e.key === "Enter" && open && list[active]) {
      e.preventDefault();
      toggle(list[active]!.value);
    } else if (e.key === "Backspace" && query === "" && selected.length > 0) {
      onTagsChange(selected.slice(0, -1));
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  });
  trigger.addEventListener("click", () => {
    setOpen(!open);
    if (open) input.focus();
  });

  return {
    root,
    update(nextSel, nextOpts, errorText) {
      selected = nextSel;
      options = nextOpts;
      root.hidden = options.length === 0 && selected.length === 0;
      errEl.hidden = !errorText;
      errEl.textContent = errorText ?? "";
      renderChips();
      if (open) renderPopup();
    },
  };
}
