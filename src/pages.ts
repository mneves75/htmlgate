import type { TokenRole } from "./capability";
import type { Language } from "./config";
import type { ShareSettings } from "./share-settings";
import { shareVisibility, type ShareScope, type ShareVisibility } from "./share-visibility.ts";
import type { TagFacet } from "./store";
import { UI_ROUTE_ASSETS, type UiRouteKey } from "./ui/generated-assets.ts";
import { RELEASE_DATE, VERSION } from "./version.ts";
import { BOARD_EN, BOARD_PT, HOME_EN, HOME_PT, METRICS_EN, METRICS_PT, SHARE_EN, SHARE_PT, TOKENS_EN, TOKENS_PT } from "./ui/board-i18n.ts";
import { homeBoard, metricsBoard, tokensBoard } from "./ui/rows.ts";
import { emailChips, ICO_MAIL, ICO_PLUS, ICO_TAG, tagChips, tagOptions } from "./ui/chips.ts";
import { SETTINGS_STRINGS } from "./ui/settings-i18n.ts";
import { html, table, type Part, type Safe } from "./ui/table.ts";
import type { UiShare } from "./ui/types";

type SafeHtml = string & { readonly __brand: "SafeHtml" };

const HTML_ESCAPE_RE = /[&<>"']/g;
const HTML_ESCAPE_MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(s: string): SafeHtml {
  if (!/[&<>"']/.test(s)) return s as SafeHtml;
  return s.replace(HTML_ESCAPE_RE, (c) => HTML_ESCAPE_MAP[c]!) as SafeHtml;
}

function minifyCss(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{};,])\s*/g, "$1")
    .replace(/;}/g, "}")
    .replace(/([a-z0-9-])\s*:\s+/gi, "$1:")
    .trim();
}

/** What a Share may do, in the viewer's iframe and as a top-level page. No allow-same-origin: issue #12. */
export const SHARE_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

export const OG_IMAGE_WIDTH = 1600;
export const OG_IMAGE_HEIGHT = 900;

export const HOME_SHARES = 50;

export type TokenError = "refused" | "too-large" | "bad-name" | "bad-scope" | "stale-sign-in";
export type EraseError = "refused" | "too-large" | "bad-share" | "no-share" | "stale-sign-in";
export type HomeNote = { erased: string } | { error: EraseError } | { confirm: { slug: string; title: string } };

/** Counts in the reader's own separators: 1,284 in English, 1.284 in Portuguese. */
const EN = new Intl.NumberFormat("en").format;
const PT = new Intl.NumberFormat("pt-BR").format;

const en = {
  skip: "Skip to content",
  skipShare: "Skip to the Share",
  instance: "Instance",
  shares: "Shares",
  tokens: "Tokens",
  signedIn: "Signed in",
  homeOf: "htmlgate home",
  gated: "Gated",
  private: "Private",
  restricted: "Restricted",
  public: "Public",
  homeTitle: "Your Shares",
  counts: (n: number, p: number) => `${EN(n)} ${n === 1 ? "Share" : "Shares"} · ${EN(p)} public`,
  newToken: "New token",
  boardLabel: "Your Shares, most recently updated first",
  status: "Status",
  share: "Share",
  version: "Version",
  updated: "Updated",
  by: "By",
  truncated: (shown: number, total: number) => `Showing the ${shown} most recently updated of ${total}.`,
  listAll: "lists every Share.",
  empty: "No Shares yet",
  emptyLead: "No Share published here starts public. It opens only for people who sign in: you alone or the people on your Allowlist, as this Instance is set up.",
  publishTitle: "Publish a Share",
  step1: (link: string) => `Create a token for the Publisher on the ${link} page.`,
  step2: "Sign the <code>htmlgate</code> CLI in to this Instance and paste the token:",
  step2Label: "Command to sign the CLI in to this Instance",
  step3: "Publish. The CLI prints the Share's link.",
  step3Label: "Command to publish a Share",
  publishExample: `htmlgate publish page.html --title "My page"`,
  whoTitle: "Who can open a Share",
  privateMeans: "Only you (the Author), after signing in.",
  restrictedMeans: "Only the specific email addresses you list for that Share, after signing in with Cloudflare Access.",
  gatedMeans: "People on your Allowlist, after signing in. A new Version never changes who can open a Share.",
  publicMeans: "Anyone with a <code>/p/</code> link can open any retained Version. New Versions are public while the Share stays public.",
  requestsListed: "Every request is listed at",
  viewerTitle: "You're signed in",
  viewerLead: "Open a Share with the link its Author sent you. This Instance keeps no list of Shares, so there is nothing to browse here.",
  cardLead: "Published with htmlgate, in its author's own Cloudflare account.",
  cardImageAlt: "The htmlgate mark and the address htmlgate.com.",
  showingRange: (start: number, end: number, total: number) => `Showing ${EN(start)}–${EN(end)} of ${EN(total)}`,
  metrics: "Metrics",
  metricsTitle: "Metrics",
  metricsLead: "How often each of this Instance's Shares was opened. The count happens on the server, from the request the browser already sends: no cookie, no script, and no visitor, address or identifier, so it says how often, never by whom.",
  metricsEmpty: "No Shares yet",
  metricsEmptyLead: "Publish a Share and its count starts here: one row per Share and day, with no visitor, address or identifier.",
  metricsShare: "Share",
  metricsViews: "30 days",
  metricsTotal: "All time",
  metricsOpen: "Open",
  tokensTitle: "Tokens",
  tokensLead: "A token lets a Publisher publish to this Instance, within the role you give it. Give each Publisher its own, and revoke one you no longer trust.",
  errors: {
    refused: "Refused: this change did not come from this Instance's own page.",
    "too-large": "That form is too large. Give the token a name of 1 to 64 characters.",
    "bad-name": "Give the token a name of 1 to 64 characters, without control characters.",
    "bad-scope": "Invalid token scope or expiry: choose a valid role, 12-character Share slug when pinned, expiry duration, or max Share days.",
    "stale-sign-in": "Refused: every token was revoked after you signed in. Sign in again to create a token.",
  } satisfies Record<TokenError, string>,
  created: (name: SafeHtml) => `New token: ${name}`,
  copyNow: "Copy it now. It is not shown again.",
  createdHint: "Paste it into <code>htmlgate login</code>, or set it as <code>$HTMLGATE_TOKEN</code> together with <code>$HTMLGATE_URL</code>.",
  createTitle: "Create a token",
  name: "Name",
  namePlaceholder: "laptop",
  nameHint: "Name it after the Publisher that will use it.",
  scopeSummary: "Scope, expiry, and delegation (optional)",
  roleLabel: "Role",
  roleFull: "Full access",
  rolePublisher: "Publisher (own Shares only)",
  roleSlugWriter: "Single Share (pinned)",
  slugLabel: "Share pin (required when pinned)",
  slugPlaceholder: "12-char slug",
  expiresLabel: "Token expires in",
  expiresPlaceholder: "never (or 7d, 12h, 30m)",
  maxExpiryLabel: "Max Share days",
  maxExpiryPlaceholder: "Instance default",
  allowPublicWriteLabel: "Public Share updates",
  allowPublicWriteAuto: "Default (on for Full, off for Scoped)",
  allowPublicWriteYes: "Allow updating Public Shares",
  allowPublicWriteNo: "Never update Public Shares",
  attenuatableLabel: "Attenuatable Ed25519 key (for offline narrowing)",
  create: "Create token",
  yours: "Your tokens",
  noTokens: "No tokens yet. Create one for each Publisher.",
  createdLabel: "Created",
  lastUsed: "Last used",
  state: "State",
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
  never: "never",
  revoke: "Revoke",
  revokeAsk: (name: SafeHtml) => `Publishers using <strong>${name}</strong> stop working on their next request.`,
  revokeNamed: (name: SafeHtml) => `Revoke ${name}`,
  versions: "Versions",
  versionOf: (n: number, latest: number) => `v${n} of ${latest}`,
  versionsLabel: (n: number, latest: number) => `Versions, showing v${n} of ${latest}`,
  latestTag: "(latest)",
  updatedAt: "Updated ",
  expiresAt: "Expires ",
  openTab: "Open in a new tab",
  exportPdf: "Export PDF",
  publicLink: "Public link",
  older: (n: number, latest: number) => `You are viewing v${n}. The latest is v${latest}.`,
  showLatest: "Show the latest",
  notFound: "Not found",
  notFoundLead: "This Share does not exist, or you cannot open it.",
  signInRetry: "Sign in and try again",
  backToShares: "Back to your Shares",
  goHome: "Go to the home page",
  erase: "Erase",
  eraseAsk: (title: SafeHtml) => `Erase <strong>${title}</strong> for good? Its links stop working immediately and its records are removed. Stored files are deleted separately. You cannot undo this in htmlgate.`,
  eraseConfirm: "Erase for good",
  eraseCheck: "Erase this Share?",
  eraseStart: "Review and erase",
  keep: "Keep it",
  eraseTitle: "Erase a Share for good",
  eraseLead: "Erasure removes the Share and its Version records, including for Shares hidden by an API or CLI delete. Stored files are deleted separately.",
  eraseField: "Share link or slug",
  eraseHint: "Paste the Share's link, or its 12-character slug.",
  erased: (slug: SafeHtml) => `<code>${slug}</code> is no longer available. Erasure removes the Share and its Version records immediately. Stored files are deleted separately. Scheduled cleanup retries failures when enabled.`,
  eraseErrors: {
    refused: "Refused: this change did not come from this Instance's own page.",
    "too-large": "That form is too large. Paste one Share's link or slug.",
    "bad-share": "Paste a Share's link, or its 12-character slug.",
    "no-share": "No Share with that link or slug on this Instance.",
    "stale-sign-in": "Refused: every token was revoked after you signed in. Sign in again to erase a Share.",
  } satisfies Record<EraseError, string>,
};

