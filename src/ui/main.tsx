import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { MetricsBoardApp } from "./components/MetricsBoardApp";
import { ShareSettingsApp } from "./components/ShareSettingsApp";
import { SharesBoardApp } from "./components/SharesBoardApp";
import { TokensBoardApp } from "./components/TokensBoardApp";
import type { BootPayload } from "./types";

function readBootPayload(): BootPayload | null {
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

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function mount() {
  const boot = readBootPayload();
  if (!boot) return;

  if (boot.kind === "home") {
    const target = document.getElementById("htmlgate-shares-root");
    if (!target) return;
    target.dataset.uiMounted = "true";
    createRoot(target).render(
      <QueryClientProvider client={queryClient}>
        <SharesBoardApp lang={boot.lang} initial={boot.initial} />
      </QueryClientProvider>,
    );
    return;
  }

  if (boot.kind === "metrics") {
    const target = document.getElementById("htmlgate-metrics-root");
    if (!target) return;
    target.dataset.uiMounted = "true";
    createRoot(target).render(
      <QueryClientProvider client={queryClient}>
        <MetricsBoardApp lang={boot.lang} initial={boot.initial} />
      </QueryClientProvider>,
    );
    return;
  }

  if (boot.kind === "tokens") {
    const target = document.getElementById("htmlgate-tokens-root");
    if (!target) return;
    target.dataset.uiMounted = "true";
    createRoot(target).render(
      <QueryClientProvider client={queryClient}>
        <TokensBoardApp lang={boot.lang} initial={boot.initial} />
      </QueryClientProvider>,
    );
    return;
  }

  if (boot.kind === "settings") {
    const target = document.getElementById("htmlgate-settings-root");
    if (!target) return;
    target.dataset.uiMounted = "true";
    createRoot(target).render(
      <QueryClientProvider client={queryClient}>
        <ShareSettingsApp
          lang={boot.lang}
          initial={boot.initial}
          initialNote={boot.note}
        />
      </QueryClientProvider>,
    );
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mount, { once: true });
} else {
  mount();
}
