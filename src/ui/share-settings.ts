// The settings form the Worker wrote, made to work. Nothing here draws the form again: the script finds its parts and only
// rewrites the two lists, so the page does not move when the script starts.
import { MAX_RECIPIENTS } from "../email.ts";
import { html } from "../html.ts";
import type { ShareVisibility } from "../share-visibility.ts";
import { MAX_TAGS } from "../tags.ts";
import { emailChips, tagChips } from "./chips.ts";
import { parseEmailInputDraft, parseTagInputDraft } from "./email-tag.ts";
import { SETTINGS_EN, SETTINGS_PT } from "./settings-i18n.ts";
import type { SettingsAnswer } from "./types.ts";

declare const __UI_LANG__: "en" | "pt-BR";
const t = __UI_LANG__ === "pt-BR" ? SETTINGS_PT : SETTINGS_EN;

const form = document.querySelector<HTMLFormElement>("#settings")!;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(`settings-${id}`) as T;
const part = (name: string) => ({
  input: $<HTMLInputElement>(`${name}-input`), err: $(`${name}-err`), list: $(`${name}-list`),
  count: $(`${name}-count`), clear: $<HTMLButtonElement>(`${name}-clear`), add: $(`${name}-add`),
});
const E = part("emails"), T = part("tags");
const status = $("status"), banner = $("banner"), offer = $<HTMLDataListElement>("offer");
const save = form.querySelector<HTMLButtonElement>(".hg-save-btn")!;
const radios = [...form.querySelectorAll<HTMLInputElement>("[name=visibility]")];
const visibility = () => radios.find((r) => r.checked)!.value as ShareVisibility;

type Tags = Record<string, string>;
const tagsKey = (tags: Tags) => JSON.stringify(Object.entries(tags).sort());

// What the page was sent with: the same values the form posts where no script runs.
let emails = $<HTMLTextAreaElement>("emails").defaultValue.split("\n").filter(Boolean);
let tags = JSON.parse($<HTMLTextAreaElement>("tags").defaultValue) as Tags;
/** The tags on offer. No key holds a colon, so the first one ends it. */
const offers = [...offer.options].map((option) => {
  const [key = ""] = option.value.split(":", 1);
  return { option, key, value: option.value.slice(key.length + 1) };
});
/**
 * What is stored. A choice made before this script ran is a change like any other, so the page's own mark says which mode
 * that is. A page that gives back a refused form does not say what is stored: then every field is a change.
 */
let base: Partial<SettingsAnswer> = {
  revision: form.querySelector<HTMLInputElement>("[name=revision]")!.value,
  ...(!("typed" in form.dataset) && { visibility: radios.find((r) => r.defaultChecked)!.value as ShareVisibility, emails, tags }),
};
let busy = false;
let saved = false;
for (const n of form.querySelectorAll(".hg-nojs")) n.remove();

/** The fields that differ from what is stored: what a save sends. */
const changes = () => ({
  visibility: visibility() === base.visibility ? undefined : visibility(),
  emails: emails.join() === base.emails?.join() ? undefined : emails,
  tags: base.tags && tagsKey(tags) === tagsKey(base.tags) ? undefined : tags,
});
const some = (sent: object) => Object.values(sent).some(Boolean);
const dirty = () => some(changes()) || E.input.value.trim() !== "" || T.input.value.trim() !== "";
const fail = (f: typeof E, message: string | null) => {
  f.err.textContent = message ?? "";
  f.input.setAttribute("aria-invalid", String(message !== null));
};
const say = (error: string | null, conflict = false) => {
  banner.innerHTML = error === null ? "" : html`<div class="notice err" role="alert"><p><strong>${error}</strong></p>${conflict && html`<button type="button" class="hg-btn-secondary" data-reload>${t.reloadLatest}</button>`}</div>`.s;
};
const sync = () => {
  for (const c of form.elements) (c as HTMLInputElement).disabled = busy;
  E.clear.disabled = busy || emails.length === 0;
  T.clear.disabled = busy || Object.keys(tags).length === 0;
  save.textContent = busy ? t.saving : t.save;
  status.className = saved ? "hg-notice-ok" : "";
  status.textContent = saved ? t.saved : dirty() && !busy ? t.unsavedChanges : "";
};
/** The lists are written again from what is held. The values come escaped from `html`, never as markup. */
const draw = () => {
  E.list.innerHTML = emailChips(t, emails).s;
  T.list.innerHTML = tagChips(t, tags).s;
  for (const o of offers) o.option.disabled = tags[o.key] === o.value;
  E.count.textContent = t.emailCount(emails.length, MAX_RECIPIENTS);
  T.count.textContent = t.tagCount(Object.keys(tags).length, MAX_TAGS);
  sync();
};
/** An edit: what was said about the last save no longer describes the form. */
const edited = () => {
  saved = false;
  say(null);
  draw();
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
  // One on offer is taken whole: its value may hold the comma that separates typed ones.
  const whole = offers.find((o) => o.option.value === T.input.value);
  const res = parseTagInputDraft(whole ? JSON.stringify({ [whole.key]: whole.value }) : T.input.value, tags);
  fail(T, res.ok ? null : res.error(t));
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
  else if ("reload" in b.dataset) return location.assign(location.pathname);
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
  saved = false;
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

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy) return;
  say(null);
  if ((E.input.value.trim() && !addEmails()) || (T.input.value.trim() && !addTags())) return;
  const sent = changes();
  saved = !some(sent);
  if (saved) return sync();
  busy = true;
  sync();
  const res = await fetch(location.pathname, {
    method: "PATCH", headers: { "content-type": "application/json" }, redirect: "manual", signal: AbortSignal.timeout(15_000),
    // A change of who may read names the settings it was made to; what is undefined is not sent.
    body: JSON.stringify({ ...sent, expectedRevision: sent.visibility || sent.emails ? base.revision : undefined }),
  }).catch(() => null);
  // Signed out: the private values leave the page with everything else on it.
  if (res?.type === "opaqueredirect" || res?.status === 401) return location.assign(location.pathname);
  const answer = await res?.json().catch(() => null) as SettingsAnswer & { error?: { code: string } } | null | undefined;
  busy = false;
  if (res?.ok && answer) {
    ({ emails, tags } = base = answer);
    for (const r of radios) r.checked = r.value === answer.visibility;
    saved = true;
    return draw();
  }
  say(answer?.error?.code === "stale_sign_in" ? t.staleError : res?.status === 409 ? t.conflictError : t.saveError, res?.status === 409);
  sync();
});

sync();
