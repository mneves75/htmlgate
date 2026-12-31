// The Author's three boards: the Shares, their views, and the tokens. Each is one GET form answered with HTML, so what
// is asked is in the address: a board can be reloaded, kept and sent, and it works before any script has run.
// src/ui/board.ts sends the same form in the background and puts the parts that change in the page.
import type { Language } from "./config.ts";
import { html, ico, type Part, type Safe } from "./html.ts";
import { POSITIVE } from "./ids.ts";
import type { ShareVisibility } from "./share-visibility.ts";
import type { ShareOrder, TokenListItem, TokenOrder, TokenState, UiShare } from "./store.ts";
import { MAX_TAGS, TAG_KEY, tagLabel, tagOf } from "./tags.ts";
import { ICO_X } from "./ui/chips.ts";
import type { TagFacet } from "./ui/types.ts";

type Dir = "asc" | "desc";

const EN = new Intl.NumberFormat("en").format;
const PT = new Intl.NumberFormat("pt-BR").format;

const en = {
  num: EN,
  apply: "Apply", group: "Group by", noGroup: "No grouping", columns: "Columns", hide: "Hide columns", reset: "Reset", clear: "Clear filters",
  failed: "The board could not be updated.", retry: "Retry", loading: "Updating…", rows: "Rows", page: "Page", previous: "Previous", next: "Next",
  sort: "Sort by", directions: { asc: "ascending", desc: "descending" } satisfies Record<Dir, string>,
  resize: "Resize % column",
  showing: (from: number, to: number, of: number) => `Showing ${EN(from)}–${EN(to)} of ${EN(of)}`,
  shares: (n: number) => `${EN(n)} ${n === 1 ? "share" : "shares"}`,
  tokens: (n: number) => `${EN(n)} ${n === 1 ? "token" : "tokens"}`,
  visibility: { private: "Private", restricted: "Restricted", gated: "Gated", public: "Public" } satisfies Record<ShareVisibility, string>,
  access: "Access", allAccess: "All access", byAccess: "Group by access",
  tags: "Tags", pickTag: "Filter by tag…", dropTag: (tag: string) => `Remove tag filter ${tag}`, moreTags: (n: number) => `Show ${n} more ${n === 1 ? "tag" : "tags"}`,
  tagLimit: `At most ${MAX_TAGS} tag filters at once.`, byTag: "Group by primary tag", untagged: "Untagged",
  colState: "Status", colShare: "Share", colVersion: "Version", colRecent: "30 days", colTotal: "All time", colUpdated: "Updated", colBy: "By", colActions: "Actions",
  settings: "Settings",
  noShare: ["No matching shares", "No shares match your current search or filters."],
  home: {
    search: "Filter shares", hint: "Search title, slug, tag, or publisher…", caption: "Your Shares", pages: "Shares pagination",
    byPublisher: "Group by publisher", noPublisher: "Author / unknown",
  },
  metrics: {
    search: "Filter metrics", hint: "Search share title, slug, or tag…", caption: "Share metrics", pages: "Metrics pagination",
    byActivity: "Group by 30-day activity", viewed: "Viewed in 30 days", quiet: "No views in 30 days",
  },
  token: {
    search: "Filter tokens", hint: "Search token name or ID…", caption: "Publishing tokens", pages: "Tokens pagination",
    all: "All status", byState: "Group by status", none: ["No matching tokens", "No tokens match your current search or filters."],
    states: { active: "Active", expired: "Expired", revoked: "Revoked" } satisfies Record<TokenState, string>,
    roles: { full: "Full", publisher: "Publisher", slug_writer: "Pinned slug" },
    name: "Token", created: "Created", lastUsed: "Last used", never: "Never",
    revoke: "Revoke", revokeNamed: (name: string) => `Revoke ${name}`, title: "Revoke this token?", confirm: "Confirm revoke", keep: "Keep it",
    ask: (name: string): Part => html`Publishers using <strong>${name}</strong> stop working on their next request.`,
  },
};
type Words = typeof en;

