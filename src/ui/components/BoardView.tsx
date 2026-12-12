import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Button } from "@ui-sdk/react/button";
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
import { UiPopover, UiSelect } from "./PopupPrimitives";
import type { ShareVisibility } from "../../share-visibility";
import type { BoardDict } from "../board-i18n";
import { formatBoardTime, PAGE_SIZE_ITEMS, type BoardSort } from "./board-utils";
import {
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

/** One board column. Rows arrive sorted and paginated from the server. */
export interface BoardColumn<T> {
  id: string;
  header: string;
  size: number;
  minSize: number;
  maxSize: number;
  /** Direction of the first click; omit for an unsortable column. */
  sort?: "asc" | "desc";
  /** Always shown and left out of the Columns menu. */
  fixed?: boolean;
  cell: (row: T) => ReactNode;
}

/** `true` opens every group; otherwise only the group ids mapped to true are open. */
export type BoardExpanded = true | Record<string, boolean>;
export type ColumnSizing = Record<string, number>;

export interface BoardViewProps<T> {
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
  /** The group mode; while `groupBy` is set it is also the grouped column id. */
  groupValue: string;
  onGroupChange: (val: string) => void;
  groupTriggerPrefix?: string;
  /** Group label of a row, or null when the board is not grouped. */
  groupBy: ((row: T) => string) | null;
  expanded: BoardExpanded;
  setExpanded: Dispatch<SetStateAction<BoardExpanded>>;
  columns: BoardColumn<T>[];
  rows: T[];
  rowId: (row: T) => string;
  sort: BoardSort;
  onSortChange: (next: BoardSort) => void;
  columnSizing: ColumnSizing;
  setColumnSizing: Dispatch<SetStateAction<ColumnSizing>>;
  hasActiveFilters: boolean;
  onResetAll: () => void;
  tagFilterSlot?: ReactNode;
  isError: boolean;
  errorText: string;
  onRetry: () => void;
  showingRangeText: string;
  isFetching: boolean;
  emptyTitle: string;
  emptyLead: string;
  captionId: string;
  captionText: string;
  groupCountText: (n: number) => string;
  rowClassName?: (row: T) => string;
  pageSize: number;
  pageIndex: number;
  filteredTotal: number;
  paginationLabel: string;
  onPageSizeChange: (size: number) => void;
  onPageChange: (pageIndex: number) => void;
}

export function BoardView<T>({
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
  groupBy,
  expanded,
  setExpanded,
  columns,
  rows,
  rowId,
  sort,
  onSortChange,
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
  emptyTitle,
  emptyLead,
  captionId,
  captionText,
  groupCountText,
  rowClassName,
  pageSize,
  pageIndex,
  filteredTotal,
  paginationLabel,
  onPageSizeChange,
  onPageChange,
}: BoardViewProps<T>) {
  const [visibility, setVisibility] = useState<Record<string, boolean>>({});
  const [drag, setDrag] = useState<{ column: string; pointer: number; origin: number } | null>(null);
  const hasCustomSizing = Object.keys(columnSizing).length > 0;
  const grouped = groupBy ? groupValue : null;
  // The grouped column moves first and stays blank on data rows.
  const ordered = grouped
    ? [...columns.filter((col) => col.id === grouped), ...columns.filter((col) => col.id !== grouped)]
    : columns;
  const visible = ordered.filter((col) => visibility[col.id] ?? true);
  const sizeOf = (col: BoardColumn<T>) =>
    Math.min(Math.max(col.minSize, columnSizing[col.id] ?? col.size), col.maxSize);
  const resetSize = (id: string) =>
    setColumnSizing((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

  const resize = (col: BoardColumn<T>, width: number) =>
    setColumnSizing(prev => ({ ...prev, [col.id]: Math.min(col.maxSize, Math.max(col.minSize, width)) }));

  const groups = new Map<string, T[]>();
  if (groupBy) {
    for (const row of rows) {
      const label = groupBy(row);
      const list = groups.get(label);
      if (list) list.push(row);
      else groups.set(label, [row]);
    }
  }
  const toggleGroup = (id: string, open: boolean) =>
    setExpanded((prev) => {
      const next: Record<string, boolean> = {};
      if (prev === true) for (const label of groups.keys()) next[`${grouped}:${label}`] = true;
      else Object.assign(next, prev);
      if (open) delete next[id];
      else next[id] = true;
      return next;
    });

  const renderRow = (row: T) => {
    const extraCls = rowClassName ? rowClassName(row) : "";
    return (
      <tr key={rowId(row)} className={`hg-data-row${extraCls ? ` ${extraCls}` : ""}`}>
        {visible.map((col) => (
          <td
            key={col.id}
            style={{ width: `${sizeOf(col)}px` }}
            className={`hg-td hg-col-${col.id}`}
            data-label={col.header}
          >
            {col.id === grouped ? null : col.cell(row)}
          </td>
        ))}
      </tr>
    );
  };

  const body: ReactNode[] = [];
  if (groupBy) {
    for (const [label, list] of groups) {
      const id = `${grouped}:${label}`;
      const isExpanded = expanded === true || expanded[id] === true;
      body.push(
        <tr key={id} className="hg-group-row">
          <td colSpan={visible.length}>
            <button
              type="button"
              className="hg-group-toggle"
              aria-expanded={isExpanded}
              aria-label={t.expandGroup(label)}
              onClick={() => toggleGroup(id, isExpanded)}
            >
              {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
              <span className="hg-group-label">{label}</span>
              <span className="hg-group-count">{groupCountText(list.length)}</span>
            </button>
          </td>
        </tr>,
      );
      if (isExpanded) for (const row of list) body.push(renderRow(row));
    }
  } else {
    for (const row of rows) body.push(renderRow(row));
  }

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
            <UiSelect
              items={filterItems}
              value={filterValue}
              ariaLabel={filterLabel}
              onValueChange={onFilterChange}
            />

            <UiSelect
              items={groupItems}
              value={groupValue}
              ariaLabel={t.groupByLabel}
              triggerPrefix={groupTriggerPrefix}
              onValueChange={onGroupChange}
            />

            <UiPopover
              triggerClassName="hg-select-trigger hg-columns-btn"
              triggerContent={(
                <>
                  <ColumnsIcon />
                  <span>{t.columnsButton}</span>
                </>
              )}
              contentClassName="hg-popup hg-columns-popup"
              title={t.columnsTitle}
              description={t.columnsDesc}
              align="end"
            >
              <div className="hg-col-checks">
                {ordered.filter((col) => !col.fixed).map((col) => (
                  <label key={col.id} className="hg-check-row">
                    <input
                      type="checkbox"
                      className="hg-checkbox"
                      checked={visibility[col.id] ?? true}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setVisibility(prev => ({ ...prev, [col.id]: checked }));
                      }}
                    />
                    <span>{col.header}</span>
                  </label>
                ))}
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
            </UiPopover>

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

      <div className="hg-pager">
        <div className="hg-pager-size">
          <span className="hg-pager-label">{t.rowsPerPage}</span>
          <UiSelect
            items={PAGE_SIZE_ITEMS}
            value={String(pageSize)}
            ariaLabel={t.rowsPerPage}
            triggerClassName="hg-select-trigger hg-size-trigger"
            onValueChange={(val) => {
              const size = Number(val);
              if (Number.isFinite(size) && size > 0) onPageSizeChange(size);
            }}
          />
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

      {rows.length === 0 ? (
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
            style={{ width: `${Math.max(visible.reduce((sum, col) => sum + sizeOf(col), 0), 680)}px` }}
          >
            <caption id={captionId} className="lbl">
              {captionText}
            </caption>
            <thead>
              <tr>
                {visible.map((col) => {
                  const size = sizeOf(col);
                  const sorted = sort?.id === col.id ? (sort.desc ? "desc" : "asc") : false;
                  return (
                    <th
                      key={col.id}
                      scope="col"
                      style={{ width: `${size}px` }}
                      aria-sort={
                        sorted === "asc"
                          ? "ascending"
                          : sorted === "desc"
                            ? "descending"
                            : undefined
                      }
                      className={`hg-th hg-col-${col.id}${col.sort ? " is-sortable" : ""}`}
                    >
                      {col.sort ? (
                        <button
                          type="button"
                          className="hg-sort-btn"
                          // Cycle through both directions, then restore the server default.
                          onClick={() => onSortChange(
                            !sorted
                              ? { id: col.id, desc: col.sort === "desc" }
                              : sorted !== col.sort
                                ? null
                                : { id: col.id, desc: sorted === "asc" },
                          )}
                        >
                          <span>{col.header}</span>
                          <SortIcon dir={sorted} />
                        </button>
                      ) : (
                        <span className="hg-th-plain">{col.header}</span>
                      )}
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t.resizeColumn(col.header)}
                        aria-valuenow={Math.round(size)}
                        aria-valuemin={col.minSize}
                        aria-valuemax={col.maxSize}
                        tabIndex={0}
                        className={`hg-resizer${drag?.column === col.id ? " is-resizing" : ""}`}
                        onPointerDown={(event) => {
                          if (!event.isPrimary || event.button !== 0) return;
                          event.currentTarget.setPointerCapture(event.pointerId);
                          setDrag({ column: col.id, pointer: event.pointerId, origin: event.clientX - size });
                        }}
                        onPointerMove={(event) => {
                          if (drag?.pointer === event.pointerId && drag.column === col.id) resize(col, event.clientX - drag.origin);
                        }}
                        onLostPointerCapture={() => setDrag(null)}
                        onDoubleClick={() => resetSize(col.id)}
                        onKeyDown={(e) => {
                          const step = e.shiftKey ? 32 : 20;
                          if (e.key === "ArrowRight") {
                            e.preventDefault();
                            resize(col, size + step);
                          } else if (e.key === "ArrowLeft") {
                            e.preventDefault();
                            resize(col, size - step);
                          } else if (e.key === "Home") {
                            e.preventDefault();
                            resetSize(col.id);
                          }
                        }}
                      />
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>{body}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
