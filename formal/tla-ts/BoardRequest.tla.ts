import { decideBoardRequestFailure } from "../../src/state-machines.ts";

let current = 0;
let outstanding: number[] = [];
let phase: "ready" | "loading" | "error" | "expired" = "ready";
let retried = false;
let seenAuth401 = false;
let shown = 0;
let lastGood = 0;
let cacheSize = 1;

export function choose(cached: boolean) {
  if (phase === "expired" || current >= 3) return;
  current += 1;
  retried = false;
  if (cached) {
    phase = "ready";
    shown = current;
    lastGood = current;
  } else {
    phase = "loading";
    if (!outstanding.includes(current)) outstanding = [...outstanding, current];
  }
}

export function settle(id: 1 | 2 | 3, outcome: "ok" | "err" | "auth401") {
  if (phase === "expired" || !outstanding.includes(id)) return;
  if (id !== current) {
    outstanding = outstanding.filter((x) => x !== id);
    return;
  }
  if (outcome === "ok") {
    outstanding = outstanding.filter((x) => x !== id);
    phase = "ready";
    shown = id;
    lastGood = id;
    cacheSize = Math.min(cacheSize + 1, 3);
    return;
  }
  if (outcome === "auth401") seenAuth401 = true;
  const decision = decideBoardRequestFailure(outcome === "auth401" ? 401 : 503, retried ? 0 : 1);
  if (decision === "expire") {
    outstanding = outstanding.filter((x) => x !== id);
    phase = "expired";
    shown = 0;
    cacheSize = 0;
    retried = false;
    return;
  }
  if (decision === "retry") {
    retried = true;
    return;
  }
  outstanding = outstanding.filter((x) => x !== id);
  phase = "error";
}

export const expiredClearsStateAndNoRetry = (): boolean =>
  phase !== "expired" || (shown === 0 && cacheSize === 0 && !retried);

export const auth401ExpiresAndNeverRetries = (): boolean =>
  !seenAuth401 || (phase === "expired" && shown === 0 && cacheSize === 0 && !retried);

export const keepLastSuccessWhenActive = (): boolean =>
  phase === "expired" || shown === lastGood;

export const failureAfterRetry = (): boolean =>
  phase !== "error" || (retried && lastGood < current);
