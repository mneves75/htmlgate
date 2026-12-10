import type { TokenRole } from "../capability";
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
  tags: Record<string, string>;
  latest_version?: number;
  updated_at: number;
  changed_by_name?: string | null;
  views_recent: number;
  views_total?: number;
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

export interface UiToken {
  id: string;
  name: string;
  role?: TokenRole;
  expires_at?: number | null;
  share_slug?: string | null;
  max_expiry_days?: number | null;
  allow_public_write?: number;
  attenuatable?: boolean;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface UiTokensResponse {
  tokens: UiToken[];
  total: number;
  activeTotal: number;
  revokedTotal: number;
  expiredTotal?: number;
  filteredTotal: number;
  pagination: {
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

export type BootPayload =
  | {
      kind: "home";
      lang: UiLanguage;
      initial: UiSharesResponse;
    }
  | {
      kind: "metrics";
      lang: UiLanguage;
      initial: UiSharesResponse;
    }
  | {
      kind: "tokens";
      lang: UiLanguage;
      initial: UiTokensResponse;
    }
  | {
      kind: "settings";
      lang: UiLanguage;
      initial: UiShareSettingsData;
      note?: "saved" | "invalid" | "large" | "stale" | "conflict";
    };
