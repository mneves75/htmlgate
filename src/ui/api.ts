import type { ShareVisibility } from "../share-visibility";
import type { UiShareSettingsData, UiSharesResponse, UiTokensResponse } from "./types";

export class UiApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface SharesFetchParams {
  page: number;
  pageSize: number;
  q: string;
  visibility: "all" | ShareVisibility;
  tags: string[];
  sortBy: string;
  sortDir: "asc" | "desc";
}

function parseErrorPayload(raw: unknown): { code: string; message: string } {
  if (typeof raw === "object" && raw !== null && "error" in raw) {
    const err = (raw as { error: unknown }).error;
    if (typeof err === "object" && err !== null) {
      const code = "code" in err && typeof err.code === "string" ? err.code : "request_failed";
      const message = "message" in err && typeof err.message === "string" ? err.message : "Request failed.";
      return { code, message };
    }
  }
  return { code: "request_failed", message: "Request failed." };
}

async function readJsonResponse<T>(res: Response): Promise<T> {
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    throw new UiApiError(401, "session_expired", "Session expired.");
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    if (!res.ok) throw new UiApiError(res.status, "request_failed", `HTTP ${res.status}`);
    throw new UiApiError(500, "invalid_response", "Invalid server response.");
  }
  if (!res.ok) {
    const { code, message } = parseErrorPayload(data);
    throw new UiApiError(res.status, code, message);
  }
  return data as T;
}

export async function fetchUiShares(params: SharesFetchParams): Promise<UiSharesResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page));
  qs.set("pageSize", String(params.pageSize));
  if (params.q.trim()) qs.set("q", params.q.trim().slice(0, 200));
  if (params.visibility !== "all") qs.set("visibility", params.visibility);
  qs.set("sortBy", params.sortBy);
  qs.set("sortDir", params.sortDir);
  for (const tag of params.tags.slice(0, 10)) qs.append("tag", tag);

  const res = await fetch(`/ui/api/shares?${qs.toString()}`, {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  return readJsonResponse<UiSharesResponse>(res);
}

export interface TokensFetchParams {
  page: number;
  pageSize: number;
  q: string;
  status: "all" | "active" | "revoked" | "expired";
  sortBy: string;
  sortDir: "asc" | "desc";
}

export async function fetchUiTokens(params: TokensFetchParams): Promise<UiTokensResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page));
  qs.set("pageSize", String(params.pageSize));
  if (params.q.trim()) qs.set("q", params.q.trim().slice(0, 200));
  if (params.status !== "all") qs.set("status", params.status);
  qs.set("sortBy", params.sortBy);
  qs.set("sortDir", params.sortDir);

  const res = await fetch(`/ui/api/tokens?${qs.toString()}`, {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  return readJsonResponse<UiTokensResponse>(res);
}

export async function fetchUiShareSettings(slug: string): Promise<UiShareSettingsData> {
  const res = await fetch(`/ui/api/shares/${encodeURIComponent(slug)}/settings`, {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  return readJsonResponse<UiShareSettingsData>(res);
}

export interface ShareSettingsPatch {
  visibility?: ShareVisibility;
  emails?: string[];
  tags?: Record<string, string>;
  expectedRevision?: string;
}

export async function saveUiShareSettings(
  slug: string,
  patch: ShareSettingsPatch,
): Promise<{ visibility: ShareVisibility; emails: string[]; tags: Record<string, string>; revision: string }> {
  const res = await fetch(`/ui/api/shares/${encodeURIComponent(slug)}/settings`, {
    method: "PATCH",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(patch),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  return readJsonResponse<{ visibility: ShareVisibility; emails: string[]; tags: Record<string, string>; revision: string }>(res);
}
