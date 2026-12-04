import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  columnGroupingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createColumnHelper,
  createExpandedRowModel,
  createGroupedRowModel,
  rowExpandingFeature,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type ExpandedState,
  type GroupingState,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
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
import { Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import {
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@ui-sdk/react/pagination";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import type { ShareVisibility } from "../../share-visibility";
import { fetchUiShares, type SharesFetchParams } from "../api";
import { UI_STRINGS } from "../i18n";
import type { UiLanguage, UiShare, UiSharesResponse } from "../types";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ColumnsIcon,
  SearchIcon,
  SortIcon,
  TagIcon,
} from "./Icons";

const features = tableFeatures({
  columnSizingFeature,
  columnResizingFeature,
  columnVisibilityFeature,
  columnGroupingFeature,
  rowExpandingFeature,
  rowSortingFeature,
  rowPaginationFeature,
  groupedRowModel: createGroupedRowModel(),
  expandedRowModel: createExpandedRowModel(),
});

const columnHelper = createColumnHelper<typeof features, UiShare>();
const EMPTY_ROWS: UiShare[] = [];

type MetricsGroupMode = "none" | "visibility" | "primaryTag" | "activity";

function formatTagFilterParam(key: string, value: string): string {
  return `${key}=${value}`;
}

function formatTagDisplay(key: string, value: string): string {
  return value === "" ? key : `${key}: ${value}`;
}

function primaryTagOf(tags: Record<string, string>, untagged: string): string {
  const entries = Object.entries(tags);
  if (entries.length === 0) return untagged;
  const [k, v] = entries[0]!;
  return formatTagDisplay(k, v);
}

function formatBoardTime(ms: number): { iso: string; hm: string; date: string } {
  const iso = new Date(ms).toISOString();
  return { iso, hm: iso.slice(11, 16), date: `${iso.slice(0, 10)} UTC` };
}

function mapSortColumn(sorting: SortingState): { sortBy: string; sortDir: "asc" | "desc" } {
  const first = sorting[0];
  if (!first) return { sortBy: "updated_at", sortDir: "desc" };
  const dir = first.desc ? "desc" : "asc";
  if (
    first.id === "title" ||
    first.id === "visibility" ||
    first.id === "views_recent" ||
    first.id === "views_total" ||
    first.id === "updated_at"
  ) {
    return { sortBy: first.id, sortDir: dir };
  }
  return { sortBy: "updated_at", sortDir: dir };
}

interface MetricsBoardAppProps {
  lang: UiLanguage;
  initial: UiSharesResponse;
}

export function MetricsBoardApp({ lang, initial }: MetricsBoardAppProps) {
  const t = UI_STRINGS[lang];
  const m = t.metrics;

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | ShareVisibility>("all");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagFilterNotice, setTagFilterNotice] = useState<string | null>(null);
  const [groupMode, setGroupMode] = useState<MetricsGroupMode>("none");
  const [sorting, setSorting] = useState<SortingState>([{ id: "updated_at", desc: true }]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: initial.pagination.pageSize || 25,
  });
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({
    primaryTag: false,
    activity: false,
  });
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [expanded, setExpanded] = useState<ExpandedState>(true);

  useEffect(() => {
    const id = setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== searchInput) {
          setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));
        }
        return searchInput;
      });
    }, 180);
    return () => clearTimeout(id);
  }, [searchInput]);

  const sortSpec = useMemo(() => mapSortColumn(sorting), [sorting]);
  const queryParams: SharesFetchParams = useMemo(
    () => ({
      page: pagination.pageIndex + 1,
      pageSize: pagination.pageSize,
      q: debouncedSearch,
      visibility: visibilityFilter,
      tags: selectedTags,
      sortBy: sortSpec.sortBy,
      sortDir: sortSpec.sortDir,
    }),
    [pagination.pageIndex, pagination.pageSize, debouncedSearch, visibilityFilter, selectedTags, sortSpec],
  );

  const isInitialQuery =
    queryParams.page === 1 &&
    queryParams.pageSize === initial.pagination.pageSize &&
    queryParams.q.trim() === "" &&
    queryParams.visibility === "all" &&
    queryParams.tags.length === 0 &&
    queryParams.sortBy === "updated_at" &&
    queryParams.sortDir === "desc";

  const query = useQuery({
    queryKey: ["ui-metrics", queryParams],
    queryFn: () => fetchUiShares(queryParams),
    placeholderData: keepPreviousData,
    initialData: isInitialQuery ? initial : undefined,
    staleTime: 15_000,
  });

  const data = query.data ?? initial;
  const rowsData = data.shares.length > 0 ? data.shares : EMPTY_ROWS;

  const tagItems = useMemo(() => {
    const seen = new Set<string>();
    const items: { value: string; label: string; count: number }[] = [];
    for (const facet of data.allTags) {
      const value = formatTagFilterParam(facet.key, facet.value);
      if (seen.has(value)) continue;
      seen.add(value);
      items.push({ value, label: formatTagDisplay(facet.key, facet.value), count: facet.count });
    }
    for (const sel of selectedTags) {
      if (seen.has(sel)) continue;
      const eq = sel.indexOf("=");
      const label = eq === -1 ? sel : formatTagDisplay(sel.slice(0, eq), sel.slice(eq + 1));
      items.push({ value: sel, label, count: 0 });
    }
    return items;
  }, [data.allTags, selectedTags]);

  const visibilityItems = useMemo(
    () => [
      { value: "all", label: t.statusAll },
      { value: "private", label: t.visibility.private },
      { value: "restricted", label: t.visibility.restricted },
      { value: "gated", label: t.visibility.gated },
      { value: "public", label: t.visibility.public },
    ],
    [t],
  );

  const groupItems = useMemo(
    () => [
      { value: "none", label: t.groupNone },
      { value: "visibility", label: t.groupStatus },
      { value: "primaryTag", label: t.groupTag },
      { value: "activity", label: m.groupActivity },
    ],
    [t, m],
  );

  const pageSizeItems = useMemo(
    () => [
      { value: "10", label: "10" },
      { value: "25", label: "25" },
      { value: "50", label: "50" },
      { value: "100", label: "100" },
    ],
    [],
  );

  const grouping: GroupingState = useMemo(
    () => (groupMode === "none" ? [] : [groupMode]),
    [groupMode],
  );

  const toggleTagPill = (key: string, value: string) => {
    const param = formatTagFilterParam(key, value);
    setSelectedTags((prev) => {
      if (prev.includes(param)) {
        setTagFilterNotice(null);
        return prev.filter((item) => item !== param);
      }
      if (prev.length >= 10) {
        setTagFilterNotice(t.tagFilterLimit);
        return prev;
      }
      setTagFilterNotice(null);
      return [...prev, param];
    });
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  };

  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.accessor("title", {
        id: "title",
        header: t.colShare,
        size: 270,
        minSize: 180,
        maxSize: 520,
        enableHiding: false,
        cell: (info) => {
          const s = info.row.original;
          return (
            <div className="hg-cell-share">
              <a className="hg-share-title" href={`/s/${s.slug}`}>
                {s.title}
              </a>
              <div className="hg-share-sub">
                <span className="flap hg-slug-flap">{s.slug}</span>
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor("visibility", {
        id: "visibility",
        header: t.colStatus,
        size: 118,
        minSize: 96,
        maxSize: 180,
        cell: (info) => {
          const vis = info.getValue();
          return (
            <span className={`state state-${vis === "public" ? "public" : "gated"}`}>
              {t.visibility[vis]}
            </span>
          );
        },
      }),
      columnHelper.accessor((row) => primaryTagOf(row.tags, t.untagged), {
        id: "primaryTag",
        header: t.groupTag,
        size: 130,
        enableSorting: false,
        enableHiding: false,
        cell: (info) => <span>{info.getValue()}</span>,
      }),
      columnHelper.accessor((row) => (row.views_recent > 0 ? m.activityViewed : m.activityQuiet), {
        id: "activity",
        header: m.groupActivity,
        size: 150,
        enableSorting: false,
        enableHiding: false,
        cell: (info) => <span>{info.getValue()}</span>,
      }),
      columnHelper.accessor("tags", {
        id: "tags",
        header: t.colTags,
        size: 200,
        minSize: 120,
        maxSize: 380,
        enableSorting: false,
        cell: (info) => {
          const entries = Object.entries(info.getValue());
          if (entries.length === 0) return <span className="hg-by-cell">—</span>;
          return (
            <div className="hg-row-tags-inline">
              {entries.map(([k, v]) => {
                const param = formatTagFilterParam(k, v);
                const active = selectedTags.includes(param);
                const label = formatTagDisplay(k, v);
                return (
                  <button
                    key={param}
                    type="button"
                    className={`hg-row-tag${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    aria-label={t.filterByTag(label)}
                    onClick={() => toggleTagPill(k, v)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          );
        },
      }),
      columnHelper.accessor("views_recent", {
        id: "views_recent",
        header: t.colViews,
        size: 108,
        minSize: 88,
        maxSize: 160,
        cell: (info) => {
          const val = info.getValue();
          return <span className={`hg-views-num${val === 0 ? " hg-zero" : ""}`}>{val}</span>;
        },
      }),
      columnHelper.accessor("views_total", {
        id: "views_total",
        header: t.colTotalViews,
        size: 108,
        minSize: 88,
        maxSize: 160,
        cell: (info) => {
          const val = info.getValue();
          return <span className={`hg-views-num${val === 0 ? " hg-zero" : ""}`}>{val}</span>;
        },
      }),
      columnHelper.accessor("updated_at", {
        id: "updated_at",
        header: t.colUpdated,
        size: 144,
        minSize: 112,
        maxSize: 220,
        cell: (info) => {
          const formatted = formatBoardTime(info.getValue());
          return (
            <time className="hg-time-cell" dateTime={formatted.iso}>
              <span className="flap hg-time-flap">{formatted.hm}</span>
              <span className="hg-time-date">{formatted.date}</span>
            </time>
          );
        },
      }),
      columnHelper.display({
        id: "actions",
        header: t.colActions,
        size: 168,
        minSize: 132,
        maxSize: 230,
        enableSorting: false,
        enableHiding: false,
        cell: (info) => {
          const s = info.row.original;
          return (
            <div className="hg-row-actions">
              <a className="hg-settings-link" href={`/s/${s.slug}`}>
                {t.openShare}
              </a>
              <a
                className="hg-settings-link"
                href={`/shares/${s.slug}/settings`}
                aria-label={`${t.settingsLink} · ${s.title}`}
              >
                {t.settingsLink}
              </a>
            </div>
          );
        },
      }),
    ]),
    [t, m, selectedTags],
  );

  const table = useTable({
    features,
    data: rowsData,
    columns,
    getRowId: (row) => row.slug,
    manualPagination: true,
    manualSorting: true,
    autoResetExpanded: false,
    rowCount: data.filteredTotal,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
    enableMultiSort: false,
    state: {
      sorting,
      pagination,
      columnVisibility,
      columnSizing,
      grouping,
      expanded,
    },
    onSortingChange: (updater) => {
      setSorting((prev) => (typeof updater === "function" ? updater(prev) : updater));
      setPagination((p) => ({ ...p, pageIndex: 0 }));
    },
    onPaginationChange: setPagination,
    onColumnVisibilityChange: setColumnVisibility,
    onColumnSizingChange: setColumnSizing,
    onExpandedChange: setExpanded,
  });

  const hasActiveFilters =
    searchInput.trim() !== "" ||
    visibilityFilter !== "all" ||
    selectedTags.length > 0 ||
    groupMode !== "none";
  const hasCustomSizing = Object.keys(columnSizing).length > 0;

  const resetAll = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setVisibilityFilter("all");
    setSelectedTags([]);
    setTagFilterNotice(null);
    setGroupMode("none");
    setSorting([{ id: "updated_at", desc: true }]);
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min(data.filteredTotal, (pagination.pageIndex + 1) * pagination.pageSize);
  const visibleLeafColumns = table.getVisibleLeafColumns();

  const renderGroupHeading = (colId: string, rawValue: unknown): string => {
    if (colId === "visibility") {
      const vis = String(rawValue) as ShareVisibility;
      return t.visibility[vis] ?? String(rawValue);
    }
    return String(rawValue ?? t.untagged);
  };

  return (
    <div className="hg-board-shell">
      <search className="hg-toolbar">
        <div className="hg-toolbar-primary">
          <label htmlFor="hg-metrics-search" className="hg-sr-only">{m.searchLabel}</label>
          <InputGroup className="hg-search-group">
            <span className="hg-input-lead" aria-hidden="true">
              <SearchIcon />
            </span>
            <Input
              id="hg-metrics-search"
              type="search"
              placeholder={m.searchPlaceholder}
              value={searchInput}
              maxLength={200}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              onValueChange={(value) => setSearchInput(value.slice(0, 200))}
            />
            {searchInput ? (
              <InputClear
                className="hg-input-clear"
                aria-label={t.clearSearch}
              >
                <CloseIcon />
              </InputClear>
            ) : null}
          </InputGroup>

          <div className="hg-toolbar-controls">
            <Select
              items={visibilityItems}
              value={visibilityFilter}
              onValueChange={(val) => {
                if (val === "all" || val === "private" || val === "restricted" || val === "gated" || val === "public") {
                  setVisibilityFilter(val);
                  setPagination((p) => ({ ...p, pageIndex: 0 }));
                }
              }}
            >
              <SelectTrigger className="hg-select-trigger" aria-label={t.statusLabel}>
                <SelectValue />
                <ChevronDownIcon />
              </SelectTrigger>
              <SelectContent className="hg-popup" sideOffset={6}>
                {visibilityItems.map((item) => (
                  <SelectItem key={item.value} value={item.value} className="hg-popup-item">
                    <span>{item.label}</span>
                    <SelectItemIndicator className="hg-item-check">
                      <CheckIcon />
                    </SelectItemIndicator>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              items={groupItems}
              value={groupMode}
              onValueChange={(val) => {
                if (val === "none" || val === "visibility" || val === "primaryTag" || val === "activity") {
                  setGroupMode(val);
                  setExpanded(true);
                }
              }}
            >
              <SelectTrigger className="hg-select-trigger" aria-label={t.groupByLabel}>
                <SelectValue />
                <ChevronDownIcon />
              </SelectTrigger>
              <SelectContent className="hg-popup" sideOffset={6}>
                {groupItems.map((item) => (
                  <SelectItem key={item.value} value={item.value} className="hg-popup-item">
                    <span>{item.label}</span>
                    <SelectItemIndicator className="hg-item-check">
                      <CheckIcon />
                    </SelectItemIndicator>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Popover>
              <PopoverTrigger className="hg-btn-secondary">
                <ColumnsIcon />
                <span>{t.columnsButton}</span>
              </PopoverTrigger>
              <PopoverContent className="hg-popup hg-columns-popover" align="end" sideOffset={6}>
                <PopoverTitle className="hg-popover-title">{t.columnsTitle}</PopoverTitle>
                <PopoverDescription className="hg-popover-desc">{t.columnsDesc}</PopoverDescription>
                <div className="hg-columns-list">
                  {table
                    .getAllLeafColumns()
                    .filter((col) => col.getCanHide())
                    .map((col) => {
                      const label = typeof col.columnDef.header === "string" ? col.columnDef.header : col.id;
                      return (
                        <label key={col.id} className="hg-checkbox-row">
                          <Checkbox
                            className="hg-checkbox"
                            checked={col.getIsVisible()}
                            onCheckedChange={(checked) => col.toggleVisibility(Boolean(checked))}
                          >
                            <CheckboxIndicator className="hg-checkbox-mark">
                              <CheckIcon />
                            </CheckboxIndicator>
                          </Checkbox>
                          <span>{label}</span>
                        </label>
                      );
                    })}
                </div>
                {hasCustomSizing ? (
                  <Button
                    type="button"
                    className="hg-btn-link hg-reset-widths"
                    onClick={() => setColumnSizing({})}
                  >
                    {t.resetWidths}
                  </Button>
                ) : null}
              </PopoverContent>
            </Popover>

            {hasActiveFilters ? (
              <Button type="button" className="hg-btn-secondary" onClick={resetAll}>
                {t.resetView}
              </Button>
            ) : null}
          </div>
        </div>

        {tagItems.length > 0 ? (
          <div className="hg-toolbar-tags">
            <Combobox
              multiple
              items={tagItems}
              value={selectedTags}
              onValueChange={(next) => {
                if (Array.isArray(next)) {
                  const limited = next.slice(0, 10);
                  setTagFilterNotice(next.length > 10 ? t.tagFilterLimit : null);
                  setSelectedTags(limited);
                  setPagination((p) => ({ ...p, pageIndex: 0 }));
                }
              }}
            >
              <ComboboxChips className="hg-tag-filter-chips">
                <span className="hg-input-lead" aria-hidden="true">
                  <TagIcon />
                </span>
                <ComboboxValue>
                  {(vals) =>
                    (Array.isArray(vals) ? vals : []).map((val) => {
                      const found = tagItems.find((item) => item.value === val);
                      const label = found ? found.label : val;
                      return (
                        <ComboboxChip key={val} value={val} className="hg-filter-chip">
                          <span>{label}</span>
                          <ComboboxChipRemove
                            className="hg-chip-x"
                            aria-label={t.removeTagFilter(label)}
                          >
                            <CloseIcon />
                          </ComboboxChipRemove>
                        </ComboboxChip>
                      );
                    })
                  }
                </ComboboxValue>
                <ComboboxInput
                  className="hg-tag-filter-input"
                  aria-label={t.tagsFilterLabel}
                  placeholder={selectedTags.length === 0 ? t.tagsFilterPlaceholder : ""}
                />
                <ComboboxTrigger className="hg-combo-trigger" aria-label={t.tagsFilterLabel}>
                  <ChevronDownIcon />
                </ComboboxTrigger>
              </ComboboxChips>
              <ComboboxContent className="hg-popup hg-combo-popup" sideOffset={6}>
                <ComboboxList className="hg-combo-list">
                  {tagItems.map((item) => (
                    <ComboboxItem key={item.value} value={item.value} className="hg-popup-item">
                      <span className="hg-tag-option-label">{item.label}</span>
                      <span className="hg-tag-option-right">
                        {item.count > 0 ? <span className="hg-tag-count">{item.count}</span> : null}
                        <ComboboxItemIndicator className="hg-item-check">
                          <CheckIcon />
                        </ComboboxItemIndicator>
                      </span>
                    </ComboboxItem>
                  ))}
                  <ComboboxEmpty className="hg-combo-empty">{t.tagsFilterEmpty}</ComboboxEmpty>
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
        ) : null}

        {tagFilterNotice ? (
          <p className="hg-field-error" role="status">
            {tagFilterNotice}
          </p>
        ) : null}
      </search>

      {query.isError ? (
        <div className="notice err hg-query-error" role="alert">
          <p>{m.loadError}</p>
          <Button type="button" className="hg-btn-secondary" onClick={() => void query.refetch()}>
            {t.retry}
          </Button>
        </div>
      ) : null}

      <div className="hg-board-status" role="status" aria-live="polite">
        <span>{t.showingRange(rangeStart, rangeEnd, data.filteredTotal)}</span>
        {query.isFetching ? <span className="hg-fetching">{t.loading}</span> : null}
      </div>

      {rowsData.length === 0 ? (
        <section className="board hg-empty-board">
          <div className="empty">
            <h2>{m.emptyFilteredTitle}</h2>
            <p>{m.emptyFilteredLead}</p>
            {hasActiveFilters ? (
              <div>
                <Button type="button" className="button" onClick={resetAll}>
                  {t.clearAllFilters}
                </Button>
              </div>
            ) : null}
          </div>
        </section>
      ) : (
        <div
          className="board hg-table-wrap"
          role="region"
          aria-labelledby="hg-metrics-caption"
          tabIndex={0}
        >
          <table className="hg-table" style={{ width: `${Math.max(table.getTotalSize(), 680)}px` }}>
            <caption id="hg-metrics-caption" className="hg-sr-only">{m.boardCaption}</caption>
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => {
                    const col = header.column;
                    const label = typeof col.columnDef.header === "string" ? col.columnDef.header : col.id;
                    const sorted = col.getIsSorted();
                    const canSort = col.getCanSort();
                    const canResize = col.getCanResize();
                    return (
                      <th
                        key={header.id}
                        scope="col"
                        style={{ width: `${header.getSize()}px` }}
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                        className={`hg-th hg-col-${col.id}${canSort ? " is-sortable" : ""}`}
                      >
                        {header.isPlaceholder ? null : canSort ? (
                          <button
                            type="button"
                            className="hg-sort-btn"
                            onClick={col.getToggleSortingHandler()}
                          >
                            <span><table.FlexRender header={header} /></span>
                            <SortIcon dir={sorted} />
                          </button>
                        ) : (
                          <span className="hg-th-plain">
                            <table.FlexRender header={header} />
                          </span>
                        )}
                        {canResize ? (
                          <div
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={t.resizeColumn(label)}
                            aria-valuenow={Math.round(col.getSize())}
                            aria-valuemin={col.columnDef.minSize ?? 64}
                            aria-valuemax={col.columnDef.maxSize ?? 520}
                            tabIndex={0}
                            onMouseDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            onDoubleClick={() => col.resetSize()}
                            onKeyDown={(e) => {
                              const step = e.shiftKey ? 32 : 16;
                              if (e.key === "ArrowRight") {
                                e.preventDefault();
                                const next = Math.min(col.columnDef.maxSize ?? 520, col.getSize() + step);
                                setColumnSizing((prev) => ({ ...prev, [col.id]: next }));
                              } else if (e.key === "ArrowLeft") {
                                e.preventDefault();
                                const next = Math.max(col.columnDef.minSize ?? 64, col.getSize() - step);
                                setColumnSizing((prev) => ({ ...prev, [col.id]: next }));
                              } else if (e.key === "Home") {
                                e.preventDefault();
                                col.resetSize();
                              }
                            }}
                            className={`hg-resizer${col.getIsResizing() ? " is-resizing" : ""}`}
                          />
                        ) : null}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => {
                if (row.getIsGrouped()) {
                  const groupColId = row.groupingColumnId ?? "";
                  const groupLabel = renderGroupHeading(groupColId, row.groupingValue);
                  const isExpanded = row.getIsExpanded();
                  return (
                    <tr key={row.id} className="hg-group-row">
                      <td colSpan={visibleLeafColumns.length}>
                        <button
                          type="button"
                          className="hg-group-toggle"
                          aria-expanded={isExpanded}
                          aria-label={t.expandGroup(groupLabel)}
                          onClick={row.getToggleExpandedHandler()}
                        >
                          <span className={`hg-group-caret${isExpanded ? " is-open" : ""}`} aria-hidden="true">
                            <ChevronRightIcon />
                          </span>
                          <span className="hg-group-title">{groupLabel}</span>
                          <span className="hg-group-count">{t.groupCount(row.subRows.length)}</span>
                        </button>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr key={row.id} className="hg-data-row">
                    {row.getVisibleCells().map((cell) => {
                      const colLabel =
                        typeof cell.column.columnDef.header === "string"
                          ? cell.column.columnDef.header
                          : cell.column.id;
                      return (
                        <td
                          key={cell.id}
                          style={{ width: `${cell.column.getSize()}px` }}
                          className={`hg-td hg-col-${cell.column.id}`}
                          data-label={colLabel}
                        >
                          {cell.getIsPlaceholder() ? null : <table.FlexRender cell={cell} />}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="hg-pager">
        <div className="hg-pager-size">
          <span className="hg-pager-label">{t.rowsPerPage}</span>
          <Select
            items={pageSizeItems}
            value={String(pagination.pageSize)}
            onValueChange={(val) => {
              const size = Number(val);
              if (Number.isFinite(size) && size > 0) {
                setPagination({ pageIndex: 0, pageSize: size });
              }
            }}
          >
            <SelectTrigger className="hg-select-trigger hg-size-trigger" aria-label={t.rowsPerPage}>
              <SelectValue />
              <ChevronDownIcon />
            </SelectTrigger>
            <SelectContent className="hg-popup" sideOffset={6}>
              {pageSizeItems.map((item) => (
                <SelectItem key={item.value} value={item.value} className="hg-popup-item">
                  <span>{item.label}</span>
                  <SelectItemIndicator className="hg-item-check">
                    <CheckIcon />
                  </SelectItemIndicator>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Pagination
          aria-label={m.paginationLabel}
          total={Math.max(1, data.filteredTotal)}
          pageSize={pagination.pageSize}
          page={pagination.pageIndex + 1}
          onPageChange={(nextPage) => {
            setPagination((prev) => ({ ...prev, pageIndex: Math.max(0, nextPage - 1) }));
          }}
        >
          <PaginationList className="hg-pagination-list">
            {({ items }) => (
              <>
                <PaginationItem>
                  <PaginationPrevious className="hg-page-btn" aria-label={t.prevPage}>
                    <ChevronLeftIcon />
                    <span className="hg-page-step-text">{t.prevPage}</span>
                  </PaginationPrevious>
                </PaginationItem>
                {items.map((item) => (
                  <PaginationItem key={item}>
                    {typeof item === "number" ? (
                      <PaginationLink className="hg-page-btn hg-page-num" page={item} />
                    ) : (
                      <PaginationEllipsis className="hg-page-ellipsis" />
                    )}
                  </PaginationItem>
                ))}
                <PaginationItem>
                  <PaginationNext className="hg-page-btn" aria-label={t.nextPage}>
                    <span className="hg-page-step-text">{t.nextPage}</span>
                    <ChevronRightIcon />
                  </PaginationNext>
                </PaginationItem>
              </>
            )}
          </PaginationList>
        </Pagination>
      </div>
    </div>
  );
}
