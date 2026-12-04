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
import { fetchUiTokens, type TokensFetchParams } from "../api";
import { UI_STRINGS } from "../i18n";
import type { UiLanguage, UiToken, UiTokensResponse } from "../types";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ColumnsIcon,
  SearchIcon,
  SortIcon,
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

const columnHelper = createColumnHelper<typeof features, UiToken>();
const EMPTY_ROWS: UiToken[] = [];

type TokenGroupMode = "none" | "status";

function formatBoardTime(ms: number): { iso: string; hm: string; date: string } {
  const iso = new Date(ms).toISOString();
  return { iso, hm: iso.slice(11, 16), date: `${iso.slice(0, 10)} UTC` };
}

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
  const t = UI_STRINGS[lang];
  const tk = t.tokens;

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "revoked">("all");
  const [groupMode, setGroupMode] = useState<TokenGroupMode>("none");
  const [sorting, setSorting] = useState<SortingState>([{ id: "created_at", desc: true }]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: initial.pagination.pageSize || 25,
  });
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({});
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
          return (
            <div className="hg-cell-share">
              <span className={`hg-token-name${item.revoked_at !== null ? " is-revoked" : ""}`}>
                {item.name}
              </span>
              <div className="hg-share-sub">
                <span className="flap hg-slug-flap">{item.id}</span>
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor((row) => (row.revoked_at === null ? "active" : "revoked"), {
        id: "status",
        header: tk.colStatus,
        size: 170,
        minSize: 120,
        maxSize: 260,
        cell: (info) => {
          const item = info.row.original;
          if (item.revoked_at === null) {
            return <span className="state state-gated">{tk.statusActive}</span>;
          }
          const formatted = formatBoardTime(item.revoked_at);
          return (
            <span className="hg-token-revoked-meta">
              <span className="hg-token-revoked-badge">{tk.statusRevoked}</span>
              <time className="hg-time-date" dateTime={formatted.iso}>
                {formatted.date}
              </time>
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
      columnHelper.accessor("last_used_at", {
        id: "last_used_at",
        header: tk.colLastUsed,
        size: 148,
        minSize: 112,
        maxSize: 220,
        cell: (info) => {
          const val = info.getValue();
          if (val === null) return <span className="hg-by-cell">{tk.never}</span>;
          const formatted = formatBoardTime(val);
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
            <Popover>
              <PopoverTrigger className="hg-btn-danger-ghost" aria-label={tk.revokeNamed(item.name)}>
                {tk.revoke}
              </PopoverTrigger>
              <PopoverContent className="hg-popup hg-revoke-popover" align="end" sideOffset={6}>
                <PopoverTitle className="hg-popover-title">{tk.revokeTitle}</PopoverTitle>
                <PopoverDescription className="hg-popover-desc">
                  {tk.revokeAsk(item.name)}
                </PopoverDescription>
                <form method="post" action={`/tokens/${item.id}/revoke`} className="hg-revoke-form">
                  <Button
                    className="danger"
                    type="submit"
                    data-agent-confirm={tk.revokeAsk(item.name)}
                  >
                    {tk.revokeConfirm}
                  </Button>
                </form>
              </PopoverContent>
            </Popover>
          );
        },
      }),
    ]),
    [tk],
  );

  const table = useTable({
    features,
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
    groupMode !== "none";
  const hasCustomSizing = Object.keys(columnSizing).length > 0;

  const resetAll = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setStatusFilter("all");
    setGroupMode("none");
    setSorting([{ id: "created_at", desc: true }]);
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min(data.filteredTotal, (pagination.pageIndex + 1) * pagination.pageSize);
  const visibleLeafColumns = table.getVisibleLeafColumns();

  const renderGroupHeading = (rawValue: unknown): string => {
    const val = String(rawValue);
    if (val === "active") return tk.statusActive;
    if (val === "revoked") return tk.statusRevoked;
    return val;
  };

  return (
    <div className="hg-board-shell">
      <search className="hg-toolbar">
        <div className="hg-toolbar-primary">
          <label htmlFor="hg-tokens-search" className="hg-sr-only">{tk.searchLabel}</label>
          <InputGroup className="hg-search-group">
            <span className="hg-input-lead" aria-hidden="true">
              <SearchIcon />
            </span>
            <Input
              id="hg-tokens-search"
              type="search"
              placeholder={tk.searchPlaceholder}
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
              items={statusItems}
              value={statusFilter}
              onValueChange={(val) => {
                if (val === "all" || val === "active" || val === "revoked") {
                  setStatusFilter(val);
                  setPagination((p) => ({ ...p, pageIndex: 0 }));
                }
              }}
            >
              <SelectTrigger className="hg-select-trigger" aria-label={tk.statusLabel}>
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

            <Select
              items={groupItems}
              value={groupMode}
              onValueChange={(val) => {
                if (val === "none" || val === "status") {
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

      </search>

      {query.isError ? (
        <div className="notice err hg-query-error" role="alert">
          <p>{tk.loadError}</p>
          <Button type="button" className="hg-btn-secondary" onClick={() => void query.refetch()}>
            {t.retry}
          </Button>
        </div>
      ) : null}

      <div className="hg-board-status" role="status" aria-live="polite">
        <span>{tk.showingRange(rangeStart, rangeEnd, data.filteredTotal)}</span>
        {query.isFetching ? <span className="hg-fetching">{t.loading}</span> : null}
      </div>

      {rowsData.length === 0 ? (
        <section className="board hg-empty-board">
          <div className="empty">
            <h2>{tk.emptyFilteredTitle}</h2>
            <p>{tk.emptyFilteredLead}</p>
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
          aria-labelledby="hg-tokens-caption"
          tabIndex={0}
        >
          <table className="hg-table" style={{ width: `${Math.max(table.getTotalSize(), 680)}px` }}>
            <caption id="hg-tokens-caption" className="hg-sr-only">{tk.boardCaption}</caption>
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
                            aria-valuemax={col.columnDef.maxSize ?? 480}
                            tabIndex={0}
                            onMouseDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            onDoubleClick={() => col.resetSize()}
                            onKeyDown={(e) => {
                              const step = e.shiftKey ? 32 : 16;
                              if (e.key === "ArrowRight") {
                                e.preventDefault();
                                const next = Math.min(col.columnDef.maxSize ?? 480, col.getSize() + step);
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
                  const groupLabel = renderGroupHeading(row.groupingValue);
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
                          <span className="hg-group-count">{tk.groupCount(row.subRows.length)}</span>
                        </button>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr
                    key={row.id}
                    className={`hg-data-row${row.original.revoked_at !== null ? " is-revoked" : ""}`}
                  >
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
          aria-label={tk.paginationLabel}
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
