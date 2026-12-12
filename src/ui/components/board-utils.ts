import type { ShareVisibility } from "../../share-visibility";

export const PAGE_SIZE_ITEMS = [
  { value: "10", label: "10" },
  { value: "25", label: "25" },
  { value: "50", label: "50" },
  { value: "100", label: "100" },
];

/** Server-side sort for a board; null means the board's default order. */
export type BoardSort = { id: string; desc: boolean } | null;

type Filters = { visibility: "all" | ShareVisibility; tags: string[] } | { status: "all" | "active" | "revoked" | "expired" };

// Use the exact server query as the page cache key, including repeated tag fields.
export function boardQuery(
  { pageIndex, pageSize }: { pageIndex: number; pageSize: number },
  search: string,
  sort: BoardSort,
  filters: Filters,
): string {
  const shares = "visibility" in filters;
  const query = new URLSearchParams({
    page: String(pageIndex + 1),
    pageSize: String(pageSize),
    sortBy: sort?.id ?? (shares ? "updated_at" : "created_at"),
    sortDir: sort && !sort.desc ? "asc" : "desc",
  });
  const q = search.trim().slice(0, 200);
  if (q) query.set("q", q);
  if (shares) {
    if (filters.visibility !== "all") query.set("visibility", filters.visibility);
    for (const tag of filters.tags.slice(0, 10)) query.append("tag", tag);
  } else if (filters.status !== "all") query.set("status", filters.status);
  return query.toString();
}

export function formatTagFilterParam(key: string, value: string): string {
  return `${key}=${value}`;
}

export function formatTagDisplay(key: string, value: string): string {
  return value === "" ? key : `${key}: ${value}`;
}

export function primaryTagOf(tags: Record<string, string>, untagged: string): string {
  const entries = Object.entries(tags);
  if (entries.length === 0) return untagged;
  const [k, v] = entries[0]!;
  return formatTagDisplay(k, v);
}

export function formatBoardTime(ms: number): { iso: string; hm: string; date: string } {
  const iso = new Date(ms).toISOString();
  return { iso, hm: iso.slice(11, 16), date: `${iso.slice(0, 10)} UTC` };
}
