export type ShareVisibility = "private" | "public" | "restricted" | "gated";

export type ShareScope = { public: number; read_scope?: "private" | "restricted" | null };

export function shareVisibility(row: ShareScope): ShareVisibility {
  return row.read_scope ?? (row.public === 1 ? "public" : "gated");
}