const pt: Words = {
  num: PT,
  apply: "Aplicar", group: "Agrupar por", noGroup: "Sem agrupamento", columns: "Colunas", hide: "Ocultar colunas", reset: "Limpar", clear: "Limpar filtros",
  failed: "Não deu para atualizar o quadro.", retry: "Tentar de novo", loading: "Atualizando…", rows: "Linhas", page: "Página", previous: "Anterior", next: "Próxima",
  sort: "Ordenar por", directions: { asc: "crescente", desc: "decrescente" },
  resize: "Redimensionar coluna %",
  showing: (from, to, of) => `Mostrando ${PT(from)}–${PT(to)} de ${PT(of)}`,
  shares: (n) => `${PT(n)} ${n === 1 ? "share" : "shares"}`,
  tokens: (n) => `${PT(n)} ${n === 1 ? "token" : "tokens"}`,
  visibility: { private: "Privado", restricted: "Restrito", gated: "Fechado", public: "Público" },
  access: "Acesso", allAccess: "Todos os acessos", byAccess: "Agrupar por acesso",
  tags: "Tags", pickTag: "Filtrar por tag…", dropTag: (tag) => `Remover filtro da tag ${tag}`, moreTags: (n) => `Mostrar mais ${n} ${n === 1 ? "tag" : "tags"}`,
  tagLimit: `No máximo ${MAX_TAGS} filtros de tag por vez.`, byTag: "Agrupar por tag principal", untagged: "Sem tag",
  colState: "Situação", colShare: "Share", colVersion: "Versão", colRecent: "30 dias", colTotal: "Total", colUpdated: "Atualizado", colBy: "Por", colActions: "Ações",
  settings: "Configurações",
  noShare: ["Nenhum Share encontrado", "Nenhum Share corresponde à busca ou aos filtros ativos."],
  home: {
    search: "Filtrar shares", hint: "Buscar título, slug, tag ou publicador…", caption: "Seus Shares", pages: "Paginação dos Shares",
    byPublisher: "Agrupar por publicador", noPublisher: "Autor / desconhecido",
  },
  metrics: {
    search: "Filtrar métricas", hint: "Buscar título, slug ou tag…", caption: "Métricas dos Shares", pages: "Paginação das métricas",
    byActivity: "Agrupar por atividade (30 dias)", viewed: "Com acessos em 30 dias", quiet: "Sem acessos em 30 dias",
  },
  token: {
    search: "Filtrar tokens", hint: "Buscar nome ou ID do token…", caption: "Tokens de publicação", pages: "Paginação dos tokens",
    all: "Todos os estados", byState: "Agrupar por estado", none: ["Nenhum token encontrado", "Nenhum token corresponde à busca ou aos filtros ativos."],
    states: { active: "Ativo", expired: "Expirado", revoked: "Revogado" },
    roles: { full: "Total", publisher: "Publicador", slug_writer: "Slug fixo" },
    name: "Token", created: "Criado", lastUsed: "Último uso", never: "Nunca",
    revoke: "Revogar", revokeNamed: (name) => `Revogar ${name}`, title: "Revogar este token?", confirm: "Confirmar revogação", keep: "Manter",
    ask: (name) => html`Quem usa <strong>${name}</strong> para de funcionar no próximo pedido.`,
  },
};
const WORDS: Record<Language, Words> = { en, "pt-BR": pt };

/** What a board is asked. */
export interface Ask<S extends string = string, F extends string = string> {
  q: string;
  filter: F | "";
  tags: string[];
  sortBy: S;
  sortDir: Dir;
  page: number;
  pageSize: number;
  group: string;
  hide: string[];
  /** More tags were asked for than a board filters by. */
  over: boolean;
}

interface Cell<T> {
  head: string;
  /** It cannot be hidden. */
  fixed?: true;
  /** What it says needs no heading beside it on a card. */
  plain?: true;
  cell: (row: T, ask: Ask, query: string) => Part;
}
/** One that sorts names what the Store orders by, and the direction of the first press on its heading. */
type Sorted<T, S> = Cell<T> & { id: S; sort: Dir };
type Column<T, S> = Sorted<T, S> | (Cell<T> & { id: string; sort?: undefined });

