import { classifyShareSettingsClientError } from "../../src/state-machines.ts";

let phase: "idle" | "saving" | "reloading" | "expired" | "error" = "idle";
let hasVisiblePrivateData = true;
let errorKind: "none" | "session_expired" | "stale_sign_in" | "conflict" | "generic" = "none";
let lastAction: "none" | "save_401" | "reload_401" | "reload_stale" = "none";

export function startSave() {
  if (phase !== "idle" && phase !== "error") return;
  phase = "saving";
}

export function startReload() {
  if (phase !== "idle" && phase !== "error") return;
  phase = "reloading";
}

export function settleSave(outcome: "ok" | "session_expired" | "http_401" | "stale" | "conflict" | "other") {
  if (phase !== "saving") return;
  if (outcome === "ok") {
    phase = "idle";
    errorKind = "none";
    lastAction = "none";
    return;
  }
  const err = outcome === "http_401"
    ? { status: 401, code: "unauthorized" }
    : outcome === "session_expired"
      ? { status: 401, code: "session_expired" }
      : outcome === "stale"
        ? { status: 403, code: "stale_sign_in" }
        : outcome === "conflict"
          ? { status: 409, code: "conflict" }
          : { status: 500, code: "request_failed" };
  lastAction = outcome === "http_401" || outcome === "session_expired" ? "save_401" : "none";
  const decision = classifyShareSettingsClientError(err, "save");
  if (decision.kind === "expire_and_clear") {
    phase = "expired";
    hasVisiblePrivateData = false;
    errorKind = "session_expired";
    return;
  }
  phase = "error";
  errorKind = decision.kind === "show_stale" ? "stale_sign_in" : decision.kind === "show_conflict" ? "conflict" : "generic";
}

export function settleReload(outcome: "ok" | "session_expired" | "http_401" | "stale" | "other") {
  if (phase !== "reloading") return;
  if (outcome === "ok") {
    phase = "idle";
    errorKind = "none";
    lastAction = "none";
    return;
  }
  const err = outcome === "http_401"
    ? { status: 401, code: "unauthorized" }
    : outcome === "session_expired"
      ? { status: 401, code: "session_expired" }
      : outcome === "stale"
        ? { status: 403, code: "stale_sign_in" }
        : { status: 500, code: "request_failed" };
  lastAction = outcome === "http_401" || outcome === "session_expired" ? "reload_401" : outcome === "stale" ? "reload_stale" : "none";
  const decision = classifyShareSettingsClientError(err, "reload");
  if (decision.kind === "expire_and_clear") {
    phase = "expired";
    hasVisiblePrivateData = false;
    errorKind = "session_expired";
    return;
  }
  phase = "error";
  errorKind = decision.kind === "show_stale" ? "stale_sign_in" : "generic";
}

export const expiredHidesPrivateData = (): boolean =>
  phase !== "expired" || !hasVisiblePrivateData;

export const save401ExpiresSession = (): boolean =>
  lastAction !== "save_401" || (phase === "expired" && !hasVisiblePrivateData);

export const reload401ExpiresSession = (): boolean =>
  lastAction !== "reload_401" || (phase === "expired" && !hasVisiblePrivateData);

export const reloadStaleIsDistinguished = (): boolean =>
  lastAction !== "reload_stale" || errorKind === "stale_sign_in";
