import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  createColumnHelper,
  useTable,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type ExpandedState,
  type GroupingState,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";
import { useCallback, useMemo, useState } from "react";
import type { ShareVisibility } from "../../share-visibility";
import { fetchUiShares, type SharesFetchParams } from "../api";
import { BOARD_STRINGS } from "../board-i18n";
import type { UiLanguage, UiShare, UiSharesResponse } from "../types";
import {
  boardFeatures,
  formatTagDisplay,
  formatTagFilterParam,
  primaryTagOf,
} from "./board-utils";
import { BoardTimeCell, BoardView, useDebouncedSearch, VisibilityBadge } from "./BoardView";
import { TagFilterBar } from "./TagFilterBar";

const columnHelper = createColumnHelper<typeof boardFeatures, UiShare>();
const EMPTY_ROWS: UiShare[] = [];

type MetricsGroupMode = "none" | "visibility" | "primaryTag" | "activity";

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
  const t = BOARD_STRINGS[lang];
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

  const handleDebouncedSearch = useCallback((next: string) => {
    setDebouncedSearch((prev) => {
      if (prev !== next) {
        setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));
      }
      return next;
    });
  }, []);
  useDebouncedSearch(searchInput, 180, handleDebouncedSearch);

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

  const tagLabelOf = useCallback((param: string) => {
    const eq = param.indexOf("=");
    if (eq === -1) return param;
    return formatTagDisplay(param.slice(0, eq), param.slice(eq + 1));
  }, []);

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

  const grouping: GroupingState = useMemo(
    () => (groupMode === "none" ? [] : [groupMode]),
    [groupMode],
  );

  const toggleTagPill = useCallback((key: string, value: string) => {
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
  }, [t.tagFilterLimit]);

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
            return <VisibilityBadge visibility={vis} label={t.visibility[vis]} />;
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
          cell: (info) => <BoardTimeCell ms={info.getValue()} />,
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
    [t, m, selectedTags, toggleTagPill],
  );

  const table = useTable({
    features: boardFeatures,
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
    groupMode !== "none" ||
    Object.keys(columnSizing).length > 0;

  const resetAll = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setVisibilityFilter("all");
    setSelectedTags([]);
    setTagFilterNotice(null);
    setGroupMode("none");
    setColumnSizing({});
    setSorting([{ id: "updated_at", desc: true }]);
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min(data.filteredTotal, (pagination.pageIndex + 1) * pagination.pageSize);
  const toggleableColumns = table.getAllLeafColumns().filter((col) => col.getCanHide());

  const renderGroupHeading = (colId: string, rawValue: unknown): string => {
    if (colId === "visibility") {
      const vis = String(rawValue) as ShareVisibility;
      return t.visibility[vis] ?? String(rawValue);
    }
    return String(rawValue ?? t.untagged);
  };

  return (
    <BoardView
      t={t}
      searchId="hg-metrics-search"
      searchLabel={m.searchLabel}
      searchPlaceholder={m.searchPlaceholder}
      searchText={searchInput}
      onSearchChange={setSearchInput}
      filterLabel={t.statusLabel}
      filterItems={visibilityItems}
      filterValue={visibilityFilter}
      onFilterChange={(val) => {
        if (val === "all" || val === "private" || val === "restricted" || val === "gated" || val === "public") {
          setVisibilityFilter(val);
          setPagination((p) => ({ ...p, pageIndex: 0 }));
        }
      }}
      groupItems={groupItems}
      groupValue={groupMode}
      onGroupChange={(val) => {
        if (val === "none" || val === "visibility" || val === "primaryTag" || val === "activity") {
          setGroupMode(val);
          setExpanded(true);
        }
      }}
      toggleableColumns={toggleableColumns}
      columnSizing={columnSizing}
      setColumnSizing={setColumnSizing}
      hasActiveFilters={hasActiveFilters}
      onResetAll={resetAll}
      tagFilterSlot={(
        <TagFilterBar
          t={t}
          selectedTags={selectedTags}
          tagOptions={tagItems}
          tagLabelOf={tagLabelOf}
          onTagsChange={(list) => {
            const limited = list.slice(0, 10);
            setTagFilterNotice(list.length > 10 ? t.tagFilterLimit : null);
            setSelectedTags(limited);
            setPagination((p) => ({ ...p, pageIndex: 0 }));
          }}
          errorText={tagFilterNotice}
        />
      )}
      isError={query.isError}
      errorText={m.loadError}
      onRetry={() => void query.refetch()}
      showingRangeText={t.showingRange(rangeStart, rangeEnd, data.filteredTotal)}
      isFetching={query.isFetching}
      rowCount={rowsData.length}
      emptyTitle={m.emptyFilteredTitle}
      emptyLead={m.emptyFilteredLead}
      captionId="hg-metrics-caption"
      captionText={m.boardCaption}
      table={table}
      labelForGroupValue={renderGroupHeading}
      groupCountText={t.groupCount}
      pageSize={pagination.pageSize}
      pageIndex={pagination.pageIndex}
      filteredTotal={data.filteredTotal}
      paginationLabel={m.paginationLabel}
      onPageSizeChange={(size) => setPagination({ pageIndex: 0, pageSize: size })}
      onPageChange={(pageIndex) => setPagination((prev) => ({ ...prev, pageIndex }))}
    />
  );
}
