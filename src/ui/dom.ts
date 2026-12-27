import { decideBoardRequestFailure } from "../state-machines";
import { UiApiError } from "./api";
import { expireSession } from "./boot";

const SVG_NS = "http://www.w3.org/2000/svg";

export type Child = Node | string | number | null | undefined | false;
type AttrVal = string | number | boolean | undefined | null | ((e: Event) => void);

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, AttrVal> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2), v);
      } else if (k === "class") {
        node.className = String(v);
      } else if (k === "style" && typeof v === "string") {
        node.style.cssText = v;
      } else if (k === "checked" && node instanceof HTMLInputElement) {
        node.checked = Boolean(v);
      } else if (k === "value" && (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)) {
        node.value = String(v);
      } else if (k === "disabled" && (node instanceof HTMLButtonElement || node instanceof HTMLInputElement || node instanceof HTMLFieldSetElement)) {
        node.disabled = Boolean(v);
      } else if (v === true) {
        node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(parent: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    parent.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
}

export function replace(parent: Element, ...children: Child[]): void {
  parent.textContent = "";
  appendChildren(parent, children);
}

export function svgIcon(cls: string, viewBox: string, shapes: [string, Record<string, string>][], strokeWidth = "2"): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("class", cls);
  s.setAttribute("viewBox", viewBox);
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", strokeWidth);
  s.setAttribute("stroke-linecap", "round");
  s.setAttribute("stroke-linejoin", "round");
  s.setAttribute("aria-hidden", "true");
  s.setAttribute("focusable", "false");
  for (const [tag, attrs] of shapes) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, v);
    s.appendChild(child);
  }
  return s;
}

export const icoSearch = () => svgIcon("ui-ico", "0 0 24 24", [["circle", { cx: "11", cy: "11", r: "7" }], ["path", { d: "m20 20-3.5-3.5" }]]);
export const icoClose = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["path", { d: "M18 6 6 18M6 6l12 12" }]], "2.25");
export const icoDown = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["path", { d: "m6 9 6 6 6-6" }]]);
export const icoRight = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["path", { d: "m9 6 6 6-6 6" }]]);
export const icoLeft = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["path", { d: "m15 6-6 6 6 6" }]]);
export const icoCheck = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["path", { d: "m5 12 5 5L20 7" }]], "2.4");
export const icoCols = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" }], ["path", { d: "M9 4v16M15 4v16" }]]);
export const icoTag = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["path", { d: "M12 2H2v10l9.3 9.3a2.1 2.1 0 0 0 3 0l6.4-6.4a2.1 2.1 0 0 0 0-3L12 2Z" }], ["circle", { cx: "7.5", cy: "7.5", r: "1.25", fill: "currentColor", stroke: "none" }]]);
export const icoMail = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["rect", { x: "3", y: "5", width: "18", height: "14", rx: "2" }], ["path", { d: "m3 7 9 6 9-6" }]]);
export const icoPlus = () => svgIcon("ui-ico ui-ico-sm", "0 0 24 24", [["path", { d: "M12 5v14M5 12h14" }]], "2.25");
export function icoSort(dir: "asc" | "desc" | false): SVGSVGElement {
  const s = svgIcon("ui-ico ui-ico-xs ui-sort-ico", "0 0 16 16", [
    ["path", { class: "sort-up", d: "M5 6.5 8 3.5l3 3" }],
    ["path", { class: "sort-down", d: "M5 9.5 8 12.5l3-3" }],
  ], "1.8");
  s.setAttribute("data-dir", dir || "none");
  return s;
}

let uidSeq = 0;
export const uid = (prefix = "hg") => `${prefix}-${++uidSeq}`;

type PopoverEl = HTMLElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

