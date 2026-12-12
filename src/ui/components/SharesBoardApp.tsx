import { useRequest } from "../use-request";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ShareVisibility } from "../../share-visibility";
import { fetchUiShares, type SharesFetchParams } from "../api";
import { BOARD_STRINGS } from "../board-i18n";
import type { UiLanguage, UiShare, UiSharesResponse } from "../types";
import {
  formatTagDisplay,
  formatTagFilterParam,
  primaryTagOf,
  sortParams,
  type BoardSort,
} from "./board-utils";
import {
  BoardTimeCell,
  BoardView,
  useDebouncedSearch,
  VisibilityBadge,
  type BoardColumn,
  type BoardExpanded,
  type ColumnSizing,
} from "./BoardView";
import { TagFilterBar } from "./TagFilterBar";

type GroupMode = "none" | "visibility" | "primaryTag" | "changed_by_name";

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
  const [sort, setSort] = useState<BoardSort>({ id: "updated_at", desc: true });
  const [pagination, setPagination] = useState({
    pageIndex: Math.max(0, initial.pagination.page - 1),
    pageSize: initial.pagination.pageSize,
  });
  const [columnSizing, setColumnSizing] = useState<ColumnSizing>({});
  const [expanded, setExpanded] = useState<BoardExpanded>(true);

  const handleDebouncedSearch = useCallback((next: string) => {
    setDebouncedSearch(next);
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  }, []);
  useDebouncedSearch(searchText, 160, handleDebouncedSearch);

  const { sortBy, sortDir } = useMemo(() => sortParams(sort, "updated_at"), [sort]);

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

  const [tagLimitHit, setTagLimitHit] = useState(false);
  const query = useRequest(fetchParams, fetchUiShares, initial);
  const data = query.data;

  useEffect(() => {
    const maxIndex = Math.max(0, data.pagination.totalPages - 1);
    if (pagination.pageIndex > maxIndex) {
      setPagination((prev) => ({ ...prev, pageIndex: maxIndex }));
    }
  }, [data.pagination.totalPages, pagination.pageIndex]);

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

  const columns = useMemo<BoardColumn<UiShare>[]>(
    () => [
      {
        id: "visibility", header: t.colStatus, size: 124, minSize: 96, maxSize: 220, sort: "asc",
        cell: (share) => <VisibilityBadge visibility={share.visibility} label={t.visibility[share.visibility]} />,
      },
      {
        id: "title", header: t.colShare, size: 460, minSize: 180, maxSize: 640, sort: "asc", fixed: true,
        cell: (share) => {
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
      },
      {
        id: "latest_version", header: t.colVersion, size: 86, minSize: 70, maxSize: 150, sort: "desc",
        cell: (share) => <span className="flap hg-ver-flap">v{share.latest_version}</span>,
      },
      {
        id: "views_recent", header: t.colViews, size: 92, minSize: 72, maxSize: 160, sort: "desc",
        cell: (share) => <span className="hg-views-num">{share.views_recent}</span>,
      },
      {
        id: "updated_at", header: t.colUpdated, size: 164, minSize: 130, maxSize: 260, sort: "desc",
        cell: (share) => <BoardTimeCell ms={share.updated_at} />,
      },
      {
        id: "changed_by_name", header: t.colBy, size: 132, minSize: 96, maxSize: 260,
        cell: (share) => <span className="hg-by-cell">{share.changed_by_name ?? ""}</span>,
      },
    ],
    [t, selectedTags, toggleTagFilter],
  );

  const groupBy =
    groupMode === "visibility"
      ? (share: UiShare) => t.visibility[share.visibility]
      : groupMode === "primaryTag"
        ? (share: UiShare) => primaryTagOf(share.tags, t.untagged)
        : groupMode === "changed_by_name"
          ? (share: UiShare) => share.changed_by_name ?? t.unknownPublisher
          : null;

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
    setSort({ id: "updated_at", desc: true });
    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min((pagination.pageIndex + 1) * pagination.pageSize, data.filteredTotal);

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
      groupBy={groupBy}
      expanded={expanded}
      setExpanded={setExpanded}
      columns={columns}
      rows={data.shares}
      rowId={(share) => share.slug}
      sort={sort}
      onSortChange={(next) => {
        setSort(next);
        setPagination((prev) => ({ ...prev, pageIndex: 0 }));
      }}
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
      onRetry={query.retry}
      showingRangeText={t.showingRange(rangeStart, rangeEnd, data.filteredTotal)}
      isFetching={query.isFetching}
      emptyTitle={t.emptyFilteredTitle}
      emptyLead={t.emptyFilteredLead}
      captionId="hg-shares-caption"
      captionText={t.boardCaption}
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