interface Board<T, S extends string, F extends string> {
  t: Words;
  path: string;
  /** The column that orders it, newest first, until another is asked for. */
  order: S;
  words: { search: string; hint: string; caption: string; pages: string };
  none: string[];
  noun: (n: number) => string;
  filter: { name: string; label: string; all: string; of: Record<F, string> };
  /** `col` is the column that its headings make redundant. */
  groups: { id: string; label: string; of: (row: T) => string; col?: string }[];
  cols: Column<T, S>[];
  dim?: (row: T) => boolean;
}

/** 08:00 on flaps over its date, both read from the one instant. */
const time = (ms: number): Safe => {
  const iso = new Date(ms).toISOString();
  return html`<time datetime="${iso.slice(0, 16)}Z"><span class="flap">${iso.slice(11, 16)}</span> <span class="date">${iso.slice(0, 10)} UTC</span></time>`;
};
const day = (ms: number): Safe => {
  const date = new Date(ms).toISOString().slice(0, 10);
  return html`<time datetime="${date}">${date}</time>`;
};
/** A text that may not fit ends in an ellipsis, and its title has all of it. */
const titled = (text: string, room: number) => text.length > room && html` title="${text}"`;

export const badge = (lang: Language, visibility: ShareVisibility): Safe =>
  html`<span class="state state-${visibility === "public" ? "public" : "gated"}">${WORDS[lang].visibility[visibility]}</span>`;

/** Every tag is in the row; the fourth and later show once its "+N" is pressed, so ten of them do not bury it. */
function tagsOf(t: Words, share: UiShare, ask: Ask): Part {
  const all = Object.entries(share.tags);
  return all.length > 0 && html`<div class="hg-row-tags-inline" role="group" aria-label="${t.tags}">${all.map(([key, value]) => {
    const tag = `${key}=${value}`, name = tagLabel(key, value), on = ask.tags.includes(tag);
    return html`<button class="hg-row-tag" form="board" name="${on ? "untag" : "tag"}" value="${tag}" aria-pressed="${String(on)}"${titled(name, 30)}>${name}</button>`;
  })}${all.length > 3 && html`<button type="button" class="hg-row-tag hg-row-more" aria-label="${t.moreTags(all.length - 3)}">+${all.length - 3}</button>`}</div>`;
}

type Shares = Board<UiShare, ShareOrder, ShareVisibility>;

/** What the two boards of Shares have in common. */
function shares(lang: Language) {
  const t = WORDS[lang];
  const views = (n: number) => html`<span class="hg-views-num${n === 0 && " hg-zero"}">${t.num(n)}</span>`;
  const cols = {
    title: {
      id: "title", head: t.colShare, sort: "asc", fixed: true, plain: true,
      cell: (s, ask) => html`<div class="hg-cell-share"><a class="hg-share-title" href="/s/${s.slug}">${s.title}</a><div class="hg-share-sub"><span class="flap">${s.slug}</span><a class="hg-settings-link" href="/shares/${s.slug}/settings" aria-label="${t.settings} · ${s.title}">${t.settings}</a></div>${tagsOf(t, s, ask)}</div>`,
    },
    visibility: { id: "visibility", head: t.colState, sort: "asc", plain: true, cell: (s) => badge(lang, s.visibility) },
    recent: { id: "views_recent", head: t.colRecent, sort: "desc", cell: (s) => views(s.views_recent) },
    total: { id: "views_total", head: t.colTotal, sort: "desc", cell: (s) => views(s.views_total) },
    updated: { id: "updated_at", head: t.colUpdated, sort: "desc", cell: (s) => time(s.updated_at) },
  } satisfies Record<string, Column<UiShare, ShareOrder>>;
  const base = {
    t, order: "updated_at", none: t.noShare, noun: t.shares, filter: { name: "access", label: t.access, all: t.allAccess, of: t.visibility },
  } satisfies Partial<Shares>;
  const groups: Shares["groups"] = [
    { id: "access", label: t.byAccess, of: (s) => t.visibility[s.visibility], col: "visibility" },
    { id: "tag", label: t.byTag, of: (s) => Object.entries(s.tags).map(([key, value]) => tagLabel(key, value))[0] ?? t.untagged },
  ];
  return { t, base, cols, groups };
}