export function positionPopup(
  popup: HTMLElement,
  anchor: HTMLElement,
  align: "start" | "end",
  sideOffset = 6,
  minWidth = 192,
): void {
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.max(rect.width, minWidth);
  const clampedW = Math.min(width, Math.max(160, vw - 24));
  const left = Math.max(12, Math.min(align === "end" ? rect.right - clampedW : rect.left, vw - clampedW - 12));
  const below = vh - rect.bottom - sideOffset - 12;
  const above = rect.top - sideOffset - 12;
  const openAbove = below < 160 && above > below;
  const maxH = Math.max(120, Math.min(352, openAbove ? above : below));
  const st = popup.style;
  st.position = "fixed";
  st.inset = "auto";
  st.margin = "0";
  st.left = `${Math.round(left)}px`;
  if (openAbove) {
    st.top = "";
    st.bottom = `${Math.round(vh - rect.top + sideOffset)}px`;
  } else {
    st.bottom = "";
    st.top = `${Math.round(rect.bottom + sideOffset)}px`;
  }
  st.minWidth = `${Math.round(rect.width)}px`;
  st.maxHeight = `${Math.round(maxH)}px`;
  st.transformOrigin = `${openAbove ? "bottom" : "top"} ${align === "end" ? "right" : "left"}`;
}

export function toggleNativePopover(popup: PopoverEl, open: boolean): void {
  try {
    if (open) {
      if (popup.showPopover) {
        if (!popup.matches(":popover-open")) popup.showPopover();
      } else {
        popup.hidden = false;
      }
    } else if (popup.hidePopover) {
      if (popup.matches(":popover-open")) popup.hidePopover();
    } else {
      popup.hidden = true;
    }
  } catch {
    // Ignore InvalidStateError when detached or already toggled.
  }
}

export function bindFloatingDismiss(
  anchor: HTMLElement,
  popup: PopoverEl,
  align: "start" | "end",
  onClose: (restoreFocus: boolean) => void,
  minWidth = 192,
): () => void {
  const repos = () => positionPopup(popup, anchor, align, 6, minWidth);
  repos();
  const onToggle = (e: Event) => {
    if ((e as ToggleEvent).newState === "closed") onClose(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    }
  };
  const onDown = (e: Event) => {
    const target = e.target as Node | null;
    if (!target || anchor.contains(target) || popup.contains(target)) return;
    onClose(false);
  };
  popup.addEventListener("toggle", onToggle);
  window.addEventListener("resize", repos, { passive: true });
  window.addEventListener("scroll", repos, { passive: true, capture: true });
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onDown, true);
  return () => {
    popup.removeEventListener("toggle", onToggle);
    window.removeEventListener("resize", repos);
    window.removeEventListener("scroll", repos, true);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onDown, true);
  };
}

export interface SelectOptionItem {
  value: string;
  label: string;
}

export interface SelectController {
  root: HTMLElement;
  setValue: (val: string) => void;
}

