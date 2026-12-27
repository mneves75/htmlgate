import { useLayoutEffect, useState } from "react";
import { decideBoardRequestFailure } from "../state-machines";
import { UiApiError } from "./api";
import { expireSession } from "./boot";

type Result<T> = { data: T; phase: "loading" | "ready" | "error" };
const FRESH_MS = 15_000;
const CACHE_PAGES = 16;

// The first page is embedded by the Worker. Each board owns its cache until navigation.
export function useRequest<T>(key: string, load: (query: string, signal: AbortSignal) => Promise<T>, initial: T) {
  const [cache] = useState(() => new Map([[key, { data: initial, at: Date.now() }]]));
  const [result, setResult] = useState<Result<T>>({ data: initial, phase: "ready" });
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < FRESH_MS) {
      setResult(prev => prev.phase === "ready" && prev.data === hit.data ? prev : { data: hit.data, phase: "ready" });
      return;
    }

    setResult(prev => ({ data: prev.data, phase: "loading" }));
    let active = true;
    let controller: AbortController;
    let timer: ReturnType<typeof setTimeout>;
    async function read(remaining: number) {
      controller = new AbortController();
      timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const data = await load(key, controller.signal);
        if (!active) return;
        clearTimeout(timer);
        cache.delete(key);
        cache.set(key, { data, at: Date.now() });
        if (cache.size > CACHE_PAGES) cache.delete(cache.keys().next().value!);
        setResult({ data, phase: "ready" });
      } catch (error) {
        if (!active) return;
        clearTimeout(timer);
        const decision = decideBoardRequestFailure(error instanceof UiApiError ? error.status : null, remaining);
        if (decision === "expire") {
          cache.clear();
          expireSession();
          return;
        }
        if (decision === "retry") timer = setTimeout(() => void read(0), 1_000);
        else setResult(prev => ({ data: prev.data, phase: "error" }));
      }
    }
    void read(1);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [cache, key, load, retry]);

  return {
    data: result.data,
    isFetching: result.phase === "loading",
    isError: result.phase === "error",
    retry: () => setRetry(n => n + 1),
  };
}
