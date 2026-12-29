import { fetchUiTokens } from "./api";
import { createBoard, timeCell, type BoardColumn } from "./board";
import { TOKENS_STRINGS_EN, TOKENS_STRINGS_PT } from "./board-i18n";
import { mountRoot, readBootPayload } from "./boot";
import { boardQuery, formatBoardTime } from "./components/board-utils";
import { createPopover, createRequestController, el } from "./dom";
import type { UiToken, UiTokensResponse } from "./types";

declare const __UI_LANG__: "en" | "pt-BR";

const t = __UI_LANG__ === "pt-BR" ? TOKENS_STRINGS_PT : TOKENS_STRINGS_EN;
const tk = t.tokens;

function statusOf(item: Pick<UiToken, "revoked_at" | "expires_at">, now = Date.now()): "revoked" | "expired" | "active" {
  if (item.revoked_at !== null) return "revoked";
  if (item.expires_at != null && item.expires_at <= now) return "expired";
  return "active";
}

interface CompactBoot {
  kind: "tokens";
  t: number; // total
  a: number; // activeTotal
  r: number; // revokedTotal
  e: number; // expiredTotal
  s: number; // pageSize
}

function hydrateRows(): UiToken[] {
  const out: UiToken[] = [];
  for (const li of document.querySelectorAll("#htmlgate-tokens-root li.token")) {
    const id = li.querySelector(".id")?.textContent ?? "";
    const nameEl = li.querySelector(".t-name");
    const name = nameEl?.firstChild?.textContent ?? "";
    const role = (li.getAttribute("data-r") ?? "full") as UiToken["role"];
    const share_slug = li.getAttribute("data-sl") || null;
    const attenuatable = li.hasAttribute("data-at");
    const createdIso = li.querySelector(".t-created time")?.getAttribute("datetime") ?? "";
    const usedIso = li.querySelector(".t-used time")?.getAttribute("datetime") ?? "";
    const revAttr = li.getAttribute("data-rv");
    const expAttr = li.getAttribute("data-ex");
    out.push({
      id,
      name,
      role,
      share_slug,
      attenuatable,
      created_at: Date.parse(createdIso) || 0,
      last_used_at: usedIso ? Date.parse(usedIso) || null : null,
      revoked_at: revAttr ? Number(revAttr) : null,
      expires_at: expAttr ? Number(expAttr) : null,
    });
  }
  return out;
}

