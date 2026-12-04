import type { ShareVisibility } from "../share-visibility";

export type UiLanguage = "en" | "pt-BR";

export interface TagFacet {
  key: string;
  value: string;
  count: number;
}

export interface UiShare {
  slug: string;
  title: string;
  visibility: ShareVisibility;
  public: boolean;
  tags: Record<string, string>;
  latest_version: number;
  created_at: number;
  updated_at: number;
  expires_at?: number | null;
  changed_by_name?: string | null;
  views_recent: number;
  views_total: number;
}

export interface UiSharesResponse {
  shares: UiShare[];
  total: number;
  publicTotal: number;
  filteredTotal: number;
  allTags: TagFacet[];
  pagination: {
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

export interface UiShareSettingsData {
  slug: string;
  title: string;
  visibility: ShareVisibility;
  emails: string[];
  tags: Record<string, string>;
  suggestedTags: TagFacet[];
  revision: string;
}

export type BootPayload =
  | {
      kind: "home";
      lang: UiLanguage;
      origin: string;
      version: string;
      releaseDate: string;
      initial: UiSharesResponse;
    }
  | {
      kind: "settings";
      lang: UiLanguage;
      origin: string;
      version: string;
      releaseDate: string;
      initial: UiShareSettingsData;
      note?: "saved" | "invalid" | "large" | "stale" | "conflict";
    };
