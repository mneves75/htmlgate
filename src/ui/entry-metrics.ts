import type { ShareVisibility } from "../share-visibility";
import { fetchUiShares } from "./api";
import { createBoard, timeCell, visibilityBadge, type BoardColumn } from "./board";
import { METRICS_STRINGS_EN, METRICS_STRINGS_PT } from "./board-i18n";
import { mountRoot, parseSsrTags, readBootPayload } from "./boot";
import { boardQuery, formatTagDisplay, formatTagFilterParam, primaryTagOf } from "./components/board-utils";
import { createRequestController, el } from "./dom";
import { createTagFilterBar } from "./tag-filter";
import type { TagFacet, UiShare, UiSharesResponse } from "./types";

declare const __UI_LANG__: "en" | "pt-BR";

const t = __UI_LANG__ === "pt-BR" ? METRICS_STRINGS_PT : METRICS_STRINGS_EN;
const m = t.metrics;

interface CompactBoot {
  kind: "metrics";
  t: number;
  p: number;
  s: number;
  a: [string, string, number][];
}

function hydrateRows(): UiShare[] {
  const out: UiShare[] = [];
  for (const li of document.querySelectorAll("#htmlgate-metrics-root li.metrics-row")) {
    const slug = li.querySelector(".m-slug")?.textContent ?? "";
    const title = li.querySelector(".m-title")?.textContent ?? slug;
    const visibility = (li.getAttribute("data-v") ?? "gated") as ShareVisibility;
    const updated_at = Number(li.getAttribute("data-u") ?? "0") || 0;
    const views_recent = Number(li.querySelector(".m-views")?.lastChild?.textContent?.trim() ?? "0") || 0;
    const views_total = Number(li.querySelector(".m-total")?.lastChild?.textContent?.trim() ?? "0") || 0;
    const tags = parseSsrTags(li.getAttribute("data-t") ?? undefined);
    out.push({ slug, title, visibility, tags, updated_at, views_recent, views_total });
  }
  return out;
}