const ptBR: typeof en = {
  skip: "Pular para o conteúdo",
  skipShare: "Pular para o Share",
  instance: "Instância",
  shares: "Shares",
  tokens: "Tokens",
  signedIn: "Conectado",
  homeOf: "Início do htmlgate",
  gated: "Fechado",
  private: "Privado",
  restricted: "Restrito",
  public: "Público",
  homeTitle: "Seus Shares",
  counts: (n: number, p: number) => `${PT(n)} ${n === 1 ? "Share" : "Shares"} · ${PT(p)} ${p === 1 ? "público" : "públicos"}`,
  newToken: "Novo token",
  boardLabel: "Seus Shares, do atualizado mais recentemente ao mais antigo",
  status: "Situação",
  share: "Share",
  version: "Versão",
  updated: "Atualizado",
  by: "Por",
  truncated: (shown: number, total: number) => `Mostrando os ${shown} Shares atualizados mais recentemente, de ${total}.`,
  listAll: "lista todos os Shares.",
  empty: "Nenhum Share ainda",
  emptyLead: "Nenhum Share publicado aqui nasce público. Ele só abre para quem entra: só você ou quem está na sua lista de acesso, conforme a configuração desta Instância.",
  publishTitle: "Publique um Share",
  step1: (link: string) => `Crie um token para o publicador na página ${link}.`,
  step2: "Conecte a CLI <code>htmlgate</code> a esta Instância e cole o token:",
  step2Label: "Comando para conectar a CLI a esta Instância",
  step3: "Publique. A CLI mostra o link do Share.",
  step3Label: "Comando para publicar um Share",
  publishExample: `htmlgate publish pagina.html --title "Minha página"`,
  whoTitle: "Quem pode abrir um Share",
  privateMeans: "Somente você (o autor), depois de entrar.",
  restrictedMeans: "Somente os endereços de e-mail listados para aquele Share, após entrar pelo Cloudflare Access.",
  gatedMeans: "Quem está na sua lista de acesso, depois de entrar. Uma nova Versão não muda quem pode abrir um Share.",
  publicMeans: "Qualquer pessoa com um link <code>/p/</code> pode abrir qualquer Versão guardada. As novas Versões ficam públicas enquanto o Share estiver público.",
  requestsListed: "Todos os pedidos estão listados em",
  viewerTitle: "Você entrou",
  viewerLead: "Abra um Share pelo link que o autor mandou. Esta Instância não mostra uma lista de Shares, então não há nada para navegar aqui.",
  cardLead: "Publicado com o htmlgate, na conta Cloudflare do próprio autor.",
  cardImageAlt: "A marca htmlgate e o endereço htmlgate.com.",
  showingRange: (start: number, end: number, total: number) => `Mostrando ${PT(start)}–${PT(end)} de ${PT(total)}`,
  metrics: "Métricas",
  metricsTitle: "Métricas",
  metricsLead: "Quantas vezes cada Share desta Instância foi aberto. A contagem é no servidor, a partir do pedido que o navegador já manda: sem cookie, sem script e sem visitante, endereço ou identificador, então ela diz quantas vezes, nunca por quem.",
  metricsEmpty: "Nenhum Share ainda",
  metricsEmptyLead: "Publique um Share e a contagem começa aqui: uma linha por Share e por dia, sem visitante, endereço ou identificador.",
  metricsShare: "Share",
  metricsViews: "30 dias",
  metricsTotal: "Total",
  metricsOpen: "Abrir",
  tokensTitle: "Tokens",
  tokensLead: "Um token deixa um publicador publicar nesta Instância, dentro do papel que você der a ele. Dê um token para cada publicador e revogue o que não for mais de confiança.",
  errors: {
    refused: "Recusado: este pedido não veio da página desta Instância.",
    "too-large": "Formulário grande demais. Dê ao token um nome de 1 a 64 caracteres.",
    "bad-name": "Dê ao token um nome de 1 a 64 caracteres, sem caracteres de controle.",
    "bad-scope": "Escopo ou validade inválidos: escolha um papel válido, slug de 12 caracteres quando fixado, prazo ou limite de dias.",
    "stale-sign-in": "Recusado: todos os tokens foram revogados depois que você entrou. Entre de novo para criar um token.",
  } satisfies Record<TokenError, string>,
  created: (name: SafeHtml) => `Novo token: ${name}`,
  copyNow: "Copie agora. Ele não aparece de novo.",
  createdHint: "Cole no <code>htmlgate login</code>, ou defina como <code>$HTMLGATE_TOKEN</code> junto com <code>$HTMLGATE_URL</code>.",
  createTitle: "Criar um token",
  name: "Nome",
  namePlaceholder: "notebook",
  nameHint: "Use o nome do publicador que vai usar o token.",
  scopeSummary: "Escopo, validade e delegação (opcional)",
  roleLabel: "Papel",
  roleFull: "Acesso total",
  rolePublisher: "Publicador (só Shares próprios)",
  roleSlugWriter: "Share único (fixo)",
  slugLabel: "Slug fixado (obrigatório quando fixo)",
  slugPlaceholder: "slug de 12 caracteres",
  expiresLabel: "Validade do token",
  expiresPlaceholder: "nunca (ou 7d, 12h, 30m)",
  maxExpiryLabel: "Dias máximos do Share",
  maxExpiryPlaceholder: "Padrão da Instância",
  allowPublicWriteLabel: "Shares públicos",
  allowPublicWriteAuto: "Padrão (ativo para Total, desativado para restrito)",
  allowPublicWriteYes: "Permitir atualizar Shares públicos",
  allowPublicWriteNo: "Nunca atualizar Shares públicos",
  attenuatableLabel: "Chave Ed25519 atenuável (para restrição offline)",
  create: "Criar token",
  yours: "Seus tokens",
  noTokens: "Nenhum token ainda. Crie um para cada publicador.",
  createdLabel: "Criado",
  lastUsed: "Último uso",
  state: "Situação",
  active: "Ativo",
  expired: "Expirado",
  revoked: "Revogado",
  never: "nunca",
  revoke: "Revogar",
  revokeAsk: (name: SafeHtml) => `Quem usa <strong>${name}</strong> para de funcionar no próximo pedido.`,
  revokeNamed: (name: SafeHtml) => `Revogar ${name}`,
  versions: "Versões",
  versionOf: (n: number, latest: number) => `v${n} de ${latest}`,
  versionsLabel: (n: number, latest: number) => `Versões, mostrando a v${n} de ${latest}`,
  latestTag: "(mais recente)",
  updatedAt: "Atualizado em ",
  expiresAt: "Expira em ",
  openTab: "Abrir em nova aba",
  exportPdf: "Exportar PDF",
  publicLink: "Link público",
  older: (n: number, latest: number) => `Você está vendo a v${n}. A mais recente é a v${latest}.`,
  showLatest: "Ver a mais recente",
  notFound: "Não encontrado",
  notFoundLead: "Este Share não existe, ou você não pode abri-lo.",
  signInRetry: "Entrar e tentar de novo",
  backToShares: "Voltar aos seus Shares",
  goHome: "Ir para o início",
  erase: "Eliminar",
  eraseAsk: (title: SafeHtml) => `Eliminar <strong>${title}</strong> de vez? Os links param de funcionar imediatamente e os registros são removidos. A exclusão dos arquivos armazenados ocorre separadamente. Não dá para desfazer no htmlgate.`,
  eraseConfirm: "Eliminar de vez",
  eraseCheck: "Eliminar este Share?",
  eraseStart: "Revisar e eliminar",
  keep: "Manter",
  eraseTitle: "Eliminar um Share de vez",
  eraseLead: "A eliminação remove o Share e os registros das Versões, inclusive de Shares ocultados pela API ou pela CLI. A exclusão dos arquivos armazenados ocorre separadamente.",
  eraseField: "Link ou slug do Share",
  eraseHint: "Cole o link do Share, ou o slug de 12 caracteres.",
  erased: (slug: SafeHtml) => `<code>${slug}</code> não está mais disponível. A eliminação remove imediatamente o Share e os registros das Versões. A exclusão dos arquivos armazenados ocorre separadamente. A limpeza agendada, quando ativa, tenta novamente se houver falha.`,
  eraseErrors: {
    refused: "Recusado: este pedido não veio da página desta Instância.",
    "too-large": "Formulário grande demais. Cole o link ou o slug de um Share.",
    "bad-share": "Cole o link de um Share, ou o slug de 12 caracteres.",
    "no-share": "Nenhum Share com esse link ou slug nesta Instância.",
    "stale-sign-in": "Recusado: todos os tokens foram revogados depois que você entrou. Entre de novo para eliminar um Share.",
  } satisfies Record<EraseError, string>,
};

const STRINGS: Record<Language, typeof en> = { en, "pt-BR": ptBR };


/** What the boards say: the words their script draws them with, so the first paint reads the same. */
const BOARDS = {
  en: { home: { ...BOARD_EN, ...SHARE_EN, ...HOME_EN }, metrics: { ...BOARD_EN, ...SHARE_EN, ...METRICS_EN }, tokens: { ...BOARD_EN, ...TOKENS_EN } },
  "pt-BR": { home: { ...BOARD_PT, ...SHARE_PT, ...HOME_PT }, metrics: { ...BOARD_PT, ...SHARE_PT, ...METRICS_PT }, tokens: { ...BOARD_PT, ...TOKENS_PT } },
};

/** A board whose script is coming: the toolbar and the pager already have their height, and the rows are the ones
 *  the script would write. With no script, the rows alone. */
/* The phone's status bar takes the colour of what is under it: the graphite of the header and of the viewer's bar,
   which is --board. Light and dark differ by three steps in 255, so one value serves both. */
