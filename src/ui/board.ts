import type { BoardDict } from "./board-i18n";
import { PAGE_SIZE_ITEMS, type BoardSort } from "./components/board-utils";
import { createPopover, createSelect, el, icoClose, icoCols, icoLeft, icoRight, icoSearch, replace, type SelectOptionItem } from "./dom";
import { table, type Column, type Rows } from "./table";

/** Seven places whatever the page, so going to the next page moves no button. */
function pageItems(page: number, pages: number): (number | null)[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const mid = Math.min(Math.max(page, 4), pages - 3);
  return [1, mid > 4 ? null : 2, mid - 1, mid, mid + 1, mid < pages - 3 ? null : pages - 1, pages];
}

const MIN_COL = 64;
const MAX_COL = 640;

export interface BoardState {
  search: string;
  debouncedSearch: string;
  filter: string;
  groupMode: string;
  sort: BoardSort;
  pageIndex: number;
  pageSize: number;
  columnSizing: Record<string, number>;
  visibility: Record<string, boolean>;
  expanded: true | Record<string, boolean>;
}

export interface BoardOptions<T> {
  t: BoardDict & { noun: (n: number) => string };
  /** The page's own board, drawn by the Worker: its rows are kept and its empty places are filled. */
  root: HTMLElement;
  rows: Rows<T>;
  searchId: string;
  searchLabel: string;
  searchPlaceholder: string;
  debounceMs: number;
  filterLabel: string;
  filterItems: SelectOptionItem[];
  groupItems: SelectOptionItem[];
  groupTriggerPrefix?: string;
  defaultSort: NonNullable<BoardSort>;
  initialPageSize: number;
  groupBy: (mode: string) => ((row: T) => string) | null;
  emptyTitle: string;
  emptyLead: string;
  paginationLabel: string;
  tagFilterNode?: HTMLElement;
  onQueryChange: (state: BoardState) => void;
  onRetry: () => void;
  onResetExtra?: () => void;
  hasExtraFilters?: () => boolean;
}

export interface BoardController<T> {
  /** Where the rows are: a click in a cell is heard here. */
  slot: HTMLElement;
  state: BoardState;
  renderData: (rows: T[], filteredTotal: number, totalPages: number, isFetching: boolean, isError: boolean) => void;
  refreshView: () => void;
  triggerQuery: () => void;
}

