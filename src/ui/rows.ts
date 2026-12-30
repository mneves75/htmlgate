/** The three boards: their columns and what each cell holds. The Worker and the browser both draw from here. */
import type { HomeDict, MetricsDict, ShareDict, TokensDict } from "./board-i18n";
import { formatTagDisplay, formatTagFilterParam } from "./components/board-utils.ts";
import { html, time, type Part, type Rows } from "./table.ts";
import type { UiShare, UiToken } from "./types";

/** What the browser knows about the tags of a row. Absent on the server: no tag is chosen and no row is opened. */
export interface TagView {
  chosen: (param: string) => boolean;
  opened: (slug: string) => boolean;
}

const badge = (t: ShareDict, s: UiShare) => html`<span class="state state-${s.visibility === "public" ? "public" : "gated"}">${t.visibility[s.visibility]}</span>`;
const views = (t: ShareDict, n: number) => html`<span class="hg-views-num${n === 0 ? " hg-zero" : ""}">${t.num(n)}</span>`;

/** Every tag is in the row; the fourth and later show once its "+N" is pressed, so ten of them do not bury it. */
function tags(t: ShareDict, s: UiShare, view?: TagView): Part {
  const all = Object.entries(s.tags);
  if (all.length === 0) return "";
  return html`<div class="hg-row-tags-inline${view?.opened(s.slug) ? " is-open" : ""}" role="group" aria-label="${t.tagsFilterLabel}">${all.map(([k, v]) => {
    const label = formatTagDisplay(k, v);
    const on = view?.chosen(formatTagFilterParam(k, v)) ?? false;
    return html`<button type="button" class="hg-row-tag${on ? " is-active" : ""}" aria-pressed="${String(on)}" title="${label}">${label}</button>`;
  })}${all.length > 3 && html`<button type="button" class="hg-row-tag hg-row-more" aria-label="${t.moreTags(all.length - 3)}">+${all.length - 3}</button>`}</div>`;
}

const share = (t: ShareDict, s: UiShare, view: TagView | undefined, settings: boolean) =>
  html`<div class="hg-cell-share"><a class="hg-share-title" href="/s/${s.slug}">${s.title}</a><div class="hg-share-sub"><span class="flap">${s.slug}</span>${settings && settingsLink(t, s)}</div>${tags(t, s, view)}</div>`;
const settingsLink = (t: ShareDict, s: UiShare) =>
  html`<a class="hg-settings-link" href="/shares/${s.slug}/settings" aria-label="${t.settingsLink} · ${s.title}">${t.settingsLink}</a>`;
const shareAttrs = (s: UiShare) => html` data-v="${s.visibility}"`;

export const homeBoard = (t: HomeDict, view?: TagView): Rows<UiShare> => ({
  caption: t.boardCaption,
  captionId: "hg-shares-caption",
  id: (s) => s.slug,
  attrs: shareAttrs,
  cols: [
    { id: "visibility", head: t.colStatus, sort: "asc", cell: (s) => badge(t, s) },
    { id: "title", head: t.colShare, sort: "asc", fixed: true, cell: (s) => share(t, s, view, true) },
    { id: "latest_version", head: t.colVersion, sort: "desc", cell: (s) => html`<span class="flap">v${s.latest_version ?? 1}</span>` },
    { id: "views_recent", head: t.colViews, sort: "desc", cell: (s) => views(t, s.views_recent) },
    { id: "updated_at", head: t.colUpdated, sort: "desc", cell: (s) => time(s.updated_at) },
    { id: "changed_by_name", head: t.colBy, cell: (s) => s.changed_by_name != null && html`<span class="hg-by-cell" title="${s.changed_by_name}">${s.changed_by_name}</span>` },
  ],
});