const TOP_COLOR = "#191d23";
function shell(id: "shares" | "metrics" | "tokens", rows: Safe, live: false | { lang: Language; shown: number; total: number; tagged?: boolean }): string {
  // With no script the board is still measured by its own width: that is what turns the rows into cards on a phone.
  if (!live) return `<div class="hg-board-shell">${rows.s}</div>`;
  return `<div id="htmlgate-${id}-root"><div class="hg-board-shell">
<div class="hg-toolbar${live.tagged ? " has-tags" : ""}"></div>
<div class="hg-board-status" role="status"><span>${BOARDS[live.lang].home.showing(1, live.shown, live.total)}</span></div>
<div class="hg-pager"></div>
<div>${rows.s}</div>
</div></div>`;
}
const BASE_CSS = `
:root {
  color-scheme: light dark;
  --ground: light-dark(oklch(100% 0 0), oklch(15.5% .008 255));
  --sunken: light-dark(oklch(97% .004 255), oklch(19% .01 255));
  --ink: light-dark(oklch(21% .015 255), oklch(95% .005 255));
  --muted: light-dark(oklch(46% .015 255), oklch(74% .01 255));
  --rule: light-dark(oklch(90% .006 255), oklch(30% .01 255));
  --field: light-dark(oklch(55% .015 255), oklch(62% .01 255));
  --board: light-dark(oklch(23% .012 255), oklch(21.5% .012 255));
  --board-edge: light-dark(oklch(23% .012 255), oklch(34% .012 255));
  --board-ink: oklch(96% .006 255);
  --board-dim: oklch(76% .01 255);
  --board-rule: oklch(33% .012 255);
  --cell: oklch(27.5% .012 255);
  --hinge: oklch(17% .01 255);
  --signal: oklch(86% .175 92);
  --signal-hover: oklch(82% .17 88);
  --signal-ink: oklch(21% .02 90);
  --public: oklch(76% .16 55);
  --danger: light-dark(oklch(50% .19 27), oklch(72% .17 25));
  --danger-ink: light-dark(oklch(100% 0 0), oklch(15% .02 27));
  --focus-ground: light-dark(oklch(21% .015 255), oklch(86% .175 92));
  --focus: var(--focus-ground);
  --board-danger: oklch(72% .17 25);
  --radius: 4px;
  --sans: system-ui, -apple-system, "Segoe UI Variable", "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Code", "JetBrains Mono", Menlo, Consolas, monospace;
}
@media (prefers-contrast: more) { :root { --rule: var(--field); --muted: var(--ink); --board-dim: var(--board-ink); --board-rule: var(--board-dim); } }
/* One page hands over to the next without a flash of the empty one, in less time than the browser's own quarter
   second: these pages are opened many times a day. */
@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; } ::view-transition-group(root) { animation-duration: .15s; } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; scroll-padding-top: 4.5rem; }
body { margin: 0; min-height: 100dvh; background: var(--ground); color: var(--ink); font: 400 1rem/1.55 var(--sans); accent-color: var(--signal); caret-color: currentColor; }
::selection { background: var(--signal); color: var(--signal-ink); }
a, button, summary, input, select, textarea, label { -webkit-tap-highlight-color: transparent; }
a { color: inherit; text-decoration-color: color-mix(in oklab, currentColor 50%, transparent); text-underline-offset: .22em; text-decoration-thickness: 1px; }
@media (hover: hover) and (pointer: fine) { a:hover { text-decoration-color: currentColor; text-decoration-thickness: 2px; } }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 2px; }
h1, h2 { text-wrap: balance; margin: 0; }
h1 { font-size: 1.875rem; line-height: 1.15; font-weight: 750; letter-spacing: -.022em; }
p { margin: 0; text-wrap: pretty; }
.skip { position: absolute; left: 1rem; top: -4rem; z-index: 3; padding: .5rem .85rem; background: var(--signal); color: var(--signal-ink); border-radius: var(--radius); font-weight: 650; text-decoration: none; }
/* Focused, the skip link takes its own row above the header, so it never covers the brand link (WCAG 2.5.8). */
.skip:focus { position: static; display: block; flex: none; width: fit-content; margin: .5rem 1rem; }
.mark { display: block; width: 1.5rem; height: 1.5rem; flex: none; color: var(--signal); }
@media print { .skip { display: none !important; } body { background: #fff; color: #000; } }
`;

/* The Instance's frame: graphite in both themes, so it never reads as part of a Share. */
const CHROME_CSS = `
h2 { font-size: 1.0625rem; line-height: 1.3; font-weight: 700; letter-spacing: -.01em; }
.lbl { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.top { --focus: var(--signal); display: flex; align-items: center; gap: 1rem; min-height: 3.5rem; padding: env(safe-area-inset-top) max(clamp(1rem, 4vw, 2rem), env(safe-area-inset-right)) 0 max(clamp(1rem, 4vw, 2rem), env(safe-area-inset-left)); background: var(--board); color: var(--board-ink); border-bottom: 1px solid var(--board-edge); }
.brand { display: flex; align-items: center; gap: .55rem; min-height: 2.75rem; color: inherit; text-decoration: none; font-weight: 750; letter-spacing: -.01em; }
.host { font-family: var(--mono); font-size: .8125rem; color: var(--board-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.top nav { margin-left: auto; display: flex; align-items: center; gap: 1.25rem; align-self: stretch; }
.top nav + .who { margin-left: 0; }
.top nav a { display: flex; align-items: center; align-self: stretch; padding-top: 3px; border-bottom: 3px solid transparent; color: inherit; text-decoration: none; font-weight: 600; font-size: .9375rem; touch-action: manipulation; user-select: none; -webkit-user-select: none; }
@media (hover: hover) and (pointer: fine) { .top nav a:hover { border-bottom-color: var(--board-dim); } }
.top nav a[aria-current] { border-bottom-color: var(--signal); }
.who { margin-left: auto; color: var(--board-dim); font-size: .875rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 16rem; }
@media (max-width: 40rem) { .host, .who { display: none; } }
@media (max-width: 24rem) { .top { flex-wrap: wrap; gap: 0 .6rem; padding-inline: max(.75rem, env(safe-area-inset-left)) max(.75rem, env(safe-area-inset-right)); } .top nav { gap: .75rem; min-height: 2.75rem; } .top nav a { font-size: .875rem; } }
main.page { max-width: 76rem; margin: 0 auto; padding: 2.25rem max(clamp(1rem, 4vw, 2rem), env(safe-area-inset-right)) 4rem max(clamp(1rem, 4vw, 2rem), env(safe-area-inset-left)); display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; }
.lead { color: var(--muted); margin-top: .45rem; max-width: 62ch; font-variant-numeric: tabular-nums; }
/* The release an Operator is running: a footer under the Instance's pages, a chip in the viewer's bar. */
.foot { max-width: 76rem; margin: 0 auto; padding: .9rem max(clamp(1rem, 4vw, 2rem), env(safe-area-inset-right)) max(1.5rem, env(safe-area-inset-bottom)) max(clamp(1rem, 4vw, 2rem), env(safe-area-inset-left)); color: var(--muted); font-family: var(--mono); font-size: .75rem; font-variant-numeric: tabular-nums; }
@media print { .top nav, .foot { display: none !important; } }
`;

const TIME_CSS = `time { font-variant-numeric: tabular-nums; }`;

/* Controls: the main action is the yellow sign; danger is red and only on revoke/erase. */
const BUTTON_CSS = `
.button, button { font: inherit; font-weight: 650; font-size: .9375rem; display: inline-flex; align-items: center; justify-content: center; gap: .5rem; min-height: 2.5rem; padding: .45rem 1rem; border: 0; border-radius: var(--radius); background: var(--signal); color: var(--signal-ink); cursor: pointer; text-decoration: none; white-space: nowrap; touch-action: manipulation; user-select: none; -webkit-user-select: none; }
@media (hover: hover) and (pointer: fine) { .button:hover, button:hover { background: var(--signal-hover); } }
.button svg { width: 1.05rem; height: 1.05rem; flex: none; }
@media (pointer: coarse) { .button, button { min-height: 2.75rem; } }
@media (prefers-reduced-motion: no-preference) {
  .button, button { transition: transform .12s cubic-bezier(.23, 1, .32, 1); }
  .button:not(.quiet, .danger) { transition: background-color .15s cubic-bezier(.23, 1, .32, 1), transform .12s cubic-bezier(.23, 1, .32, 1); }
  .button:active:not(:disabled), button:active:not(:disabled) { transform: scale(0.98); }
}
@media (forced-colors: active) { .button, button { border: 1px solid CanvasText; } }
`;

const QUIET_BUTTON_CSS = `
.actions-row { display: flex; flex-wrap: wrap; gap: .6rem; align-items: center; }
.button.quiet { background: none; color: var(--ink); box-shadow: inset 0 0 0 1px var(--field); }
@media (hover: hover) and (pointer: fine) { .button.quiet:hover { background: var(--sunken); } }
@media print { .actions-row { display: none !important; } }
`;

const DANGER_BUTTON_CSS = `
button.danger { background: var(--danger); color: var(--danger-ink); }
@media (hover: hover) and (pointer: fine) { button.danger:hover { background: var(--danger); filter: brightness(1.08); } }
`;

/* Panels on the ground */
const PANEL_CSS = `
.panel { border: 1px solid var(--rule); border-radius: 6px; padding: 1.2rem 1.35rem; display: grid; gap: .85rem; align-content: start; min-width: 0; }
.panel.quiet { background: var(--sunken); border-color: transparent; }
@media (forced-colors: active) { .panel { border: 1px solid CanvasText; } }
`;

/* A board: rows in a table on a wide screen, one card a row on a narrow one. The Worker's first paint and the script
   write the same markup (src/ui/table.ts) and both take every size from here, so nothing moves when the script starts. */
