import type { ShareVisibility } from "../share-visibility";
import { classifyShareSettingsClientError } from "../state-machines";
import { fetchUiShareSettings, saveUiShareSettings, UiApiError, type ShareSettingsPatch } from "./api";
import { expireSession, parseSsrTags } from "./boot";
import { emailChips, tagChips, tagOptions } from "./chips.ts";
import { decodeTagToken, parseEmailInputDraft, parseTagInputDraft } from "./email-tag";
import type { SettingsDict } from "./settings-i18n";
import { html } from "./table.ts";
import type { TagFacet, UiShareSettingsData } from "./types";

type Tags = Record<string, string>;
const tagsKey = (tags: Tags) => JSON.stringify(Object.entries(tags).sort());

/**
 * The form the Worker wrote, made to work. Nothing here draws the form again: the script finds its parts and only
 * rewrites the two lists, so the page does not move when the script starts.
 */
export function mountShareSettings(t: SettingsDict): void {
  const root = document.getElementById("htmlgate-settings-root");
  const form = root?.querySelector("form");
  if (!root || !form) return;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => form.querySelector<T>(`#settings-${id}`)!;
  const part = (name: string) => ({
    input: $<HTMLInputElement>(`${name}-input`), err: $(`${name}-err`), list: $(`${name}-list`),
    count: $(`${name}-count`), clear: $<HTMLButtonElement>(`${name}-clear`), add: $(`${name}-add`),
  });
  const E = part("emails"), T = part("tags");
  const status = $("status"), banner = $("banner"), offer = $<HTMLDataListElement>("offer");
  const save = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const radios = [...form.querySelectorAll<HTMLInputElement>("[name=visibility]")];
  const slug = location.pathname.split("/")[2]!;
  const visibility = () => radios.find((r) => r.checked)!.value as ShareVisibility;

  // What the page was sent with: the same values the form posts where no script runs.
  let emails = $<HTMLTextAreaElement>("emails").value.split("\n").filter(Boolean);
  let tags: Tags = parseSsrTags($<HTMLTextAreaElement>("tags").value);
  let suggested: TagFacet[] = [...offer.options].map((o) => ({ ...decodeTagToken(o.value)!, count: 0 }));
  let base = { visibility: visibility(), emails, tags, revision: (form.elements.namedItem("revision") as HTMLInputElement).value };
  let busy = false;
  let conflict = false;
  let saved = false;
  for (const n of form.querySelectorAll(".hg-nojs")) n.remove();

  const dirty = () =>
    visibility() !== base.visibility || emails.join() !== base.emails.join() || tagsKey(tags) !== tagsKey(base.tags) ||
    E.input.value.trim() !== "" || T.input.value.trim() !== "";
  const fail = (f: typeof E, message: string | null) => {
    f.err.textContent = message ?? "";
    f.input.setAttribute("aria-invalid", String(message !== null));
  };
  const say = (error: string | null) => {
    banner.innerHTML = error === null ? "" : html`<div class="notice err" role="alert"><p>${error}</p>${conflict && html`<button type="button" class="hg-btn-secondary" data-reload>${t.reloadLatest}</button>`}</div>`.s;
  };
  const sync = () => {
    for (const c of form.elements) (c as HTMLInputElement).disabled = busy;
    E.clear.disabled = busy || emails.length === 0;
    T.clear.disabled = busy || Object.keys(tags).length === 0;
    save.textContent = busy ? t.saving : t.save;
    status.className = saved ? "hg-notice-ok" : "hg-dirty-indicator";
    status.textContent = saved ? t.saved : dirty() && !busy ? t.unsavedChanges : "";
  };
  /** The lists are written again from what is held. The values come escaped from `html`, never as markup. */
  const draw = () => {
    E.list.innerHTML = emailChips(t, emails).s;
    T.list.innerHTML = tagChips(t, tags).s;
    offer.innerHTML = tagOptions(suggested, tags).s;
    E.count.textContent = t.emailCount(emails.length);
    T.count.textContent = t.tagCount(Object.keys(tags).length);
    sync();
  };
  /** An edit: what was said about the last save no longer describes the form. */
  const edited = () => {
    saved = false;
    say(null);
    draw();
  };
  const take = (next: Pick<UiShareSettingsData, "visibility" | "emails" | "tags" | "revision">) => {
    emails = [...next.emails];
    tags = { ...next.tags };
    base = { visibility: next.visibility, emails, tags, revision: next.revision };
    for (const r of radios) r.checked = r.value === next.visibility;
    conflict = false;
  };

  /** Adds what is typed. False when it was refused: the reason is under the field and the text stays to be fixed. */
  const addEmails = (raw = E.input.value): boolean => {
    const res = parseEmailInputDraft(raw, emails, t);
    emails = res.next;
    E.input.value = res.remainingDraft;
    fail(E, res.error);
    edited();
    return res.error === null;
  };
  const addTags = (): boolean => {
    const res = parseTagInputDraft(T.input.value, tags, t);
    fail(T, res.ok ? null : res.error);
    if (res.ok) {
      tags = res.next;
      T.input.value = "";
    }
    edited();
    return res.ok;
  };
  const drop = (f: typeof E, change: () => void) => {
    change();
    fail(f, null);
    edited();
  };
  const withoutTag = (key: string | undefined): Tags => Object.fromEntries(Object.entries(tags).filter(([k]) => k !== key));

  const failed = (err: unknown, op: "save" | "reload") => {
    busy = false;
    const next = classifyShareSettingsClientError(err instanceof UiApiError ? { status: err.status, code: err.code } : { status: null, code: null }, op);
    // The private values leave the page with everything else on it.
    if (next.kind === "expire_and_clear") return expireSession();
    conflict ||= next.kind === "show_conflict";
    say(next.kind === "show_stale" ? t.staleError : next.kind === "show_conflict" ? t.conflictError : t.saveError);
    sync();
  };
  const reload = () => {
    if (busy) return;
    busy = true;
    sync();
    fetchUiShareSettings(slug).then((latest) => {
      suggested = latest.suggestedTags;
      take(latest);
      E.input.value = T.input.value = "";
      fail(E, null);
      fail(T, null);
      busy = false;
      edited();
    }, (err) => failed(err, "reload"));
  };

  form.addEventListener("click", (e) => {
    const b = (e.target as Element).closest("button");
    const key = b?.dataset.rm;
    if (!b) return;
    const f = E.list.contains(b) || b === E.clear ? E : T;
    const at = [...f.list.querySelectorAll("button")].indexOf(b);
    if (b === E.add) addEmails();
    else if (b === T.add) addTags();
    else if (b === E.clear) drop(E, () => { emails = []; });
    else if (b === T.clear) drop(T, () => { tags = {}; });
    else if ("reload" in b.dataset) reload();
    else if (key === undefined) return;
    else if (E.list.contains(b)) drop(E, () => { emails = emails.filter((x) => x !== key); });
    else drop(T, () => { tags = withoutTag(key); });
    // The pressed button went with its list: the one now in its place takes the focus, or Add when none is left.
    // Never the text field, which would open a phone's keyboard over the list.
    const left = f.list.querySelectorAll("button");
    if (!form.contains(document.activeElement)) (left[Math.min(at, left.length - 1)] ?? f.add).focus({ preventScroll: true });
  });
  form.addEventListener("change", (e) => { if (radios.includes(e.target as HTMLInputElement)) edited(); });
  form.addEventListener("input", (e) => {
    const f = e.target === E.input ? E : e.target === T.input ? T : null;
    if (!f) return;
    if (f.err.textContent) fail(f, null);
    sync();
  });
  E.input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const v = E.input.value;
    if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === " " && v.includes("@"))) {
      e.preventDefault();
      addEmails();
    } else if (e.key === "Backspace" && v === "" && emails.length > 0) drop(E, () => { emails = emails.slice(0, -1); });
  });
  E.input.addEventListener("paste", (e) => {
    const pasted = e.clipboardData?.getData("text") ?? "";
    if (!/[\s,;]/.test(pasted)) return;
    e.preventDefault();
    addEmails(`${E.input.value} ${pasted}`);
  });
  E.input.addEventListener("blur", () => { if (E.input.value.trim()) addEmails(); });
  T.input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const v = T.input.value;
    if ((e.key === "Enter" || e.key === ",") && v.trim() !== "") {
      e.preventDefault();
      addTags();
    } else if (e.key === "Backspace" && v === "") drop(T, () => { tags = withoutTag(Object.keys(tags).pop()); });
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) return;
    say(null);
    if ((E.input.value.trim() && !addEmails()) || (T.input.value.trim() && !addTags())) return;
    const patch: ShareSettingsPatch = {};
    const access = visibility() !== base.visibility || emails.join() !== base.emails.join();
    if (visibility() !== base.visibility) patch.visibility = visibility();
    if (emails.join() !== base.emails.join()) patch.emails = emails;
    if (tagsKey(tags) !== tagsKey(base.tags)) patch.tags = tags;
    saved = Object.keys(patch).length === 0;
    if (saved) return sync();
    if (access) patch.expectedRevision = base.revision;
    busy = true;
    sync();
    saveUiShareSettings(slug, patch).then((next) => {
      take(next);
      busy = false;
      saved = true;
      draw();
    }, (err) => failed(err, "save"));
  });

  sync();
  root.dataset.uiMounted = "true";
}
