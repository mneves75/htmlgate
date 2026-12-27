export type TransitionGraph<S extends string> = Readonly<Record<S, readonly S[]>>;

/** Validates and returns the target phase against an explicit transition table. */
export function transitionPhase<S extends string, To extends S>(
  graph: TransitionGraph<S>,
  from: S,
  to: To,
  machine: string,
): To {
  if (!graph[from].includes(to)) {
    throw new Error(`Invalid ${machine} transition: ${from} -> ${to}`);
  }
  return to;
}

// ---------------------------------------------------------------------------
// 1. ApiWriteLifecycle (src/api.ts handleApi write path)
// ---------------------------------------------------------------------------

export type ApiWritePhase =
  | "authenticated"
  | "check_write_limit"
  | "execute_route"
  | "post_write_token_recheck"
  | "completed";

export const API_WRITE_TRANSITIONS: TransitionGraph<ApiWritePhase> = {
  authenticated: ["check_write_limit"],
  check_write_limit: ["execute_route", "post_write_token_recheck"],
  execute_route: ["post_write_token_recheck", "completed"],
  post_write_token_recheck: ["completed"],
  completed: [],
};

export type WriteLimitOutcome =
  | { kind: "allowed" }
  | { kind: "missing_binding" }
  | { kind: "rate_limited" }
  | { kind: "limit_threw"; error: unknown };

export type RouteOutcome<TResponse> =
  | { kind: "ok_2xx"; response: TResponse }
  | { kind: "unauthorized_401"; response: TResponse }
  | { kind: "non_ok_response"; response: TResponse }
  | { kind: "unexpected_error"; error: unknown };

export type PendingWriteFailure<TResponse> =
  | { kind: "missing_binding" }
  | { kind: "rate_limited" }
  | Extract<RouteOutcome<TResponse>, { kind: "non_ok_response" | "unexpected_error" }>;

export type ApiWriteDecision<TResponse> =
  | { kind: "return_response"; response: TResponse }
  | { kind: "fail_503_misconfigured" }
  | { kind: "fail_429_rate_limited" }
  | { kind: "fail_401_revoked" }
  | { kind: "fail_503_recheck_busy" }
  | { kind: "rethrow"; error: unknown };

export type ApiWriteState<TResponse> =
  | { phase: "authenticated"; routeRan: false; emptyTrashScheduled: false }
  | { phase: "check_write_limit"; routeRan: false; emptyTrashScheduled: false }
  | { phase: "execute_route"; routeRan: false; emptyTrashScheduled: false }
  | {
      phase: "post_write_token_recheck";
      routeRan: boolean;
      emptyTrashScheduled: boolean;
      pending: PendingWriteFailure<TResponse>;
    }
  | {
      phase: "completed";
      routeRan: boolean;
      emptyTrashScheduled: boolean;
      decision: ApiWriteDecision<TResponse>;
    };

export type ApiWriteEvent<TResponse> =
  | { type: "begin_write" }
  | { type: "write_limit_checked"; result: WriteLimitOutcome }
  | { type: "route_completed"; result: RouteOutcome<TResponse>; emptyTrashScheduled: true }
  | { type: "token_rechecked"; live: boolean | null };

export function initialApiWriteState<TResponse>(): ApiWriteState<TResponse> {
  return { phase: "authenticated", routeRan: false, emptyTrashScheduled: false };
}

export function classifyRouteResponse(res: { ok: boolean; status: number }): "ok_2xx" | "unauthorized_401" | "non_ok_response" {
  if (res.ok) return "ok_2xx";
  if (res.status === 401) return "unauthorized_401";
  return "non_ok_response";
}

function resolveLiveFailure<TResponse>(pending: PendingWriteFailure<TResponse>): ApiWriteDecision<TResponse> {
  switch (pending.kind) {
    case "missing_binding":
      return { kind: "fail_503_misconfigured" };
    case "rate_limited":
      return { kind: "fail_429_rate_limited" };
    case "non_ok_response":
      return { kind: "return_response", response: pending.response };
    case "unexpected_error":
      return { kind: "rethrow", error: pending.error };
  }
}