const ROWS_CSS = `
/* Split-flap cells: one flap per character (1ch plus the letter-spacing), the hinge through the middle.
   The trailing letter-spacing would show a sliver of a next flap, so it is clipped and its space taken back. */
.flap {
  --ls: .3ch;
  display: inline-block; padding: .1em 0 .1em calc((var(--ls) - .1ch) / 2); margin-right: calc(-1 * (var(--ls) + .1ch) / 2);
  font-family: var(--mono); line-height: 1.5; letter-spacing: var(--ls); font-variant-numeric: tabular-nums;
  background:
    linear-gradient(transparent calc(50% - .5px), var(--hinge) calc(50% - .5px) calc(50% + .5px), transparent calc(50% + .5px)),
    repeating-linear-gradient(90deg, var(--cell) 0 calc(1ch + var(--ls) - .1ch), transparent 0 calc(1ch + var(--ls)));
  clip-path: inset(0 calc((var(--ls) + .1ch) / 2) 0 0);
}
.ui-ico { display: block; flex: none; width: .9rem; height: .9rem; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.hg-board-shell { display: grid; grid-template-columns: minmax(0, 1fr); gap: .9rem; align-content: start; container-type: inline-size; }
.board { --focus: var(--signal); background: var(--board); color: var(--board-ink); border: 1px solid var(--board-edge); border-radius: 6px; }
/* A board of one row is as tall as the board that says nothing matched: searching it moves nothing below. */
.hg-table-wrap, .hg-empty-board { min-block-size: 12rem; }
.hg-table { inline-size: 100%; table-layout: fixed; border-spacing: 0; }
.hg-th { position: relative; block-size: 2.5rem; padding: 0 .85rem; text-align: start; font-size: .75rem; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: var(--board-dim); border-bottom: 1px solid var(--board-rule); }
.hg-th-plain, .hg-sort-btn span { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The columns that hold a fixed kind of thing have a fixed width, in rem so it follows the reader's text size and
   never a font's own widths. The Share or the token takes what is left. */
.hg-th.hg-col-visibility { inline-size: 9.75rem; }
.hg-th:is(.hg-col-latest_version, .hg-col-views_recent, .hg-col-views_total) { inline-size: 7.25rem; }
.hg-th:is(.hg-col-updated_at, .hg-col-created_at, .hg-col-last_used_at) { inline-size: 9rem; }
.hg-th.hg-col-changed_by_name { inline-size: 8.5rem; }
.hg-th.hg-col-status { inline-size: 10.5rem; }
.hg-th.hg-col-actions { inline-size: 9.5rem; }
.hg-data-row td { padding: .75rem .85rem; border-top: 1px solid var(--board-rule); overflow-wrap: anywhere; }
.hg-data-row:first-child td { border-top: 0; }
.hg-cell-share { display: grid; grid-template-columns: minmax(0, 1fr); gap: .3rem; justify-items: start; }
.hg-share-title, .hg-token-name { font-weight: 650; unicode-bidi: isolate; }
.hg-share-title { display: inline-flex; align-items: center; min-height: 1.5rem; min-width: 1.5rem; text-decoration: none; }
@media (hover: hover) and (pointer: fine) { .hg-share-title:hover { text-decoration: underline; } }
.hg-share-sub { display: flex; flex-wrap: wrap; align-items: center; gap: .45rem .75rem; max-width: 100%; }
.hg-share-sub .flap { font-size: .75rem; color: var(--board-dim); }
.hg-settings-link { display: inline-flex; align-items: center; min-height: 1.5rem; font-size: .8125rem; font-weight: 600; color: var(--signal); }
@media (pointer: coarse) { .hg-share-title, .hg-settings-link { min-height: 2.25rem; } }
td > time { display: inline-grid; gap: .1rem; justify-items: start; white-space: nowrap; }
td > time .flap, .hg-col-latest_version .flap { font-size: .875rem; }
.date { font-size: .75rem; color: var(--board-dim); }
.hg-views-num { font-size: .9375rem; font-weight: 650; font-variant-numeric: tabular-nums; }
/* A Share with no opening yet: the zero is there, quieter, so the column never looks broken. */
.hg-zero { color: var(--board-dim); font-weight: 500; }
/* A 64-character name is cut after two lines; its title attribute has all of it. */
.hg-by-cell { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: .875rem; color: var(--board-dim); unicode-bidi: isolate; }
@container (max-width: 55rem) {
  .hg-table, .hg-table tbody, .hg-data-row td, .hg-group-row, .hg-group-row td { display: block; }
  .hg-table thead { display: none; }
  /* Two equal tracks that a long value cannot squeeze, each label above its value. */
  .hg-data-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-flow: row dense; align-items: start; gap: .6rem .75rem; padding: .85rem .95rem; border-top: 1px solid var(--board-rule); }
  .hg-data-row:first-child { border-top: 0; }
  .hg-data-row td { padding: 0; border: 0; }
  .hg-data-row td:is(.hg-col-title, .hg-col-name, .hg-col-actions, .hg-col-changed_by_name) { grid-column: 1 / -1; }
  /* A card opens with its name, whichever column the table puts first. */
  .hg-data-row td:is(.hg-col-title, .hg-col-name) { order: -1; }
  .hg-data-row td:empty { display: none; }
  .hg-data-row td:not(.hg-col-visibility, .hg-col-title, .hg-col-name, .hg-col-status, .hg-col-actions)::before { content: attr(data-l); display: block; margin-bottom: .15rem; font-size: .6875rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--board-dim); }
}
/* What a board asks or offers over the page. */
.hg-popup { padding: .35rem; border: 1px solid var(--rule); border-radius: 6px; background: var(--ground); color: var(--ink); box-shadow: 0 0 0 1px color-mix(in oklab, var(--ink) 8%, transparent), 0 10px 24px -8px oklch(0% 0 0 / .24), 0 2px 6px -2px oklch(0% 0 0 / .12); }
/* A popup fades in for everyone and grows from its control only where motion is welcome. It leaves at once. */
.hg-popup { transition: opacity .14s cubic-bezier(.23, 1, .32, 1), transform .14s cubic-bezier(.23, 1, .32, 1); }
@starting-style { .hg-popup { opacity: 0; } }
@media (prefers-reduced-motion: no-preference) { @starting-style { .hg-popup { transform: scale(.97); } } }
.hg-popup-title { margin: 0; padding: .35rem .5rem .1rem; font-size: .9375rem; font-weight: 700; }
.hg-popup-desc { margin: 0; padding: 0 .5rem .45rem; font-size: .8125rem; color: var(--muted); }
@media (forced-colors: active) {
  .board, .hg-popup { border: 1px solid CanvasText; }
  .flap { background: none; clip-path: none; margin-right: 0; }
}
`;

const FORM_CSS = `
code, pre { font-family: var(--mono); font-size: .875em; }
:not(pre) > code { padding: .05em .3em; border-radius: 3px; background: var(--sunken); }
.hint { color: var(--muted); font-size: .875rem; }
label { font-weight: 650; font-size: .9375rem; }
input[type=text], input[type=number], select { font: inherit; font-size: max(1rem, .9375rem); width: 100%; min-width: 0; max-width: 100%; min-height: 2.5rem; padding: .45rem .75rem; border: 1px solid var(--field); border-radius: var(--radius); background: var(--ground); color: var(--ink); }
input::placeholder { color: var(--muted); opacity: 1; }
.create { display: grid; gap: .45rem; }
.create .row-input { display: flex; flex-wrap: wrap; gap: .6rem .75rem; }
.create input { flex: 1 1 14rem; width: auto; }
.notice { border: 1px solid var(--rule); border-radius: 6px; padding: 1rem 1.15rem; display: grid; gap: .55rem; }
.notice.err { border-color: var(--danger); }
.notice.err strong { color: var(--danger); }
.notice strong { unicode-bidi: isolate; }
@media (forced-colors: active) { .notice { border: 1px solid CanvasText; } }
`;

/* State: Gated is quiet with an arch, Public is a filled orange sign with a ring. */
const STATE_CSS = `
.state { display: inline-flex; align-items: center; gap: .45rem; padding: .12rem .5rem; border: 1px solid currentColor; border-radius: 3px; font-size: .75rem; font-weight: 750; letter-spacing: .07em; text-transform: uppercase; line-height: 1.45; white-space: nowrap; font-variant-numeric: tabular-nums; }
.state::before { content: ""; flex: none; width: .5rem; height: .6rem; border: 1.5px solid currentColor; border-bottom: 0; border-radius: .3rem .3rem 0 0; }
.state-public { background: var(--public); border-color: var(--public); color: var(--signal-ink); }
.state-public::before { height: .5rem; border-bottom: 1.5px solid currentColor; border-radius: 50%; }
@media (forced-colors: active) { .state { border: 1px solid CanvasText; } }
`;

const CONFIRM_CSS = `
details.confirm { position: relative; text-align: left; }
details.confirm summary { list-style: none; cursor: pointer; display: inline-flex; align-items: center; min-height: 2.25rem; padding: .3rem .85rem; border: 1px solid var(--danger); border-radius: var(--radius); color: var(--danger); font-weight: 650; font-size: .875rem; touch-action: manipulation; user-select: none; -webkit-user-select: none; }
details.confirm summary::-webkit-details-marker { display: none; }
details.confirm[open] summary { background: var(--danger); color: var(--danger-ink); }
details.confirm .ask { position: absolute; right: 0; top: calc(100% + .4rem); z-index: 2; width: min(18rem, 80vw); padding: .9rem 1rem; display: grid; gap: .65rem; font-size: .875rem; background: var(--ground); color: var(--ink); border: 1px solid var(--rule); border-radius: 6px; box-shadow: 0 14px 30px -12px oklch(0% 0 0 / .35); overscroll-behavior: contain; }
@media (pointer: coarse) { details.confirm summary { min-height: 2.75rem; } }
.ask strong { unicode-bidi: isolate; }
@media (forced-colors: active) { details.confirm summary { border: 1px solid CanvasText; } }
@media print { details.confirm { display: none !important; } }
`;

const HOME_CSS = `
.heading { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 1rem 1.5rem; }
/* auto-fill, not auto-fit: the columns then depend on the width alone. With auto-fit a panel that is still arriving
   on a slow connection is one column fewer, and the panels already painted jump when it lands. */
.notes { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr)); }
@media (min-width: 48rem) { .notes.two { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.steps { margin: 0; padding-left: 1.25rem; display: grid; gap: .8rem; }
.steps li { padding-left: .2rem; min-width: 0; }
.steps li::marker { font-weight: 750; }
pre { --focus: var(--signal); margin: .45rem 0 0; padding: .65rem .9rem; background: var(--board); color: var(--board-ink); border-radius: var(--radius); overflow-x: auto; overscroll-behavior-x: contain; line-height: 1.6; font-size: .8125rem; }
.legend { display: grid; gap: .9rem; margin: 0; }
.legend div { display: grid; gap: .35rem; justify-items: start; }
.legend dd { margin: 0; color: var(--muted); font-size: .9375rem; }
/* The board of an Instance with no Share yet: how to publish the first one. */
.board .empty { padding: 1.4rem 1.35rem 1.6rem; display: grid; gap: .55rem; }
.board .empty > p { color: var(--board-dim); max-width: 60ch; }
.board .steps { margin-top: .5rem; }
.board pre { background: var(--cell); }
.board :not(pre) > code { background: var(--cell); }
/* The home asks which Share a pasted link names before erasing it: the danger button, and a quiet way back. */
.notice .actions { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem .75rem; }
`;

const METRICS_CSS = `
.hg-row-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .15rem .75rem; }
`;