export function createBoard<T>(opts: BoardOptions<T>): BoardController<T> {
  const { t, rows: def } = opts;
  const shell = opts.root.firstElementChild as HTMLElement;
  const [toolbarSlot, statusBar, pagerSlot, slot] = [...shell.children] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  const state: BoardState = {
    search: "",
    debouncedSearch: "",
    filter: "all",
    groupMode: "none",
    sort: { ...opts.defaultSort },
    pageIndex: 0,
    pageSize: opts.initialPageSize,
    columnSizing: {},
    visibility: {},
    expanded: true,
  };

  let curRows: T[] = [];
  let curTotal = 0;
  let curFetching = false;
  let curError = false;
  let drawn = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  const hasExtraFilters = opts.hasExtraFilters ?? (() => false);
  const sized = () => Object.keys(state.columnSizing).length > 0;
  const hasActiveFilters = () => state.search.trim() !== "" || state.filter !== "all" || state.groupMode !== "none" || sized() || hasExtraFilters();

  const searchInput = el("input", {
    id: opts.searchId,
    type: "search",
    maxlength: "200",
    placeholder: opts.searchPlaceholder,
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
    enterkeyhint: "search",
  });
  const search = (val: string, wait: number) => {
    state.search = val;
    syncReset();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.debouncedSearch === val) return;
      state.debouncedSearch = val;
      state.pageIndex = 0;
      opts.onQueryChange(state);
    }, wait);
  };
  searchInput.addEventListener("input", () => search(searchInput.value, opts.debounceMs));
  // The button keeps its place when there is nothing to clear: the style sheet hides it, so typing resizes nothing.
  const clearBtn = el("button", { type: "button", class: "hg-input-clear", "aria-label": t.clearSearch, onclick: () => { searchInput.value = ""; search("", 0); searchInput.focus(); } }, icoClose());

  const filterSel = createSelect({
    items: opts.filterItems,
    value: state.filter,
    ariaLabel: opts.filterLabel,
    onChange(val) {
      state.filter = val;
      state.pageIndex = 0;
      syncReset();
      opts.onQueryChange(state);
    },
  });

  const groupSel = createSelect({
    items: opts.groupItems,
    value: state.groupMode,
    ariaLabel: t.groupByLabel,
    triggerPrefix: opts.groupTriggerPrefix,
    onChange(val) {
      state.groupMode = val;
      state.expanded = true;
      syncReset();
      renderTable();
    },
  });

  const colPopover = createPopover({
    triggerClassName: "hg-select-trigger hg-columns-btn",
    triggerContent: [icoCols(), el("span", null, t.columnsButton)],
    contentClassName: "hg-popup hg-columns-popup",
    title: t.columnsTitle,
    description: t.columnsDesc,
    align: "end",
    renderBody: (close) => [
      el(
        "div",
        { class: "hg-col-checks" },
        ...def.cols.filter((c) => !c.fixed).map((col) => {
          const cb = el("input", { type: "checkbox", class: "hg-checkbox", checked: state.visibility[col.id] ?? true });
          cb.addEventListener("change", () => {
            state.visibility[col.id] = cb.checked;
            renderTable();
          });
          return el("label", { class: "hg-check-row" }, cb, el("span", null, col.head));
        }),
      ),
      sized() && el("button", { type: "button", class: "hg-text-btn hg-reset-widths", onclick: () => { state.columnSizing = {}; syncReset(); renderTable(); close(true); } }, t.resetWidths),
    ],
  });

  const resetBtn = el("button", { type: "button", class: "hg-btn-ghost", disabled: true, onclick: () => resetAll() }, t.resetView);
  const syncReset = () => {
    resetBtn.disabled = !hasActiveFilters();
  };

  const resetAll = () => {
    clearTimeout(searchTimer);
    searchInput.value = "";
    state.search = "";
    state.debouncedSearch = "";
    state.filter = "all";
    filterSel.setValue("all");
    state.groupMode = "none";
    groupSel.setValue("none");
    state.columnSizing = {};
    state.sort = { ...opts.defaultSort };
    state.pageIndex = 0;
    state.expanded = true;
    opts.onResetExtra?.();
    syncReset();
    opts.onQueryChange(state);
  };

  const toolbar = el(
    "search",
    { class: toolbarSlot.className },
    el("label", { for: opts.searchId, class: "lbl" }, opts.searchLabel),
    el("div", { class: "hg-search-group" }, el("span", { class: "hg-input-lead", "aria-hidden": "true" }, icoSearch()), searchInput, clearBtn),
    el("div", { class: "hg-toolbar-controls" }, filterSel.root, groupSel.root, colPopover, resetBtn),
    opts.tagFilterNode,
  );

  const sizeSel = createSelect({
    items: PAGE_SIZE_ITEMS,
    value: String(state.pageSize),
    ariaLabel: t.rowsPerPage,
    triggerClassName: "hg-select-trigger hg-size-trigger",
    onChange(val) {
      state.pageSize = Number(val);
      state.pageIndex = 0;
      opts.onQueryChange(state);
    },
  });

  const pagerNav = el("nav", { "aria-label": opts.paginationLabel });
  const pager = el("div", { class: "hg-pager" }, el("div", { class: "hg-pager-size" }, el("span", { class: "hg-pager-label" }, t.rowsPerPage), sizeSel.root), pagerNav);

  const visibleCols = () => {
    const g = opts.groupBy(state.groupMode) ? state.groupMode : null;
    const cols = def.cols.filter((c) => state.visibility[c.id] ?? true);
    return g ? [...cols.filter((c) => c.id === g), ...cols.filter((c) => c.id !== g)] : cols;
  };

  const renderStatus = () => {
    statusBar.classList.toggle("hg-query-error", curError);
    statusBar.setAttribute("role", curError ? "alert" : "status");
    if (curError) {
      replace(statusBar, el("span", null, t.loadError), el("button", { type: "button", onclick: () => opts.onRetry() }, t.retry));
      return;
    }
    const start = state.pageIndex * state.pageSize + 1;
    const end = Math.min(curTotal, start + state.pageSize - 1);
    replace(statusBar, el("span", null, curTotal === 0 ? `0 ${t.noun(0)}` : t.showing(start, end, curTotal)), curFetching && el("span", { class: "hg-fetching" }, t.loading));
  };

  const renderPager = () => {
    const pages = Math.max(1, Math.ceil(curTotal / state.pageSize));
    const current = Math.min(state.pageIndex + 1, pages);
    const go = (page: number) => {
      state.pageIndex = page - 1;
      opts.onQueryChange(state);
    };
    // The pager is drawn again with every page: the control in use keeps the focus, or hands it to the current page.
    const held = pagerNav.contains(document.activeElement) ? document.activeElement!.className : null;
    const step = (cls: string, label: string, to: number, ...content: Node[]) =>
      el("li", null, el("button", { type: "button", class: `hg-page-btn ${cls}`, "aria-label": label, disabled: to < 1 || to > pages, onclick: () => go(to) }, ...content));
    replace(
      pagerNav,
      el(
        "ul",
        { class: "hg-pagination-list" },
        ...pageItems(current, pages).map((item) =>
          el(
            "li",
            { class: "hg-page-slot" },
            item === null
              ? el("span", { class: "hg-page-ellipsis", "aria-hidden": "true" }, "…")
              : el("button", { type: "button", class: "hg-page-btn hg-page-num", "aria-current": item === current && "page", onclick: () => go(item) }, t.num(item)),
          ),
        ),
        el("li", { class: "hg-page-of", "aria-hidden": "true" }, t.pageOf(current, pages)),
        step("hg-page-prev", t.prevPage, current - 1, icoLeft(), el("span", { class: "hg-page-step-text" }, t.prevPage)),
        step("hg-page-next", t.nextPage, current + 1, el("span", { class: "hg-page-step-text" }, t.nextPage), icoRight()),
      ),
    );
    if (held) [...pagerNav.querySelectorAll("button")].find((b) => !b.disabled && (b.className === held || b.ariaCurrent))?.focus({ preventScroll: true });
  };

  /** A width set by hand turns every column into one: until then the style sheet lays them out. */
  const resize = (col: Column<T>, by: number | null) => {
    if (by === null) delete state.columnSizing[col.id];
    else {
      if (!sized()) for (const th of slot.querySelectorAll<HTMLElement>("th")) state.columnSizing[th.dataset.col!] = th.offsetWidth;
      state.columnSizing[col.id] = Math.min(MAX_COL, Math.max(MIN_COL, (state.columnSizing[col.id] ?? MIN_COL) + by));
    }
    syncReset();
    applySizes();
  };

  const applySizes = () => {
    const tableEl = slot.querySelector("table");
    if (!tableEl) return;
    let total = 0;
    for (const th of tableEl.querySelectorAll<HTMLElement>("th")) {
      const width = state.columnSizing[th.dataset.col!];
      th.style.width = width ? `${width}px` : "";
      total += width ?? 0;
      th.lastElementChild!.setAttribute("aria-valuenow", String(width ?? th.offsetWidth));
    }
    tableEl.style.width = sized() ? `${total}px` : "";
    tableEl.parentElement!.classList.toggle("is-sized", sized());
  };

  /** What only a script can give the rows the Worker or `table` wrote: a handle on each heading to resize its column. */
  const decorate = () => {
    const cols = visibleCols();
    slot.querySelectorAll("th").forEach((th, i) => {
      const col = cols[i]!;
      th.dataset.col = col.id;
      let origin = 0;
      const sep = el("div", { role: "separator", "aria-orientation": "vertical", "aria-label": t.resizeColumn(col.head), "aria-valuemin": MIN_COL, "aria-valuemax": MAX_COL, tabindex: "0", class: "hg-resizer" });
      sep.addEventListener("pointerdown", (e) => {
        if (!e.isPrimary || e.button !== 0) return;
        sep.setPointerCapture(e.pointerId);
        origin = e.clientX;
      });
      sep.addEventListener("pointermove", (e) => {
        if (!sep.hasPointerCapture(e.pointerId)) return;
        resize(col, e.clientX - origin);
        origin = e.clientX;
      });
      sep.addEventListener("dblclick", () => resize(col, null));
      sep.addEventListener("keydown", (e) => {
        const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "Home" ? 0 : null;
        if (by === null) return;
        e.preventDefault();
        resize(col, by === 0 ? null : by * (e.shiftKey ? 32 : 20));
      });
      th.append(sep);
    });
    applySizes();
  };

  /** Called before the rows change: the shell keeps the height it has, up to one screen, so fewer rows pull nothing
   *  up from below it. */
  const hold = () => {
    shell.style.minBlockSize = `${Math.min(shell.offsetHeight, innerHeight)}px`;
  };

  const renderTable = () => {
    hold();
    if (curRows.length === 0) {
      replace(
        slot,
        el(
          "section",
          { class: "board hg-empty-board" },
          el("div", { class: "empty" }, el("h2", null, opts.emptyTitle), el("p", null, opts.emptyLead), hasActiveFilters() && el("button", { type: "button", class: "button", onclick: () => resetAll() }, t.clearAllFilters)),
        ),
      );
    } else {
      // The control in use is drawn again with the rows: it keeps the focus.
      const held = document.activeElement instanceof HTMLElement && slot.contains(document.activeElement) ? document.activeElement : null;
      const key = (n: HTMLElement) => `${n.closest("tr")?.dataset.id}|${n.className.replace(" is-active", "")}|${n.dataset.sort ?? n.dataset.group ?? n.textContent}`;
      const mode = state.groupMode;
      const of = opts.groupBy(mode);
      // `table` escapes every value it is given: see `html` in table.ts.
      slot.innerHTML = table(def, curRows, {
        sort: state.sort,
        cols: visibleCols(),
        group: of ? { col: mode, of, open: (label) => state.expanded === true || state.expanded[`${mode}:${label}`] === true, count: (n) => `${t.num(n)} ${t.noun(n)}`, toggle: t.expandGroup } : undefined,
      }).s;
      if (held) [...slot.querySelectorAll<HTMLElement>("button,a")].find((n) => key(n) === key(held))?.focus({ preventScroll: true });
      decorate();
    }
  };

  slot.addEventListener("click", (e) => {
    const hit = (e.target as Element).closest<HTMLElement>(".hg-sort-btn,.hg-group-toggle");
    if (!hit) return;
    const { sort, group } = hit.dataset;
    if (sort) {
      const first = def.cols.find((c) => c.id === sort)!.sort === "desc";
      const now = state.sort?.id === sort ? state.sort.desc : null;
      state.sort = now === null ? { id: sort, desc: first } : now === first ? { id: sort, desc: !first } : null;
      state.pageIndex = 0;
      opts.onQueryChange(state);
    } else if (group !== undefined) {
      const id = (label = group) => `${state.groupMode}:${label}`;
      const next = state.expanded === true ? Object.fromEntries([...slot.querySelectorAll<HTMLElement>(".hg-group-toggle")].map((b) => [id(b.dataset.group), true])) : { ...state.expanded };
      if (next[id()]) delete next[id()];
      else next[id()] = true;
      state.expanded = next;
      renderTable();
    }
  });

  toolbarSlot.replaceWith(toolbar);
  pagerSlot.replaceWith(pager);

  return {
    slot,
    state,
    renderData(rows, filteredTotal, totalPages, isFetching, isError) {
      curRows = rows;
      curTotal = filteredTotal;
      curFetching = isFetching;
      curError = isError;
      const maxIdx = Math.max(0, totalPages - 1);
      if (state.pageIndex > maxIdx) {
        state.pageIndex = maxIdx;
        opts.onQueryChange(state);
        return;
      }
      syncReset();
      renderStatus();
      renderPager();
      // The first rows are the ones the Worker wrote into the page: they are kept as they are.
      if (drawn) renderTable();
      else decorate();
      drawn = true;
      opts.root.dataset.uiMounted = "true";
    },
    refreshView() {
      syncReset();
      renderTable();
    },
    triggerQuery() {
      syncReset();
      opts.onQueryChange(state);
    },
  };
}
