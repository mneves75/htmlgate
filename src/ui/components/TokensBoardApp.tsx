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
import { Button } from "@ui-sdk/react/button";
import { UiPopover } from "./PopupPrimitives";
import { fetchUiTokens, type TokensFetchParams } from "../api";
import { BOARD_STRINGS } from "../board-i18n";
import type { UiLanguage, UiToken, UiTokensResponse } from "../types";
import { boardFeatures, formatBoardTime } from "./board-utils";
import { BoardTimeCell, BoardView, useDebouncedSearch } from "./BoardView";

const columnHelper = createColumnHelper<typeof boardFeatures, UiToken>();
const EMPTY_ROWS: UiToken[] = [];

type TokenGroupMode = "none" | "status";

function mapSortColumn(sorting: SortingState): { sortBy: string; sortDir: "asc" | "desc" } {
  const first = sorting[0];
  if (!first) return { sortBy: "created_at", sortDir: "desc" };
  const dir = first.desc ? "desc" : "asc";
  if (first.id === "name" || first.id === "status" || first.id === "created_at" || first.id === "last_used_at") {
    return { sortBy: first.id, sortDir: dir };
  }
  return { sortBy: "created_at", sortDir: dir };
}

interface TokensBoardAppProps {
  lang: UiLanguage;
  initial: UiTokensResponse;
}