function home(lang: Language): Shares {
  const { t, base, cols, groups } = shares(lang);
  return {
    ...base, path: "/", words: t.home,
    groups: [...groups, { id: "publisher", label: t.home.byPublisher, of: (s) => s.changed_by_name ?? t.home.noPublisher, col: "changed_by_name" }],
    cols: [
      cols.visibility, cols.title,
      { id: "latest_version", head: t.colVersion, sort: "desc", cell: (s) => html`<span class="flap">v${s.latest_version}</span>` },
      cols.recent, cols.updated,
      { id: "changed_by_name", head: t.colBy, cell: ({ changed_by_name: by }) => by !== null && html`<span class="hg-by-cell"${titled(by, 24)}>${by}</span>` },
    ],
  };
}

function metrics(lang: Language): Shares {
  const { t, base, cols, groups } = shares(lang);
  return {
    ...base, path: "/metrics", words: t.metrics,
    groups: [...groups, { id: "activity", label: t.metrics.byActivity, of: (s) => (s.views_recent > 0 ? t.metrics.viewed : t.metrics.quiet) }],
    cols: [cols.title, cols.visibility, cols.recent, cols.total, cols.updated],
  };
}

const stateOf = (k: TokenListItem): TokenState => (k.revoked_at !== null ? "revoked" : k.expires_at !== null && k.expires_at <= Date.now() ? "expired" : "active");

function tokens(lang: Language): Board<TokenListItem, TokenOrder, TokenState> {
  const t = WORDS[lang], w = t.token;
  /* Revoking asks first, in a popover the browser opens and closes by itself: it works before any script has run.
     Focus lands on the way back, so Enter held down on Revoke cannot also confirm it. */
  const revoke = (k: TokenListItem, query: string) => html`<button type="button" class="hg-btn-danger-ghost" popovertarget="rv-${k.id}" aria-label="${w.revokeNamed(k.name)}">${w.revoke}</button><div popover id="rv-${k.id}" class="hg-popup hg-revoke-popover" role="dialog" aria-label="${w.title}"><h2 class="hg-popup-title">${w.title}</h2><p class="hg-popup-desc">${w.ask(k.name)}</p><form method="post" action="/tokens/${k.id}/revoke${query && `?${query}`}"><button type="button" popovertarget="rv-${k.id}" popovertargetaction="hide" autofocus>${w.keep}</button><button class="danger">${w.confirm}</button></form></div>`;
  return {
    t, path: "/tokens", order: "created_at", words: w, none: w.none, noun: t.tokens,
    filter: { name: "status", label: t.colState, all: w.all, of: w.states },
    groups: [{ id: "status", label: w.byState, of: (k) => w.states[stateOf(k)] }],
    dim: (k) => stateOf(k) !== "active",
    cols: [
      {
        id: "name", head: w.name, sort: "asc", fixed: true, plain: true,
        cell: (k) => html`<div class="hg-cell-share"><span class="hg-token-name">${k.name}</span><div class="hg-share-sub"><span class="flap">${k.id}</span><span class="hg-token-scope">${w.roles[k.role]}${k.share_slug && ` · ${k.share_slug}`}${k.attenuatable && " · Ed25519"}</span></div></div>`,
      },
      {
        id: "status", head: t.colState, sort: "asc", plain: true,
        cell(k) {
          const state = stateOf(k);
          const at = state === "revoked" ? k.revoked_at : k.expires_at;
          return state === "active" ? html`<span class="on">${w.states.active}</span>${at !== null && html` ${day(at)}`}` : html`<span class="off">${w.states[state]} ${day(at!)}</span>`;
        },
      },
      { id: "created_at", head: w.created, sort: "desc", cell: (k) => time(k.created_at) },
      { id: "last_used_at", head: w.lastUsed, sort: "desc", cell: (k) => (k.last_used_at === null ? html`<span class="hg-by-cell">${w.never}</span>` : time(k.last_used_at)) },
      { id: "actions", head: t.colActions, fixed: true, plain: true, cell: (k, _, query) => k.revoked_at === null && revoke(k, query) },
    ],
  };
}

