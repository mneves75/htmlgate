const MAX_CACHE_PURGE_TAGS = 100;
const STALE = "The cached copy stays until it expires, but each read checks access first.";

type BodyCacheRpc = {
  fetch(req: Request): Promise<Response>;
  purgeShare?(slugs: string[]): Promise<{ ok?: boolean; success?: boolean; errors?: unknown[] } | void>;
};
type ExportsWithBodyCache = { BodyCache?: BodyCacheRpc };

export function purgeShareCache(ctx: ExecutionContext | undefined, slugs: string | Iterable<string>, enabled = false): void {
  if (!enabled) return;
  const bodyCache = (ctx?.exports as ExportsWithBodyCache | undefined)?.BodyCache;
  if (!bodyCache?.purgeShare || !ctx?.waitUntil) return;
  const list = [...new Set(typeof slugs === "string" ? [slugs] : slugs)].filter(Boolean);
  if (list.length === 0) return;
  ctx.waitUntil(
    Promise.resolve()
      .then(() => bodyCache.purgeShare!(list))
      .then((res) => {
        if (res && typeof res === "object" && (res.ok === false || res.success === false)) {
          console.error("cache purge", res, STALE);
        }
      })
      .catch((e) => console.error("cache purge", e, STALE)),
  );
}

export { MAX_CACHE_PURGE_TAGS };
