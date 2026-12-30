/** What the home and the metrics have in common: Shares on a board, filtered by access and by tag. */
import type { ShareVisibility } from "../share-visibility";
import { fetchUiShares } from "./api";
import { createBoard } from "./board";
import { unformat, type HomeDict, type MetricsDict } from "./board-i18n";
import { readBootPayload } from "./boot";
import { boardQuery, formatTagDisplay, primaryTagOf } from "./components/board-utils";
import { createRequestController, type SelectOptionItem } from "./dom";
import type { TagView } from "./rows";
import type { Rows } from "./table";
import { createTagFilterBar, createTagSelection } from "./tag-filter";
import type { UiShare, UiSharesResponse } from "./types";

interface Boot {
  kind: string;
  t: number; // total
  p: number; // publicTotal
  s: number; // pageSize
  a: [string, string, number][]; // allTags ([key, value, count])
}

/** "team: design" on a row is the filter "team=design"; a key holds no colon, so the first one ends it. */
const paramOf = (label: string) => {
  const cut = label.indexOf(": ");
  return cut < 0 ? `${label}=` : `${label.slice(0, cut)}=${label.slice(cut + 2)}`;
};

/** A row as the Worker wrote it, read back instead of being sent a second time as data. */
function read(tr: HTMLElement): UiShare {
  const cell = (sel: string) => tr.querySelector(sel)?.textContent;
  const tags: Record<string, string> = {};
  for (const tag of tr.querySelectorAll(".hg-row-tag:not(.hg-row-more)")) {
    const param = paramOf(tag.textContent ?? "");
    const cut = param.indexOf("=");
    tags[param.slice(0, cut)] = param.slice(cut + 1);
  }
  return {
    slug: tr.dataset.id!,
    title: cell(".hg-share-title") ?? "",
    visibility: tr.dataset.v as ShareVisibility,
    tags,
    latest_version: unformat(cell(".hg-col-latest_version")),
    updated_at: Date.parse(tr.querySelector("time")?.dateTime ?? ""),
    changed_by_name: cell(".hg-by-cell") ?? null,
    views_recent: unformat(cell(".hg-col-views_recent")),
    views_total: unformat(cell(".hg-col-views_total")),
  };
}

export function shareBoard(
  kind: "home" | "metrics",
  t: HomeDict | MetricsDict,
  def: (view: TagView) => Rows<UiShare>,
  group: { item: SelectOptionItem; of: (s: UiShare) => string },
): void {
  const boot = readBootPayload<Boot>();
  const root = document.getElementById(`htmlgate-${kind === "home" ? "shares" : kind}-root`);
  if (boot?.kind !== kind || !root) return;
  let facets = boot.a.map(([key, value, count]) => ({ key, value, count }));
  const initial: UiSharesResponse = {
    shares: [...root.querySelectorAll<HTMLElement>(".hg-data-row")].map(read),
    total: boot.t,
    publicTotal: boot.p,
    filteredTotal: boot.t,
    allTags: facets,
    pagination: { page: 1, pageSize: boot.s, totalPages: Math.max(1, Math.ceil(boot.t / boot.s)) },
  };
  const opened = new Set<string>();
  const labelOf = (param: string) => {
    const cut = param.indexOf("=");
    return cut < 0 ? param : formatTagDisplay(param.slice(0, cut), param.slice(cut + 1));
  };
  /** Every tag there is to choose, and the chosen ones that no Share in this answer carries. */
  const options = () => {
    const out = new Map(facets.map((f) => [`${f.key}=${f.value}`, f.count]));
    for (const param of tagSel.selected) if (!out.has(param)) out.set(param, 0);
    return [...out].map(([value, count]) => ({ value, label: labelOf(value), count }));
  };
  const tagSel = createTagSelection((selected, limitHit) => {
    board.state.pageIndex = 0;
    tagBar.update(selected, options(), limitHit ? t.tagFilterLimit : null);
    board.triggerQuery();
  });
  const tagBar = createTagFilterBar(t, labelOf, (list) => tagSel.set(list));

  const keyOf = (st: typeof board.state) =>
    boardQuery(st, st.debouncedSearch, st.sort, { visibility: st.filter as "all" | ShareVisibility, tags: tagSel.selected });

  const board = createBoard<UiShare>({
    t,
    root,
    rows: def({ chosen: (param) => tagSel.selected.includes(param), opened: (slug) => opened.has(slug) }),
    searchId: `hg-${kind}-search`,
    searchLabel: t.searchLabel,
    searchPlaceholder: t.searchPlaceholder,
    debounceMs: 160,
    filterLabel: t.statusLabel,
    filterItems: [{ value: "all", label: t.statusAll }, ...(["private", "restricted", "gated", "public"] as const).map((value) => ({ value, label: t.visibility[value] }))],
    groupItems: [
      { value: "none", label: t.groupNone },
      { value: "visibility", label: t.groupStatus },
      { value: "primaryTag", label: t.groupTag },
      group.item,
    ],
    groupTriggerPrefix: `${t.groupByLabel}:`,
    defaultSort: { id: "updated_at", desc: true },
    initialPageSize: boot.s,
    groupBy: (mode) =>
      mode === "visibility" ? (s) => t.visibility[s.visibility]
        : mode === "primaryTag" ? (s) => primaryTagOf(s.tags, t.untagged)
          : mode === group.item.value ? group.of : null,
    emptyTitle: t.emptyFilteredTitle,
    emptyLead: t.emptyFilteredLead,
    paginationLabel: t.paginationLabel,
    tagFilterNode: tagBar.root,
    onQueryChange: (st) => req.fetchKey(keyOf(st)),
    onRetry: () => req.retry(),
    onResetExtra: () => {
      tagSel.clear();
      tagBar.update(tagSel.selected, options(), null);
    },
    hasExtraFilters: () => tagSel.selected.length > 0,
  });

  board.slot.addEventListener("click", (e) => {
    const tag = (e.target as Element).closest<HTMLElement>(".hg-row-tag");
    if (!tag) return;
    if (tag.matches(".hg-row-more")) {
      // The rest of the row's tags are already there: show them and go on from the first of them.
      opened.add(tag.closest("tr")!.dataset.id!);
      tag.parentElement!.classList.add("is-open");
      (tag.parentElement!.children[3] as HTMLElement).focus();
    } else tagSel.toggle(paramOf(tag.textContent ?? ""));
  });

  const req = createRequestController<UiSharesResponse>(keyOf(board.state), initial, fetchUiShares, ({ data, isFetching, isError }) => {
    facets = data.allTags;
    tagBar.update(tagSel.selected, options(), tagSel.limitHit ? t.tagFilterLimit : null);
    board.renderData(data.shares, data.filteredTotal, data.pagination.totalPages, isFetching, isError);
  });

  tagBar.update(tagSel.selected, options(), null);
  board.renderData(initial.shares, initial.filteredTotal, initial.pagination.totalPages, false, false);
}