export function TokensBoardApp({ lang, initial }: TokensBoardAppProps) {
  const t = BOARD_STRINGS[lang];
  const tk = t.tokens;

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "revoked" | "expired">("all");
  const [groupMode, setGroupMode] = useState<TokenGroupMode>("none");
  const [sorting, setSorting] = useState<SortingState>([{ id: "created_at", desc: true }]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: initial.pagination.pageSize || 25,
  });
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({});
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
  const queryParams: TokensFetchParams = useMemo(
    () => ({
      page: pagination.pageIndex + 1,
      pageSize: pagination.pageSize,
      q: debouncedSearch,
      status: statusFilter,
      sortBy: sortSpec.sortBy,
      sortDir: sortSpec.sortDir,
    }),
    [pagination.pageIndex, pagination.pageSize, debouncedSearch, statusFilter, sortSpec],
  );

  const isInitialQuery =
    queryParams.page === 1 &&
    queryParams.pageSize === initial.pagination.pageSize &&
    queryParams.q.trim() === "" &&
    queryParams.status === "all" &&
    queryParams.sortBy === "created_at" &&
    queryParams.sortDir === "desc";

  const query = useQuery({
    queryKey: ["ui-tokens", queryParams],
    queryFn: () => fetchUiTokens(queryParams),
    placeholderData: keepPreviousData,
    initialData: isInitialQuery ? initial : undefined,
    staleTime: 15_000,
  });

  const data = query.data ?? initial;
  const rowsData = data.tokens.length > 0 ? data.tokens : EMPTY_ROWS;

  const statusItems = useMemo(
    () => [
      { value: "all", label: tk.statusAll },
      { value: "active", label: tk.statusActive },
      { value: "expired", label: tk.statusExpired },
      { value: "revoked", label: tk.statusRevoked },
    ],
    [tk],
  );

  const groupItems = useMemo(
    () => [
      { value: "none", label: t.groupNone },
      { value: "status", label: tk.groupStatus },
    ],
    [t, tk],
  );

  const grouping: GroupingState = useMemo(
    () => (groupMode === "none" ? [] : [groupMode]),
    [groupMode],
  );

  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.accessor("name", {
          id: "name",
          header: tk.colName,
          size: 260,
          minSize: 160,
          maxSize: 480,
          enableHiding: false,
          cell: (info) => {
            const item = info.row.original;
            const expired = item.revoked_at === null && item.expires_at != null && item.expires_at <= Date.now();
            const inactive = item.revoked_at !== null || expired;
            const roleText = item.role === "publisher" ? tk.rolePublisher : item.role === "slug_writer" ? tk.roleSlugWriter : tk.roleFull;
            return (
              <div className="hg-cell-share">
                <span className={`hg-token-name${inactive ? " is-revoked" : ""}`}>
                  {item.name}
                </span>
                <div className="hg-share-sub">
                  <span className="flap hg-slug-flap">{item.id}</span>
                  <span className="hg-token-scope-pill">{roleText}{item.share_slug ? ` · ${item.share_slug}` : ""}{item.attenuatable ? ` · ${tk.attenuatableBadge}` : ""}</span>
                </div>
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => {
          if (row.revoked_at !== null) return "revoked";
          if (row.expires_at != null && row.expires_at <= Date.now()) return "expired";
          return "active";
        }, {
          id: "status",
          header: tk.colStatus,
          size: 170,
          minSize: 120,
          maxSize: 260,
          cell: (info) => {
            const item = info.row.original;
            if (item.revoked_at !== null) {
              const formatted = formatBoardTime(item.revoked_at);
              return (
                <span className="hg-token-revoked-meta">
                  <span className="hg-token-revoked-badge">{tk.statusRevoked}</span>
                  <time className="hg-time-date" dateTime={formatted.iso}>
                    {formatted.date}
                  </time>
                </span>
              );
            }
            if (item.expires_at != null && item.expires_at <= Date.now()) {
              const formatted = formatBoardTime(item.expires_at);
              return (
                <span className="hg-token-revoked-meta">
                  <span className="hg-token-revoked-badge">{tk.statusExpired}</span>
                  <time className="hg-time-date" dateTime={formatted.iso}>
                    {formatted.date}
                  </time>
                </span>
              );
            }
            const expFormatted = item.expires_at != null ? formatBoardTime(item.expires_at) : null;
            return (
              <span className="hg-token-revoked-meta">
                <span className="state state-gated">{tk.statusActive}</span>
                {expFormatted ? (
                  <time className="hg-time-date" dateTime={expFormatted.iso}>
                    {expFormatted.date}
                  </time>
                ) : null}
              </span>
            );
          },
        }),
        columnHelper.accessor("created_at", {
          id: "created_at",
          header: tk.colCreated,
          size: 148,
          minSize: 112,
          maxSize: 220,
          cell: (info) => <BoardTimeCell ms={info.getValue()} />,
        }),
        columnHelper.accessor("last_used_at", {
          id: "last_used_at",
          header: tk.colLastUsed,
          size: 148,
          minSize: 112,
          maxSize: 220,
          cell: (info) => {
            const val = info.getValue();
            if (val === null) return <span className="hg-by-cell">{tk.never}</span>;
            return <BoardTimeCell ms={val} />;
          },
        }),
        columnHelper.display({
          id: "actions",
          header: tk.colActions,
          size: 136,
          minSize: 108,
          maxSize: 200,
          enableSorting: false,
          enableHiding: false,
          cell: (info) => {
            const item = info.row.original;
            if (item.revoked_at !== null) return <span className="hg-by-cell">—</span>;
            return (
              <UiPopover
                triggerClassName="hg-btn-danger-ghost"
                triggerAriaLabel={tk.revokeNamed(item.name)}
                triggerContent={tk.revoke}
                contentClassName="hg-popup hg-revoke-popover"
                title={tk.revokeTitle}
                description={tk.revokeAsk(item.name)}
                align="end"
              >
                <form method="post" action={`/tokens/${item.id}/revoke`} className="hg-revoke-form">
                  <Button
                    className="danger"
                    type="submit"
                    data-agent-confirm={tk.revokeAsk(item.name)}
                  >
                    {tk.revokeConfirm}
                  </Button>
                </form>
              </UiPopover>
            );
          },
        }),
      ]),
    [tk],
  );

  const table = useTable({
    features: boardFeatures,
    data: rowsData,
    columns,
    getRowId: (row) => row.id,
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
    statusFilter !== "all" ||
    groupMode !== "none" ||
    Object.keys(columnSizing).length > 0;

  const resetAll = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setStatusFilter("all");
    setGroupMode("none");
    setColumnSizing({});
    setSorting([{ id: "created_at", desc: true }]);
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min(data.filteredTotal, (pagination.pageIndex + 1) * pagination.pageSize);
  const toggleableColumns = table.getAllLeafColumns().filter((col) => col.getCanHide());

  const renderGroupHeading = (_colId: string, rawValue: unknown): string => {
    const val = String(rawValue);
    if (val === "active") return tk.statusActive;
    if (val === "expired") return tk.statusExpired;
    if (val === "revoked") return tk.statusRevoked;
    return val;
  };

  return (
    <BoardView
      t={t}
      searchId="hg-tokens-search"
      searchLabel={tk.searchLabel}
      searchPlaceholder={tk.searchPlaceholder}
      searchText={searchInput}
      onSearchChange={setSearchInput}
      filterLabel={tk.statusLabel}
      filterItems={statusItems}
      filterValue={statusFilter}
      onFilterChange={(val) => {
        if (val === "all" || val === "active" || val === "revoked" || val === "expired") {
          setStatusFilter(val);
          setPagination((p) => ({ ...p, pageIndex: 0 }));
        }
      }}
      groupItems={groupItems}
      groupValue={groupMode}
      onGroupChange={(val) => {
        if (val === "none" || val === "status") {
          setGroupMode(val);
          setExpanded(true);
        }
      }}
      toggleableColumns={toggleableColumns}
      columnSizing={columnSizing}
      setColumnSizing={setColumnSizing}
      hasActiveFilters={hasActiveFilters}
      onResetAll={resetAll}
      isError={query.isError}
      errorText={tk.loadError}
      onRetry={() => void query.refetch()}
      showingRangeText={tk.showingRange(rangeStart, rangeEnd, data.filteredTotal)}
      isFetching={query.isFetching}
      rowCount={rowsData.length}
      emptyTitle={tk.emptyFilteredTitle}
      emptyLead={tk.emptyFilteredLead}
      captionId="hg-tokens-caption"
      captionText={tk.boardCaption}
      table={table}
      labelForGroupValue={renderGroupHeading}
      groupCountText={tk.groupCount}
      rowClassName={(row) => (row.revoked_at !== null || (row.expires_at != null && row.expires_at <= Date.now()) ? "is-revoked" : "")}
      pageSize={pagination.pageSize}
      pageIndex={pagination.pageIndex}
      filteredTotal={data.filteredTotal}
      paginationLabel={tk.paginationLabel}
      onPageSizeChange={(size) => setPagination({ pageIndex: 0, pageSize: size })}
      onPageChange={(pageIndex) => setPagination((prev) => ({ ...prev, pageIndex }))}
    />
  );
}
