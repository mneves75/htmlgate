const MAX_CACHE_PURGE_TAGS = 100;

export function purgeShareCache(ctx: ExecutionContext | undefined, slugs: string | Iterable<string>): void {
  const purgeFn = ctx?.cache?.purge;
  if (!purgeFn || !ctx?.waitUntil) return;
  const list = typeof slugs === "string" ? [slugs] : [...new Set(slugs)].filter(Boolean);
  if (list.length === 0) return;
  const tasks: Promise<unknown>[] = [];
  for (let i = 0; i < list.length; i += MAX_CACHE_PURGE_TAGS) {
    const tags = list.slice(i, i + MAX_CACHE_PURGE_TAGS).map((s) => `share-${s}`);
    tasks.push(
      Promise.resolve()
        .then(() => purgeFn.call(ctx.cache, { tags }))
        .catch((e) => console.error("cache purge", e)),
    );
  }
  ctx.waitUntil(Promise.all(tasks));
}