const all = (lang: Language) => ({ home: home(lang), metrics: metrics(lang), tokens: tokens(lang) });
export const BOARDS = { en: all("en"), "pt-BR": all("pt-BR") } satisfies Record<Language, unknown>;

const SIZES = [10, 25, 50, 100];
const SIZE = 50;
const MAX_SEARCH = 200;
const OTHER: Record<Dir, Dir> = { asc: "desc", desc: "asc" };

/** Reads the form, or the address it made. What it does not know is as if it was not asked: an old link still opens. */
export function asked<T, S extends string, F extends string>(b: Board<T, S, F>, p: URLSearchParams): Ask<S, F> {
  const one = (name: string) => p.get(name) ?? "";
  const sorts = b.cols.filter((c): c is Sorted<T, S> => c.sort !== undefined);
  const [id, dir] = one("sort").split(".");
  const held = sorts.find((c) => c.id === id);
  let [sortBy, sortDir]: [S, Dir] = held && (dir === "asc" || dir === "desc") ? [held.id, dir] : [b.order, "desc"];
  const tags = new Set<string>();
  // More than one button may have been pressed before an answer came, so each is taken in its turn.
  for (const [name, value] of p) {
    if (name === "tag" && TAG_KEY.test(tagOf(value)[0])) tags.add(value);
    else if (name === "untag") tags.delete(value);
    const pressed = name === "by" && sorts.find((c) => c.id === value);
    // A heading goes from its own first direction to the other one, and then back to the board's order.
    if (pressed) [sortBy, sortDir] = pressed.id !== sortBy ? [pressed.id, pressed.sort] : pressed.sort === sortDir ? [sortBy, OTHER[sortDir]] : [b.order, "desc"];
  }
  return {
    q: one("q").trim().slice(0, MAX_SEARCH),
    filter: Object.hasOwn(b.filter.of, one(b.filter.name)) ? one(b.filter.name) as F : "",
    tags: [...tags].slice(0, MAX_TAGS), over: tags.size > MAX_TAGS,
    sortBy, sortDir,
    page: POSITIVE.test(one("page")) ? Number(one("page")) : 1,
    pageSize: SIZES.find((n) => String(n) === one("size")) ?? SIZE,
    group: b.groups.find((g) => g.id === one("group"))?.id ?? "",
    hide: b.cols.filter((c) => !c.fixed && p.getAll("hide").includes(c.id)).map((c) => c.id),
  };
}

const sortOf = <T, S extends string, F extends string>(b: Board<T, S, F>, a: Ask) => (a.sortBy === b.order && a.sortDir === "desc" ? "" : `${a.sortBy}.${a.sortDir}`);

/** The shortest address of what is asked, its fields in the order the form has them. */
export function address<T, S extends string, F extends string>(b: Board<T, S, F>, a: Ask): string {
  const fields: [name: string, value: string][] = [
    ["q", a.q], [b.filter.name, a.filter], ["group", a.group], ...a.hide.map((id): [string, string] => ["hide", id]), ...a.tags.map((tag): [string, string] => ["tag", tag]),
    ["size", a.pageSize === SIZE ? "" : String(a.pageSize)], ["sort", sortOf(b, a)], ["page", a.page === 1 ? "" : String(a.page)],
  ];
  return new URLSearchParams(fields.filter(([, value]) => value !== "")).toString();
}

export const pageCount = (a: Ask, found: number) => Math.max(1, Math.ceil(found / a.pageSize));

/** Seven places whatever the page, so going to the next page moves no button. */
function places(page: number, pages: number): (number | null)[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const mid = Math.min(Math.max(page, 4), pages - 3);
  return [1, mid > 4 ? null : 2, mid - 1, mid, mid + 1, mid < pages - 3 ? null : pages - 1, pages];
}

