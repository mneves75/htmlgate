import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

// Module scripts run after parsing, so the server-rendered fallback is already present.
export function mountApp(id: string, content: ReactNode) {
  const target = document.getElementById(`htmlgate-${id}-root`);
  if (!target) return;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
  });
  createRoot(target).render(<QueryClientProvider client={client}>{content}</QueryClientProvider>);
  target.dataset.uiMounted = "true";
}