/** Pure transition function for the API write lifecycle state machine. */
export function transitionApiWrite<TResponse>(
  state: ApiWriteState<TResponse>,
  event: ApiWriteEvent<TResponse>,
): ApiWriteState<TResponse> {
  if (state.phase === "authenticated" && event.type === "begin_write") {
    return {
      phase: transitionPhase(API_WRITE_TRANSITIONS, state.phase, "check_write_limit", "ApiWriteLifecycle"),
      routeRan: false,
      emptyTrashScheduled: false,
    };
  }
  if (state.phase === "check_write_limit" && event.type === "write_limit_checked") {
    if (event.result.kind === "allowed") {
      return {
        phase: transitionPhase(API_WRITE_TRANSITIONS, state.phase, "execute_route", "ApiWriteLifecycle"),
        routeRan: false,
        emptyTrashScheduled: false,
      };
    }
    const pending: PendingWriteFailure<TResponse> =
      event.result.kind === "limit_threw"
        ? { kind: "unexpected_error", error: event.result.error }
        : event.result;
    return {
      phase: transitionPhase(API_WRITE_TRANSITIONS, state.phase, "post_write_token_recheck", "ApiWriteLifecycle"),
      routeRan: false,
      emptyTrashScheduled: false,
      pending,
    };
  }
  if (state.phase === "execute_route" && event.type === "route_completed") {
    if (!event.emptyTrashScheduled) {
      throw new Error("ApiWriteLifecycle requires emptyTrashScheduled before leaving execute_route");
    }
    if (event.result.kind === "ok_2xx" || event.result.kind === "unauthorized_401") {
      return {
        phase: transitionPhase(API_WRITE_TRANSITIONS, state.phase, "completed", "ApiWriteLifecycle"),
        routeRan: true,
        emptyTrashScheduled: true,
        decision: { kind: "return_response", response: event.result.response },
      };
    }
    return {
      phase: transitionPhase(API_WRITE_TRANSITIONS, state.phase, "post_write_token_recheck", "ApiWriteLifecycle"),
      routeRan: true,
      emptyTrashScheduled: true,
      pending: event.result,
    };
  }
  if (state.phase === "post_write_token_recheck" && event.type === "token_rechecked") {
    const decision: ApiWriteDecision<TResponse> =
      event.live === null
        ? { kind: "fail_503_recheck_busy" }
        : !event.live
          ? { kind: "fail_401_revoked" }
          : resolveLiveFailure(state.pending);
    return {
      phase: transitionPhase(API_WRITE_TRANSITIONS, state.phase, "completed", "ApiWriteLifecycle"),
      routeRan: state.routeRan,
      emptyTrashScheduled: state.emptyTrashScheduled,
      decision,
    };
  }
  throw new Error(`Invalid ApiWriteLifecycle event ${event.type} in phase ${state.phase}`);
}

// ---------------------------------------------------------------------------
// 2. ZipInflateBatch (src/zip.ts verifyBytes batch abort & reader lifecycle)
// ---------------------------------------------------------------------------

export type ZipBatchPhase = "running" | "aborted";

export const ZIP_BATCH_TRANSITIONS: TransitionGraph<ZipBatchPhase> = {
  running: ["aborted"],
  aborted: ["aborted"],
};

export interface ZipInflateBatchState<R> {
  phase: ZipBatchPhase;
  readers: Set<R>;
}

export function createZipInflateBatch<R>(): ZipInflateBatchState<R> {
  return { phase: "running", readers: new Set<R>() };
}

export function isZipBatchAborted<R>(batch: ZipInflateBatchState<R>): boolean {
  return batch.phase === "aborted";
}

/** Registers an acquired reader; returns false if the batch is already aborted. */
export function registerZipReader<R>(batch: ZipInflateBatchState<R>, reader: R): boolean {
  batch.readers.add(reader);
  return batch.phase === "running";
}

export function releaseZipReader<R>(batch: ZipInflateBatchState<R>, reader: R): void {
  batch.readers.delete(reader);
}

/** Transitions a running batch to aborted and cancels every active reader once. */
export function abortZipBatch<R>(batch: ZipInflateBatchState<R>, cancelReader: (reader: R) => void): void {
  if (batch.phase === "aborted") return;
  batch.phase = transitionPhase(ZIP_BATCH_TRANSITIONS, batch.phase, "aborted", "ZipInflateBatch");
  for (const reader of batch.readers) cancelReader(reader);
}

