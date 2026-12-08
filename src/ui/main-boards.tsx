import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { onDomReady, queryClient, readBootPayload } from "./boot";
import { MetricsBoardApp } from "./components/MetricsBoardApp";
import { SharesBoardApp } from "./components/SharesBoardApp";
import { TokensBoardApp } from "./components/TokensBoardApp";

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
  }
}

onDomReady(mount);
