import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { onDomReady, queryClient, readBootPayload } from "./boot";
import { ShareSettingsApp } from "./components/ShareSettingsApp";

function mount() {
  const boot = readBootPayload();
  if (!boot || boot.kind !== "settings") return;
  const target = document.getElementById("htmlgate-settings-root");
  if (!target) return;
  target.dataset.uiMounted = "true";
  createRoot(target).render(
    <QueryClientProvider client={queryClient}>
      <ShareSettingsApp lang={boot.lang} initial={boot.initial} initialNote={boot.note} />
    </QueryClientProvider>,
  );
}

onDomReady(mount);