const TOKENS_CSS = `
.pass { --focus: var(--signal); background: var(--board); color: var(--board-ink); border: 1px solid var(--board-edge); border-radius: 6px; padding: 1.2rem 1.35rem; display: grid; gap: .65rem; border-top: 6px solid var(--signal); }
.pass .hint { color: var(--board-dim); }
.pass :not(pre) > code { background: var(--cell); }
.pass.reveal h2 { unicode-bidi: isolate; }
#new-token { display: block; padding: .8rem 1rem; background: var(--cell); border: 1px dashed var(--signal); border-radius: var(--radius); font-size: 1rem; word-break: break-all; user-select: all; -webkit-user-select: all; cursor: text; }
/* It fades in for everyone and rises only where motion is welcome. */
.reveal { transition: opacity .2s cubic-bezier(.23, 1, .32, 1), translate .2s cubic-bezier(.23, 1, .32, 1); }
@starting-style { .reveal { opacity: 0; } }
@media (prefers-reduced-motion: no-preference) { @starting-style { .reveal { translate: 0 6px; } } }
.list { display: grid; grid-template-columns: minmax(0, 1fr); gap: .6rem; }
/* A token on the board: its name, what it may do, and whether it still works. */
.is-revoked .hg-token-name { color: var(--board-dim); text-decoration: line-through; }
.hg-token-scope { max-width: 100%; padding: .1rem .4rem; border: 1px solid var(--board-rule); border-radius: 3px; background: var(--cell); color: var(--board-dim); font-family: var(--mono); font-size: .75rem; overflow-wrap: anywhere; }
.on { display: inline-flex; align-items: center; gap: .4rem; font-weight: 650; }
.on::before { content: ""; width: .5rem; height: .5rem; border-radius: 50%; background: currentColor; }
.on + time, .off { font-size: .875rem; color: var(--board-dim); }
.hg-btn-danger-ghost { min-height: 2rem; padding: .25rem .65rem; border: 1px solid color-mix(in oklab, var(--board-danger) 55%, var(--board-rule)); background: none; color: var(--board-danger); font-size: .8125rem; }
@media (hover: hover) and (pointer: fine) { .hg-btn-danger-ghost:hover { background: color-mix(in oklab, var(--board-danger) 16%, transparent); } }
@media (pointer: coarse) { .hg-btn-danger-ghost { min-height: 2.75rem; } }
/* Revoking asks first, in the middle of the screen and over everything else. */
.hg-revoke-popover { inline-size: min(20rem, calc(100vw - 2rem)); padding: .85rem .95rem; }
.hg-revoke-popover::backdrop { background: oklch(0% 0 0 / .4); transition: opacity .14s cubic-bezier(.23, 1, .32, 1); }
@starting-style { .hg-revoke-popover::backdrop { opacity: 0; } }
.hg-revoke-popover form { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; margin-top: .55rem; }
.hg-revoke-popover [popovertarget] { background: none; color: var(--ink); box-shadow: inset 0 0 0 1px var(--field); }
@media (hover: hover) and (pointer: fine) { .hg-revoke-popover [popovertarget]:hover { background: var(--sunken); } }
.hg-revoke-popover strong { unicode-bidi: isolate; overflow-wrap: anywhere; }
p.empty { color: var(--muted); }
details.token-scope { margin-top: .75rem; border: 1px solid var(--rule); border-radius: var(--radius); padding: .35rem .85rem; }
details.token-scope summary { display: flex; align-items: center; min-height: 2.25rem; cursor: pointer; font-weight: 600; font-size: .9rem; color: var(--muted); touch-action: manipulation; user-select: none; -webkit-user-select: none; }
.scope-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: .7rem .9rem; margin-top: .7rem; }
.scope-field { display: grid; gap: .25rem; min-width: 0; }
.scope-checks { display: grid; gap: .45rem; margin-top: .7rem; }
.scope-check { display: inline-flex; align-items: center; gap: .5rem; min-height: 2.25rem; font-size: .9rem; cursor: pointer; }
@media (pointer: coarse) { details.token-scope summary, .scope-check { min-height: 2.75rem; } }
.scope-check input[type="checkbox"] { width: 1.5rem; height: 1.5rem; min-width: 24px; min-height: 24px; margin: 0; accent-color: var(--signal); flex: 0 0 auto; }
@media (forced-colors: active) { .pass, #new-token { border: 1px solid CanvasText; } }
`;

/* Viewer: a thin graphite frame over the Share, so the Share never passes for the Instance */
const VIEWER_CSS = `
body.viewer { display: flex; flex-direction: column; height: 100dvh; overflow: hidden; }
.bar { --focus: var(--signal); display: flex; flex-wrap: wrap; align-items: center; gap: .35rem 1rem; padding: max(.4rem, env(safe-area-inset-top)) max(clamp(.75rem, 3vw, 1.25rem), env(safe-area-inset-right)) .4rem max(clamp(.75rem, 3vw, 1.25rem), env(safe-area-inset-left)); background: var(--board); color: var(--board-ink); border-bottom: 1px solid var(--board-edge); }
.bar .title { align-self: flex-start; display: flex; align-items: center; gap: .6rem; min-width: 0; flex: 1 1 18rem; }
.brand { display: flex; align-items: center; gap: .55rem; min-height: 2.75rem; color: inherit; text-decoration: none; font-weight: 750; letter-spacing: -.01em; }
.bar .brand { min-height: 2rem; }
.bar h1 { unicode-bidi: isolate; font-size: .9375rem; line-height: 1.35; font-weight: 650; letter-spacing: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
@media (max-width: 40rem) { .bar h1 { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; } }
/* Size the toolbar before the last links arrive in a streamed response. */
.bar .meta { display: flex; flex: 3 1 48rem; min-width: 0; flex-wrap: wrap; align-items: center; gap: .35rem .9rem; font-size: .8125rem; color: var(--board-dim); }
details.versions { position: relative; }
details.versions summary { cursor: pointer; list-style: none; display: inline-flex; align-items: center; gap: .45rem; min-height: 1.75rem; padding: .1rem .55rem; border: 1px solid var(--board-rule); border-radius: var(--radius); color: var(--board-ink); font-family: var(--mono); font-size: .8125rem; touch-action: manipulation; user-select: none; -webkit-user-select: none; }
details.versions summary::-webkit-details-marker { display: none; }
details.versions summary::after { content: ""; width: .38rem; height: .38rem; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; rotate: 45deg; translate: 0 -2px; }
details.versions[open] summary::after { rotate: 225deg; translate: 0 2px; }
details.versions ul { position: absolute; z-index: 2; right: 0; top: calc(100% + .35rem); margin: 0; padding: .3rem; list-style: none; min-width: 11rem; max-height: 60dvh; overflow: auto; overscroll-behavior: contain; background: var(--board); border: 1px solid var(--board-rule); border-radius: 6px; box-shadow: 0 12px 28px -10px oklch(0% 0 0 / .5); }
details.versions a { display: block; padding: .35rem .6rem; border-radius: 3px; color: var(--board-ink); text-decoration: none; font-family: var(--mono); font-size: .8125rem; }
@media (hover: hover) and (pointer: fine) { details.versions a:hover { background: var(--cell); } }
details.versions a[aria-current] { background: var(--signal); color: var(--signal-ink); font-weight: 700; }
@media (prefers-reduced-motion: no-preference) { details.versions summary::after { transition: rotate .16s cubic-bezier(.23, 1, .32, 1), translate .16s cubic-bezier(.23, 1, .32, 1); } }
.bar .open { display: inline-flex; align-items: center; min-height: 1.75rem; color: var(--board-ink); font-weight: 600; }
@media (pointer: coarse) { details.versions summary, .bar .open, .bar details.confirm summary { min-height: 2.75rem; } details.versions a { display: flex; align-items: center; min-height: 2.75rem; } }
.bar .ver { margin: 0; color: var(--board-dim); font-family: var(--mono); font-size: .75rem; }
.older { margin: 0; padding: .45rem clamp(.75rem, 3vw, 1.25rem); background: var(--signal); color: var(--signal-ink); font-size: .875rem; font-weight: 600; --focus: var(--signal-ink); }
.older a { font-weight: 750; }
iframe.share { flex: 1; width: 100%; border: 0; background: Canvas; }
@media (forced-colors: active) { details.versions summary { border: 1px solid CanvasText; } }
@media print { .bar, .older { display: none !important; } }
`;

/* The Author's Erase on the graphite bar: sized like its neighbours; its question opens on the ground, kept on screen. */
const VIEWER_CONFIRM_CSS = `
.bar details.confirm summary { min-height: 1.75rem; padding: .1rem .6rem; font-size: .8125rem; border-color: var(--board-danger); color: var(--board-danger); }
.bar details.confirm[open] summary { background: var(--board-danger); color: oklch(15% .02 27); }
.bar details.confirm .ask { position: fixed; top: auto; right: clamp(.75rem, 3vw, 1.25rem); margin-top: .4rem; width: min(20rem, calc(100vw - 1.5rem)); max-height: max(8rem, calc(100dvh - 10rem)); overflow-y: auto; --focus: var(--focus-ground); }
`;

/* Not found: a sign on the ground */
const LOST_CSS = `
main.center { min-height: 100dvh; display: grid; place-items: center; padding: 1.5rem clamp(1rem, 4vw, 2rem); }
.lost { max-width: 28rem; display: grid; gap: 1rem; justify-items: start; }
.plate { display: grid; place-items: center; padding: .65rem; border: 1px solid var(--board-edge); border-radius: var(--radius); background: var(--board); }
.plate .mark { width: 2.5rem; height: 2.5rem; }
.lost h1 { font-size: 2.25rem; font-weight: 800; letter-spacing: -.028em; }
.lost p { color: var(--muted); }
p.ver { margin: 0; color: var(--muted); font-family: var(--mono); font-size: .75rem; }
`;

const HOME_VIEWER_CSS = minifyCss(BASE_CSS + CHROME_CSS);
const HOME_AUTHOR_CSS = minifyCss(BASE_CSS + CHROME_CSS + BUTTON_CSS + QUIET_BUTTON_CSS + DANGER_BUTTON_CSS + PANEL_CSS + FORM_CSS + STATE_CSS + TIME_CSS + ROWS_CSS + HOME_CSS);
const METRICS_PAGE_CSS = minifyCss(BASE_CSS + CHROME_CSS + BUTTON_CSS + QUIET_BUTTON_CSS + PANEL_CSS + STATE_CSS + TIME_CSS + ROWS_CSS + METRICS_CSS);
const TOKENS_PAGE_CSS = minifyCss(BASE_CSS + CHROME_CSS + BUTTON_CSS + DANGER_BUTTON_CSS + PANEL_CSS + FORM_CSS + STATE_CSS + TIME_CSS + ROWS_CSS + TOKENS_CSS);
const VIEWER_PAGE_CSS = minifyCss(BASE_CSS + STATE_CSS + TIME_CSS + VIEWER_CSS);
const VIEWER_ERASE_CSS = minifyCss(BASE_CSS + STATE_CSS + TIME_CSS + BUTTON_CSS + DANGER_BUTTON_CSS + CONFIRM_CSS + VIEWER_CSS + VIEWER_CONFIRM_CSS);
const NOT_FOUND_CSS = minifyCss(BASE_CSS + BUTTON_CSS + LOST_CSS);

export interface PageResult {
  body: string;
  csp: string;
}

const ENC = new TextEncoder();
const cssHashes = new Map<string, Promise<string>>();
const resolvedHashes = new Map<string, string>();
function hashOf(css: string): string | Promise<string> {
  const hit = resolvedHashes.get(css);
  if (hit !== undefined) return hit;
  let pending = cssHashes.get(css);
  if (!pending) {
    pending = crypto.subtle.digest("SHA-256", ENC.encode(css))
      .then((d) => {
        const h = new Uint8Array(d).toBase64();
        resolvedHashes.set(css, h);
        return h;
      });
    cssHashes.set(css, pending);
  }
  return pending;
}

const MARK = `<svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5.5 20.5V10a6.5 6.5 0 0 1 13 0v10.5"/><path d="M3 20.5h18"/><path d="M12 12.5v4"/></svg>`;
const ARROW = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 12h15"/><path d="m13 6 6 6-6 6"/></svg>`;

const VER_HTML = `htmlgate ${VERSION} · <time datetime="${RELEASE_DATE}">${RELEASE_DATE}</time>`;

function safeJsonScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export interface SocialCard {
  title: string;
  description: string;
  url: string;
  image: string;
  imageAlt: string;
  imageWidth: number;
  imageHeight: number;
  siteName: string;
}

