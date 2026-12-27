import type { ShareVisibility } from "../share-visibility";
import type { BoardCommonDict } from "./board-i18n";
import { formatBoardTime, PAGE_SIZE_ITEMS, type BoardSort } from "./components/board-utils";
import {
  createPopover,
  createSelect,
  el,
  icoClose,
  icoCols,
  icoDown,
  icoLeft,
  icoRight,
  icoSearch,
  icoSort,
  replace,
  type Child,
  type SelectOptionItem,
} from "./dom";

function pageItems(page: number, totalPages: number): (number | "l" | "r")[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const out: (number | "l" | "r")[] = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(totalPages - 1, page + 1);
  if (start > 2) out.push("l");
  for (let i = start; i <= end; i++) out.push(i);
  if (end < totalPages - 1) out.push("r");
  out.push(totalPages);
  return out;
}

export function timeCell(ms: number): HTMLElement {
  const s = formatBoardTime(ms);
  return el(
    "time",
    { class: "hg-time-cell", datetime: s.iso },
    el("span", { class: "flap hg-time-flap" }, s.hm),
    el("span", { class: "hg-time-date" }, s.date),
  );
}

export function visibilityBadge(vis: ShareVisibility, label: string): HTMLElement {
  return el("span", { class: `state state-${vis === "public" ? "public" : "gated"}` }, label);
}

export interface BoardColumn<T> {
  id: string;
  header: string;
  size: number;
  minSize: number;
  maxSize: number;
  sort?: "asc" | "desc";
  fixed?: boolean;
  cell: (row: T) => Child;
}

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
  t: BoardCommonDict;
  searchId: string;
  searchLabel: string;
  searchPlaceholder: string;
  debounceMs: number;
  filterLabel: string;
  filterItems: SelectOptionItem[];
  defaultFilter: string;
  groupItems: SelectOptionItem[];
  groupTriggerPrefix?: string;
  defaultSort: NonNullable<BoardSort>;
  initialPageSize: number;
  groupBy: (mode: string) => ((row: T) => string) | null;
  getColumns: () => BoardColumn<T>[];
  rowId: (row: T) => string;
  rowClassName?: (row: T) => string;
  emptyTitle: string;
  emptyLead: string;
  captionId: string;
  captionText: string;
  groupCountText: (n: number) => string;
  paginationLabel: string;
  showingRange: (start: number, end: number, total: number) => string;
  tagFilterNode?: HTMLElement;
  onQueryChange: (state: BoardState) => void;
  onRetry: () => void;
  onResetExtra?: () => void;
  hasExtraFilters?: () => boolean;
}

export interface BoardController<T> {
  root: HTMLElement;
  state: BoardState;
  renderData: (rows: T[], filteredTotal: number, totalPages: number, isFetching: boolean, isError: boolean) => void;
  refreshView: () => void;
  triggerQuery: () => void;
}