const SEARCH = ico(html`<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>`);
const COLUMNS = ico(html`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>`);
const PREVIOUS = ico("m15 6-6 6 6 6");
const NEXT = ico("m9 6 6 6-6 6");

const option = (value: string, chosen: boolean, text: Part) => html`<option value="${value}"${chosen && html` selected`}>${text}</option>`;
/** Its first option is what a board does when nothing is asked, so that one sends nothing. */
const select = (name: string, label: string, chosen: string, first: string, more: (readonly [value: string, text: string])[]) =>
  html`<select name="${name}" aria-label="${label}">${option("", false, first)}${more.map(([value, text]) => option(value, value === chosen, text))}</select>`;

const chips = (t: Words, a: Ask) => html`<span id="tags" data-part>${a.tags.map((tag) => {
  const name = tagLabel(...tagOf(tag));
  return html`<span class="hg-chip"><input type="hidden" name="tag" value="${tag}"><span class="hg-chip-text">${name}</span><button class="hg-chip-remove" name="untag" value="${tag}" aria-label="${t.dropTag(name)}">${ICO_X}</button></span>`;
})}</span>`;

/** What the headings do, for the cards that a narrow board has instead of them. It also says how the rows are ordered now. */
function order<T, S extends string, F extends string>(b: Board<T, S, F>, a: Ask): Safe {
  const all = b.cols.flatMap((c) => (["asc", "desc"] as const).filter(() => c.sort).map((dir) => ({ ...a, sortBy: c.id, sortDir: dir, text: `${c.head}, ${b.t.directions[dir]}` })));
  const [first, ...more] = all.map((each): [string, string] => [sortOf(b, each), each.text]).sort(([x], [y]) => Number(x !== "") - Number(y !== ""));
  return select("sort", b.t.sort, sortOf(b, a), first![1], more);
}

function toolbar<T, S extends string, F extends string>(b: Board<T, S, F>, a: Ask, inUse: TagFacet[] | undefined): Safe {
  const { t } = b;
  return html`<form id="board" class="hg-toolbar" action="${b.path}" role="search" autocomplete="off">
<div class="hg-search-group">${SEARCH}<input type="search" name="q" value="${a.q}" maxlength="${MAX_SEARCH}" aria-label="${b.words.search}" placeholder="${b.words.hint}" autocapitalize="none" spellcheck="false" enterkeyhint="search"><button class="hg-apply">${t.apply}</button></div>
${select(b.filter.name, b.filter.label, a.filter, b.filter.all, Object.entries(b.filter.of))}
${select("group", t.group, a.group, t.noGroup, b.groups.map((g) => [g.id, g.label]))}
${order(b, a)}
<button type="button" class="hg-columns-btn" popovertarget="columns">${COLUMNS}${t.columns}</button>
<div popover id="columns" class="hg-popup hg-columns-popup" role="group" aria-label="${t.hide}"><p class="hg-popup-title">${t.hide}</p>${b.cols.map((c) => !c.fixed
    && html`<label class="hg-check-row"><input type="checkbox" name="hide" value="${c.id}"${a.hide.includes(c.id) && html` checked`}>${c.head}</label>`)}</div>
<a class="hg-reset" href="${b.path}">${t.reset}</a>
${inUse && html`<div class="hg-tag-filter-chips"${inUse.length + a.tags.length === 0 && html` hidden`}>${chips(t, a)}${select("tag", t.pickTag, "", t.pickTag, inUse.map((f) => [`${f.key}=${f.value}`, `${tagLabel(f.key, f.value)} (${t.num(f.count)})`]))}</div>`}
</form>`;
}