function cardMeta(c: SocialCard): string {
  const e = (s: string) => escapeHtml(s);
  return `<meta property="og:type" content="website">
<meta property="og:site_name" content="${e(c.siteName)}">
<meta property="og:title" content="${e(c.title)}">
<meta property="og:description" content="${e(c.description)}">
<meta property="og:url" content="${e(c.url)}">
<meta property="og:image" content="${e(c.image)}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="${c.imageWidth}">
<meta property="og:image:height" content="${c.imageHeight}">
<meta property="og:image:alt" content="${e(c.imageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${e(c.title)}">
<meta name="twitter:description" content="${e(c.description)}">
<meta name="twitter:image" content="${e(c.image)}">
<meta name="twitter:image:alt" content="${e(c.imageAlt)}">`;
}

async function layout(lang: Language, title: string, body: string, opts: { css?: string; bodyClass?: string; frames?: boolean; frameOrigin?: string; sandbox?: boolean; card?: SocialCard; app?: false | UiRouteKey } = {}): Promise<PageResult> {
  const css = opts.app ? ":root{color-scheme:light dark}" : (opts.css ?? NOT_FOUND_CSS);
  const styleHash = () => hashOf(css);
  const uiAssets = opts.app ? UI_ROUTE_ASSETS[opts.app] : undefined;
  const uiCssPath = uiAssets?.css;
  const uiJsPath = uiAssets?.js[lang];
  // A page can arrive in two flights, and the browser paints the first on its own: a header or heading row whose
  // right-hand end is still on the way is drawn, then drawn again further left. The first paint waits for the last
  // element instead; the whole page is one flight in practice, so the wait costs nothing.
  const viewer = opts.bodyClass === "viewer";
  const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">${opts.sandbox ? "" : `\n<meta name="theme-color" content="${TOP_COLOR}">`}
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>${opts.card ? "\n" + cardMeta(opts.card) : ""}
<style>${css}</style>${opts.app ? `\n<link rel="stylesheet" href="${uiCssPath}">` : ""}${opts.sandbox ? "" : `\n<link rel="expect" href="#${viewer ? "share" : "end"}" blocking="render">`}
</head>
<body${opts.bodyClass ? ` class="${opts.bodyClass}"` : ""}>
${body}${viewer || opts.sandbox ? "" : `
<footer class="foot" id="end">${VER_HTML}</footer>`}${opts.app ? `\n<script type="module" src="${uiJsPath}"></script>` : ""}
</body>
</html>`;
  const csp = [
    "default-src 'none'",
    opts.sandbox ? "sandbox" : "",
    opts.app ? "script-src 'self'" : "",
    `style-src 'sha256-${await styleHash()}'${opts.app ? " 'self'" : ""}`,
    opts.app ? "connect-src 'self'" : "",
    opts.frames ? `frame-src 'self'${opts.frameOrigin ? ` ${opts.frameOrigin}` : ""}` : "",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].filter(Boolean).join("; ");
  return { body: html, csp };
}

export interface Visitor {
  email: string;
  isAuthor: boolean;
  origin: string;
  lang: Language;
}

export interface HomeList {
  total: number;
  publicTotal: number;
  shares: ({ slug: string; title: string; tags?: Record<string, string>; latest_version: number; created_at?: number; updated_at: number; expires_at?: number | null; changed_by_name: string | null } & ShareScope)[];
  allTags?: TagFacet[];
}

function header(v: Visitor, current: "home" | "tokens" | "metrics"): string {
  const t = STRINGS[v.lang];
  const here = (page: typeof current) => (page === current ? ' aria-current="page"' : "");
  return `<header class="top">
<a class="brand" href="/">${MARK}<span>htmlgate</span></a>
<span class="host">${escapeHtml(new URL(v.origin).host)}</span>
${v.isAuthor ? `<nav aria-label="${t.instance}">\n<a href="/"${here("home")}>${t.shares}</a>\n<a href="/tokens"${here("tokens")}>${t.tokens}</a>\n<a href="/metrics"${here("metrics")}>${t.metrics}</a>\n</nav>` : ""}
<span class="who" title="${t.signedIn}">${escapeHtml(v.email)}</span>
</header>`;
}

const skip = (lang: Language) => `<a class="skip" href="#main">${STRINGS[lang].skip}</a>`;

const iso = (ms: number) => new Date(ms).toISOString();
const when = (ms: number) => iso(ms).replace("T", " ").slice(0, 16) + " UTC";
const timeTag = (ms: number, prefix = "") => `<time datetime="${iso(ms)}">${prefix}${when(ms)}</time>`;
const state = (lang: Language, visibility: ShareVisibility) =>
  `<span class="state state-${visibility === "public" ? "public" : "gated"}">${STRINGS[lang][visibility]}</span>`;

const notFoundCache = new Map<string, Promise<PageResult>>();
export function notFoundPage(lang: Language, opts: { signInPath?: string; home?: "author" | "viewer" } = {}): Promise<PageResult> {
  const { signInPath, home } = opts;
  if (signInPath === undefined) {
    const key = `${lang}:${home ?? ""}`;
    const hit = notFoundCache.get(key);
    if (hit) return hit;
    const created = renderNotFoundPage(lang, undefined, home);
    notFoundCache.set(key, created);
    return created;
  }
  return renderNotFoundPage(lang, signInPath, home);
}

function renderNotFoundPage(lang: Language, signInPath?: string, home?: "author" | "viewer"): Promise<PageResult> {
  const t = STRINGS[lang];
  return layout(lang, t.notFound, `${skip(lang)}
<main id="main" class="center">
<div class="lost">
<div class="plate">${MARK}</div>
<h1>${t.notFound}</h1>
<p>${t.notFoundLead}</p>
${signInPath ? `<a class="button" href="${escapeHtml(signInPath)}">${t.signInRetry}${ARROW}</a>` : ""}${home ? `<a class="button" href="/">${home === "author" ? t.backToShares : t.goHome}${ARROW}</a>` : ""}
<p class="ver">${VER_HTML}</p>
</div>
</main>`, { sandbox: true });
}

export interface ShareViews {
  total: number;
  recent: number;
}

export function metricsPage(
  v: Visitor,
  shares: HomeList["shares"],
  views: Map<string, ShareViews>,
  meta?: { total?: number; publicTotal?: number; allTags?: TagFacet[]; interactive?: boolean },
): Promise<PageResult> {
  const t = STRINGS[v.lang];
  const useApp = Boolean(meta?.interactive) && v.isAuthor && shares.length > 0;
  const rows = shares.length > 0 && table(
    metricsBoard(BOARDS[v.lang].metrics),
    shares.map((d): UiShare => ({ slug: d.slug, title: d.title, visibility: shareVisibility(d), tags: (useApp && d.tags) || {}, updated_at: d.updated_at, views_recent: views.get(d.slug)?.recent ?? 0, views_total: views.get(d.slug)?.total ?? 0 })),
    useApp ? { sort: { id: "updated_at", desc: true } } : undefined,
  );
  const total = meta?.total ?? shares.length;
  const publicTotal = meta?.publicTotal ?? shares.filter((d) => d.public === 1).length;
  const bootScript = useApp
    ? `\n<script id="htmlgate-boot" type="application/json">${safeJsonScript({
        // Compact keys keep inline boot HTML minimal: t=total, p=publicTotal, s=pageSize, a=allTags tuples.
        kind: "metrics",
        t: total,
        p: publicTotal,
        s: HOME_SHARES,
        a: (meta?.allTags ?? []).map((f) => [f.key, f.value, f.count]),
      })}</script>`
    : "";
  return layout(v.lang, `${t.metricsTitle} · htmlgate`, `${skip(v.lang)}
${header(v, "metrics")}
<main id="main" class="page">
<div>
<h1>${t.metricsTitle}</h1>
<p class="lead">${t.metricsLead}</p>
</div>
${rows
    ? shell("metrics", rows, useApp && { lang: v.lang, shown: Math.min(shares.length, total), total, tagged: (meta?.allTags?.length ?? 0) > 0 })
    : `<section class="panel quiet"><div class="empty">
<h2>${t.metricsEmpty}</h2>
<p>${t.metricsEmptyLead}</p>
</div></section>`}${bootScript}
</main>`, { css: METRICS_PAGE_CSS, app: useApp ? "metrics" : false });
}

const SETTINGS = {
  en: {
    title: "Link settings", link: "Settings", open: "Open link", visibility: "Who can open this link?",
    options: { private: "Private · author only", public: "Public · anyone with the link", restricted: "Restricted · listed email addresses", gated: "Gated · instance allowlist" },
    emails: "Recipient email addresses", emailHint: "One exact email address per line. Used only for restricted links. Leave blank to clear the list.",
    tags: "Tags", tagHint: 'Use a JSON object with text keys and values, for example {"project":"design"}. Leave blank to clear tags.',
    save: "Save settings", saved: "Settings saved.", invalid: "Check the visibility, email addresses and tags.", large: "The form is too large.", stale: "Sign in again to save settings.", conflict: "Settings changed in another tab or session. Review the current policy below before saving again.",
  },
  "pt-BR": {
    title: "Configurações do link", link: "Configurações", open: "Abrir link", visibility: "Quem pode abrir este link?",
    options: { private: "Privado · somente o autor", public: "Público · qualquer pessoa com o link", restricted: "Restrito · endereços de e-mail da lista", gated: "Protegido · lista de acesso da instância" },
    emails: "E-mails dos destinatários", emailHint: "Um endereço de e-mail exato por linha. Usado somente em links restritos. Deixe em branco para limpar a lista.",
    tags: "Tags", tagHint: 'Use um objeto JSON com chaves e valores de texto, por exemplo {"projeto":"design"}. Deixe em branco para limpar as tags.',
    save: "Salvar configurações", saved: "Configurações salvas.", invalid: "Confira a visibilidade, os endereços de e-mail e as tags.", large: "O formulário é grande demais.", stale: "Entre novamente para salvar as configurações.", conflict: "As configurações mudaram em outra aba ou sessão. Revise o acesso atual abaixo antes de salvar novamente.",
  },
} as const;

const SETTINGS_CSS = minifyCss(`${BASE_CSS}${CHROME_CSS}${BUTTON_CSS}${DANGER_BUTTON_CSS}${PANEL_CSS}${FORM_CSS}${STATE_CSS}${TIME_CSS}
.settings { width: 100%; min-width: 0; max-width: 48rem; display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; }
.settings-head { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: .45rem; }
.settings-sub { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .85rem; min-width: 0; color: var(--muted); font-size: .9375rem; overflow-wrap: anywhere; }
.settings-sub strong { flex: 0 1 auto; min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
.settings fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
.settings legend { font-weight: 650; padding: 0; }
.settings label { display: flex; align-items: center; gap: .6rem; min-height: 2rem; }
.settings input[type=radio] { width: 1rem; flex: 0 0 1rem; }
.settings textarea { display: block; width: 100%; padding: .6rem; font: inherit; font-size: max(1rem, .9375rem); background: var(--ground); color: var(--ink); border: 1px solid var(--field); border-radius: var(--radius); resize: vertical; }
.settings .hint { margin: .3rem 0 1rem; overflow-wrap: anywhere; }
.settings button { justify-self: start; }
.settings-danger { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; }
`);

export function shareSettingsPage(
  v: Visitor,
  slug: string,
  settings: ShareSettings,
  note?: "saved" | "invalid" | "large" | "stale" | "conflict",
  meta?: { title?: string; suggestedTags?: TagFacet[]; revision?: string },
): Promise<PageResult> {
  const t = SETTINGS[v.lang];
  const s = STRINGS[v.lang];
  const f = SETTINGS_STRINGS[v.lang];
  const path = `/s/${encodeURIComponent(slug)}`;
  const { emails, tags } = settings;
  const mode = (m: ShareVisibility) => html`<label class="hg-mode-card${m === "public" && " is-public"}"><span class="hg-mode-top"><input type="radio" class="hg-radio" name="visibility" value="${m}"${m === settings.visibility && html` checked`}><span class="state state-${m === "public" ? "public" : "gated"}">${f.modes[m].title}</span></span><span class="hg-mode-desc">${f.modes[m].desc}</span></label>`;
  const typed = (name: string, ico: Safe, more: Part) => html`<span class="hg-input-lead" aria-hidden="true">${ico}</span><input id="settings-${name}-input"${more} autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-describedby="settings-${name}-desc settings-${name}-err">`;
  /* One list of the form: its heading and count, what to type, the field with its Add, and the list. The script works
     on these parts as they are and draws only the list again. `plain` is what a browser running no script edits
     instead, and where the script reads the values it starts with. The error shares the hint's place, so neither
     showing nor clearing one moves the list. */
  const field = (o: { name: "emails" | "tags"; label: string; n: number; count: string; clear: string; hint: Part; input: Part; add: string; list: Safe; plain: Part }) => html`<div class="hg-section-block${o.name === "emails" && " hg-recipients"}"><div class="hg-field">
<div class="hg-field-head"><label class="hg-field-label" for="settings-${o.name}-input">${o.label}</label><div class="hg-field-meta hg-js"><span class="hg-counter" id="settings-${o.name}-count">${o.count}</span><button type="button" class="hg-text-btn" id="settings-${o.name}-clear"${o.n === 0 && html` disabled`}>${o.clear}</button></div></div>
<div class="hg-hints hg-js"><p id="settings-${o.name}-desc" class="hg-field-desc">${o.hint}</p><p id="settings-${o.name}-err" class="hg-field-error" role="alert"></p></div>
<div class="hg-input-row hg-js"><div class="hg-input-group">${o.input}</div><button type="button" class="hg-btn-secondary" id="settings-${o.name}-add">${ICO_PLUS}${o.add}</button></div>
<div class="hg-js" id="settings-${o.name}-list">${o.list}</div>
<div class="hg-nojs">${o.plain}</div>
</div></div>`;
  const form = html`<form method="post" action="/shares/${encodeURIComponent(slug)}/settings" class="panel hg-settings-form">
<input type="hidden" name="revision" value="${meta?.revision ?? "0"}">
<fieldset class="hg-field"><legend class="hg-field-label">${f.accessLegend}</legend><div class="hg-mode-grid">${(["private", "restricted", "gated", "public"] as const).map(mode)}</div></fieldset>
${field({
    name: "emails", label: f.emailsLabel, n: emails.length, count: f.emailCount(emails.length), clear: f.clearEmails, add: f.addEmail,
    // Every hint is in the page, one over the other: the chosen mode shows its own, and the tallest holds the height.
    hint: html`<span data-m="restricted">${f.emailsHintActive}</span><span data-m="private">${f.emailsHintRetained}</span><span data-m="gated">${f.emailsHintIgnored}</span><span data-m="public">${f.emailsHintCleared}</span>`,
    input: typed("emails", ICO_MAIL, html` type="email" placeholder="${f.emailsPlaceholder}"`),
    list: emailChips(f, emails),
    plain: html`<textarea id="settings-emails" name="emails" rows="4" spellcheck="false" autocomplete="off" aria-label="${t.emails}" aria-describedby="settings-email-hint">
${emails.join("\n")}</textarea><p id="settings-email-hint" class="hint">${t.emailHint}</p>`,
  })}
${field({
    name: "tags", label: f.tagsLabel, n: Object.keys(tags).length, count: f.tagCount(Object.keys(tags).length), clear: f.clearTags, add: f.addTag,
    hint: f.tagsHint,
    input: html`${typed("tags", ICO_TAG, html` placeholder="${f.tagsPlaceholder}" list="settings-offer"`)}<datalist id="settings-offer">${tagOptions(meta?.suggestedTags ?? [], tags)}</datalist>`,
    list: tagChips(f, tags),
    plain: html`<textarea id="settings-tags" name="tags" rows="5" spellcheck="false" autocomplete="off" aria-label="${t.tags}" aria-describedby="settings-tag-hint">
${JSON.stringify(tags, null, 2)}</textarea><p id="settings-tag-hint" class="hint">${t.tagHint}</p>`,
  })}
<div class="hg-settings-actions"><button type="submit" class="button hg-save-btn">${f.save}</button><span id="settings-status" role="status"></span><div id="settings-banner" class="hg-banner">${note && html`<div class="notice${note !== "saved" && " err"}" role="${note === "saved" ? "status" : "alert"}"><p>${t[note]}</p></div>`}</div></div>
</form>`;
  return layout(v.lang, `${t.title} · htmlgate`, `${skip(v.lang)}
${header(v, "home")}
<main id="main" class="page">
<div class="settings">
<div class="settings-head">
<h1>${t.title}</h1>
<p class="settings-sub">${meta?.title ? `<strong>${escapeHtml(meta.title)}</strong>` : ""}<span><a href="${path}">${t.open}</a> <code>${escapeHtml(slug)}</code></span><a href="/">${s.backToShares}</a></p>
</div>
<div id="htmlgate-settings-root">
${form.s}
</div>
<section class="panel settings-danger" aria-labelledby="erase-settings">
<h2 id="erase-settings">${s.eraseTitle}</h2>
<form method="post" action="/erase"><input type="hidden" name="share" value="${escapeHtml(slug)}"><button class="danger" type="submit">${s.eraseStart}</button></form>
</section>
</div>
</main>`, { css: SETTINGS_CSS, app: "settings" });
}

export function homePage(v: Visitor, list: HomeList | null, note?: HomeNote, views?: Map<string, ShareViews>, interactive = false): Promise<PageResult> {
  const t = STRINGS[v.lang];
  if (!list) {
    return layout(v.lang, "htmlgate", `${skip(v.lang)}
${header(v, "home")}
<main id="main" class="page">
<div>
<h1>${t.viewerTitle}</h1>
<p class="lead">${t.viewerLead}</p>
</div>
</main>`, { css: HOME_VIEWER_CSS });
  }
  const useApp = interactive && v.isAuthor && list.shares.length > 0;
  const shares = list.shares.map((d): UiShare => ({ slug: d.slug, title: d.title, visibility: shareVisibility(d), tags: (useApp && d.tags) || {}, latest_version: d.latest_version, updated_at: d.updated_at, changed_by_name: d.changed_by_name, views_recent: views?.get(d.slug)?.recent ?? 0 }));
  const board = shares.length === 0 ? "" : shell(
    "shares",
    table(homeBoard(BOARDS[v.lang].home), shares, useApp ? { sort: { id: "updated_at", desc: true } } : undefined),
    useApp && { lang: v.lang, shown: Math.min(shares.length, list.total), total: list.total, tagged: (list.allTags?.length ?? 0) > 0 },
  );
  // With its script the board pages through every Share, so this is said only where no script runs: it never leaves a gap.
  const cut = list.total > shares.length ? `<p class="hint">${t.truncated(shares.length, list.total)} <code>htmlgate list</code> ${t.listAll}</p>` : "";
  const truncated = cut && (useApp ? `\n<noscript>${cut}</noscript>` : `\n${cut}`);
  const bootScript = useApp
    ? `\n<script id="htmlgate-boot" type="application/json">${safeJsonScript({
        // Compact keys keep inline boot HTML minimal: t=total, p=publicTotal, s=pageSize, a=allTags tuples.
        kind: "home",
        t: list.total,
        p: list.publicTotal,
        s: HOME_SHARES,
        a: (list.allTags ?? []).map((f) => [f.key, f.value, f.count]),
      })}</script>`
    : "";
  const config = `htmlgate login ${v.origin}`;
  const steps = `<ol class="steps">
<li>${t.step1(`<a href="/tokens">${t.tokens}</a>`)}</li>
<li>${t.step2}<pre tabindex="0" role="region" aria-label="${t.step2Label}"><code>${escapeHtml(config)}</code></pre></li>
<li>${t.step3}<pre tabindex="0" role="region" aria-label="${t.step3Label}"><code>${escapeHtml(t.publishExample)}</code></pre></li>
</ol>`;
  const lead = (board && board + truncated) || `<section class="board" aria-labelledby="publish"><div class="empty">
<h2 id="publish">${t.empty}</h2>
<p>${t.emptyLead}</p>
${steps}
</div></section>`;
  return layout(v.lang, `${t.homeTitle} · htmlgate`, `${skip(v.lang)}
${header(v, "home")}
<main id="main" class="page">
<div class="heading">
<div>
<h1>${t.homeTitle}</h1>
<p class="lead">${t.counts(list.total, list.publicTotal)}</p>
</div>
<div class="actions-row"><a class="button quiet" href="/metrics">${t.metrics}</a><a class="button" href="/tokens">${t.newToken}${ARROW}</a></div>
</div>
${note === undefined ? "" : "erased" in note
    ? `<div class="notice" role="status"><p>${t.erased(escapeHtml(note.erased))}</p></div>\n`
    : "confirm" in note
      ? `<section class="notice err" aria-labelledby="erase-check">
<h2 id="erase-check">${t.eraseCheck}</h2>
<p>${t.eraseAsk(escapeHtml(note.confirm.title))} <code>${escapeHtml(note.confirm.slug)}</code></p>
<form method="post" action="/erase" class="actions"><input type="hidden" name="share" value="${escapeHtml(note.confirm.slug)}"><input type="hidden" name="confirm" value="1"><button class="danger" type="submit">${t.eraseConfirm}</button><a class="button quiet" href="/">${t.keep}</a></form>
</section>\n`
      : `<div class="notice err" role="alert"><p><strong>${t.eraseErrors[note.error]}</strong></p></div>\n`}${lead}
<div class="notes${board ? "" : " two"}">
${board ? `<section class="panel quiet" aria-labelledby="publish">
<h2 id="publish">${t.publishTitle}</h2>
${steps}
</section>
` : ""}<section class="panel" aria-labelledby="sharing">
<h2 id="sharing">${t.whoTitle}</h2>
<dl class="legend">
<div><dt>${state(v.lang, "private")}</dt><dd>${t.privateMeans}</dd></div>
<div><dt>${state(v.lang, "restricted")}</dt><dd>${t.restrictedMeans}</dd></div>
<div><dt>${state(v.lang, "gated")}</dt><dd>${t.gatedMeans}</dd></div>
<div><dt>${state(v.lang, "public")}</dt><dd>${t.publicMeans}</dd></div>
</dl>
<p class="hint">${t.requestsListed} <a href="/api/onboard">/api/onboard</a>.</p>
</section>
<section class="panel" aria-labelledby="erase">
<h2 id="erase">${t.eraseTitle}</h2>
<p>${t.eraseLead}</p>
<form method="post" action="/erase" class="create">
<label for="erase-share">${t.eraseField}</label>
<div class="row-input"><input id="erase-share" name="share" type="text" required maxlength="512" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="erase-hint"><button class="danger" type="submit">${t.eraseStart}</button></div>
<span id="erase-hint" class="hint">${t.eraseHint}</span>
</form>
</section>
</div>${bootScript}
</main>`, { css: HOME_AUTHOR_CSS, app: useApp ? "shares" : false });
}

export type TokensPageItem = {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  role?: TokenRole;
  expires_at?: number | null;
  share_slug?: string | null;
  max_expiry_days?: number | null;
  allow_public_write?: number;
  attenuatable?: boolean;
};

export function tokensPage(
  v: Visitor,
  tokens: TokensPageItem[],
  created?: { name: string; token: string },
  error?: TokenError,
  interactive = false,
): Promise<PageResult> {
  const t = STRINGS[v.lang];
  const now = Date.now();
  // Never load scripts on responses that display a newly minted plaintext token or a security error.
  const useApp = interactive && v.isAuthor && tokens.length > 0 && !created && !error;
  const normalized = tokens.map((k) => ({
    id: k.id,
    name: k.name,
    role: k.role ?? ("full" as TokenRole),
    expires_at: k.expires_at ?? null,
    share_slug: k.share_slug ?? null,
    max_expiry_days: k.max_expiry_days ?? null,
    allow_public_write: k.allow_public_write ?? ((k.role ?? "full") === "full" ? 1 : 0),
    attenuatable: Boolean(k.attenuatable),
    created_at: k.created_at,
    last_used_at: k.last_used_at,
    revoked_at: k.revoked_at,
  }));
  const revokedTotal = normalized.filter((k) => k.revoked_at !== null).length;
  const expiredTotal = normalized.filter((k) => k.revoked_at === null && k.expires_at !== null && k.expires_at <= now).length;
  const activeTotal = normalized.length - revokedTotal - expiredTotal;
  const bootScript = useApp
    ? `\n<script id="htmlgate-boot" type="application/json">${safeJsonScript({
        // Compact keys keep inline boot HTML minimal: t=total, a=activeTotal, r=revokedTotal, e=expiredTotal, s=pageSize.
        kind: "tokens",
        t: normalized.length,
        a: activeTotal,
        r: revokedTotal,
        e: expiredTotal,
        s: HOME_SHARES,
      })}</script>`
    : "";
  const rows = normalized.length > 0 && table(
    tokensBoard(BOARDS[v.lang].tokens, now),
    useApp ? normalized.slice(0, HOME_SHARES) : normalized,
    useApp ? { sort: { id: "created_at", desc: true } } : undefined,
  );
  return layout(v.lang, `${t.tokensTitle} · htmlgate`, `${skip(v.lang)}
${header(v, "tokens")}
<main id="main" class="page">
<div>
<h1>${t.tokensTitle}</h1>
<p class="lead">${t.tokensLead}</p>
</div>
${error ? `<div class="notice err" role="alert"><p><strong>${t.errors[error]}</strong></p></div>` : ""}
${created ? `<div class="pass reveal" role="status">
<h2>${t.created(escapeHtml(created.name))}</h2>
<p>${t.copyNow}</p>
<code id="new-token">${created.token}</code>
<p class="hint">${t.createdHint}</p>
</div>` : ""}
<section class="panel" aria-labelledby="create">
<h2 id="create">${t.createTitle}</h2>
<form method="post" action="/tokens" class="create">
<label for="name">${t.name}</label>
<div class="row-input"><input id="name" name="name" type="text" required maxlength="64" placeholder="${t.namePlaceholder}" aria-describedby="name-hint"><button type="submit">${t.create}</button></div>
<span id="name-hint" class="hint">${t.nameHint}</span>
<details class="token-scope">
<summary>${t.scopeSummary}</summary>
<div class="scope-grid">
<div class="scope-field"><label for="role">${t.roleLabel}</label><select id="role" name="role"><option value="full">${t.roleFull}</option><option value="publisher">${t.rolePublisher}</option><option value="slug_writer">${t.roleSlugWriter}</option></select></div>
<div class="scope-field"><label for="share_slug">${t.slugLabel}</label><input id="share_slug" name="share_slug" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="12" pattern="[A-Za-z0-9]{12}" placeholder="${t.slugPlaceholder}"></div>
<div class="scope-field"><label for="expires_in">${t.expiresLabel}</label><input id="expires_in" name="expires_in" type="text" autocapitalize="none" maxlength="16" placeholder="${t.expiresPlaceholder}"></div>
<div class="scope-field"><label for="max_expiry_days">${t.maxExpiryLabel}</label><input id="max_expiry_days" name="max_expiry_days" type="number" inputmode="numeric" min="1" max="3650" placeholder="${t.maxExpiryPlaceholder}"></div>
<div class="scope-field"><label for="allow_public_write">${t.allowPublicWriteLabel}</label><select id="allow_public_write" name="allow_public_write"><option value="auto" selected>${t.allowPublicWriteAuto}</option><option value="1">${t.allowPublicWriteYes}</option><option value="0">${t.allowPublicWriteNo}</option></select></div>
</div>
<div class="scope-checks">
<label class="scope-check"><input type="checkbox" name="attenuatable" value="1"> <span>${t.attenuatableLabel}</span></label>
</div>
</details>
</form>
</section>
<section class="list" aria-labelledby="yours">
<h2 id="yours">${t.yours}</h2>
${rows
    ? shell("tokens", rows, useApp && { lang: v.lang, shown: Math.min(normalized.length, HOME_SHARES), total: normalized.length })
    : `<p class="empty">${t.noTokens}</p>`}
</section>${bootScript}
</main>`, { css: TOKENS_PAGE_CSS, app: useApp ? "tokens" : false });
}

export function viewerPage(lang: Language, d: { slug: string; title: string; description?: string | null; updated_at: number; expires_at: number | null } & ShareScope, prefix: "s" | "p", shown: number,
  versions: number[], latest: number, frame?: string, erase = false, origin = "", authorSettings = false, contentOrigin?: string): Promise<PageResult> {
  const t = STRINGS[lang];
  const written = d.description?.trim();
  const card: SocialCard | undefined = prefix === "p" && d.public === 1 && origin !== "" ? {
    title: d.title,
    description: written ? written : t.cardLead,
    url: `${origin}/p/${d.slug}`,
    image: `${origin}/p/${d.slug}/card.jpg`,
    imageAlt: t.cardImageAlt,
    imageWidth: OG_IMAGE_WIDTH,
    imageHeight: OG_IMAGE_HEIGHT,
    siteName: "htmlgate",
  } : undefined;
  const latestHref = `/${prefix}/${d.slug}`;
  const items = versions.map((n) => {
    const href = n === latest ? latestHref : `/${prefix}/${d.slug}?v=${n}`;
    const label = n === latest ? `v${n} ${t.latestTag}` : `v${n}`;
    return `<li><a href="${href}"${n === shown ? ' aria-current="page"' : ""}>${label}</a></li>`;
  }).join("");
  const raw = `/${prefix}/${d.slug}/raw?v=${shown}`;
  const pdf = `/${prefix}/${d.slug}/pdf?v=${shown}`;
  const mark = prefix === "s" ? `<a class="brand" href="/" aria-label="${t.homeOf}">${MARK}</a>` : MARK;
  return layout(lang, d.title, `<a class="skip" href="#share">${t.skipShare}</a>
<header class="bar">
<div class="title">${mark}<h1>${escapeHtml(d.title)}</h1>${state(lang, shareVisibility(d))}</div>
<div class="meta">
${timeTag(d.updated_at, t.updatedAt)}
${d.expires_at === null ? "" : timeTag(d.expires_at, t.expiresAt)}
<details class="versions">
<summary aria-label="${t.versionsLabel(shown, latest)}">${t.versionOf(shown, latest)}</summary>
<nav aria-label="${t.versions}"><ul>${items}</ul></nav>
</details>
<a class="open" href="${raw}" target="_blank" rel="noopener">${t.openTab}</a>
<a class="open" href="${pdf}" target="_blank" rel="noopener">${t.exportPdf}</a>
${authorSettings ? `<a class="open" href="/shares/${d.slug}/settings">${SETTINGS[lang].link}</a>` : ""}
${erase && d.public === 1 ? `<a class="open" href="/p/${d.slug}${shown === latest ? "" : `?v=${shown}`}">${t.publicLink}</a>` : ""}
<span class="ver">v${VERSION} · <time datetime="${RELEASE_DATE}">${RELEASE_DATE}</time></span>
${erase ? `<details class="confirm">
<summary>${t.erase}</summary>
<div class="ask">
<p>${t.eraseAsk(escapeHtml(d.title))}</p>
<form method="post" action="/erase"><input type="hidden" name="share" value="${d.slug}"><input type="hidden" name="confirm" value="1"><button class="danger" type="submit">${t.eraseConfirm}</button></form>
</div>
</details>
` : ""}</div>
</header>
${shown === latest ? "" : `<p class="older" role="status">${t.older(shown, latest)} <a href="${latestHref}">${t.showLatest}</a></p>\n`}<iframe class="share" sandbox="${SHARE_SANDBOX}" src="${escapeHtml(frame ?? raw)}" referrerpolicy="no-referrer" id="share" title="${escapeHtml(d.title)}"></iframe>`, { css: erase ? VIEWER_ERASE_CSS : VIEWER_PAGE_CSS, bodyClass: "viewer", frames: true, ...(contentOrigin ? { frameOrigin: contentOrigin } : {}), ...(card ? { card } : {}) });
}
