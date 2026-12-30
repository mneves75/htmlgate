// Bodies in Cloudflare's cache, behind the gate: the platform caches this entrypoint's answers by URL, and only this Worker
// can call it. D1 decides who reads before each call, so a stale copy serves nobody new. Off unless setup's `bodyCache` is on.
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Config, Env, Incoming } from "./config";
import { fail, ok } from "./http";
import { Store, type StoredBody } from "./store";

const TAGS_PER_PURGE = 100;
const STALE = "Cached bodies stay until they expire; D1 still decides who reads them.";

export class BodyCache extends WorkerEntrypoint<Env> {
  async fetch(req: Request): Promise<Response> {
    const { slug, contentType, ...at } = JSON.parse(decodeURIComponent(new URL(req.url).pathname.slice(1))) as StoredBody & { slug: string; contentType: string };
    const body = await new Store(this.env.DB, this.env.BODIES).siteBytes(at);
    if (!body) return fail(404, "not_found", "Missing object.");
    return ok(body, contentType, { "cache-control": "public, max-age=31536000, immutable", "cache-tag": `share-${slug}` });
  }

  async purgeShare(slugs: string[]): Promise<void> {
    for (let i = 0; i < slugs.length; i += TAGS_PER_PURGE) {
      const tags = slugs.slice(i, i + TAGS_PER_PURGE).map((slug) => `share-${slug}`);
      const wrong = await this.ctx.cache!.purge({ tags }).then((r) => (r.success ? null : r.errors), (e: unknown) => e);
      if (wrong) console.error("cache purge", wrong, STALE);
    }
  }
}

const cacheOf = (ctx: ExecutionContext, cfg: Config) =>
  cfg.bodyCacheEnabled ? (ctx.exports as { BodyCache?: Pick<BodyCache, "fetch" | "purgeShare"> } | undefined)?.BodyCache : undefined;

/** One body of a Share: a page's HTML, or a site's file. */
export async function readBody({ ctx, cfg, store }: Incoming, slug: string, contentType: string, at: StoredBody): Promise<ReadableStream<Uint8Array> | null> {
  const cache = cacheOf(ctx, cfg);
  if (cache) {
    try {
      const res = await cache.fetch(new Request(`https://body-cache.internal/${encodeURIComponent(JSON.stringify({ slug, contentType, ...at }))}`));
      if (res.ok && res.body) return res.body;
      if (res.status === 404) return null;
    } catch (e) {
      console.error("cache read", e, "The body comes from R2 instead.");
    }
  }
  return store.siteBytes(at);
}

/** After a change that no cached body of these Shares should outlive. */
export function purgeShares(ctx: ExecutionContext, cfg: Config, slugs: string[]): void {
  const cache = cacheOf(ctx, cfg);
  if (cache && slugs.length) ctx.waitUntil(cache.purgeShare(slugs).catch((e) => console.error("cache purge", e, STALE)));
}