function pager(t: Words, page: number, pages: number): Safe {
  const step = (id: string, to: number, label: string, content: Part) =>
    html`<li><button id="${id}" class="hg-page-btn" form="board" name="page" value="${to}" aria-label="${label}"${(to < 1 || to > pages) && html` disabled`}>${content}</button></li>`;
  return html`<ul class="hg-pagination-list">${places(page, pages).map((n) => html`<li class="hg-page-slot">${n === null
    ? html`<span class="hg-page-ellipsis" aria-hidden="true">…</span>`
    : html`<button class="hg-page-btn hg-page-num" form="board" name="page" value="${n}"${n === page && html` aria-current="page"`}>${t.num(n)}</button>`}</li>`)}
<li class="hg-page-of"><span class="lbl">${t.page} </span>${t.num(page)} / ${t.num(pages)}</li>
${step("previous", page - 1, t.previous, html`${PREVIOUS}<span class="hg-page-step-text">${t.previous}</span>`)}${step("next", page + 1, t.next, html`<span class="hg-page-step-text">${t.next}</span>${NEXT}`)}</ul>`;
}

function table<T, S extends string, F extends string>(b: Board<T, S, F>, a: Ask, rows: T[]): Safe {
  const { t } = b, query = address(b, a);
  if (rows.length === 0) return html`<section class="board hg-empty-board" data-q="${query}"><div class="empty"><h2>${b.none[0]}</h2><p>${b.none[1]}</p><a class="button" href="${b.path}">${t.clear}</a></div></section>`;
  const group = b.groups.find((g) => g.id === a.group);
  const cols = b.cols.filter((c) => !a.hide.includes(c.id) && c.id !== group?.col);
  const head = (c: Column<T, S>) => html`<th scope="col" class="hg-th hg-col-${c.id}"${c.id === a.sortBy && html` aria-sort="${a.sortDir === "asc" ? "ascending" : "descending"}"`}>${c.sort ? html`<button class="hg-sort-btn" form="board" name="by" value="${c.id}">${c.head}</button>` : c.head}</th>`;
  const line = (row: T) => html`<tr class="hg-data-row${b.dim?.(row) && " is-revoked"}">${cols.map((c) => html`<td class="hg-col-${c.id}"${!c.plain && html` data-l="${c.head}"`}>${c.cell(row, a, query)}</td>`)}</tr>`;
  const bodies = group
    ? [...Map.groupBy(rows, group.of)].map(([label, list]) => html`<tbody><tr class="hg-group-row"><th scope="rowgroup" colspan="${cols.length}"><span class="hg-group-toggle"><span>${label}</span><span class="hg-group-count">${b.noun(list.length)}</span></span></th></tr>${list.map(line)}</tbody>`)
    : html`<tbody>${rows.map(line)}</tbody>`;
  return html`<div class="board hg-table-wrap" data-q="${query}"><table class="hg-table"><caption class="lbl">${b.words.caption}</caption><thead><tr>${cols.map(head)}</tr></thead>${bodies}</table></div>`;
}

/**
 * A whole board, or only the parts that an answer changes. `found` is how many rows match in all, and `inUse` the tags
 * there are to filter by, on a board whose rows have tags.
 */
export function board<T, S extends string, F extends string>(b: Board<T, S, F>, a: Ask<S, F>, rows: T[], found: number, inUse: TagFacet[] | undefined, whole: boolean): Safe {
  const { t } = b, from = (a.page - 1) * a.pageSize;
  const status = html`<p id="status" role="status" data-part>${rows.length ? t.showing(from + 1, from + rows.length, found) : b.noun(0)}${a.over && html` · <span class="hg-query-error">${t.tagLimit}</span>`}</p>`;
  const pages = html`<nav id="pager" aria-label="${b.words.pages}" data-part>${pager(t, a.page, pageCount(a, found))}</nav>`;
  const list = html`<div id="rows" data-part>${table(b, a, rows)}</div>`;
  if (!whole) return html`${inUse && chips(t, a)}${status}${pages}${list}`;
  return html`<div class="hg-board-shell" data-resize="${t.resize}">
${toolbar(b, a, inUse)}
<div class="hg-board-status">${status}<span class="hg-fetching" aria-hidden="true">${t.loading}</span><p id="failed" class="hg-query-error" role="alert" hidden>${t.failed} <button type="button">${t.retry}</button></p></div>
<div class="hg-pager"><label class="hg-pager-size">${t.rows}<select name="size" form="board">${SIZES.map((n) => option(n === SIZE ? "" : String(n), n === a.pageSize, n))}</select></label>${pages}</div>
${list}
</div>`;
}
