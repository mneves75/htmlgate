import type { ShareVisibility } from "../share-visibility";
import { classifyShareSettingsClientError } from "../state-machines";
import { fetchUiShareSettings, saveUiShareSettings, UiApiError, type ShareSettingsPatch } from "./api";
import { expireSession, mountRoot } from "./boot";
import { el, icoClose, icoMail, icoPlus, icoTag, replace } from "./dom";
import { cloneTagMap, encodeTagToken, parseEmailInputDraft, parseTagInputDraft } from "./email-tag";
import type { SettingsDict } from "./settings-i18n";
import type { TagFacet, UiShareSettingsData } from "./types";

const MODES: ShareVisibility[] = ["private", "restricted", "gated", "public"];

const sameEmails = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
function sameTags(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every((k, i) => k === bk[i] && Object.hasOwn(a, k) && Object.hasOwn(b, k) && a[k] === b[k]);
}

export function mountShareSettings(dict: SettingsDict, initial: UiShareSettingsData, initialNote?: string): void {
  let suggestedTags: TagFacet[] = initial.suggestedTags;
  let base = { visibility: initial.visibility, emails: [...initial.emails], tags: cloneTagMap(initial.tags), revision: initial.revision };
  let visibility: ShareVisibility = initial.visibility;
  let emails: string[] = [...initial.emails];
  let emailDraft = "";
  let emailError: string | null = null;
  let tags: Record<string, string> = cloneTagMap(initial.tags);
  let tagDraft = "";
  let tagError: string | null = null;
  let conflict = initialNote === "conflict";
  let phase: "idle" | "saving" | "reloading" = "idle";
  let banner: { kind: "status" | "error"; text: string } | null = initialNote
    ? initialNote === "saved" ? { kind: "status", text: dict.saved }
      : initialNote === "stale" ? { kind: "error", text: dict.staleError }
        : initialNote === "conflict" ? { kind: "error", text: dict.conflictError }
          : { kind: "error", text: dict.saveError }
    : null;

  const isDirty = () =>
    visibility !== base.visibility ||
    !sameEmails(emails, base.emails) ||
    !sameTags(tags, base.tags) ||
    emailDraft.trim() !== "" ||
    tagDraft.trim() !== "";

  const bannerSlot = el("div");
  const modeFieldset = el("fieldset", { class: "hg-field" });
  const radioInputs = new Map<ShareVisibility, HTMLInputElement>();
  const modeGrid = el("div", { class: "hg-mode-grid" });
  for (const mode of MODES) {
    const copy = dict.modes[mode];
    const isPublic = mode === "public";
    const radio = el("input", { type: "radio", name: "visibility", class: "hg-radio", value: mode }) as HTMLInputElement;
    radio.addEventListener("change", () => {
      visibility = mode;
      banner = null;
      syncUI();
    });
    radioInputs.set(mode, radio);
    modeGrid.appendChild(
      el(
        "label",
        { class: `hg-mode-card${isPublic ? " is-public" : ""}` },
        el("span", { class: "hg-mode-top" }, radio, el("span", { class: `state state-${isPublic ? "public" : "gated"} hg-mode-badge` }, copy.title)),
        el("span", { class: "hg-mode-desc" }, copy.desc),
      ),
    );
  }
  modeFieldset.append(el("legend", { class: "hg-field-label" }, dict.accessLegend), modeGrid);

  // Email section
  const emailSection = el("div", { class: "hg-section-block" });
  const emailField = el("div", { class: "hg-field" });
  const emailCount = el("span", { class: "hg-counter" });
  const clearEmailsBtn = el("button", { type: "button", class: "hg-text-btn", onclick: () => { emails = []; emailError = null; banner = null; syncUI(); } }, dict.clearEmails) as HTMLButtonElement;
  const emailDesc = el("p", { id: "settings-emails-desc", class: "hg-field-desc" });
  const emailInput = el("input", {
    id: "settings-emails-input",
    type: "email",
    placeholder: dict.emailsPlaceholder,
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
    enterkeyhint: "done",
  }) as HTMLInputElement;
  const commitEmails = (raw: string) => {
    const res = parseEmailInputDraft(raw, emails, dict);
    if (res.next.length !== emails.length) { emails = res.next; banner = null; }
    emailDraft = res.remainingDraft;
    emailInput.value = emailDraft;
    emailError = res.error;
    syncUI();
  };
  emailInput.addEventListener("input", () => {
    emailDraft = emailInput.value;
    if (emailError) {
      emailError = null;
      emailField.removeAttribute("data-invalid");
      emailInput.removeAttribute("aria-invalid");
      emailInput.setAttribute("aria-describedby", "settings-emails-desc");
      emailErrEl.hidden = true;
      emailErrEl.textContent = "";
      if (emails.length === 0) replace(emailListSlot, el("p", { class: "hg-empty-inline" }, dict.emailsEmpty));
    }
    syncStatusAndDirty();
  });
  emailInput.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === " " && emailDraft.includes("@"))) {
      e.preventDefault();
      commitEmails(emailDraft);
    } else if (e.key === "Backspace" && emailDraft === "" && emails.length > 0) {
      emails = emails.slice(0, -1);
      emailError = null;
      banner = null;
      syncUI();
    }
  });
  emailInput.addEventListener("paste", (e) => {
    const pasted = e.clipboardData?.getData("text") ?? "";
    if (/[\s,;\n]/.test(pasted)) {
      e.preventDefault();
      commitEmails(emailDraft ? `${emailDraft} ${pasted}` : pasted);
    }
  });
  emailInput.addEventListener("blur", () => { if (emailDraft.trim()) commitEmails(emailDraft); });
  const addEmailBtn = el("button", { type: "button", class: "hg-btn-secondary", onclick: () => commitEmails(emailDraft) }, icoPlus(), dict.addEmail) as HTMLButtonElement;
  const emailErrEl = el("p", { id: "settings-emails-err", class: "hg-field-error", role: "alert" });
  const emailListSlot = el("div");
  emailField.append(
    el("div", { class: "hg-field-head" }, el("label", { class: "hg-field-label", for: "settings-emails-input" }, dict.emailsLabel), el("div", { class: "hg-field-meta" }, emailCount, clearEmailsBtn)),
    emailDesc,
    el("div", { class: "hg-email-row" }, el("div", { class: "hg-input-group" }, el("span", { class: "hg-input-lead", "aria-hidden": "true" }, icoMail()), emailInput), addEmailBtn),
    emailErrEl,
    emailListSlot,
  );
  emailSection.appendChild(emailField);

  // Tag section
  const tagField = el("div", { class: "hg-field" });
  const tagCount = el("span", { class: "hg-counter" });
  const clearTagsBtn = el("button", { type: "button", class: "hg-text-btn", onclick: () => { tags = Object.create(null) as Record<string, string>; tagError = null; banner = null; syncUI(); } }, dict.clearTags) as HTMLButtonElement;
  const tagInput = el("input", {
    id: "settings-tags-input",
    class: "hg-tags-inline-input",
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
    enterkeyhint: "done",
  }) as HTMLInputElement;
  const tagDatalist = el("datalist", { id: "hg-tag-suggestions" });
  const commitTags = (raw: string) => {
    const res = parseTagInputDraft(raw, tags, dict);
    if (!res.ok) { tagError = res.error; syncUI(); return; }
    tagError = null;
    tags = res.next;
    tagDraft = "";
    tagInput.value = "";
    banner = null;
    syncUI();
  };
  tagInput.addEventListener("input", () => {
    tagDraft = tagInput.value;
    if (tagError) {
      tagError = null;
      tagField.removeAttribute("data-invalid");
      tagInput.removeAttribute("aria-invalid");
      tagInput.setAttribute("aria-describedby", "settings-tags-desc");
      tagErrEl.hidden = true;
      tagErrEl.textContent = "";
      if (Object.keys(tags).length === 0) replace(tagListSlot, el("p", { class: "hg-empty-inline" }, dict.tagsEmpty));
    }
    syncStatusAndDirty();
  });
  tagInput.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if ((e.key === "Enter" || e.key === ",") && tagDraft.trim() !== "") {
      e.preventDefault();
      commitTags(tagDraft);
    } else if (e.key === "Backspace" && tagDraft === "") {
      const keys = Object.keys(tags);
      if (keys.length > 0) {
        const next = cloneTagMap(tags);
        delete next[keys[keys.length - 1]!];
        tags = next;
        tagError = null;
        banner = null;
        syncUI();
      }
    }
  });
  const addTagBtn = el("button", { type: "button", class: "hg-btn-secondary", onclick: () => commitTags(tagDraft) }, icoPlus(), dict.addTag) as HTMLButtonElement;
  const tagErrEl = el("p", { id: "settings-tags-err", class: "hg-field-error", role: "alert" });
  const tagListSlot = el("div");
  tagField.append(
    el("div", { class: "hg-field-head" }, el("label", { class: "hg-field-label", for: "settings-tags-input" }, dict.tagsLabel), el("div", { class: "hg-field-meta" }, tagCount, clearTagsBtn)),
    el("p", { id: "settings-tags-desc", class: "hg-field-desc" }, dict.tagsHint),
    el("div", { class: "hg-tag-composer" }, el("div", { class: "hg-tags-box" }, el("span", { class: "hg-input-lead", "aria-hidden": "true" }, icoTag()), tagInput, tagDatalist), addTagBtn),
    tagErrEl,
    tagListSlot,
  );

  const saveBtn = el("button", { type: "submit", class: "button hg-save-btn" }, dict.save) as HTMLButtonElement;
  const statusSpan = el("span", { role: "status" });
  const form = el(
    "form",
    { class: "panel hg-settings-form", novalidate: true },
    bannerSlot,
    modeFieldset,
    emailSection,
    el("div", { class: "hg-section-block" }, tagField),
    el("div", { class: "hg-settings-actions" }, saveBtn, statusSpan),
  ) as HTMLFormElement;

  const syncStatusAndDirty = () => {
    const busy = phase !== "idle";
    saveBtn.disabled = busy;
    saveBtn.textContent = phase === "saving" ? dict.saving : dict.save;
    if (banner?.kind === "status") {
      statusSpan.className = "hg-notice-ok";
      statusSpan.textContent = banner.text;
    } else {
      statusSpan.className = "hg-dirty-indicator";
      statusSpan.textContent = isDirty() && !busy ? dict.unsavedChanges : "";
    }
  };

  const clearPrivateAndExpire = () => {
    suggestedTags = [];
    emails = [];
    tags = {};
    emailDraft = "";
    tagDraft = "";
    emailError = null;
    tagError = null;
    conflict = false;
    banner = null;
    expireSession();
  };

  const applyClientError = (err: unknown, op: "save" | "reload") => {
    const decision = classifyShareSettingsClientError(
      err instanceof UiApiError ? { status: err.status, code: err.code } : { status: null, code: null },
      op,
    );
    if (decision.kind === "expire_and_clear") { clearPrivateAndExpire(); return; }
    if (decision.kind === "show_stale") { banner = { kind: "error", text: dict.staleError }; }
    else if (decision.kind === "show_conflict") { conflict = true; banner = { kind: "error", text: dict.conflictError }; }
    else { banner = { kind: "error", text: dict.saveError }; }
    syncUI();
  };

  const handleReloadLatest = async () => {
    if (phase !== "idle") return;
    phase = "reloading";
    syncUI();
    try {
      const latest = await fetchUiShareSettings(initial.slug);
      suggestedTags = latest.suggestedTags;
      const nt = cloneTagMap(latest.tags);
      base = { visibility: latest.visibility, emails: [...latest.emails], tags: cloneTagMap(nt), revision: latest.revision };
      visibility = latest.visibility;
      emails = [...latest.emails];
      tags = nt;
      emailDraft = "";
      tagDraft = "";
      emailInput.value = "";
      tagInput.value = "";
      emailError = null;
      tagError = null;
      conflict = false;
      banner = null;
      phase = "idle";
      syncUI();
    } catch (err) {
      phase = "idle";
      applyClientError(err, "reload");
    }
  };

  const syncUI = () => {
    const busy = phase !== "idle";
    if (banner?.kind === "error") {
      replace(
        bannerSlot,
        el(
          "div",
          { class: "notice err", role: "alert" },
          el("p", null, banner.text),
          conflict
            ? el("button", { type: "button", class: "hg-btn-secondary", disabled: busy, onclick: () => void handleReloadLatest() }, dict.reloadLatest)
            : null,
        ),
      );
    } else {
      bannerSlot.textContent = "";
    }

    modeFieldset.disabled = busy;
    for (const [m, r] of radioInputs) r.checked = visibility === m;
    emailSection.className = `hg-section-block${visibility === "restricted" ? " is-emphasized" : ""}`;

    emailInput.disabled = busy;
    addEmailBtn.disabled = busy;
    clearEmailsBtn.disabled = busy || emails.length === 0;
    emailCount.textContent = dict.emailCount(emails.length);
    emailDesc.textContent = visibility === "restricted" ? dict.emailsHintActive
      : visibility === "private" ? dict.emailsHintRetained
        : visibility === "public" ? dict.emailsHintCleared : dict.emailsHintIgnored;
    if (emailError) {
      emailField.setAttribute("data-invalid", "");
      emailInput.setAttribute("aria-invalid", "true");
      emailInput.setAttribute("aria-describedby", "settings-emails-desc settings-emails-err");
      emailErrEl.hidden = false;
      emailErrEl.textContent = emailError;
    } else {
      emailField.removeAttribute("data-invalid");
      emailInput.removeAttribute("aria-invalid");
      emailInput.setAttribute("aria-describedby", "settings-emails-desc");
      emailErrEl.hidden = true;
      emailErrEl.textContent = "";
    }
    if (emails.length > 0) {
      replace(
        emailListSlot,
        el(
          "ul",
          { class: "hg-chip-list", "aria-label": dict.emailsLabel },
          ...emails.map((email) =>
            el(
              "li",
              { class: "hg-chip hg-chip-email" },
              el("span", { class: "hg-chip-text" }, email),
              el("button", { type: "button", class: "hg-chip-remove", disabled: busy, "aria-label": dict.removeEmail(email), onclick: () => { emails = emails.filter((x) => x !== email); banner = null; syncUI(); } }, icoClose()),
            ),
          ),
        ),
      );
    } else if (!emailError) {
      replace(emailListSlot, el("p", { class: "hg-empty-inline" }, dict.emailsEmpty));
    } else {
      emailListSlot.textContent = "";
    }

    const entries = Object.entries(tags);
    tagInput.disabled = busy;
    tagInput.placeholder = entries.length === 0 ? dict.tagsPlaceholder : "";
    addTagBtn.disabled = busy;
    clearTagsBtn.disabled = busy || entries.length === 0;
    tagCount.textContent = dict.tagCount(entries.length);
    const seen = new Set<string>();
    const opts: HTMLElement[] = [];
    for (const f of suggestedTags) {
      const token = encodeTagToken(f.key, f.value);
      if (seen.has(token) || (Object.hasOwn(tags, f.key) && tags[f.key] === f.value)) continue;
      seen.add(token);
      opts.push(el("option", { value: token }, f.value ? `${f.key}: ${f.value}` : f.key));
    }
    replace(tagDatalist, ...opts);
    if (opts.length > 0) tagInput.setAttribute("list", "hg-tag-suggestions");
    else tagInput.removeAttribute("list");

    if (tagError) {
      tagField.setAttribute("data-invalid", "");
      tagInput.setAttribute("aria-invalid", "true");
      tagInput.setAttribute("aria-describedby", "settings-tags-desc settings-tags-err");
      tagErrEl.hidden = false;
      tagErrEl.textContent = tagError;
    } else {
      tagField.removeAttribute("data-invalid");
      tagInput.removeAttribute("aria-invalid");
      tagInput.setAttribute("aria-describedby", "settings-tags-desc");
      tagErrEl.hidden = true;
      tagErrEl.textContent = "";
    }
    if (entries.length > 0) {
      replace(
        tagListSlot,
        el(
          "ul",
          { class: "hg-chip-list", "aria-label": dict.tagsLabel },
          ...entries.map(([k, v]) => {
            const label = v ? `${k}: ${v}` : k;
            return el(
              "li",
              { class: "hg-chip hg-chip-tag" },
              el("span", { class: "hg-chip-text" }, ...(v ? [el("span", { class: "hg-tag-k" }, k), el("span", { class: "hg-tag-sep" }, ":"), el("span", { class: "hg-tag-v" }, v)] : [k])),
              el(
                "button",
                {
                  type: "button",
                  class: "hg-chip-remove",
                  disabled: busy,
                  "aria-label": dict.removeTag(label),
                  onclick: () => {
                    const next = cloneTagMap(tags);
                    delete next[k];
                    tags = next;
                    tagError = null;
                    banner = null;
                    syncUI();
                  },
                },
                icoClose(),
              ),
            );
          }),
        ),
      );
    } else if (!tagError) {
      replace(tagListSlot, el("p", { class: "hg-empty-inline" }, dict.tagsEmpty));
    } else {
      tagListSlot.textContent = "";
    }

    syncStatusAndDirty();
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (phase !== "idle") return;
    banner = null;
    if (emailDraft.trim()) {
      const pe = parseEmailInputDraft(emailDraft, emails, dict);
      emails = pe.next;
      emailDraft = pe.remainingDraft;
      emailInput.value = emailDraft;
      emailError = pe.error;
      if (pe.error) { syncUI(); return; }
    }
    if (tagDraft.trim()) {
      const pt = parseTagInputDraft(tagDraft, tags, dict);
      if (!pt.ok) { tagError = pt.error; syncUI(); return; }
      tags = pt.next;
      tagDraft = "";
      tagInput.value = "";
      tagError = null;
    }
    const patch: ShareSettingsPatch = {};
    const visChg = visibility !== base.visibility;
    const emChg = !sameEmails(emails, base.emails);
    const tgChg = !sameTags(tags, base.tags);
    if (visChg) patch.visibility = visibility;
    if (emChg) patch.emails = emails;
    if (tgChg) patch.tags = tags;
    if (!visChg && !emChg && !tgChg) { banner = { kind: "status", text: dict.saved }; syncUI(); return; }
    if (visChg || emChg) patch.expectedRevision = base.revision;
    phase = "saving";
    syncUI();
    saveUiShareSettings(initial.slug, patch).then((next) => {
      const nt = cloneTagMap(next.tags);
      base = { visibility: next.visibility, emails: [...next.emails], tags: cloneTagMap(nt), revision: next.revision };
      visibility = next.visibility;
      emails = [...next.emails];
      tags = nt;
      conflict = false;
      banner = { kind: "status", text: dict.saved };
      phase = "idle";
      syncUI();
    }).catch((err) => {
      phase = "idle";
      applyClientError(err, "save");
    });
  });

  syncUI();
  mountRoot("settings", form);
}
