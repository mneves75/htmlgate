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
import { useCallback, useEffect, useMemo, useState } from "react";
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

type GroupMode = "none" | "visibility" | "primaryTag" | "changed_by_name";

function mapSortColumn(sorting: SortingState): { sortBy: string; sortDir: "asc" | "desc" } {
  const first = sorting[0];
  if (!first) return { sortBy: "updated_at", sortDir: "desc" };
  const dir = first.desc ? "desc" : "asc";
  if (
    first.id === "visibility" ||
    first.id === "title" ||
    first.id === "latest_version" ||
    first.id === "views_recent"
  ) {
    return { sortBy: first.id, sortDir: dir };
  }
  return { sortBy: "updated_at", sortDir: dir };
}

interface SharesBoardAppProps {
  lang: UiLanguage;
  initial: UiSharesResponse;
}

export function SharesBoardApp({ lang, initial }: SharesBoardAppProps) {
  const t = BOARD_STRINGS[lang];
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

  const handleDebouncedSearch = useCallback((next: string) => {
    setDebouncedSearch(next);
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  }, []);
  useDebouncedSearch(searchText, 160, handleDebouncedSearch);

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

  const toggleTagFilter = useCallback((param: string) => {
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
  }, []);

  const tagOptions = useMemo(
    () =>
      data.allTags.map((facet) => ({
        value: formatTagFilterParam(facet.key, facet.value),
        label: formatTagDisplay(facet.key, facet.value),
        count: facet.count,
      })),
    [data.allTags],
  );

  const tagLabelOf = useCallback((param: string) => {
    const eq = param.indexOf("=");
    if (eq === -1) return param;
    return formatTagDisplay(param.slice(0, eq), param.slice(eq + 1));
  }, []);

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
            return <VisibilityBadge visibility={vis} label={t.visibility[vis]} />;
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
          cell: (info) => <BoardTimeCell ms={info.getValue()} />,
        }),
        columnHelper.accessor((row) => row.changed_by_name ?? t.unknownPublisher, {
          id: "changed_by_name",
          header: t.colBy,
          size: 132,
          minSize: 96,
          maxSize: 260,
          enableSorting: false,
          enableGrouping: true,
          cell: (info) => <span className="hg-by-cell">{info.row.original.changed_by_name ?? ""}</span>,
        }),
      ]),
    [t, selectedTags, toggleTagFilter],
  );

  const table = useTable({
    features: boardFeatures,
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
    onPaginationChange: setPagination,
    onExpandedChange: setExpanded,
    onColumnSizingChange: setColumnSizing,
    onColumnVisibilityChange: setColumnVisibility,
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
    setTagLimitHit(false);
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

  const labelForGroupValue = (columnId: string, raw: unknown): string => {
    if (columnId === "visibility" && typeof raw === "string" && raw in t.visibility) {
      return t.visibility[raw as ShareVisibility];
    }
    return String(raw ?? "");
  };

  return (
    <BoardView
      t={t}
      searchId="hg-shares-search"
      searchLabel={t.searchLabel}
      searchPlaceholder={t.searchPlaceholder}
      searchText={searchText}
      onSearchChange={setSearchText}
      filterLabel={t.statusLabel}
      filterItems={statusItems}
      filterValue={visibilityFilter}
      onFilterChange={(val) => {
        if (val === "all" || val === "private" || val === "restricted" || val === "gated" || val === "public") {
          setVisibilityFilter(val);
          setPagination((prev) => ({ ...prev, pageIndex: 0 }));
        }
      }}
      groupItems={groupItems}
      groupValue={groupMode}
      onGroupChange={(val) => {
        if (val === "none" || val === "visibility" || val === "primaryTag" || val === "changed_by_name") {
          setGroupMode(val);
          setExpanded(true);
        }
      }}
      groupTriggerPrefix={`${t.groupByLabel}:`}
      toggleableColumns={toggleableColumns}
      columnSizing={columnSizing}
      setColumnSizing={setColumnSizing}
      hasActiveFilters={hasActiveFilters}
      onResetAll={resetAll}
      tagFilterSlot={(
        <TagFilterBar
          t={t}
          selectedTags={selectedTags}
          tagOptions={tagOptions}
          tagLabelOf={tagLabelOf}
          onTagsChange={(list) => {
            if (list.length > 10) {
              setTagLimitHit(true);
              setSelectedTags(list.slice(0, 10));
            } else {
              setTagLimitHit(false);
              setSelectedTags(list);
            }
            setPagination((prev) => ({ ...prev, pageIndex: 0 }));
          }}
          errorText={tagLimitHit ? t.tagFilterLimit : null}
        />
      )}
      isError={query.isError}
      errorText={t.loadError}
      onRetry={() => void query.refetch()}
      showingRangeText={t.showingRange(rangeStart, rangeEnd, data.filteredTotal)}
      isFetching={query.isFetching}
      rowCount={rows.length}
      emptyTitle={t.emptyFilteredTitle}
      emptyLead={t.emptyFilteredLead}
      captionId="hg-shares-caption"
      captionText={t.boardCaption}
      table={table}
      labelForGroupValue={labelForGroupValue}
      groupCountText={t.groupCount}
      pageSize={pagination.pageSize}
      pageIndex={pagination.pageIndex}
      filteredTotal={data.filteredTotal}
      paginationLabel={t.paginationLabel}
      onPageSizeChange={(size) => setPagination({ pageIndex: 0, pageSize: size })}
      onPageChange={(pageIndex) => setPagination((prev) => ({ ...prev, pageIndex }))}
    />
  );
}
