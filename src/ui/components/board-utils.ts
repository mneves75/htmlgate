import {
  columnGroupingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createExpandedRowModel,
  createGroupedRowModel,
  rowExpandingFeature,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
} from "@tanstack/react-table";

export const boardFeatures = tableFeatures({
  columnSizingFeature,
  columnResizingFeature,
  columnVisibilityFeature,
  columnGroupingFeature,
  rowExpandingFeature,
  rowSortingFeature,
  rowPaginationFeature,
  groupedRowModel: createGroupedRowModel(),
  expandedRowModel: createExpandedRowModel(),
});

export const PAGE_SIZE_ITEMS = [
  { value: "10", label: "10" },
  { value: "25", label: "25" },
  { value: "50", label: "50" },
  { value: "100", label: "100" },
];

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
