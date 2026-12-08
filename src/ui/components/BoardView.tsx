import type { Column, ColumnSizingState, Header, HeaderGroup, Cell, Row, RowData } from "@tanstack/react-table";
import { useEffect, type Dispatch, type ReactNode, type SetStateAction } from "react";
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
import type { ShareVisibility } from "../../share-visibility";
import type { BoardDict } from "../board-i18n";
import { boardFeatures, formatBoardTime, PAGE_SIZE_ITEMS } from "./board-utils";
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

export function useDebouncedSearch(
  value: string,
  delayMs: number,
  onDebounced: (next: string) => void,
) {
  useEffect(() => {
    const id = window.setTimeout(() => onDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs, onDebounced]);
}

export function BoardTimeCell({ ms }: { ms: number }) {
  const stamp = formatBoardTime(ms);
  return (
    <time className="hg-time-cell" dateTime={stamp.iso}>
      <span className="flap hg-time-flap">{stamp.hm}</span>
      <span className="hg-time-date">{stamp.date}</span>
    </time>
  );
}

export function VisibilityBadge({
  visibility,
  label,
}: {
  visibility: ShareVisibility;
  label: string;
}) {
  return (
    <span className={`state state-${visibility === "public" ? "public" : "gated"}`}>
      {label}
    </span>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

type BoardFeatures = typeof boardFeatures;

interface BoardTableLike<TData extends RowData> {
  getTotalSize: () => number;
  getHeaderGroups: () => HeaderGroup<BoardFeatures, TData>[];
  getRowModel: () => { rows: Row<BoardFeatures, TData>[] };
  getVisibleLeafColumns: () => Column<BoardFeatures, TData>[];
  FlexRender: (props:
    | { header: Header<BoardFeatures, TData, unknown>; cell?: never }
    | { cell: Cell<BoardFeatures, TData, unknown>; header?: never }
  ) => ReactNode;
}

export interface BoardViewProps<TData extends RowData> {
  t: BoardDict;
  searchId: string;
  searchLabel: string;
  searchPlaceholder: string;
  searchText: string;
  onSearchChange: (val: string) => void;
  filterLabel: string;
  filterItems: SelectOption[];
  filterValue: string;
  onFilterChange: (val: string) => void;
  groupItems: SelectOption[];
  groupValue: string;
  onGroupChange: (val: string) => void;
  groupTriggerPrefix?: string;
  toggleableColumns: Column<BoardFeatures, TData>[];
  columnSizing: ColumnSizingState;
  setColumnSizing: Dispatch<SetStateAction<ColumnSizingState>>;
  hasActiveFilters: boolean;
  onResetAll: () => void;
  tagFilterSlot?: ReactNode;
  isError: boolean;
  errorText: string;
  onRetry: () => void;
  showingRangeText: string;
  isFetching: boolean;
  rowCount: number;
  emptyTitle: string;
  emptyLead: string;
  captionId: string;
  captionText: string;
  table: BoardTableLike<TData>;
  labelForGroupValue: (columnId: string, raw: unknown) => string;
  groupCountText: (n: number) => string;
  rowClassName?: (row: TData) => string;
  pageSize: number;
  pageIndex: number;
  filteredTotal: number;
  paginationLabel: string;
  onPageSizeChange: (size: number) => void;
  onPageChange: (pageIndex: number) => void;
}

export function BoardView<TData extends RowData>({
  t,
  searchId,
  searchLabel,
  searchPlaceholder,
  searchText,
  onSearchChange,
  filterLabel,
  filterItems,
  filterValue,
  onFilterChange,
  groupItems,
  groupValue,
  onGroupChange,
  groupTriggerPrefix,
  toggleableColumns,
  columnSizing,
  setColumnSizing,
  hasActiveFilters,
  onResetAll,
  tagFilterSlot,
  isError,
  errorText,
  onRetry,
  showingRangeText,
  isFetching,
  rowCount,
  emptyTitle,
  emptyLead,
  captionId,
  captionText,
  table,
  labelForGroupValue,
  groupCountText,
  rowClassName,
  pageSize,
  pageIndex,
  filteredTotal,
  paginationLabel,
  onPageSizeChange,
  onPageChange,
}: BoardViewProps<TData>) {
  const visibleLeafColumns = table.getVisibleLeafColumns();
  const hasCustomSizing = Object.keys(columnSizing).length > 0;

  return (
    <div className="hg-board-shell">
      <search className="hg-toolbar">
        <div className="hg-toolbar-primary">
          <label htmlFor={searchId} className="lbl">{searchLabel}</label>
          <InputGroup className="hg-search-group">
            <span className="hg-input-lead" aria-hidden="true">
              <SearchIcon />
            </span>
            <Input
              id={searchId}
              type="search"
              maxLength={200}
              value={searchText}
              placeholder={searchPlaceholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              onValueChange={(value) => onSearchChange(value.slice(0, 200))}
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
                items={filterItems}
                value={filterValue}
                onValueChange={(val) => {
                  if (typeof val === "string") onFilterChange(val);
                }}
              >
                <SelectTrigger className="hg-select-trigger" aria-label={filterLabel}>
                  <SelectValue />
                  <ChevronDownIcon />
                </SelectTrigger>
                <SelectContent className="hg-popup" sideOffset={6}>
                  {filterItems.map((item) => (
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
                value={groupValue}
                onValueChange={(val) => {
                  if (typeof val === "string") onGroupChange(val);
                }}
              >
                <SelectTrigger className="hg-select-trigger" aria-label={t.groupByLabel}>
                  {groupTriggerPrefix ? <span className="hg-trigger-prefix">{groupTriggerPrefix}</span> : null}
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
                {hasCustomSizing ? (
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

            <Button type="button" className="hg-btn-ghost" disabled={!hasActiveFilters} onClick={onResetAll}>
              {t.resetView}
            </Button>
          </div>
        </div>

        {tagFilterSlot}
      </search>

      {isError ? (
        <div className="notice err hg-query-error" role="alert">
          <p>{errorText}</p>
          <Button type="button" className="hg-btn-secondary" onClick={onRetry}>
            {t.retry}
          </Button>
        </div>
      ) : null}

      <div className="hg-board-status" role="status" aria-live="polite">
        <span>{showingRangeText}</span>
        {isFetching ? <span className="hg-fetching">{t.loading}</span> : null}
      </div>

      {rowCount === 0 ? (
        <section className="board hg-empty-board">
          <div className="empty">
            <h2>{emptyTitle}</h2>
            <p>{emptyLead}</p>
            {hasActiveFilters ? (
              <div>
                <Button type="button" className="button" onClick={onResetAll}>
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
          aria-labelledby={captionId}
          tabIndex={0}
        >
          <table
            className="hg-table"
            style={{ width: `${Math.max(table.getTotalSize(), 680)}px` }}
          >
            <caption id={captionId} className="lbl">
              {captionText}
            </caption>
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => {
                    const col = header.column;
                    const canSort = col.getCanSort();
                    const sorted = col.getIsSorted();
                    const canResize = col.getCanResize();
                    const colName = typeof col.columnDef.header === "string"
                      ? col.columnDef.header
                      : col.id;
                    const minW = col.columnDef.minSize ?? 64;
                    const maxW = col.columnDef.maxSize ?? 640;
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
                            aria-label={t.resizeColumn(colName)}
                            aria-valuenow={Math.round(header.getSize())}
                            aria-valuemin={minW}
                            aria-valuemax={maxW}
                            tabIndex={0}
                            className={`hg-resizer${col.getIsResizing() ? " is-resizing" : ""}`}
                            onMouseDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            onDoubleClick={() => col.resetSize()}
                            onKeyDown={(e) => {
                              const current = header.getSize();
                              const step = e.shiftKey ? 32 : 20;
                              if (e.key === "ArrowRight") {
                                e.preventDefault();
                                setColumnSizing((prev) => ({ ...prev, [col.id]: Math.min(maxW, current + step) }));
                              } else if (e.key === "ArrowLeft") {
                                e.preventDefault();
                                setColumnSizing((prev) => ({ ...prev, [col.id]: Math.max(minW, current - step) }));
                              } else if (e.key === "Home") {
                                e.preventDefault();
                                col.resetSize();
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
                          {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                          <span className="hg-group-label">{groupLabel}</span>
                          <span className="hg-group-count">{groupCountText(row.subRows.length)}</span>
                        </button>
                      </td>
                    </tr>
                  );
                }

                const extraCls = rowClassName ? rowClassName(row.original) : "";
                return (
                  <tr key={row.id} className={`hg-data-row${extraCls ? ` ${extraCls}` : ""}`}>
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
            items={PAGE_SIZE_ITEMS}
            value={String(pageSize)}
            onValueChange={(val) => {
              const size = Number(val);
              if (Number.isFinite(size) && size > 0) onPageSizeChange(size);
            }}
          >
            <SelectTrigger className="hg-select-trigger hg-size-trigger" aria-label={t.rowsPerPage}>
              <SelectValue />
              <ChevronDownIcon />
            </SelectTrigger>
            <SelectContent className="hg-popup" sideOffset={6}>
              {PAGE_SIZE_ITEMS.map((item) => (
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
          aria-label={paginationLabel}
          total={Math.max(1, filteredTotal)}
          pageSize={pageSize}
          page={pageIndex + 1}
          onPageChange={(nextPage) => onPageChange(Math.max(0, nextPage - 1))}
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