// ---------------------------------------------------------------------------
// 3. EraseWorkflow & EraseSweepLifecycle (src/index.ts /erase & src/store.ts)
// ---------------------------------------------------------------------------

export type EraseSweepPhase = "absent" | "due" | "backed_off";

export const ERASE_SWEEP_TRANSITIONS: TransitionGraph<EraseSweepPhase> = {
  absent: ["due"],
  due: ["absent", "backed_off", "due"],
  backed_off: ["absent", "due"],
};

export type EraseSweepEvent = "enqueued" | "bodies_deleted" | "sweep_failed" | "backoff_elapsed";

export function transitionEraseSweep(phase: EraseSweepPhase, event: EraseSweepEvent): EraseSweepPhase {
  switch (event) {
    case "enqueued":
      return transitionPhase(ERASE_SWEEP_TRANSITIONS, phase, "due", "EraseSweep");
    case "bodies_deleted":
      return phase === "absent" ? "absent" : transitionPhase(ERASE_SWEEP_TRANSITIONS, phase, "absent", "EraseSweep");
    case "sweep_failed":
      return transitionPhase(ERASE_SWEEP_TRANSITIONS, phase, "backed_off", "EraseSweep");
    case "backoff_elapsed":
      return transitionPhase(ERASE_SWEEP_TRANSITIONS, phase, "due", "EraseSweep");
  }
}

export type EraseWorkflowPhase =
  | "init"
  | "origin_checked"
  | "sign_in_fresh"
  | "target_loaded"
  | "confirmed"
  | "erased"
  | "rejected";

export const ERASE_WORKFLOW_TRANSITIONS: TransitionGraph<EraseWorkflowPhase> = {
  init: ["origin_checked", "rejected"],
  origin_checked: ["sign_in_fresh", "rejected"],
  sign_in_fresh: ["target_loaded", "rejected"],
  target_loaded: ["confirmed", "rejected"],
  confirmed: ["erased", "rejected"],
  erased: [],
  rejected: [],
};

export type EraseWorkflowEvent =
  | { type: "check_origin"; sameOrigin: boolean }
  | { type: "check_sign_in"; fresh: boolean }
  | { type: "load_target"; found: boolean }
  | { type: "check_confirm"; confirmed: boolean }
  | { type: "commit_erase"; outcome: "erased" | "not-found" | "stale-sign-in" };

export type EraseWorkflowState =
  | { phase: "init" }
  | { phase: "origin_checked" }
  | { phase: "sign_in_fresh" }
  | { phase: "target_loaded" }
  | { phase: "confirmed" }
  | { phase: "erased"; sweepPhase: "due" }
  | { phase: "rejected"; status: 200 | 403 | 404; code: "refused" | "stale-sign-in" | "no-share" | "confirm" };

export function decideEraseShareOutcome(deletedShares: number, revocationsFound: number): "erased" | "not-found" | "stale-sign-in" {
  if (deletedShares > 0) return "erased";
  return revocationsFound > 0 ? "stale-sign-in" : "not-found";
}

export function transitionEraseWorkflow(state: EraseWorkflowState, event: EraseWorkflowEvent): EraseWorkflowState {
  if (state.phase === "init" && event.type === "check_origin") {
    return event.sameOrigin
      ? { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "origin_checked", "EraseWorkflow") }
      : { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "rejected", "EraseWorkflow"), status: 403, code: "refused" };
  }
  if (state.phase === "origin_checked" && event.type === "check_sign_in") {
    return event.fresh
      ? { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "sign_in_fresh", "EraseWorkflow") }
      : { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "rejected", "EraseWorkflow"), status: 403, code: "stale-sign-in" };
  }
  if (state.phase === "sign_in_fresh" && event.type === "load_target") {
    return event.found
      ? { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "target_loaded", "EraseWorkflow") }
      : { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "rejected", "EraseWorkflow"), status: 404, code: "no-share" };
  }
  if (state.phase === "target_loaded" && event.type === "check_confirm") {
    return event.confirmed
      ? { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "confirmed", "EraseWorkflow") }
      : { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "rejected", "EraseWorkflow"), status: 200, code: "confirm" };
  }
  if (state.phase === "confirmed" && event.type === "commit_erase") {
    if (event.outcome === "erased") {
      return {
        phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "erased", "EraseWorkflow"),
        sweepPhase: transitionPhase(ERASE_SWEEP_TRANSITIONS, "absent", "due", "EraseSweep"),
      };
    }
    return event.outcome === "stale-sign-in"
      ? { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "rejected", "EraseWorkflow"), status: 403, code: "stale-sign-in" }
      : { phase: transitionPhase(ERASE_WORKFLOW_TRANSITIONS, state.phase, "rejected", "EraseWorkflow"), status: 404, code: "no-share" };
  }
  throw new Error(`Invalid EraseWorkflow event ${event.type} in phase ${state.phase}`);
}

