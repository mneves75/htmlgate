export function readBootPayload<T extends { kind: string }>(): T | null {
  const el = document.getElementById("htmlgate-boot");
  if (!el || !el.textContent) return null;
  try {
    const parsed: unknown = JSON.parse(el.textContent);
    if (typeof parsed !== "object" || parsed === null || !("kind" in parsed)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

export function expireSession(): void {
  const link = document.createElement("a");
  link.href = "/";
  link.textContent = document.documentElement.lang === "pt-BR"
    ? "Sessão expirada. Entre novamente."
    : "Session expired. Sign in again.";
  document.body.replaceChildren(link);
  link.focus();
}

export function mountRoot(id: string, node: Node): void {
  const target = document.getElementById(`htmlgate-${id}-root`);
  if (!target) return;
  target.replaceChildren(node);
  target.dataset.uiMounted = "true";
}

export function parseSsrTags(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out = Object.create(null) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}
