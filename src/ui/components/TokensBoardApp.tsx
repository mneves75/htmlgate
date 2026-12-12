import { useRequest } from "../use-request";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { UiPopover } from "./PopupPrimitives";
import { fetchUiTokens, type TokensFetchParams } from "../api";
import { BOARD_STRINGS } from "../board-i18n";
import type { UiLanguage, UiToken, UiTokensResponse } from "../types";
import { formatBoardTime, sortParams, type BoardSort } from "./board-utils";
import {
  BoardTimeCell,
  BoardView,
  useDebouncedSearch,
  type BoardColumn,
  type BoardExpanded,
  type ColumnSizing,
} from "./BoardView";

type TokenGroupMode = "none" | "status";

function tokenStatusOf(item: Pick<UiToken, "revoked_at" | "expires_at">, now = Date.now()): "revoked" | "expired" | "active" {
  if (item.revoked_at !== null) return "revoked";
  if (item.expires_at != null && item.expires_at <= now) return "expired";
  return "active";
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
  const [sort, setSort] = useState<BoardSort>({ id: "created_at", desc: true });
  const [pagination, setPagination] = useState({
    pageIndex: 0,
    pageSize: initial.pagination.pageSize || 25,
  });
  const [columnSizing, setColumnSizing] = useState<ColumnSizing>({});
  const [expanded, setExpanded] = useState<BoardExpanded>(true);

  const handleDebouncedSearch = useCallback((next: string) => {
    setDebouncedSearch((prev) => {
      if (prev !== next) {
        setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));
      }
      return next;
    });
  }, []);
  useDebouncedSearch(searchInput, 180, handleDebouncedSearch);

  const sortSpec = useMemo(() => sortParams(sort, "created_at"), [sort]);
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

  const query = useRequest(queryParams, fetchUiTokens, initial);
  const data = query.data;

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

  const columns = useMemo<BoardColumn<UiToken>[]>(
    () => [
      {
        id: "name", header: tk.colName, size: 260, minSize: 160, maxSize: 480, sort: "asc", fixed: true,
        cell: (item) => {
          const inactive = tokenStatusOf(item) !== "active";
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
      },
      {
        id: "status", header: tk.colStatus, size: 170, minSize: 120, maxSize: 260, sort: "asc",
        cell: (item) => {
          const status = tokenStatusOf(item);
          if (status !== "active") {
            const ms = status === "revoked" ? item.revoked_at! : item.expires_at!;
            const formatted = formatBoardTime(ms);
            return (
              <span className="hg-token-revoked-meta">
                <span className="hg-token-revoked-badge">{status === "revoked" ? tk.statusRevoked : tk.statusExpired}</span>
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
      },
      {
        id: "created_at", header: tk.colCreated, size: 148, minSize: 112, maxSize: 220, sort: "desc",
        cell: (item) => <BoardTimeCell ms={item.created_at} />,
      },
      {
        id: "last_used_at", header: tk.colLastUsed, size: 148, minSize: 112, maxSize: 220, sort: "desc",
        cell: (item) => (item.last_used_at === null ? <span className="hg-by-cell">{tk.never}</span> : <BoardTimeCell ms={item.last_used_at} />),
      },
      {
        id: "actions", header: tk.colActions, size: 136, minSize: 108, maxSize: 200, fixed: true,
        cell: (item) => {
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
      },
    ],
    [tk],
  );

  const statusLabel = { active: tk.statusActive, expired: tk.statusExpired, revoked: tk.statusRevoked };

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
    setSort({ id: "created_at", desc: true });
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min(data.filteredTotal, (pagination.pageIndex + 1) * pagination.pageSize);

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
      groupBy={groupMode === "status" ? (item) => statusLabel[tokenStatusOf(item)] : null}
      expanded={expanded}
      setExpanded={setExpanded}
      columns={columns}
      rows={data.tokens}
      rowId={(item) => item.id}
      sort={sort}
      onSortChange={(next) => {
        setSort(next);
        setPagination((p) => ({ ...p, pageIndex: 0 }));
      }}
      columnSizing={columnSizing}
      setColumnSizing={setColumnSizing}
      hasActiveFilters={hasActiveFilters}
      onResetAll={resetAll}
      isError={query.isError}
      errorText={tk.loadError}
      onRetry={query.retry}
      showingRangeText={tk.showingRange(rangeStart, rangeEnd, data.filteredTotal)}
      isFetching={query.isFetching}
      emptyTitle={tk.emptyFilteredTitle}
      emptyLead={tk.emptyFilteredLead}
      captionId="hg-tokens-caption"
      captionText={tk.boardCaption}
      groupCountText={tk.groupCount}
      rowClassName={(row) => (tokenStatusOf(row) !== "active" ? "is-revoked" : "")}
      pageSize={pagination.pageSize}
      pageIndex={pagination.pageIndex}
      filteredTotal={data.filteredTotal}
      paginationLabel={tk.paginationLabel}
      onPageSizeChange={(size) => setPagination({ pageIndex: 0, pageSize: size })}
      onPageChange={(pageIndex) => setPagination((prev) => ({ ...prev, pageIndex }))}
    />
  );
}