const boot = readBootPayload<CompactBoot>();
if (boot?.kind === "tokens") {
  const initial: UiTokensResponse = {
    tokens: hydrateRows(),
    total: boot.t,
    activeTotal: boot.a,
    revokedTotal: boot.r,
    expiredTotal: boot.e,
    filteredTotal: boot.t,
    pagination: { page: 1, pageSize: boot.s, totalPages: Math.max(1, Math.ceil(boot.t / boot.s)) },
  };
  const statusLabel = { active: tk.statusActive, expired: tk.statusExpired, revoked: tk.statusRevoked };
  const columns: BoardColumn<UiToken>[] = [
    {
      id: "name", header: tk.colName, size: 260, minSize: 160, maxSize: 480, sort: "asc", fixed: true,
      cell(item) {
        const inactive = statusOf(item) !== "active";
        const roleText = item.role === "publisher" ? tk.rolePublisher : item.role === "slug_writer" ? tk.roleSlugWriter : tk.roleFull;
        return el(
          "div",
          { class: "hg-cell-share" },
          el("span", { class: `hg-token-name${inactive ? " is-revoked" : ""}` }, item.name),
          el("div", { class: "hg-share-sub" }, el("span", { class: "flap hg-slug-flap" }, item.id), el("span", { class: "hg-token-scope-pill" }, `${roleText}${item.share_slug ? ` · ${item.share_slug}` : ""}${item.attenuatable ? ` · ${tk.attenuatableBadge}` : ""}`)),
        );
      },
    },
    {
      id: "status", header: tk.colStatus, size: 170, minSize: 120, maxSize: 260, sort: "asc",
      cell(item) {
        const st = statusOf(item);
        if (st !== "active") {
          const fmt = formatBoardTime(st === "revoked" ? item.revoked_at! : item.expires_at!);
          return el("span", { class: "hg-token-revoked-meta" }, el("span", { class: "hg-token-revoked-badge" }, statusLabel[st]), el("time", { class: "hg-time-date", datetime: fmt.iso }, fmt.date));
        }
        const expFmt = item.expires_at != null ? formatBoardTime(item.expires_at) : null;
        return el("span", { class: "hg-token-revoked-meta" }, el("span", { class: "state state-gated" }, tk.statusActive), expFmt ? el("time", { class: "hg-time-date", datetime: expFmt.iso }, expFmt.date) : null);
      },
    },
    { id: "created_at", header: tk.colCreated, size: 148, minSize: 112, maxSize: 220, sort: "desc", cell: (item) => timeCell(item.created_at) },
    { id: "last_used_at", header: tk.colLastUsed, size: 148, minSize: 112, maxSize: 220, sort: "desc", cell: (item) => (item.last_used_at === null ? el("span", { class: "hg-by-cell" }, tk.never) : timeCell(item.last_used_at)) },
    {
      id: "actions", header: tk.colActions, size: 136, minSize: 108, maxSize: 200, fixed: true,
      cell(item) {
        if (item.revoked_at !== null) return el("span", { class: "hg-by-cell" }, "—");
        return createPopover({
          triggerClassName: "hg-btn-danger-ghost",
          triggerAriaLabel: tk.revokeNamed(item.name),
          triggerContent: [tk.revoke],
          contentClassName: "hg-popup hg-revoke-popover",
          title: tk.revokeTitle,
          description: tk.revokeAsk(item.name),
          align: "end",
          renderBody: () => [
            el(
              "form",
              { method: "post", action: `/tokens/${item.id}/revoke`, class: "hg-revoke-form" },
              el("button", { class: "danger", type: "submit", "data-agent-confirm": tk.revokeAsk(item.name) }, tk.revokeConfirm),
            ),
          ],
        });
      },
    },
  ];

  const keyOf = (st: typeof board.state) =>
    boardQuery(st, st.debouncedSearch, st.sort, { status: st.filter as "all" | "active" | "revoked" | "expired" });

  const board = createBoard<UiToken>({
    t,
    searchId: "hg-tokens-search",
    searchLabel: tk.searchLabel,
    searchPlaceholder: tk.searchPlaceholder,
    debounceMs: 180,
    filterLabel: tk.statusLabel,
    filterItems: [
      { value: "all", label: tk.statusAll },
      { value: "active", label: tk.statusActive },
      { value: "expired", label: tk.statusExpired },
      { value: "revoked", label: tk.statusRevoked },
    ],
    defaultFilter: "all",
    groupItems: [
      { value: "none", label: t.groupNone },
      { value: "status", label: tk.groupStatus },
    ],
    defaultSort: { id: "created_at", desc: true },
    initialPageSize: boot.s,
    groupBy: (mode) => (mode === "status" ? (item) => statusLabel[statusOf(item)] : null),
    getColumns: () => columns,
    rowId: (item) => item.id,
    rowClassName: (item) => (statusOf(item) !== "active" ? "is-revoked" : ""),
    emptyTitle: tk.emptyFilteredTitle,
    emptyLead: tk.emptyFilteredLead,
    captionId: "hg-tokens-caption",
    captionText: tk.boardCaption,
    groupCountText: tk.groupCount,
    paginationLabel: tk.paginationLabel,
    showingRange: tk.showingRange,
    onQueryChange: (st) => req.fetchKey(keyOf(st)),
    onRetry: () => req.retry(),
  });

  const req = createRequestController<UiTokensResponse>(keyOf(board.state), initial, fetchUiTokens, ({ data, isFetching, isError }) => {
    board.renderData(data.tokens, data.filteredTotal, data.pagination.totalPages, isFetching, isError);
  });

  board.renderData(initial.tokens, initial.filteredTotal, initial.pagination.totalPages, false, false);
  mountRoot("tokens", board.root);
}
