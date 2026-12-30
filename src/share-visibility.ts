export type ShareVisibility = "private" | "public" | "restricted" | "gated";

/** What the settings of a Share are. */
export interface ShareSettings {
  visibility: ShareVisibility;
  emails: string[];
  tags: Record<string, string>;
}

export type ShareScope = { public: number; read_scope?: "private" | "restricted" | null };

export function shareVisibility(row: ShareScope): ShareVisibility {
  return row.read_scope ?? (row.public === 1 ? "public" : "gated");
}
