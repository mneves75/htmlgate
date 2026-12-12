import { useRequest } from "../use-request";
import { useCallback, useMemo, useState } from "react";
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

type MetricsGroupMode = "none" | "visibility" | "primaryTag" | "activity";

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
  const [sort, setSort] = useState<BoardSort>({ id: "updated_at", desc: true });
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

  const sortSpec = useMemo(() => sortParams(sort, "updated_at"), [sort]);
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

  const query = useRequest(queryParams, fetchUiShares, initial);
  const data = query.data;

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

  const columns = useMemo<BoardColumn<UiShare>[]>(
    () => [
      {
        id: "title", header: t.colShare, size: 270, minSize: 180, maxSize: 520, sort: "asc", fixed: true,
        cell: (s) => (
          <div className="hg-cell-share">
            <a className="hg-share-title" href={`/s/${s.slug}`}>
              {s.title}
            </a>
            <div className="hg-share-sub">
              <span className="flap hg-slug-flap">{s.slug}</span>
            </div>
          </div>
        ),
      },
      {
        id: "visibility", header: t.colStatus, size: 118, minSize: 96, maxSize: 180, sort: "asc",
        cell: (s) => <VisibilityBadge visibility={s.visibility} label={t.visibility[s.visibility]} />,
      },
      {
        id: "tags", header: t.colTags, size: 200, minSize: 120, maxSize: 380,
        cell: (s) => {
          const entries = Object.entries(s.tags);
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
      },
      {
        id: "views_recent", header: t.colViews, size: 108, minSize: 88, maxSize: 160, sort: "desc",
        cell: (s) => <span className={`hg-views-num${s.views_recent === 0 ? " hg-zero" : ""}`}>{s.views_recent}</span>,
      },
      {
        id: "views_total", header: t.colTotalViews, size: 108, minSize: 88, maxSize: 160, sort: "desc",
        cell: (s) => <span className={`hg-views-num${s.views_total === 0 ? " hg-zero" : ""}`}>{s.views_total}</span>,
      },
      {
        id: "updated_at", header: t.colUpdated, size: 144, minSize: 112, maxSize: 220, sort: "desc",
        cell: (s) => <BoardTimeCell ms={s.updated_at} />,
      },
      {
        id: "actions", header: t.colActions, size: 168, minSize: 132, maxSize: 230, fixed: true,
        cell: (s) => (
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
        ),
      },
    ],
    [t, selectedTags, toggleTagPill],
  );

  const groupBy =
    groupMode === "visibility"
      ? (s: UiShare) => t.visibility[s.visibility]
      : groupMode === "primaryTag"
        ? (s: UiShare) => primaryTagOf(s.tags, t.untagged)
        : groupMode === "activity"
          ? (s: UiShare) => (s.views_recent > 0 ? m.activityViewed : m.activityQuiet)
          : null;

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
    setSort({ id: "updated_at", desc: true });
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  };

  const rangeStart = data.filteredTotal === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const rangeEnd = Math.min(data.filteredTotal, (pagination.pageIndex + 1) * pagination.pageSize);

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
      groupBy={groupBy}
      expanded={expanded}
      setExpanded={setExpanded}
      columns={columns}
      rows={data.shares}
      rowId={(s) => s.slug}
      sort={sort}
      onSortChange={(next) => {
        setSort(next);
        setPagination((p) => ({ ...p, pageIndex: 0 }));
      }}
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
      onRetry={query.retry}
      showingRangeText={t.showingRange(rangeStart, rangeEnd, data.filteredTotal)}
      isFetching={query.isFetching}
      emptyTitle={m.emptyFilteredTitle}
      emptyLead={m.emptyFilteredLead}
      captionId="hg-metrics-caption"
      captionText={m.boardCaption}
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
