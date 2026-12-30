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
