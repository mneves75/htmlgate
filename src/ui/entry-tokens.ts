import { fetchUiTokens } from "./api";
import { createBoard } from "./board";
import { BOARD_EN, BOARD_PT, TOKENS_EN, TOKENS_PT } from "./board-i18n";
import { readBootPayload } from "./boot";
import { boardQuery } from "./components/board-utils";
import { createRequestController } from "./dom";
import { tokensBoard, tokenStatus } from "./rows";
import type { UiToken, UiTokensResponse } from "./types";

declare const __UI_LANG__: "en" | "pt-BR";

const t = __UI_LANG__ === "pt-BR" ? { ...BOARD_PT, ...TOKENS_PT } : { ...BOARD_EN, ...TOKENS_EN };

interface Boot {
  kind: "tokens";
  t: number; // total
  a: number; // activeTotal
  r: number; // revokedTotal
  e: number; // expiredTotal
  s: number; // pageSize
}

/** A row as the Worker wrote it, read back instead of being sent a second time as data. */
function read(tr: HTMLElement): UiToken {
  const d = tr.dataset;
  const at = (col: string) => Date.parse(tr.querySelector<HTMLTimeElement>(`.hg-col-${col} time`)?.dateTime ?? "") || null;
  return {
    id: d.id!,
    name: tr.querySelector(".hg-token-name")?.textContent ?? "",
    role: (d.r ?? "full") as UiToken["role"],
    share_slug: d.sl ?? null,
    attenuatable: "at" in d,
    created_at: at("created_at") ?? 0,
    last_used_at: at("last_used_at"),
    revoked_at: d.rv ? Number(d.rv) : null,
    expires_at: d.ex ? Number(d.ex) : null,
  };
}

const boot = readBootPayload<Boot>();
const root = document.getElementById("htmlgate-tokens-root");
if (boot?.kind === "tokens" && root) {
  const now = Date.now();
  const initial: UiTokensResponse = {
    tokens: [...root.querySelectorAll<HTMLElement>(".hg-data-row")].map(read),
    total: boot.t,
    activeTotal: boot.a,
    revokedTotal: boot.r,
    expiredTotal: boot.e,
    filteredTotal: boot.t,
    pagination: { page: 1, pageSize: boot.s, totalPages: Math.max(1, Math.ceil(boot.t / boot.s)) },
  };
  const keyOf = (st: typeof board.state) =>
    boardQuery(st, st.debouncedSearch, st.sort, { status: st.filter as "all" | "active" | "revoked" | "expired" });

  const board = createBoard<UiToken>({
    t,
    root,
    rows: tokensBoard(t, now),
    searchId: "hg-tokens-search",
    searchLabel: t.searchLabel,
    searchPlaceholder: t.searchPlaceholder,
    debounceMs: 160,
    filterLabel: t.statusLabel,
    filterItems: [{ value: "all", label: t.statusAll }, ...(["active", "expired", "revoked"] as const).map((value) => ({ value, label: t[value] }))],
    groupItems: [
      { value: "none", label: t.groupNone },
      { value: "status", label: t.groupStatus },
    ],
    defaultSort: { id: "created_at", desc: true },
    initialPageSize: boot.s,
    groupBy: (mode) => (mode === "status" ? (k) => t[tokenStatus(k, now)] : null),
    emptyTitle: t.emptyFilteredTitle,
    emptyLead: t.emptyFilteredLead,
    paginationLabel: t.paginationLabel,
    onQueryChange: (st) => req.fetchKey(keyOf(st)),
    onRetry: () => req.retry(),
  });

  const req = createRequestController<UiTokensResponse>(keyOf(board.state), initial, fetchUiTokens, ({ data, isFetching, isError }) => {
    board.renderData(data.tokens, data.filteredTotal, data.pagination.totalPages, isFetching, isError);
  });

  board.renderData(initial.tokens, initial.filteredTotal, initial.pagination.totalPages, false, false);
}