// ---------------------------------------------------------------------------
// 4. ShareSettingsConcurrency (src/store.ts, src/ui-api.ts, src/share-settings.ts)
// ---------------------------------------------------------------------------

export type ShareSettingsPhase =
  | "idle"
  | "loaded"
  | "saving"
  | "saved"
  | "conflicted"
  | "stale"
  | "missing";

export const SHARE_SETTINGS_TRANSITIONS: TransitionGraph<ShareSettingsPhase> = {
  idle: ["loaded", "missing"],
  loaded: ["saving", "loaded"],
  saving: ["saved", "conflicted", "stale", "missing"],
  saved: ["loaded", "saving"],
  conflicted: ["loaded", "saving"],
  stale: [],
  missing: [],
};

export function resolveExpectedSettingsRevision(
  hasAccessChange: boolean,
  expectedRevision?: number,
): number | undefined {
  if (expectedRevision !== undefined) return expectedRevision;
  return hasAccessChange ? -1 : undefined;
}

export function decideShareSettingsOutcome(
  updated: boolean,
  revocationsFound: number,
  existingFound: boolean,
): "saved" | "stale" | "conflict" | "missing" {
  if (updated) return "saved";
  // Stale sign-in takes precedence over conflict and missing so revoked sessions cannot probe Share state.
  if (revocationsFound > 0) return "stale";
  return existingFound ? "conflict" : "missing";
}

export type ShareSettingsState =
  | { phase: "idle"; revision: null }
  | { phase: "loaded"; revision: number }
  | { phase: "saving"; revision: number; hasAccessChange: boolean; expectedRevision?: number }
  | { phase: "saved"; revision: number }
  | { phase: "conflicted"; revision: number }
  | { phase: "stale" }
  | { phase: "missing" };

export type ShareSettingsEvent =
  | { type: "load"; found: boolean; revision?: number }
  | { type: "submit"; hasAccessChange: boolean; expectedRevision?: number }
  | { type: "resolve"; updated: boolean; revocationsFound: number; existingFound: boolean; nextRevision?: number };

export function initialShareSettingsState(): ShareSettingsState {
  return { phase: "idle", revision: null };
}

/** Pure transition function for the Author Share Settings optimistic-concurrency lifecycle. */
export function transitionShareSettings(
  state: ShareSettingsState,
  event: ShareSettingsEvent,
): ShareSettingsState {
  if ((state.phase === "idle" || state.phase === "loaded" || state.phase === "saved" || state.phase === "conflicted") && event.type === "load") {
    if (!event.found || event.revision === undefined) {
      return { phase: transitionPhase(SHARE_SETTINGS_TRANSITIONS, state.phase, "missing", "ShareSettingsConcurrency") };
    }
    return {
      phase: transitionPhase(SHARE_SETTINGS_TRANSITIONS, state.phase, "loaded", "ShareSettingsConcurrency"),
      revision: event.revision,
    };
  }
  if ((state.phase === "loaded" || state.phase === "saved" || state.phase === "conflicted") && event.type === "submit") {
    return {
      phase: transitionPhase(SHARE_SETTINGS_TRANSITIONS, state.phase, "saving", "ShareSettingsConcurrency"),
      revision: state.revision,
      hasAccessChange: event.hasAccessChange,
      expectedRevision: resolveExpectedSettingsRevision(event.hasAccessChange, event.expectedRevision),
    };
  }
  if (state.phase === "saving" && event.type === "resolve") {
    const outcome = decideShareSettingsOutcome(event.updated, event.revocationsFound, event.existingFound);
    if (outcome === "saved") {
      return {
        phase: transitionPhase(SHARE_SETTINGS_TRANSITIONS, state.phase, "saved", "ShareSettingsConcurrency"),
        revision: event.nextRevision ?? state.revision + 1,
      };
    }
    if (outcome === "stale") {
      return { phase: transitionPhase(SHARE_SETTINGS_TRANSITIONS, state.phase, "stale", "ShareSettingsConcurrency") };
    }
    if (outcome === "conflict") {
      return {
        phase: transitionPhase(SHARE_SETTINGS_TRANSITIONS, state.phase, "conflicted", "ShareSettingsConcurrency"),
        revision: event.nextRevision ?? state.revision,
      };
    }
    return { phase: transitionPhase(SHARE_SETTINGS_TRANSITIONS, state.phase, "missing", "ShareSettingsConcurrency") };
  }
  throw new Error(`Invalid ShareSettingsConcurrency event ${event.type} in phase ${state.phase}`);
}

