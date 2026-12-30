// The parts of the settings form that change while it is used: the recipients, the tags and the tags on offer. The Worker
// writes them into the page and the browser writes them again from here, so both are the same markup.
import { html, ico, type Part, type Safe } from "../html.ts";
import { tagLabel } from "../tags.ts";
import { tagInputDraft } from "./email-tag.ts";
import type { SettingsDict } from "./settings-i18n.ts";
import type { TagFacet } from "./types.ts";

export const ICO_X = ico("M18 6 6 18M6 6l12 12");
export const ICO_PLUS = ico("M12 5v14M5 12h14");
export const ICO_MAIL = ico(html`<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>`);
export const ICO_TAG = ico(html`<path d="M12 2H2v10l9.3 9.3a2.1 2.1 0 0 0 3 0l6.4-6.4a2.1 2.1 0 0 0 0-3L12 2Z"/><circle cx="7.5" cy="7.5" r="1"/>`);

/** Why nothing was saved. After a change made elsewhere, `latest` is where the settings are as they are now. */
export const refused = (t: SettingsDict, why: string, latest?: string | false): Safe =>
  html`<div class="notice err" role="alert"><p><strong>${why}</strong></p>${latest && html`<a class="button quiet" href="${latest}">${t.reloadLatest}</a>`}</div>`;

/** One value with the button that takes it out. `key` is what the button hands back when pressed. */
const chips = (label: string, empty: string, kind: string, all: { key: string; text: Part; remove: string }[]): Safe =>
  all.length === 0
    ? html`<p class="hg-empty-inline">${empty}</p>`
    : html`<ul class="hg-chip-list" aria-label="${label}">${all.map((c) =>
      html`<li class="hg-chip hg-chip-${kind}"><span class="hg-chip-text">${c.text}</span><button type="button" class="hg-chip-remove" aria-label="${c.remove}" data-rm="${c.key}">${ICO_X}</button></li>`)}</ul>`;

export const emailChips = (t: SettingsDict, emails: readonly string[]): Safe =>
  chips(t.emailsLabel, t.emailsEmpty, "email", emails.map((e) => ({ key: e, text: e, remove: t.removeEmail(e) })));

export const tagChips = (t: SettingsDict, tags: Record<string, string>): Safe =>
  chips(t.tagsLabel, t.tagsEmpty, "tag", Object.entries(tags).map(([k, v]) => ({
    key: k, text: v ? html`<b>${k}</b><span class="hg-tag-sep">:</span>${v}` : k, remove: t.removeTag(tagLabel(k, v)),
  })));

/** Every tag in use on the Instance, as the browser's own suggestions. One this Share already has is not offered. */
export const tagOptions = (offer: readonly TagFacet[], tags: Record<string, string>): Safe =>
  html`${offer.map((f) => html`<option value="${tagInputDraft(f.key, f.value)}"${tags[f.key] === f.value && html` disabled`}>${tagLabel(f.key, f.value)}</option>`)}`;