const boot = readBootPayload<CompactBoot>();
if (boot?.kind === "metrics") {
  const allTags: TagFacet[] = boot.a.map(([key, value, count]) => ({ key, value, count }));
  const initial: UiSharesResponse = {
    shares: hydrateRows(),
    total: boot.t,
    publicTotal: boot.p,
    filteredTotal: boot.t,
    allTags,
    pagination: { page: 1, pageSize: boot.s, totalPages: Math.max(1, Math.ceil(boot.t / boot.s)) },
  };
  let curTags = allTags;
  let selectedTags: string[] = [];
  let tagLimitHit = false;
  const tagLabelOf = (param: string) => {
    const eq = param.indexOf("=");
    return eq === -1 ? param : formatTagDisplay(param.slice(0, eq), param.slice(eq + 1));
  };
  const tagItemsOf = () => {
    const seen = new Set<string>();
    const items: { value: string; label: string; count: number }[] = [];
    for (const f of curTags) {
      const value = formatTagFilterParam(f.key, f.value);
      if (seen.has(value)) continue;
      seen.add(value);
      items.push({ value, label: formatTagDisplay(f.key, f.value), count: f.count });
    }
    for (const sel of selectedTags) {
      if (seen.has(sel)) continue;
      items.push({ value: sel, label: tagLabelOf(sel), count: 0 });
    }
    return items;
  };

  const tagBar = createTagFilterBar(t, tagLabelOf, (list) => {
    tagLimitHit = list.length > 10;
    selectedTags = list.slice(0, 10);
    board.state.pageIndex = 0;
    tagBar.update(selectedTags, tagItemsOf(), tagLimitHit ? t.tagFilterLimit : null);
    board.triggerQuery();
  });

  const toggleTag = (k: string, v: string) => {
    const param = formatTagFilterParam(k, v);
    if (selectedTags.includes(param)) { tagLimitHit = false; selectedTags = selectedTags.filter((x) => x !== param); }
    else if (selectedTags.length >= 10) { tagLimitHit = true; }
    else { tagLimitHit = false; selectedTags = [...selectedTags, param]; }
    board.state.pageIndex = 0;
    tagBar.update(selectedTags, tagItemsOf(), tagLimitHit ? t.tagFilterLimit : null);
    board.triggerQuery();
  };

  const columns: BoardColumn<UiShare>[] = [
    {
      id: "title", header: t.colShare, size: 270, minSize: 180, maxSize: 520, sort: "asc", fixed: true,
      cell: (s) => el("div", { class: "hg-cell-share" }, el("a", { class: "hg-share-title", href: `/s/${s.slug}` }, s.title), el("div", { class: "hg-share-sub" }, el("span", { class: "flap hg-slug-flap" }, s.slug))),
    },
    { id: "visibility", header: t.colStatus, size: 118, minSize: 96, maxSize: 180, sort: "asc", cell: (s) => visibilityBadge(s.visibility, t.visibility[s.visibility]) },
    {
      id: "tags", header: t.colTags, size: 200, minSize: 120, maxSize: 380,
      cell(s) {
        const entries = Object.entries(s.tags);
        if (entries.length === 0) return el("span", { class: "hg-by-cell" }, "—");
        return el(
          "div",
          { class: "hg-row-tags-inline" },
          ...entries.map(([k, v]) => {
            const param = formatTagFilterParam(k, v);
            const active = selectedTags.includes(param);
            const label = formatTagDisplay(k, v);
            return el("button", { type: "button", class: `hg-row-tag${active ? " is-active" : ""}`, "aria-pressed": String(active), "aria-label": t.filterByTag(label), onclick: () => toggleTag(k, v) }, label);
          }),
        );
      },
    },
    { id: "views_recent", header: t.colViews, size: 108, minSize: 88, maxSize: 160, sort: "desc", cell: (s) => el("span", { class: `hg-views-num${s.views_recent === 0 ? " hg-zero" : ""}` }, s.views_recent) },
    { id: "views_total", header: t.colTotalViews, size: 108, minSize: 88, maxSize: 160, sort: "desc", cell: (s) => el("span", { class: `hg-views-num${s.views_total === 0 ? " hg-zero" : ""}` }, s.views_total ?? 0) },
    { id: "updated_at", header: t.colUpdated, size: 144, minSize: 112, maxSize: 220, sort: "desc", cell: (s) => timeCell(s.updated_at) },
    {
      id: "actions", header: t.colActions, size: 168, minSize: 132, maxSize: 230, fixed: true,
      cell: (s) => el("div", { class: "hg-row-actions" }, el("a", { class: "hg-settings-link", href: `/s/${s.slug}` }, t.openShare), el("a", { class: "hg-settings-link", href: `/shares/${s.slug}/settings`, "aria-label": `${t.settingsLink} · ${s.title}` }, t.settingsLink)),
    },
  ];

  const keyOf = (st: typeof board.state) =>
    boardQuery(st, st.debouncedSearch, st.sort, { visibility: st.filter as "all" | ShareVisibility, tags: selectedTags });

  const board = createBoard<UiShare>({
    t,
    searchId: "hg-metrics-search",
    searchLabel: m.searchLabel,
    searchPlaceholder: m.searchPlaceholder,
    debounceMs: 180,
    filterLabel: t.statusLabel,
    filterItems: [
      { value: "all", label: t.statusAll },
      { value: "private", label: t.visibility.private },
      { value: "restricted", label: t.visibility.restricted },
      { value: "gated", label: t.visibility.gated },
      { value: "public", label: t.visibility.public },
    ],
    defaultFilter: "all",
    groupItems: [
      { value: "none", label: t.groupNone },
      { value: "visibility", label: t.groupStatus },
      { value: "primaryTag", label: t.groupTag },
      { value: "activity", label: m.groupActivity },
    ],
    defaultSort: { id: "updated_at", desc: true },
    initialPageSize: boot.s,
    groupBy: (mode) =>
      mode === "visibility" ? (s) => t.visibility[s.visibility]
        : mode === "primaryTag" ? (s) => primaryTagOf(s.tags, t.untagged)
          : mode === "activity" ? (s) => (s.views_recent > 0 ? m.activityViewed : m.activityQuiet) : null,
    getColumns: () => columns,
    rowId: (s) => s.slug,
    emptyTitle: m.emptyFilteredTitle,
    emptyLead: m.emptyFilteredLead,
    captionId: "hg-metrics-caption",
    captionText: m.boardCaption,
    groupCountText: t.groupCount,
    paginationLabel: m.paginationLabel,
    showingRange: t.showingRange,
    tagFilterNode: tagBar.root,
    onQueryChange: (st) => req.fetchKey(keyOf(st)),
    onRetry: () => req.retry(),
    onResetExtra: () => {
      selectedTags = [];
      tagLimitHit = false;
      tagBar.update(selectedTags, tagItemsOf(), null);
    },
    hasExtraFilters: () => selectedTags.length > 0,
  });

  const req = createRequestController<UiSharesResponse>(keyOf(board.state), initial, fetchUiShares, ({ data, isFetching, isError }) => {
    curTags = data.allTags;
    tagBar.update(selectedTags, tagItemsOf(), tagLimitHit ? t.tagFilterLimit : null);
    board.renderData(data.shares, data.filteredTotal, data.pagination.totalPages, isFetching, isError);
  });

  tagBar.update(selectedTags, tagItemsOf(), null);
  board.renderData(initial.shares, initial.filteredTotal, initial.pagination.totalPages, false, false);
  mountRoot("metrics", board.root);
}