export function createBoard<T>(opts: BoardOptions<T>): BoardController<T> {
  const { t } = opts;
  const state: BoardState = {
    search: "",
    debouncedSearch: "",
    filter: opts.defaultFilter,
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
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

  const hasActiveFilters = () =>
    state.search.trim() !== "" ||
    state.filter !== opts.defaultFilter ||
    state.groupMode !== "none" ||
    Object.keys(state.columnSizing).length > 0 ||
    hasExtraFilters();

  const hasExtraFilters = opts.hasExtraFilters ?? (() => false);

  const searchInput = el("input", {
    id: opts.searchId,
    type: "search",
    maxlength: "200",
    placeholder: opts.searchPlaceholder,
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
  }) as HTMLInputElement;

  const clearBtn = el(
    "button",
    {
      type: "button",
      class: "hg-input-clear",
      "aria-label": t.clearSearch,
      onclick: () => {
        searchInput.value = "";
        state.search = "";
        clearBtn.hidden = true;
        if (searchTimer !== null) clearTimeout(searchTimer);
        state.debouncedSearch = "";
        state.pageIndex = 0;
        syncReset();
        opts.onQueryChange(state);
      },
    },
    icoClose(),
  );
  clearBtn.hidden = true;

  searchInput.addEventListener("input", () => {
    const val = searchInput.value.slice(0, 200);
    if (searchInput.value !== val) searchInput.value = val;
    state.search = val;
    clearBtn.hidden = !val;
    syncReset();
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.debouncedSearch !== val) {
        state.debouncedSearch = val;
        state.pageIndex = 0;
        opts.onQueryChange(state);
      }
    }, opts.debounceMs);
  });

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
    renderBody(close) {
      const cols = orderedCols().filter((c) => !c.fixed);
      const checks = el(
        "div",
        { class: "hg-col-checks" },
        ...cols.map((col) => {
          const cb = el("input", {
            type: "checkbox",
            class: "hg-checkbox",
            checked: state.visibility[col.id] ?? true,
          }) as HTMLInputElement;
          cb.addEventListener("change", () => {
            state.visibility[col.id] = cb.checked;
            renderTable();
          });
          return el("label", { class: "hg-check-row" }, cb, el("span", null, col.header));
        }),
      );
      const resetWidths = Object.keys(state.columnSizing).length > 0
        ? el(
            "button",
            {
              type: "button",
              class: "hg-text-btn hg-reset-widths",
              onclick: () => {
                state.columnSizing = {};
                syncReset();
                renderTable();
                close(true);
              },
            },
            t.resetWidths,
          )
        : null;
      return [checks, resetWidths];
    },
  });

  const resetBtn = el(
    "button",
    {
      type: "button",
      class: "hg-btn-ghost",
      disabled: true,
      onclick: () => resetAll(),
    },
    t.resetView,
  ) as HTMLButtonElement;

  const syncReset = () => {
    resetBtn.disabled = !hasActiveFilters();
  };

  const resetAll = () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchInput.value = "";
    state.search = "";
    state.debouncedSearch = "";
    clearBtn.hidden = true;
    state.filter = opts.defaultFilter;
    filterSel.setValue(opts.defaultFilter);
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
    { class: "hg-toolbar" },
    el(
      "div",
      { class: "hg-toolbar-primary" },
      el("label", { for: opts.searchId, class: "lbl" }, opts.searchLabel),
      el(
        "div",
        { class: "hg-search-group" },
        el("span", { class: "hg-input-lead", "aria-hidden": "true" }, icoSearch()),
        searchInput,
        clearBtn,
      ),
      el("div", { class: "hg-toolbar-controls" }, filterSel.root, groupSel.root, colPopover, resetBtn),
    ),
    opts.tagFilterNode ?? null,
  );

  const statusBar = el("div", { class: "hg-board-status", role: "status" });

  const sizeSel = createSelect({
    items: PAGE_SIZE_ITEMS,
    value: String(state.pageSize),
    ariaLabel: t.rowsPerPage,
    triggerClassName: "hg-select-trigger hg-size-trigger",
    onChange(val) {
      const size = Number(val);
      if (Number.isFinite(size) && size > 0) {
        state.pageSize = size;
        state.pageIndex = 0;
        opts.onQueryChange(state);
      }
    },
  });

  const pagerNav = el("nav", { "aria-label": opts.paginationLabel });
  const pager = el(
    "div",
    { class: "hg-pager" },
    el("div", { class: "hg-pager-size" }, el("span", { class: "hg-pager-label" }, t.rowsPerPage), sizeSel.root),
    pagerNav,
  );

  const contentSlot = el("div");
  const root = el("div", { class: "hg-board-shell" }, toolbar, statusBar, pager, contentSlot);

  const orderedCols = () => {
    const cols = opts.getColumns();
    const g = opts.groupBy(state.groupMode) ? state.groupMode : null;
    return g ? [...cols.filter((c) => c.id === g), ...cols.filter((c) => c.id !== g)] : cols;
  };
  const visibleCols = () => orderedCols().filter((c) => state.visibility[c.id] ?? true);
  const sizeOf = (col: BoardColumn<T>) => Math.min(Math.max(col.minSize, state.columnSizing[col.id] ?? col.size), col.maxSize);

  const renderStatus = () => {
    if (curError) {
      statusBar.className = "hg-board-status hg-query-error";
      statusBar.setAttribute("role", "alert");
      replace(
        statusBar,
        el("span", null, t.loadError),
        el("button", { type: "button", onclick: () => opts.onRetry() }, t.retry),
      );
      return;
    }
    statusBar.className = "hg-board-status";
    statusBar.setAttribute("role", "status");
    const start = curTotal === 0 ? 0 : state.pageIndex * state.pageSize + 1;
    const end = Math.min(curTotal, (state.pageIndex + 1) * state.pageSize);
    replace(
      statusBar,
      el("span", null, opts.showingRange(start, end, curTotal)),
      curFetching ? el("span", { class: "hg-fetching" }, t.loading) : null,
    );
  };

  const renderPager = () => {
    const totalPages = Math.max(1, Math.ceil(Math.max(1, curTotal) / state.pageSize));
    const current = Math.min(state.pageIndex + 1, totalPages);
    const items = pageItems(current, totalPages);
    const goPage = (p: number) => {
      state.pageIndex = p;
      opts.onQueryChange(state);
    };
    const ul = el(
      "ul",
      { class: "hg-pagination-list" },
      el(
        "li",
        null,
        el(
          "button",
          {
            type: "button",
            class: "hg-page-btn",
            "aria-label": t.prevPage,
            disabled: current <= 1,
            "data-disabled": current <= 1 ? "" : undefined,
            onclick: () => goPage(Math.max(0, current - 2)),
          },
          icoLeft(),
          el("span", { class: "hg-page-step-text" }, t.prevPage),
        ),
      ),
      ...items.map((item) =>
        typeof item === "number"
          ? el(
              "li",
              null,
              el(
                "button",
                {
                  type: "button",
                  class: "hg-page-btn hg-page-num",
                  "aria-current": item === current ? "page" : undefined,
                  "data-current": item === current ? "" : undefined,
                  onclick: () => goPage(item - 1),
                },
                item,
              ),
            )
          : el("li", null, el("span", { class: "hg-page-ellipsis", "aria-hidden": "true" }, "…")),
      ),
      el(
        "li",
        null,
        el(
          "button",
          {
            type: "button",
            class: "hg-page-btn",
            "aria-label": t.nextPage,
            disabled: current >= totalPages,
            "data-disabled": current >= totalPages ? "" : undefined,
            onclick: () => goPage(Math.min(totalPages - 1, current)),
          },
          el("span", { class: "hg-page-step-text" }, t.nextPage),
          icoRight(),
        ),
      ),
    );
    replace(pagerNav, ul);
  };

  let drag: { col: string; pointer: number; origin: number; th: HTMLElement; sep: HTMLElement; table: HTMLTableElement } | null = null;

  const applyWidth = (col: BoardColumn<T>, nextW: number, th?: HTMLElement, sep?: HTMLElement, table?: HTMLTableElement) => {
    const clamped = Math.min(col.maxSize, Math.max(col.minSize, nextW));
    state.columnSizing[col.id] = clamped;
    syncReset();
    if (th && sep && table) {
      th.style.width = `${clamped}px`;
      sep.setAttribute("aria-valuenow", String(Math.round(clamped)));
      const cols = visibleCols();
      const idx = cols.findIndex((c) => c.id === col.id);
      const totalW = Math.max(cols.reduce((s, c) => s + sizeOf(c), 0), 680);
      table.style.width = `${totalW}px`;
      for (const tr of table.tBodies[0]?.rows ?? []) {
        if (tr.classList.contains("hg-data-row") && idx >= 0 && tr.cells[idx]) {
          tr.cells[idx]!.style.width = `${clamped}px`;
        }
      }
    } else {
      renderTable();
    }
  };

  const renderTable = () => {
    if (curRows.length === 0) {
      replace(
        contentSlot,
        el(
          "section",
          { class: "board hg-empty-board" },
          el(
            "div",
            { class: "empty" },
            el("h2", null, opts.emptyTitle),
            el("p", null, opts.emptyLead),
            hasActiveFilters() ? el("div", null, el("button", { type: "button", class: "button", onclick: () => resetAll() }, t.clearAllFilters)) : null,
          ),
        ),
      );
      return;
    }

    const vis = visibleCols();
    const gFn = opts.groupBy(state.groupMode);
    const grouped = gFn ? state.groupMode : null;
    const tableW = Math.max(vis.reduce((s, c) => s + sizeOf(c), 0), 680);
    const table = el("table", { class: "hg-table", style: `width:${tableW}px` });
    table.appendChild(el("caption", { id: opts.captionId, class: "lbl" }, opts.captionText));

    const headRow = el("tr");
    for (const col of vis) {
      const sz = sizeOf(col);
      const sorted = state.sort?.id === col.id ? (state.sort.desc ? "desc" : "asc") : false;
      const th = el("th", {
        scope: "col",
        style: `width:${sz}px`,
        "aria-sort": sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined,
        class: `hg-th hg-col-${col.id}${col.sort ? " is-sortable" : ""}`,
      });
      if (col.sort) {
        const dir = col.sort;
        th.appendChild(
          el(
            "button",
            {
              type: "button",
              class: "hg-sort-btn",
              onclick: () => {
                state.sort = !sorted ? { id: col.id, desc: dir === "desc" } : sorted !== dir ? null : { id: col.id, desc: sorted === "asc" };
                state.pageIndex = 0;
                opts.onQueryChange(state);
              },
            },
            el("span", null, col.header),
            icoSort(sorted),
          ),
        );
      } else {
        th.appendChild(el("span", { class: "hg-th-plain" }, col.header));
      }

      const sep = el("div", {
        role: "separator",
        "aria-orientation": "vertical",
        "aria-label": t.resizeColumn(col.header),
        "aria-valuenow": String(Math.round(sz)),
        "aria-valuemin": String(col.minSize),
        "aria-valuemax": String(col.maxSize),
        tabindex: "0",
        class: "hg-resizer",
      });
      sep.addEventListener("pointerdown", (e) => {
        if (!e.isPrimary || e.button !== 0) return;
        sep.setPointerCapture(e.pointerId);
        sep.classList.add("is-resizing");
        drag = { col: col.id, pointer: e.pointerId, origin: e.clientX - sizeOf(col), th, sep, table };
      });
      sep.addEventListener("pointermove", (e) => {
        if (drag && drag.pointer === e.pointerId && drag.col === col.id) {
          applyWidth(col, e.clientX - drag.origin, drag.th, drag.sep, drag.table);
        }
      });
      sep.addEventListener("lostpointercapture", () => {
        sep.classList.remove("is-resizing");
        drag = null;
      });
      sep.addEventListener("dblclick", () => {
        delete state.columnSizing[col.id];
        syncReset();
        renderTable();
      });
      sep.addEventListener("keydown", (e) => {
        const step = e.shiftKey ? 32 : 20;
        if (e.key === "ArrowRight") { e.preventDefault(); applyWidth(col, sizeOf(col) + step, th, sep, table); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); applyWidth(col, sizeOf(col) - step, th, sep, table); }
        else if (e.key === "Home") { e.preventDefault(); delete state.columnSizing[col.id]; syncReset(); renderTable(); }
      });
      th.appendChild(sep);
      headRow.appendChild(th);
    }
    table.appendChild(el("thead", null, headRow));

    const tbody = el("tbody");
    const addDataRow = (row: T) => {
      const extra = opts.rowClassName ? opts.rowClassName(row) : "";
      const tr = el("tr", { class: `hg-data-row${extra ? ` ${extra}` : ""}`, "data-id": opts.rowId(row) });
      for (const col of vis) {
        const td = el("td", {
          style: `width:${sizeOf(col)}px`,
          class: `hg-td hg-col-${col.id}`,
          "data-label": col.header,
        });
        if (col.id !== grouped) {
          const child = col.cell(row);
          if (child !== null && child !== undefined && child !== false) {
            td.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
          }
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    };

    if (gFn) {
      const groups = new Map<string, T[]>();
      for (const r of curRows) {
        const lbl = gFn(r);
        const list = groups.get(lbl);
        if (list) list.push(r);
        else groups.set(lbl, [r]);
      }
      for (const [label, list] of groups) {
        const id = `${grouped}:${label}`;
        const open = state.expanded === true || state.expanded[id] === true;
        const btn = el(
          "button",
          {
            type: "button",
            class: "hg-group-toggle",
            "aria-expanded": String(open),
            "aria-label": t.expandGroup(label),
            onclick: () => {
              const next: Record<string, boolean> = {};
              if (state.expanded === true) for (const k of groups.keys()) next[`${grouped}:${k}`] = true;
              else Object.assign(next, state.expanded);
              if (open) delete next[id];
              else next[id] = true;
              state.expanded = next;
              renderTable();
            },
          },
          open ? icoDown() : icoRight(),
          el("span", { class: "hg-group-label" }, label),
          el("span", { class: "hg-group-count" }, opts.groupCountText(list.length)),
        );
        const td = el("td", { colspan: String(vis.length) }, btn);
        tbody.appendChild(el("tr", { class: "hg-group-row" }, td));
        if (open) for (const r of list) addDataRow(r);
      }
    } else {
      for (const r of curRows) addDataRow(r);
    }
    table.appendChild(tbody);

    const wrap = el("div", { class: "board hg-table-wrap", role: "region", "aria-labelledby": opts.captionId, tabindex: "0" }, table);
    replace(contentSlot, wrap);
  };

  return {
    root,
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
      renderTable();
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
