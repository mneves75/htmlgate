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

type GroupMode = "none" | "visibility" | "primaryTag" | "changed_by_name";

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
  switch (first.id) {
    case "visibility":
      return { sortBy: "visibility", sortDir: dir };
    case "title":
      return { sortBy: "title", sortDir: dir };
    case "latest_version":
      return { sortBy: "latest_version", sortDir: dir };
    case "views_recent":
      return { sortBy: "views_recent", sortDir: dir };
    case "updated_at":
    default:
      return { sortBy: "updated_at", sortDir: dir };
  }
}

interface SharesBoardAppProps {
  lang: UiLanguage;
  initial: UiSharesResponse;
}

export function SharesBoardApp({ lang, initial }: SharesBoardAppProps) {
  const t = UI_STRINGS[lang];
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | ShareVisibility>("all");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [groupMode, setGroupMode] = useState<GroupMode>("none");
  const [sorting, setSorting] = useState<SortingState>([{ id: "updated_at", desc: true }]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: Math.max(0, initial.pagination.page - 1),
    pageSize: initial.pagination.pageSize,
  });
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({
    primaryTag: false,
  });
  const [expanded, setExpanded] = useState<ExpandedState>(true);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedSearch(searchText);
      setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
    }, 160);
    return () => window.clearTimeout(id);
  }, [searchText]);

  const { sortBy, sortDir } = useMemo(() => mapSortColumn(sorting), [sorting]);

  const isInitialRequest =
    pagination.pageIndex === Math.max(0, initial.pagination.page - 1) &&
    pagination.pageSize === initial.pagination.pageSize &&
    debouncedSearch.trim() === "" &&
    visibilityFilter === "all" &&
    selectedTags.length === 0 &&
    sortBy === "updated_at" &&
    sortDir === "desc";

  const fetchParams: SharesFetchParams = useMemo(
    () => ({
      page: pagination.pageIndex + 1,
      pageSize: pagination.pageSize,
      q: debouncedSearch.slice(0, 200),
      visibility: visibilityFilter,
      tags: selectedTags.slice(0, 10),
      sortBy,
      sortDir,
    }),
    [pagination.pageIndex, pagination.pageSize, debouncedSearch, visibilityFilter, selectedTags, sortBy, sortDir],
  );

  const query = useQuery({
    queryKey: ["ui-shares", fetchParams],
    queryFn: () => fetchUiShares(fetchParams),
    initialData: isInitialRequest ? initial : undefined,
    placeholderData: keepPreviousData,
    structuralSharing: false,
    staleTime: 15_000,
  });

  const [lastGoodData, setLastGoodData] = useState<UiSharesResponse>(initial);
  const [tagLimitHit, setTagLimitHit] = useState(false);

  useEffect(() => {
    if (query.data) setLastGoodData(query.data);
  }, [query.data]);

  const data = query.data ?? lastGoodData;
  const rows = data.shares.length > 0 ? data.shares : EMPTY_ROWS;

  // Clamp page index whenever filtered results shrink below the active page.
  useEffect(() => {
    const maxIndex = Math.max(0, data.pagination.totalPages - 1);
    if (pagination.pageIndex > maxIndex) {
      setPagination((prev) => ({ ...prev, pageIndex: maxIndex }));
    }
  }, [data.pagination.totalPages, pagination.pageIndex]);

  const grouping: GroupingState = useMemo(
    () => (groupMode === "none" ? [] : [groupMode]),
    [groupMode],
  );

  const toggleTagFilter = (param: string) => {
    setSelectedTags((prev) => {
      if (prev.includes(param)) {
        setTagLimitHit(false);
        return prev.filter((item) => item !== param);
      }
      if (prev.length >= 10) {
        setTagLimitHit(true);
        return prev;
      }
      setTagLimitHit(false);
      return [...prev, param];
    });
    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
  };

  const tagOptions = useMemo(
    () =>
      data.allTags.map((facet) => ({
        value: formatTagFilterParam(facet.key, facet.value),
        label: formatTagDisplay(facet.key, facet.value),
        count: facet.count,
      })),
    [data.allTags],
  );

  const tagLabelOf = (param: string) => {
    const eq = param.indexOf("=");
    if (eq === -1) return param;
    return formatTagDisplay(param.slice(0, eq), param.slice(eq + 1));
  };

  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.accessor("visibility", {
          id: "visibility",
          header: t.colStatus,
          size: 124,
          minSize: 96,
          maxSize: 220,
          enableSorting: true,
          enableGrouping: true,
          cell: (info) => {
            const vis = info.getValue();
            return (
              <span className={`state state-${vis === "public" ? "public" : "gated"}`}>
                {t.visibility[vis]}
              </span>
            );
          },
        }),
        columnHelper.accessor("title", {
          id: "title",
          header: t.colShare,
          size: 320,
          minSize: 180,
          maxSize: 640,
          enableSorting: true,
          enableGrouping: false,
          cell: (info) => {
            const share = info.row.original;
            const entries = Object.entries(share.tags);
            return (
              <div className="hg-cell-share">
                <a className="hg-share-title" href={`/s/${share.slug}`}>
                  {share.title}
                </a>
                <div className="hg-share-sub">
                  <span className="flap hg-slug-flap">{share.slug}</span>
                  <a
                    className="hg-settings-link"
                    href={`/shares/${share.slug}/settings`}
                    aria-label={`${t.settingsLink} · ${share.title}`}
                  >
                    {t.settingsLink}
                  </a>
                </div>
                {entries.length > 0 ? (
                  <div className="hg-row-tags-inline">
                    {entries.map(([k, v]) => {
                      const param = formatTagFilterParam(k, v);
                      const label = formatTagDisplay(k, v);
                      const active = selectedTags.includes(param);
                      return (
                        <button
                          key={param}
                          type="button"
                          className={`hg-row-tag${active ? " is-active" : ""}`}
                          aria-pressed={active}
                          aria-label={t.filterByTag(label)}
                          onClick={() => toggleTagFilter(param)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => primaryTagOf(row.tags, t.untagged), {
          id: "primaryTag",
          header: t.colTags,
          size: 160,
          minSize: 110,
          maxSize: 320,
          enableSorting: false,
          enableGrouping: true,
          cell: (info) => <span className="hg-tag-col-text">{info.getValue()}</span>,
        }),
        columnHelper.accessor("latest_version", {
          id: "latest_version",
          header: t.colVersion,
          size: 86,
          minSize: 70,
          maxSize: 150,
          enableSorting: true,
          enableGrouping: false,
          cell: (info) => <span className="flap hg-ver-flap">v{info.getValue()}</span>,
        }),
        columnHelper.accessor("views_recent", {
          id: "views_recent",
          header: t.colViews,
          size: 92,
          minSize: 72,
          maxSize: 160,
          enableSorting: true,
          enableGrouping: false,
          cell: (info) => <span className="hg-views-num">{info.getValue()}</span>,
        }),
        columnHelper.accessor("updated_at", {
          id: "updated_at",
          header: t.colUpdated,
          size: 164,
          minSize: 130,
          maxSize: 260,
          enableSorting: true,
          enableGrouping: false,
          cell: (info) => {
            const stamp = formatBoardTime(info.getValue());
            return (
              <time className="hg-time-cell" dateTime={stamp.iso}>
                <span className="flap hg-time-flap">{stamp.hm}</span>
                <span className="hg-time-date">{stamp.date}</span>
              </time>
            );
          },
        }),
        columnHelper.accessor((row) => row.changed_by_name ?? t.unknownPublisher, {
          id: "changed_by_name",
          header: t.colBy,
          size: 132,
          minSize: 96,
          maxSize: 260,
          enableSorting: false,
          enableGrouping: true,
          cell: (info) => {
            const raw = info.row.original.changed_by_name;
            return <span className="hg-by-cell">{raw ?? ""}</span>;
          },
        }),
      ]),
    [t, selectedTags],
  );

  const table = useTable({
    features,
    columns,
    data: rows,
    rowCount: data.filteredTotal,
    manualPagination: true,
    manualSorting: true,
    autoResetExpanded: false,
    enableColumnResizing: true,
    columnResizeMode: "onChange",
    state: {
      sorting,
      pagination,
      grouping,
      expanded,
      columnSizing,
      columnVisibility,
    },
    onSortingChange: (updater) => {
      setSorting((prev) => (typeof updater === "function" ? updater(prev) : updater));
      setPagination((prev) => ({ ...prev, pageIndex: 0 }));
    },
    onPaginationChange: (updater) => {
      setPagination((prev) => (typeof updater === "function" ? updater(prev) : updater));
    },
    onExpandedChange: (updater) => {
      setExpanded((prev) => (typeof updater === "function" ? updater(prev) : updater));
    },
    onColumnSizingChange: (updater) => {
      setColumnSizing((prev) => (typeof updater === "function" ? updater(prev) : updater));
    },
    onColumnVisibilityChange: (updater) => {
      setColumnVisibility((prev) => (typeof updater === "function" ? updater(prev) : updater));
    },
    getRowId: (row) => row.slug,
  });

  const hasActiveFilters =
    searchText.trim() !== "" ||
    visibilityFilter !== "all" ||
    selectedTags.length > 0 ||
    groupMode !== "none" ||
    Object.keys(columnSizing).length > 0;

  const resetAll = () => {
    setSearchText("");
    setDebouncedSearch("");
    setVisibilityFilter("all");
    setSelectedTags([]);
    setGroupMode("none");
    setColumnSizing({});
    setSorting([{ id: "updated_at", desc: true }]);
    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min((pagination.pageIndex + 1) * pagination.pageSize, data.filteredTotal);

  const toggleableColumns = table
    .getAllLeafColumns()
    .filter((col) => col.id !== "title" && col.id !== "primaryTag");

  const statusItems = useMemo(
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
      { value: "changed_by_name", label: t.groupBy },
    ],
    [t],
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

  const labelForGroupValue = (columnId: string, raw: unknown): string => {
    if (columnId === "visibility" && typeof raw === "string" && raw in t.visibility) {
      return t.visibility[raw as ShareVisibility];
    }
    return String(raw ?? "");
  };

  return (
    <div className="hg-board-shell">
      <search className="hg-toolbar">
        <div className="hg-toolbar-primary">
          <label htmlFor="hg-shares-search" className="lbl">{t.searchLabel}</label>
          <InputGroup className="hg-search-group">
            <span className="hg-input-lead" aria-hidden="true">
              <SearchIcon />
            </span>
            <Input
              id="hg-shares-search"
              type="search"
              maxLength={200}
              value={searchText}
              placeholder={t.searchPlaceholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              onValueChange={(value) => setSearchText(value.slice(0, 200))}
            />
            {searchText ? (
              <InputClear className="hg-input-clear" aria-label={t.clearSearch}>
                <CloseIcon />
              </InputClear>
            ) : null}
          </InputGroup>

          <div className="hg-toolbar-controls">
            <div className="hg-select-wrap">
              <Select
                items={statusItems}
                value={visibilityFilter}
                onValueChange={(val) => {
                  if (val === "all" || val === "private" || val === "restricted" || val === "gated" || val === "public") {
                    setVisibilityFilter(val);
                    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
                  }
                }}
              >
                <SelectTrigger className="hg-select-trigger" aria-label={t.statusLabel}>
                  <SelectValue />
                  <ChevronDownIcon />
                </SelectTrigger>
                <SelectContent className="hg-popup" sideOffset={6}>
                  {statusItems.map((item) => (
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

            <div className="hg-select-wrap">
              <Select
                items={groupItems}
                value={groupMode}
                onValueChange={(val) => {
                  if (val === "none" || val === "visibility" || val === "primaryTag" || val === "changed_by_name") {
                    setGroupMode(val);
                    setExpanded(true);
                  }
                }}
              >
                <SelectTrigger className="hg-select-trigger" aria-label={t.groupByLabel}>
                  <span className="hg-trigger-prefix">{t.groupByLabel}:</span>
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
            </div>

            <Popover>
              <PopoverTrigger className="hg-select-trigger hg-columns-btn">
                <ColumnsIcon />
                <span>{t.columnsButton}</span>
              </PopoverTrigger>
              <PopoverContent className="hg-popup hg-columns-popup" align="end" sideOffset={6}>
                <PopoverTitle className="hg-popup-title">{t.columnsTitle}</PopoverTitle>
                <PopoverDescription className="hg-popup-desc">{t.columnsDesc}</PopoverDescription>
                <div className="hg-col-checks">
                  {toggleableColumns.map((col) => {
                    const label = typeof col.columnDef.header === "string" ? col.columnDef.header : col.id;
                    return (
                      <label key={col.id} className="hg-check-row">
                        <Checkbox
                          className="hg-checkbox"
                          checked={col.getIsVisible()}
                          onCheckedChange={(checked) => col.toggleVisibility(Boolean(checked))}
                        >
                          <CheckboxIndicator className="hg-checkbox-ind">
                            <CheckIcon />
                          </CheckboxIndicator>
                        </Checkbox>
                        <span>{label}</span>
                      </label>
                    );
                  })}
                </div>
                {Object.keys(columnSizing).length > 0 ? (
                  <Button
                    type="button"
                    className="hg-text-btn hg-reset-widths"
                    onClick={() => setColumnSizing({})}
                  >
                    {t.resetWidths}
                  </Button>
                ) : null}
              </PopoverContent>
            </Popover>

            {hasActiveFilters ? (
              <Button type="button" className="hg-btn-ghost" onClick={resetAll}>
                {t.resetView}
              </Button>
            ) : null}
          </div>
        </div>

        {tagOptions.length > 0 || selectedTags.length > 0 ? (
          <div className="hg-toolbar-tags">
            <Combobox
              multiple
              value={selectedTags}
              onValueChange={(nextValue) => {
                const list = Array.isArray(nextValue) ? nextValue : nextValue ? [nextValue] : [];
                if (list.length > 10) {
                  setTagLimitHit(true);
                  setSelectedTags(list.slice(0, 10));
                } else {
                  setTagLimitHit(false);
                  setSelectedTags(list);
                }
                setPagination((prev) => ({ ...prev, pageIndex: 0 }));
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
            {tagLimitHit ? <p className="hg-field-error" role="status">{t.tagFilterLimit}</p> : null}
          </div>
        ) : null}
      </search>

      {query.isError ? (
        <div className="notice err hg-query-error" role="alert">
          <p>{t.loadError}</p>
          <Button type="button" className="hg-btn-secondary" onClick={() => void query.refetch()}>
            {t.retry}
          </Button>
        </div>
      ) : null}

      <div className="hg-board-status" role="status" aria-live="polite">
        <span>{t.showingRange(rangeStart, rangeEnd, data.filteredTotal)}</span>
        {query.isFetching ? <span className="hg-fetching">{t.loading}</span> : null}
      </div>

      {rows.length === 0 ? (
        <section className="board hg-empty-board">
          <div className="empty">
            <h2>{t.emptyFilteredTitle}</h2>
            <p>{t.emptyFilteredLead}</p>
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
          aria-labelledby="hg-shares-caption"
          tabIndex={0}
        >
          <table
            className="hg-table"
            style={{ width: `${Math.max(table.getTotalSize(), 680)}px` }}
          >
            <caption id="hg-shares-caption" className="lbl">
              {t.boardCaption}
            </caption>
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => {
                    const canSort = header.column.getCanSort();
                    const sorted = header.column.getIsSorted();
                    const colName = typeof header.column.columnDef.header === "string"
                      ? header.column.columnDef.header
                      : header.column.id;
                    return (
                      <th
                        key={header.id}
                        scope="col"
                        style={{ width: `${header.getSize()}px` }}
                        aria-sort={
                          sorted === "asc"
                            ? "ascending"
                            : sorted === "desc"
                              ? "descending"
                              : undefined
                        }
                        className={`hg-th hg-col-${header.column.id}${canSort ? " is-sortable" : ""}`}
                      >
                        {header.isPlaceholder ? null : canSort ? (
                          <button
                            type="button"
                            className="hg-sort-btn"
                            onClick={header.column.getToggleSortingHandler()}
                          >
                            <span><table.FlexRender header={header} /></span>
                            <SortIcon dir={sorted} />
                          </button>
                        ) : (
                          <span className="hg-th-plain">
                            <table.FlexRender header={header} />
                          </span>
                        )}
                        {header.column.getCanResize() ? (
                          <div
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={t.resizeColumn(colName)}
                            aria-valuenow={Math.round(header.getSize())}
                            aria-valuemin={header.column.columnDef.minSize ?? 70}
                            aria-valuemax={header.column.columnDef.maxSize ?? 640}
                            tabIndex={0}
                            className={`hg-resizer${header.column.getIsResizing() ? " is-resizing" : ""}`}
                            onMouseDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            onDoubleClick={() => header.column.resetSize()}
                            onKeyDown={(e) => {
                              const current = header.getSize();
                              if (e.key === "ArrowRight") {
                                e.preventDefault();
                                setColumnSizing((prev) => ({ ...prev, [header.column.id]: Math.min(640, current + 20) }));
                              } else if (e.key === "ArrowLeft") {
                                e.preventDefault();
                                setColumnSizing((prev) => ({ ...prev, [header.column.id]: Math.max(70, current - 20) }));
                              } else if (e.key === "Home") {
                                e.preventDefault();
                                header.column.resetSize();
                              }
                            }}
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
                  const groupLabel = labelForGroupValue(groupColId, row.groupingValue);
                  const isExpanded = row.getIsExpanded();
                  const visibleCount = table.getVisibleLeafColumns().length;
                  return (
                    <tr key={row.id} className="hg-group-row">
                      <td colSpan={visibleCount}>
                        <button
                          type="button"
                          className="hg-group-toggle"
                          aria-expanded={isExpanded}
                          aria-label={t.expandGroup(groupLabel)}
                          onClick={row.getToggleExpandedHandler()}
                        >
                          {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                          <span className="hg-group-label">{groupLabel}</span>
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
          aria-label={t.paginationLabel}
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