export function createSelect(opts: {
  items: readonly SelectOptionItem[];
  value: string;
  ariaLabel: string;
  triggerClassName?: string;
  triggerPrefix?: string;
  align?: "start" | "end";
  onChange: (val: string) => void;
}): SelectController {
  const listId = uid("hg-sel");
  let value = opts.value;
  let open = false;
  let active = Math.max(0, opts.items.findIndex((i) => i.value === value));
  let unbind: (() => void) | null = null;

  const labelSpan = el("span", null, opts.items.find((i) => i.value === value)?.label ?? value);
  const trigger = el(
    "button",
    {
      type: "button",
      class: opts.triggerClassName ?? "hg-select-trigger",
      "aria-label": opts.ariaLabel,
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
    },
    opts.triggerPrefix ? el("span", { class: "hg-trigger-prefix" }, opts.triggerPrefix) : null,
    labelSpan,
    icoDown(),
  );
  const popup = el("div", {
    id: listId,
    popover: "auto",
    role: "listbox",
    tabindex: "-1",
    "aria-label": opts.ariaLabel,
    class: "hg-popup hg-popup-list",
  }) as PopoverEl;

  const renderOptions = () => {
    const nodes = opts.items.map((item, idx) => {
      const selected = item.value === value;
      const optId = `${listId}-opt-${idx}`;
      return el(
        "div",
        {
          id: optId,
          role: "option",
          "aria-selected": String(selected),
          "data-selected": selected ? "" : undefined,
          "data-highlighted": idx === active ? "" : undefined,
          class: "hg-popup-item",
          onmouseenter: () => {
            active = idx;
            syncHighlight();
          },
          onclick: () => choose(idx),
        },
        el("span", null, item.label),
        selected ? el("span", { class: "hg-item-check", "aria-hidden": "true" }, icoCheck()) : null,
      );
    });
    replace(popup, ...nodes);
    if (opts.items[active]) popup.setAttribute("aria-activedescendant", `${listId}-opt-${active}`);
  };

  const syncHighlight = () => {
    const kids = popup.children;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]!;
      if (i === active) k.setAttribute("data-highlighted", "");
      else k.removeAttribute("data-highlighted");
    }
    if (opts.items[active]) popup.setAttribute("aria-activedescendant", `${listId}-opt-${active}`);
  };

  const setOpen = (next: boolean, restoreFocus = false) => {
    if (open === next) return;
    open = next;
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      trigger.setAttribute("aria-controls", listId);
      const idx = opts.items.findIndex((i) => i.value === value);
      active = idx >= 0 ? idx : 0;
      renderOptions();
      unbind = bindFloatingDismiss(trigger, popup, opts.align ?? "start", (r) => setOpen(false, r));
      toggleNativePopover(popup, true);
      popup.focus({ preventScroll: true });
    } else {
      trigger.removeAttribute("aria-controls");
      unbind?.();
      unbind = null;
      toggleNativePopover(popup, false);
      popup.textContent = "";
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }
  };

  const choose = (idx: number) => {
    const item = opts.items[idx];
    if (!item) return;
    value = item.value;
    labelSpan.textContent = item.label;
    setOpen(false, true);
    opts.onChange(item.value);
  };

  trigger.addEventListener("click", () => setOpen(!open));
  trigger.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
    }
  });
  popup.addEventListener("keydown", (e) => {
    const n = opts.items.length;
    if (n === 0) return;
    if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % n; syncHighlight(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + n) % n; syncHighlight(); }
    else if (e.key === "Home") { e.preventDefault(); active = 0; syncHighlight(); }
    else if (e.key === "End") { e.preventDefault(); active = n - 1; syncHighlight(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(active); }
    else if (e.key === "Tab") { setOpen(false, true); }
  });

  return {
    root: el("div", { class: "hg-select-wrap" }, trigger, popup),
    setValue(next: string) {
      value = next;
      labelSpan.textContent = opts.items.find((i) => i.value === next)?.label ?? next;
    },
  };
}

const TABBABLE_SELECTOR = 'button:not([disabled]):not([tabindex="-1"]),a[href]:not([tabindex="-1"]),input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]),select:not([disabled]):not([tabindex="-1"]),textarea:not([disabled]):not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])';

function getTabbables(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)].filter((node) => {
    if (node.tabIndex < 0 || node.hasAttribute("hidden") || node.closest("[hidden],[inert],[aria-hidden='true']")) return false;
    const cs = window.getComputedStyle(node);
    return cs.display !== "none" && cs.visibility !== "hidden";
  });
}

