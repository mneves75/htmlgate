/** The one way these scripts make a request: a redirect is never followed, since a token would go along, and none waits forever. */
export const send = (url: string, init: RequestInit = {}, ms = 10_000): Promise<Response> =>
  // oxlint-disable-next-line no-restricted-globals -- the wrapper itself
  fetch(url, { ...init, redirect: "manual", signal: init.signal ?? AbortSignal.timeout(ms) });

/** `raw` as a number of at least `min`, else `fallback`. Number() turns a typo into NaN, which passes every budget comparison. */
export function numberOr(raw: string | undefined, fallback: number, min: number): number {
  const n = Number(raw?.trim() || Number.NaN);
  return Number.isFinite(n) && n >= min ? n : fallback;
}
