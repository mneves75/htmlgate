import type { ShareVisibility } from "../share-visibility";
import { fetchUiShares } from "./api";
import { createBoard, timeCell, visibilityBadge, type BoardColumn } from "./board";
import { SHARES_STRINGS_EN, SHARES_STRINGS_PT } from "./board-i18n";
import { mountRoot, parseSsrTags, readBootPayload } from "./boot";
import { boardQuery, formatTagDisplay, formatTagFilterParam, primaryTagOf } from "./components/board-utils";
import { createRequestController, el } from "./dom";
import { createTagFilterBar } from "./tag-filter";
import type { TagFacet, UiShare, UiSharesResponse } from "./types";

declare const __UI_LANG__: "en" | "pt-BR";

const t = __UI_LANG__ === "pt-BR" ? SHARES_STRINGS_PT : SHARES_STRINGS_EN;

interface CompactBoot {
  kind: "home";
  t: number;
  p: number;
  s: number;
  a: [string, string, number][];
}

function hydrateRows(): UiShare[] {
  const out: UiShare[] = [];
  for (const li of document.querySelectorAll("#htmlgate-shares-root li.row")) {
    const slug = li.querySelector(".c-share .flap")?.textContent ?? "";
    const title = li.querySelector(".c-share > a")?.textContent ?? slug;
    const vis = (li.getAttribute("data-v") ?? "gated") as ShareVisibility;
    const verText = li.querySelector(".c-ver .flap")?.textContent ?? "v1";
    const latest_version = Number(verText.replace(/^v/, "")) || 1;
    const viewsText = li.querySelector(".c-views")?.lastChild?.textContent ?? "0";
    const views_recent = Number(viewsText.trim()) || 0;
    const iso = li.querySelector(".c-when time")?.getAttribute("datetime") ?? "";
    const updated_at = Date.parse(iso) || 0;
    const byNode = li.querySelector(".c-by");
    const changed_by_name = byNode && byNode.children.length > 0 ? (byNode.lastChild?.textContent ?? null) : null;
    const tags = parseSsrTags(li.getAttribute("data-t") ?? undefined);
    out.push({ slug, title, visibility: vis, tags, latest_version, updated_at, changed_by_name, views_recent });
  }
  return out;
}