export function createPopover(opts: {
  triggerClassName: string;
  triggerAriaLabel?: string;
  triggerContent: Child[];
  contentClassName: string;
  title: string;
  description?: string;
  align?: "start" | "end";
  renderBody: (close: (restoreFocus?: boolean) => void) => Child[];
}): HTMLElement {
  const titleId = uid("hg-pop");
  const descId = `${titleId}-d`;
  const panelId = `${titleId}-p`;
  let open = false;
  let unbind: (() => void) | null = null;

  const trigger = el(
    "button",
    {
      type: "button",
      class: opts.triggerClassName,
      "aria-label": opts.triggerAriaLabel,
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
    },
    ...opts.triggerContent,
  );
  const popup = el("div", {
    id: panelId,
    popover: "auto",
    role: "dialog",
    tabindex: "-1",
    "aria-labelledby": titleId,
    "aria-describedby": opts.description ? descId : undefined,
    class: opts.contentClassName,
  }) as PopoverEl;

  const setOpen = (next: boolean, restoreFocus = false) => {
    if (open === next) return;
    open = next;
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      trigger.setAttribute("aria-controls", panelId);
      replace(
        popup,
        el("h2", { id: titleId, class: "hg-popup-title" }, opts.title),
        opts.description ? el("p", { id: descId, class: "hg-popup-desc" }, opts.description) : null,
        ...opts.renderBody((r = true) => setOpen(false, r)),
      );
      unbind = bindFloatingDismiss(trigger, popup, opts.align ?? "end", (r) => setOpen(false, r), 260);
      toggleNativePopover(popup, true);
      const first = getTabbables(popup)[0];
      (first ?? popup).focus({ preventScroll: true });
    } else {
      trigger.removeAttribute("aria-controls");
      unbind?.();
      unbind = null;
      toggleNativePopover(popup, false);
      popup.textContent = "";
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }
  };

  trigger.addEventListener("click", () => setOpen(!open));
  popup.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const focusables = getTabbables(popup);
    const first = focusables[0] ?? popup;
    const last = focusables[focusables.length - 1] ?? popup;
    const active = document.activeElement;
    if ((e.shiftKey && (active === first || active === popup)) || (!e.shiftKey && (active === last || active === popup))) {
      setOpen(false, true);
    }
  });

  return el("div", { class: "hg-popover-wrap" }, trigger, popup);
}

const FRESH_MS = 15_000;
const CACHE_PAGES = 16;

export interface RequestController<T> {
  fetchKey: (key: string, force?: boolean) => void;
  retry: () => void;
}

export function createRequestController<T>(
  initialKey: string,
  initialData: T,
  load: (query: string, signal: AbortSignal) => Promise<T>,
  onUpdate: (state: { data: T; isFetching: boolean; isError: boolean }) => void,
): RequestController<T> {
  const cache = new Map<string, { data: T; at: number }>([[initialKey, { data: initialData, at: Date.now() }]]);
  let lastKey = initialKey;
  let lastData = initialData;
  let seq = 0;
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    controller?.abort();
    controller = null;
  };

  const run = (key: string, force = false) => {
    lastKey = key;
    const hit = !force ? cache.get(key) : undefined;
    if (hit && Date.now() - hit.at < FRESH_MS) {
      cancel();
      lastData = hit.data;
      onUpdate({ data: lastData, isFetching: false, isError: false });
      return;
    }
    cancel();
    const mySeq = ++seq;
    onUpdate({ data: lastData, isFetching: true, isError: false });

    const attempt = async (remaining: number) => {
      const ac = new AbortController();
      controller = ac;
      timer = setTimeout(() => ac.abort(), 15_000);
      try {
        const data = await load(key, ac.signal);
        if (mySeq !== seq) return;
        if (timer !== null) { clearTimeout(timer); timer = null; }
        cache.delete(key);
        cache.set(key, { data, at: Date.now() });
        if (cache.size > CACHE_PAGES) cache.delete(cache.keys().next().value!);
        lastData = data;
        onUpdate({ data: lastData, isFetching: false, isError: false });
      } catch (err) {
        if (mySeq !== seq) return;
        if (timer !== null) { clearTimeout(timer); timer = null; }
        const decision = decideBoardRequestFailure(err instanceof UiApiError ? err.status : null, remaining);
        if (decision === "expire") {
          cache.clear();
          expireSession();
          return;
        }
        if (decision === "retry") {
          timer = setTimeout(() => void attempt(0), 1_000);
        } else {
          onUpdate({ data: lastData, isFetching: false, isError: true });
        }
      }
    };
    void attempt(1);
  };

  return {
    fetchKey: run,
    retry: () => run(lastKey, true),
  };
}