// UiAssetDelivery. RFC 9110 §13.1.2 uses weak comparison. Commas and
// asterisks inside a quoted opaque tag are data, never list separators.
export function decideUiAssetResponse(
  method: "GET" | "HEAD",
  ifNoneMatch: string | null,
  etag: string,
): "not-modified" | "headers-only" | "body" {
  const list = ifNoneMatch?.trim();
  if (list === "*" || list === etag) return "not-modified";
  if (list) {
    // Sticky scans cannot skip malformed members to find a later match.
    const member = /[ \t,]*(?:W\/)?("[^"]*")[ \t]*/y;
    for (let match = member.exec(list); match; match = member.exec(list)) {
      if (match[1] === etag) return "not-modified";
      if (list[member.lastIndex] !== ",") break;
    }
  }
  return method === "HEAD" ? "headers-only" : "body";
}

// ---------------------------------------------------------------------------
// 5. ShareSettingsClient (src/ui/components/ShareSettingsApp.tsx)
// ---------------------------------------------------------------------------

export type ShareSettingsClientError =
  | { status: number; code: string }
  | { status: null; code: null };

export type ShareSettingsClientAction =
  | { kind: "expire_and_clear" }
  | { kind: "show_stale" }
  | { kind: "show_conflict" }
  | { kind: "show_generic_error" };

/** Classifies save/reload failures so expired sessions always clear private data and stale sign-ins stay distinct. */
export function classifyShareSettingsClientError(
  err: ShareSettingsClientError,
  op: "save" | "reload",
): ShareSettingsClientAction {
  if (err.status === 401 || err.code === "session_expired") {
    return { kind: "expire_and_clear" };
  }
  if (err.code === "stale_sign_in") {
    return { kind: "show_stale" };
  }
  if (op === "save" && (err.status === 409 || err.code === "conflict")) {
    return { kind: "show_conflict" };
  }
  return { kind: "show_generic_error" };
}

// ---------------------------------------------------------------------------
// 6. BoardRequest (src/ui/use-request.ts)
// ---------------------------------------------------------------------------

export type BoardRequestOutcome = "ok" | "err" | "auth401";

export function decideBoardRequestFailure(
  status: number | null,
  remainingRetries: number,
): "expire" | "retry" | "error" {
  if (status === 401) return "expire";
  return remainingRetries > 0 ? "retry" : "error";
}

// ---------------------------------------------------------------------------
// 7. BodyCacheLifecycle (src/index.ts & src/cache.ts)
// ---------------------------------------------------------------------------

export function decideBodyCacheRead(
  authorized: boolean,
  live: boolean,
  cachedVersion: number,
  currentVersion: number,
): "deny" | "hit" | "miss" {
  if (!authorized || !live) return "deny";
  return cachedVersion > 0 && cachedVersion === currentVersion ? "hit" : "miss";
}

// ---------------------------------------------------------------------------
// 8. CasUploadNegotiation (packages/cli/src/api.ts)
// ---------------------------------------------------------------------------

export function verifyCasUploadBlob(
  expectedSha256: string,
  expectedSize: number,
  actualSha256: string,
  actualSize: number,
): boolean {
  return expectedSize === actualSize && expectedSha256 === actualSha256;
}