const boot = readBootPayload<CompactBoot>();
if (boot?.kind === "home") {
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
  const tagOptionsOf = (list: TagFacet[]) =>
    list.map((f) => ({ value: formatTagFilterParam(f.key, f.value), label: formatTagDisplay(f.key, f.value), count: f.count }));

  const tagBar = createTagFilterBar(t, tagLabelOf, (list) => {
    if (list.length > 10) { tagLimitHit = true; selectedTags = list.slice(0, 10); }
    else { tagLimitHit = false; selectedTags = list; }
    board.state.pageIndex = 0;
    tagBar.update(selectedTags, tagOptionsOf(curTags), tagLimitHit ? t.tagFilterLimit : null);
    board.triggerQuery();
  });

  const toggleTag = (param: string) => {
    if (selectedTags.includes(param)) { tagLimitHit = false; selectedTags = selectedTags.filter((x) => x !== param); }
    else if (selectedTags.length >= 10) { tagLimitHit = true; }
    else { tagLimitHit = false; selectedTags = [...selectedTags, param]; }
    board.state.pageIndex = 0;
    tagBar.update(selectedTags, tagOptionsOf(curTags), tagLimitHit ? t.tagFilterLimit : null);
    board.triggerQuery();
  };

  const columns: BoardColumn<UiShare>[] = [
    { id: "visibility", header: t.colStatus, size: 124, minSize: 96, maxSize: 220, sort: "asc", cell: (s) => visibilityBadge(s.visibility, t.visibility[s.visibility]) },
    {
      id: "title", header: t.colShare, size: 460, minSize: 180, maxSize: 640, sort: "asc", fixed: true,
      cell(s) {
        const entries = Object.entries(s.tags);
        return el(
          "div",
          { class: "hg-cell-share" },
          el("a", { class: "hg-share-title", href: `/s/${s.slug}` }, s.title),
          el("div", { class: "hg-share-sub" }, el("span", { class: "flap hg-slug-flap" }, s.slug), el("a", { class: "hg-settings-link", href: `/shares/${s.slug}/settings`, "aria-label": `${t.settingsLink} · ${s.title}` }, t.settingsLink)),
          entries.length > 0
            ? el(
                "div",
                { class: "hg-row-tags-inline" },
                ...entries.map(([k, v]) => {
                  const param = formatTagFilterParam(k, v);
                  const label = formatTagDisplay(k, v);
                  const active = selectedTags.includes(param);
                  return el("button", { type: "button", class: `hg-row-tag${active ? " is-active" : ""}`, "aria-pressed": String(active), "aria-label": t.filterByTag(label), onclick: () => toggleTag(param) }, label);
                }),
              )
            : null,
        );
      },
    },
    { id: "latest_version", header: t.colVersion, size: 86, minSize: 70, maxSize: 150, sort: "desc", cell: (s) => el("span", { class: "flap hg-ver-flap" }, `v${s.latest_version}`) },
    { id: "views_recent", header: t.colViews, size: 92, minSize: 72, maxSize: 160, sort: "desc", cell: (s) => el("span", { class: "hg-views-num" }, s.views_recent) },
    { id: "updated_at", header: t.colUpdated, size: 164, minSize: 130, maxSize: 260, sort: "desc", cell: (s) => timeCell(s.updated_at) },
    { id: "changed_by_name", header: t.colBy, size: 132, minSize: 96, maxSize: 260, cell: (s) => el("span", { class: "hg-by-cell" }, s.changed_by_name ?? "") },
  ];

  const keyOf = (st: typeof board.state) =>
    boardQuery(st, st.debouncedSearch, st.sort, { visibility: st.filter as "all" | ShareVisibility, tags: selectedTags });

  const board = createBoard<UiShare>({
    t,
    searchId: "hg-shares-search",
    searchLabel: t.searchLabel,
    searchPlaceholder: t.searchPlaceholder,
    debounceMs: 160,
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
      { value: "changed_by_name", label: t.groupBy },
    ],
    groupTriggerPrefix: `${t.groupByLabel}:`,
    defaultSort: { id: "updated_at", desc: true },
    initialPageSize: boot.s,
    groupBy: (mode) =>
      mode === "visibility" ? (s) => t.visibility[s.visibility]
        : mode === "primaryTag" ? (s) => primaryTagOf(s.tags, t.untagged)
          : mode === "changed_by_name" ? (s) => s.changed_by_name ?? t.unknownPublisher : null,
    getColumns: () => columns,
    rowId: (s) => s.slug,
    emptyTitle: t.emptyFilteredTitle,
    emptyLead: t.emptyFilteredLead,
    captionId: "hg-shares-caption",
    captionText: t.boardCaption,
    groupCountText: t.groupCount,
    paginationLabel: t.paginationLabel,
    showingRange: t.showingRange,
    tagFilterNode: tagBar.root,
    onQueryChange: (st) => req.fetchKey(keyOf(st)),
    onRetry: () => req.retry(),
    onResetExtra: () => {
      selectedTags = [];
      tagLimitHit = false;
      tagBar.update(selectedTags, tagOptionsOf(curTags), null);
    },
    hasExtraFilters: () => selectedTags.length > 0,
  });

  const req = createRequestController<UiSharesResponse>(keyOf(board.state), initial, fetchUiShares, ({ data, isFetching, isError }) => {
    curTags = data.allTags;
    tagBar.update(selectedTags, tagOptionsOf(curTags), tagLimitHit ? t.tagFilterLimit : null);
    board.renderData(data.shares, data.filteredTotal, data.pagination.totalPages, isFetching, isError);
  });

  tagBar.update(selectedTags, tagOptionsOf(curTags), null);
  board.renderData(initial.shares, initial.filteredTotal, initial.pagination.totalPages, false, false);
  mountRoot("shares", board.root);
}
