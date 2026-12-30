import { parseArgs, type ParseArgsConfig } from "node:util";

/** A script's arguments. The usage line that --help prints, and that ends the answer to a wrong one, is also where scripts/lint.mjs finds the flags it takes. */
export function readArgs<const T extends ParseArgsConfig>(usage: string, config: T): ReturnType<typeof parseArgs<T>> {
  if ((config.args ?? process.argv.slice(2)).some((arg) => arg === "--help" || arg === "-h")) {
    console.log(usage);
    process.exit(0);
  }
  try {
    return parseArgs(config);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n${usage}`, { cause: e });
  }
}

/** The one way these scripts make a request: a redirect is never followed, since a token would go along, and none waits forever. */
export const send = (url: string, init: RequestInit = {}, ms = 10_000): Promise<Response> =>
  // oxlint-disable-next-line no-restricted-globals -- the wrapper itself
  fetch(url, { ...init, redirect: "manual", signal: init.signal ?? AbortSignal.timeout(ms) });

/** `raw` as a number of at least `min`, else `fallback`. Number() turns a typo into NaN, which passes every budget comparison. */
export function numberOr(raw: string | undefined, fallback: number, min: number): number {
  const n = Number(raw?.trim() || Number.NaN);
  return Number.isFinite(n) && n >= min ? n : fallback;
}
