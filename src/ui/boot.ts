import { QueryClient } from "@tanstack/react-query";
import type { BootPayload } from "./types";

export function readBootPayload(): BootPayload | null {
  const el = document.getElementById("htmlgate-boot");
  if (!el || !el.textContent) return null;
  try {
    const parsed: unknown = JSON.parse(el.textContent);
    if (typeof parsed !== "object" || parsed === null || !("kind" in parsed)) return null;
    return parsed as BootPayload;
  } catch {
    return null;
  }
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export function onDomReady(mount: () => void): void {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
}