export const metricsBoard = (t: MetricsDict, view?: TagView): Rows<UiShare> => ({
  caption: t.boardCaption,
  captionId: "hg-metrics-caption",
  id: (s) => s.slug,
  attrs: shareAttrs,
  cols: [
    { id: "title", head: t.colShare, sort: "asc", fixed: true, cell: (s) => share(t, s, view, false) },
    { id: "visibility", head: t.colStatus, sort: "asc", cell: (s) => badge(t, s) },
    { id: "views_recent", head: t.colViews, sort: "desc", cell: (s) => views(t, s.views_recent) },
    { id: "views_total", head: t.colTotalViews, sort: "desc", cell: (s) => views(t, s.views_total ?? 0) },
    { id: "updated_at", head: t.colUpdated, sort: "desc", cell: (s) => time(s.updated_at) },
    { id: "actions", head: t.colActions, fixed: true, cell: (s) => html`<div class="hg-row-actions"><a class="hg-settings-link" href="/s/${s.slug}">${t.openShare}</a>${settingsLink(t, s)}</div>` },
  ],
});

export type TokenStatus = "active" | "expired" | "revoked";
export const tokenStatus = (k: Pick<UiToken, "revoked_at" | "expires_at">, now: number): TokenStatus =>
  k.revoked_at !== null ? "revoked" : k.expires_at != null && k.expires_at <= now ? "expired" : "active";

const day = (ms: number) => {
  const iso = new Date(ms).toISOString();
  return html`<time datetime="${iso}">${iso.slice(0, 10)}</time>`;
};

/**
 * Revoking asks first, in a popover the browser opens and closes by itself: it works before any script has run.
 * Focus lands on the way back, so Enter held down on Revoke cannot also confirm it.
 */
const revoke = (t: TokensDict, k: UiToken) =>
  html`<button type="button" class="hg-btn-danger-ghost" popovertarget="rv-${k.id}" aria-label="${t.revokeNamed(k.name)}">${t.revoke}</button><div popover id="rv-${k.id}" class="hg-popup hg-revoke-popover" role="dialog" aria-label="${t.revokeTitle}"><h2 class="hg-popup-title">${t.revokeTitle}</h2><p class="hg-popup-desc">${t.revokeAsk(k.name)}</p><form method="post" action="/tokens/${k.id}/revoke"><button type="button" popovertarget="rv-${k.id}" popovertargetaction="hide" autofocus>${t.revokeKeep}</button><button class="danger" type="submit">${t.revokeConfirm}</button></form></div>`;

export const tokensBoard = (t: TokensDict, now: number): Rows<UiToken> => ({
  caption: t.boardCaption,
  captionId: "hg-tokens-caption",
  id: (k) => k.id,
  rowClass: (k) => (tokenStatus(k, now) === "active" ? "" : "is-revoked"),
  attrs: (k) => [
    k.role && k.role !== "full" && html` data-r="${k.role}"`,
    k.share_slug && html` data-sl="${k.share_slug}"`,
    k.attenuatable && html` data-at`,
    k.revoked_at !== null && html` data-rv="${k.revoked_at}"`,
    k.expires_at != null && html` data-ex="${k.expires_at}"`,
  ],
  cols: [
    {
      id: "name", head: t.colName, sort: "asc", fixed: true,
      cell: (k) => html`<div class="hg-cell-share"><span class="hg-token-name">${k.name}</span><div class="hg-share-sub"><span class="flap">${k.id}</span><span class="hg-token-scope">${k.role === "publisher" ? t.rolePublisher : k.role === "slug_writer" ? t.roleSlugWriter : t.roleFull}${k.share_slug && ` · ${k.share_slug}`}${k.attenuatable && " · Ed25519"}</span></div></div>`,
    },
    {
      id: "status", head: t.colStatus, sort: "asc",
      cell(k) {
        const status = tokenStatus(k, now);
        return status === "active"
          ? html`<span class="on">${t.active}</span>${k.expires_at != null && html` ${day(k.expires_at)}`}`
          : html`<span class="off">${t[status]} ${day(status === "revoked" ? k.revoked_at! : k.expires_at!)}</span>`;
      },
    },
    { id: "created_at", head: t.colCreated, sort: "desc", cell: (k) => time(k.created_at) },
    { id: "last_used_at", head: t.colLastUsed, sort: "desc", cell: (k) => (k.last_used_at === null ? html`<span class="hg-by-cell">${t.never}</span>` : time(k.last_used_at)) },
    { id: "actions", head: t.colActions, fixed: true, cell: (k) => k.revoked_at === null && revoke(t, k) },
  ],
});
