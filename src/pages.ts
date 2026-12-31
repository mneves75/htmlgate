// The Instance's own pages. Each works before a script has run, and none loads anything from another host: its style is in
// the page where a page is opened once, and in a file that the browser keeps where the Author comes back all day.
import { badge } from "./board.ts";
import type { Language } from "./config.ts";
import { MAX_RECIPIENTS } from "./email.ts";
import { html, Safe, type Part } from "./html.ts";
import { shareVisibility, type ShareVisibility } from "./share-visibility.ts";
import type { SettingsNow, ShareRow } from "./store.ts";
import { MAX_TAGS } from "./tags.ts";
import { emailChips, ICO_MAIL, ICO_PLUS, ICO_TAG, refused, tagChips, tagOptions } from "./ui/chips.ts";
import { INLINE, SCRIPTS, STYLES } from "./ui/generated-assets.ts";
import { SETTINGS_STRINGS, type SettingsDict } from "./ui/settings-i18n.ts";
import { RELEASE_DATE, VERSION } from "./version.ts";

/** What a Share may do, in the viewer's iframe and as a top-level page. No allow-same-origin: issue #12. */
export const SHARE_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

export type TokenError = "refused" | "too-large" | "bad-name" | "bad-scope" | "stale-sign-in";
export type EraseError = "refused" | "too-large" | "bad-share" | "no-share" | "stale-sign-in";
export type HomeNote = { erased: string } | { error: EraseError; typed: string } | { confirm: { slug: string; title: string } };
export type SettingsNote = "saved" | "invalid" | "large" | "stale" | "conflict";

export interface Page { body: string; csp: string }
export interface Visitor { email: string; isAuthor: boolean; origin: string; lang: Language }

/** Counts in the reader's own separators: 1,284 in English, 1.284 in Portuguese. */
const EN = new Intl.NumberFormat("en").format;
const PT = new Intl.NumberFormat("pt-BR").format;

const en = {
  skip: "Skip to content", skipShare: "Skip to the Share",
  instance: "Instance", shares: "Shares", tokens: "Tokens", metrics: "Metrics", signedIn: "Signed in", homeOf: "htmlgate home",

  viewerTitle: "You're signed in",
  viewerLead: "Open a Share with the link its Author sent you. This Instance keeps no list of Shares, so there is nothing to browse here.",
  homeTitle: "Your Shares",
  counts: (n: number, p: number) => `${EN(n)} ${n === 1 ? "Share" : "Shares"} · ${EN(p)} public`,
  newToken: "New token",
  empty: "No Shares yet",
  emptyLead: "No Share published here starts public. It opens only for people who sign in: you alone or the people on your Allowlist, as this Instance is set up.",
  publishTitle: "Publish a Share",
  step1: html`Create a token for the Publisher on the <a href="/tokens">Tokens</a> page.`,
  step2: html`Sign the <code>htmlgate</code> CLI in to this Instance and paste the token:`,
  step2Label: "Command to sign the CLI in to this Instance",
  step3: "Publish. The CLI prints the Share's link.",
  step3Label: "Command to publish a Share",
  publishExample: `htmlgate publish page.html --title "My page"`,
  whoTitle: "Who can open a Share",
  means: {
    private: "Only you (the Author), after signing in.",
    restricted: "Only the specific email addresses you list for that Share, after signing in with Cloudflare Access.",
    gated: "People on your Allowlist, after signing in. A new Version never changes who can open a Share.",
    public: html`Anyone with a <code>/p/</code> link can open any retained Version. New Versions are public while the Share stays public.`,
  } satisfies Record<ShareVisibility, Part>,
  requestsListed: "Every request is listed at",

  metricsLead: "How often each of this Instance's Shares was opened. The count happens on the server, from the request the browser already sends: no cookie, no script, and no visitor, address or identifier, so it says how often, never by whom.",
  metricsEmptyLead: "Publish a Share and its count starts here: one row per Share and day, with no visitor, address or identifier.",

  tokensLead: "A token lets a Publisher publish to this Instance, within the role you give it. Give each Publisher its own, and revoke one you no longer trust.",
  tokenErrors: {
    refused: "Refused: this change did not come from this Instance's own page.",
    "too-large": "That form is too large. Give the token a name of 1 to 64 characters.",
    "bad-name": "Give the token a name of 1 to 64 characters, without control characters.",
    "bad-scope": "Check the role, the Share pin (12 characters), the expiry (such as 7d) and the max Share days.",
    "stale-sign-in": "Refused: every token was revoked after you signed in. Sign in again to create a token.",
  } satisfies Record<TokenError, string>,
  created: "New token:",
  copyNow: "Copy it now. It is not shown again.",
  createdHint: html`Paste it into <code>htmlgate login</code>, or set it as <code>$HTMLGATE_TOKEN</code> together with <code>$HTMLGATE_URL</code>.`,
  createTitle: "Create a token",
  name: "Name", namePlaceholder: "laptop", nameHint: "Name it after the Publisher that will use it.",
  scopeSummary: "Scope, expiry, and delegation (optional)",
  roleLabel: "Role", roleFull: "Full access", rolePublisher: "Publisher (own Shares only)", roleSlugWriter: "Single Share (pinned)",
  slugLabel: "Share pin (required when pinned)", slugPlaceholder: "12-char slug",
  expiresLabel: "Token expires in", expiresPlaceholder: "never (or 7d, 12h, 30m)",
  maxExpiryLabel: "Max Share days", maxExpiryPlaceholder: "Instance default",
  publicWriteLabel: "Public Share updates", publicWriteAuto: "Default (on for Full, off for Scoped)", publicWriteYes: "Allow updating Public Shares", publicWriteNo: "Never update Public Shares",
  attenuatable: "Attenuatable Ed25519 key (for offline narrowing)",
  create: "Create token",
  yours: "Your tokens",
  noTokens: "No tokens yet. Create one for each Publisher.",

  settings: {
    title: "Link settings", link: "Settings", open: "Open link",
    emails: "Recipient email addresses", emailHint: "One exact email address per line. Used only for restricted links. Leave blank to clear the list.",
    tags: "Tags", tagHint: 'Use a JSON object with text keys and values, for example {"project":"design"}. Leave blank to clear tags.',
    tooLarge: "The form is too large.", invalid: "Check the visibility, email addresses, and tags.",
  },

  versions: "Versions",
  versionOf: (n: number, latest: number) => `v${n} of ${latest}`,
  versionsLabel: (n: number, latest: number) => `Versions, showing v${n} of ${latest}`,
  latestTag: "(latest)",
  updatedAt: "Updated", expiresAt: "Expires",
  openTab: "Open in a new tab", exportPdf: "Export PDF", publicLink: "Public link",
  older: (n: number, latest: number) => `You are viewing v${n}. The latest is v${latest}.`,
  showLatest: "Show the latest",
  cardLead: "Published with htmlgate, in its author's own Cloudflare account.",
  cardImageAlt: "The htmlgate mark and the address htmlgate.com.",

  notFound: "Not found",
  notFoundLead: "This Share does not exist, or you cannot open it.",
  signInRetry: "Sign in and try again", backToShares: "Back to your Shares", goHome: "Go to the home page",

  erase: "Erase",
  eraseAsk: (title: string) => html`Erase <strong>${title}</strong> for good? Its links stop working immediately and its records are removed. Stored files are deleted separately. You cannot undo this in htmlgate.`,
  eraseConfirm: "Erase for good", eraseCheck: "Erase this Share?", eraseStart: "Review and erase", keep: "Keep it",
  eraseTitle: "Erase a Share for good",
  eraseLead: "Erasure removes the Share and its Version records, including for Shares hidden by an API or CLI delete. Stored files are deleted separately.",
  eraseField: "Share link or slug", eraseHint: "Paste the Share's link, or its 12-character slug.",
  erased: (slug: string) => html`<code>${slug}</code> is no longer available. Erasure removes the Share and its Version records immediately. Stored files are deleted separately. Scheduled cleanup retries failures when enabled.`,
  eraseErrors: {
    refused: "Refused: this change did not come from this Instance's own page.",
    "too-large": "That form is too large. Paste one Share's link or slug.",
    "bad-share": "Paste a Share's link, or its 12-character slug.",
    "no-share": "No Share with that link or slug on this Instance.",
    "stale-sign-in": "Refused: every token was revoked after you signed in. Sign in again to erase a Share.",
  } satisfies Record<EraseError, string>,
};

const ptBR: typeof en = {
  skip: "Pular para o conteúdo", skipShare: "Pular para o Share",
  instance: "Instância", shares: "Shares", tokens: "Tokens", metrics: "Métricas", signedIn: "Conectado", homeOf: "Início do htmlgate",

  viewerTitle: "Você entrou",
  viewerLead: "Abra um Share pelo link que o autor mandou. Esta Instância não mostra uma lista de Shares, então não há nada para navegar aqui.",
  homeTitle: "Seus Shares",
  counts: (n, p) => `${PT(n)} ${n === 1 ? "Share" : "Shares"} · ${PT(p)} ${p === 1 ? "público" : "públicos"}`,
  newToken: "Novo token",
  empty: "Nenhum Share ainda",
  emptyLead: "Nenhum Share publicado aqui nasce público. Ele só abre para quem entra: só você ou quem está na sua lista de acesso, conforme a configuração desta Instância.",
  publishTitle: "Publique um Share",
  step1: html`Crie um token para o publicador na página <a href="/tokens">Tokens</a>.`,
  step2: html`Conecte a CLI <code>htmlgate</code> a esta Instância e cole o token:`,
  step2Label: "Comando para conectar a CLI a esta Instância",
  step3: "Publique. A CLI mostra o link do Share.",
  step3Label: "Comando para publicar um Share",
  publishExample: `htmlgate publish pagina.html --title "Minha página"`,
  whoTitle: "Quem pode abrir um Share",
  means: {
    private: "Somente você (o autor), depois de entrar.",
    restricted: "Somente os endereços de e-mail listados para aquele Share, após entrar pelo Cloudflare Access.",
    gated: "Quem está na sua lista de acesso, depois de entrar. Uma nova Versão não muda quem pode abrir um Share.",
    public: html`Qualquer pessoa com um link <code>/p/</code> pode abrir qualquer Versão guardada. As novas Versões ficam públicas enquanto o Share estiver público.`,
  },
  requestsListed: "Todos os pedidos estão listados em",

  metricsLead: "Quantas vezes cada Share desta Instância foi aberto. A contagem é no servidor, a partir do pedido que o navegador já manda: sem cookie, sem script e sem visitante, endereço ou identificador, então ela diz quantas vezes, nunca por quem.",
  metricsEmptyLead: "Publique um Share e a contagem começa aqui: uma linha por Share e por dia, sem visitante, endereço ou identificador.",

  tokensLead: "Um token deixa um publicador publicar nesta Instância, dentro do papel que você der a ele. Dê um token para cada publicador e revogue o que não for mais de confiança.",
  tokenErrors: {
    refused: "Recusado: este pedido não veio da página desta Instância.",
    "too-large": "Formulário grande demais. Dê ao token um nome de 1 a 64 caracteres.",
    "bad-name": "Dê ao token um nome de 1 a 64 caracteres, sem caracteres de controle.",
    "bad-scope": "Confira o papel, o slug fixado (12 caracteres), a validade (como 7d) e os dias máximos do Share.",
    "stale-sign-in": "Recusado: todos os tokens foram revogados depois que você entrou. Entre de novo para criar um token.",
  },
  created: "Novo token:",
  copyNow: "Copie agora. Ele não aparece de novo.",
  createdHint: html`Cole no <code>htmlgate login</code>, ou defina como <code>$HTMLGATE_TOKEN</code> junto com <code>$HTMLGATE_URL</code>.`,
  createTitle: "Criar um token",
  name: "Nome", namePlaceholder: "notebook", nameHint: "Use o nome do publicador que vai usar o token.",
  scopeSummary: "Escopo, validade e delegação (opcional)",
  roleLabel: "Papel", roleFull: "Acesso total", rolePublisher: "Publicador (só Shares próprios)", roleSlugWriter: "Share único (fixo)",
  slugLabel: "Slug fixado (obrigatório quando fixo)", slugPlaceholder: "slug de 12 caracteres",
  expiresLabel: "Validade do token", expiresPlaceholder: "nunca (ou 7d, 12h, 30m)",
  maxExpiryLabel: "Dias máximos do Share", maxExpiryPlaceholder: "Padrão da Instância",
  publicWriteLabel: "Shares públicos", publicWriteAuto: "Padrão (ativo para Total, desativado para restrito)", publicWriteYes: "Permitir atualizar Shares públicos", publicWriteNo: "Nunca atualizar Shares públicos",
  attenuatable: "Chave Ed25519 atenuável (para restrição offline)",
  create: "Criar token",
  yours: "Seus tokens",
  noTokens: "Nenhum token ainda. Crie um para cada publicador.",

  settings: {
    title: "Configurações do link", link: "Configurações", open: "Abrir link",
    emails: "E-mails dos destinatários", emailHint: "Um endereço de e-mail exato por linha. Usado somente em links restritos. Deixe em branco para limpar a lista.",
    tags: "Tags", tagHint: 'Use um objeto JSON com chaves e valores de texto, por exemplo {"projeto":"design"}. Deixe em branco para limpar as tags.',
    tooLarge: "O formulário é grande demais.", invalid: "Confira a visibilidade, os endereços de e-mail e as tags.",
  },

  versions: "Versões",
  versionOf: (n, latest) => `v${n} de ${latest}`,
  versionsLabel: (n, latest) => `Versões, mostrando a v${n} de ${latest}`,
  latestTag: "(mais recente)",
  updatedAt: "Atualizado em", expiresAt: "Expira em",
  openTab: "Abrir em nova aba", exportPdf: "Exportar PDF", publicLink: "Link público",
  older: (n, latest) => `Você está vendo a v${n}. A mais recente é a v${latest}.`,
  showLatest: "Ver a mais recente",
  cardLead: "Publicado com o htmlgate, na conta Cloudflare do próprio autor.",
  cardImageAlt: "A marca htmlgate e o endereço htmlgate.com.",

  notFound: "Não encontrado",
  notFoundLead: "Este Share não existe, ou você não pode abri-lo.",
  signInRetry: "Entrar e tentar de novo", backToShares: "Voltar aos seus Shares", goHome: "Ir para o início",

  erase: "Eliminar",
  eraseAsk: (title) => html`Eliminar <strong>${title}</strong> de vez? Os links param de funcionar imediatamente e os registros são removidos. A exclusão dos arquivos armazenados ocorre separadamente. Não dá para desfazer no htmlgate.`,
  eraseConfirm: "Eliminar de vez", eraseCheck: "Eliminar este Share?", eraseStart: "Revisar e eliminar", keep: "Manter",
  eraseTitle: "Eliminar um Share de vez",
  eraseLead: "A eliminação remove o Share e os registros das Versões, inclusive de Shares ocultados pela API ou pela CLI. A exclusão dos arquivos armazenados ocorre separadamente.",
  eraseField: "Link ou slug do Share", eraseHint: "Cole o link do Share, ou o slug de 12 caracteres.",
  erased: (slug) => html`<code>${slug}</code> não está mais disponível. A eliminação remove imediatamente o Share e os registros das Versões. A exclusão dos arquivos armazenados ocorre separadamente. A limpeza agendada, quando ativa, tenta novamente se houver falha.`,
  eraseErrors: {
    refused: "Recusado: este pedido não veio da página desta Instância.",
    "too-large": "Formulário grande demais. Cole o link ou o slug de um Share.",
    "bad-share": "Cole o link de um Share, ou o slug de 12 caracteres.",
    "no-share": "Nenhum Share com esse link ou slug nesta Instância.",
    "stale-sign-in": "Recusado: todos os tokens foram revogados depois que você entrou. Entre de novo para eliminar um Share.",
  },
};

const STRINGS: Record<Language, typeof en> = { en, "pt-BR": ptBR };

const MARK = html`<svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 20.5V10a6.5 6.5 0 0 1 13 0v10.5"/><path d="M3 20.5h18"/><path d="M12 12.5v4"/></svg>`;
const ARROW = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h15"/><path d="m13 6 6 6-6 6"/></svg>`;
const RELEASE = html`${VERSION} · <time datetime="${RELEASE_DATE}">${RELEASE_DATE}</time>`;
/* The phone's status bar takes the colour of what is under it: the graphite of the header and of the viewer's bar,
   which is --board. Light and dark differ by three steps in 255, so one value serves both. */
const TOP_COLOR = "#191d23";

interface Layout {
  style: { css: string; sha256: string } | string;
  script?: string | false;
  /** The element that ends what a first paint shows. */
  end?: "share";
  /** The other origin that a frame may load. */
  frames?: string;
  /** Nothing in it runs or opens, not even for a browser with a hole in it: what anyone can ask for. */
  sandbox?: true;
  meta?: Part;
}

function layout(lang: Language, title: string, body: Part, { style, script, end, frames, sandbox, meta }: Layout): Page {
  // A page can arrive in two flights, and the browser paints the first on its own: a header or heading row whose
  // right-hand end is still on the way is drawn, then drawn again further left. The first paint waits for the last
  // element instead; the whole page is one flight in practice, so the wait costs nothing.
  const page = html`<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
${!sandbox && html`<meta name="theme-color" content="${TOP_COLOR}">
<link rel="expect" href="#${end ?? "end"}" blocking="render">
`}${meta}${typeof style === "string" ? html`<link rel="stylesheet" href="${style}">` : html`<style>${new Safe(style.css)}</style>`}
${script && html`<script type="module" src="${script}"></script>
`}</head>
<body${end ? html` class="viewer"` : script && html` class="live"`}>
${body}${!end && !sandbox && html`
<footer class="foot" id="end">htmlgate ${RELEASE}</footer>`}
</body>
</html>`;
  const csp = [
    "default-src 'none'",
    sandbox && "sandbox",
    script && "script-src 'self'; connect-src 'self'",
    `style-src ${typeof style === "string" ? "'self'" : `'sha256-${style.sha256}'`}`,
    end && `frame-src 'self' ${frames ?? ""}`.trim(),
    "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
  ];
  return { body: page.s, csp: csp.filter(Boolean).join("; ") };
}

const skip = (to: "main" | "share", text: string) => html`<a class="skip" href="#${to}">${text}</a>`;

/** A page for a person who signed in, with the Instance's header over it. */
function page(v: Visitor, current: "/" | "/tokens" | "/metrics", title: string, main: Part, o: Layout): Page {
  const t = STRINGS[v.lang];
  const link = (href: typeof current, text: string) => html`<a href="${href}"${href === current && html` aria-current="page"`}>${text}</a>`;
  return layout(v.lang, title, html`<header class="top">
${skip("main", t.skip)}
<a class="brand" href="/">${MARK}<span>htmlgate</span></a>
<span class="host">${new URL(v.origin).host}</span>
${v.isAuthor && html`<nav aria-label="${t.instance}">${link("/", t.shares)}${link("/tokens", t.tokens)}${link("/metrics", t.metrics)}</nav>`}
<span class="who" title="${t.signedIn}">${v.email}</span>
</header>
<main id="main" class="page">
${main}
</main>`, o);
}

export function notFoundPage(lang: Language, { signInPath, home }: { signInPath?: string; home?: "author" | "viewer" } = {}): Page {
  const t = STRINGS[lang];
  const way = (href: string, text: string) => html`<a class="button" href="${href}">${text}${ARROW}</a>`;
  return layout(lang, t.notFound, html`<main class="center">
<div class="lost">
<div class="plate">${MARK}</div>
<h1>${t.notFound}</h1>
<p>${t.notFoundLead}</p>
${signInPath && way(signInPath, t.signInRetry)}${home && way("/", home === "author" ? t.backToShares : t.goHome)}
<p class="ver">htmlgate ${RELEASE}</p>
</div>
</main>`, { style: INLINE.lost, sandbox: true });
}

/** A refusal in the place of the text above its form, which still takes its room: the form comes back where it was. */
const instead = (text: Part, refusal: Part) => (refusal ? html`<span class="over"><strong role="alert">${refusal}</strong><span>${text}</span></span>` : text);

const heading = (title: string, lead: Part) => html`<div>
<h1>${title}</h1>
<p class="lead">${lead}</p>
</div>`;

/** What a person sees who may read here but does not publish. */
export const readerPage = (v: Visitor): Page => {
  const t = STRINGS[v.lang];
  return page(v, "/", "htmlgate", heading(t.viewerTitle, t.viewerLead), { style: INLINE.reader });
};

/** A list with its board, which is not shown before there is something to list, and what is asked of it, which the forms beside it send along. */
interface Listed { total: number; board: Safe; query: string }

/** What stands above the home's list: that a Share is gone, or the question before it goes, far from where a second click lands. */
function aboutErase(t: typeof en, note: HomeNote, asked: string): Safe | false {
  if ("erased" in note) return html`<div class="notice" role="status"><p>${t.erased(note.erased)}</p></div>`;
  if ("error" in note) return false;
  const { slug, title } = note.confirm;
  return html`<section class="notice err" aria-labelledby="erase">
<h2 id="erase">${t.eraseCheck}</h2>
<p>${t.eraseAsk(title)} <code>${slug}</code></p>
<form method="post" action="/erase${asked}#erase" class="actions"><input type="hidden" name="share" value="${slug}"><input type="hidden" name="confirm" value="1"><button class="danger">${t.eraseConfirm}</button><a class="button quiet" href="/${asked}">${t.keep}</a></form>
</section>`;
}

export function homePage(v: Visitor, { total, publicTotal, board, query }: Listed & { publicTotal: number }, note?: HomeNote): Page {
  const t = STRINGS[v.lang];
  // Who has ten Shares knows how one is published and what its state means.
  const learning = total < 10;
  const asked = query && `?${query}`;
  const refusal = note && "error" in note && note;
  const command = (label: string, text: string) => html`<pre tabindex="0" role="region" aria-label="${label}"><code>${text}</code></pre>`;
  const steps = html`<ol class="steps">
<li>${t.step1}</li>
<li>${t.step2}${command(t.step2Label, `htmlgate login ${v.origin}`)}</li>
<li>${t.step3}${command(t.step3Label, t.publishExample)}</li>
</ol>`;
  return page(v, "/", `${t.homeTitle} · htmlgate`, html`<div class="heading">
${heading(t.homeTitle, t.counts(total, publicTotal))}
<div class="actions-row"><a class="button quiet" href="/metrics">${t.metrics}</a><a class="button" href="/tokens">${t.newToken}${ARROW}</a></div>
</div>
${note && aboutErase(t, note, asked)}
${total > 0 ? board : html`<section class="board" aria-labelledby="publish"><div class="empty">
<h2 id="publish">${t.empty}</h2>
<p>${t.emptyLead}</p>
${steps}
</div></section>`}
<div class="notes${total === 0 && " two"}">
${learning && total > 0 && html`<section class="panel quiet" aria-labelledby="publish">
<h2 id="publish">${t.publishTitle}</h2>
${steps}
</section>`}
${learning && html`<section class="panel" aria-labelledby="sharing">
<h2 id="sharing">${t.whoTitle}</h2>
<dl class="legend">${(["private", "restricted", "gated", "public"] as const).map((m) => html`<div><dt>${badge(v.lang, m)}</dt><dd>${t.means[m]}</dd></div>`)}</dl>
<p class="hint">${t.requestsListed} <a href="/api/onboard">/api/onboard</a>.</p>
</section>`}
${!(note && "confirm" in note) && html`<section class="panel" aria-labelledby="erase">
<h2 id="erase">${t.eraseTitle}</h2>
<p>${instead(t.eraseLead, refusal && t.eraseErrors[refusal.error])}</p>
<form method="post" action="/erase${asked}#erase" class="create">
<label for="erase-share">${t.eraseField}</label>
<div class="row-input"><input id="erase-share" name="share" type="text"${refusal && html` value="${refusal.typed}"`} required maxlength="512" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="erase-hint"><button class="danger">${t.eraseStart}</button></div>
<span id="erase-hint" class="hint">${t.eraseHint}</span>
</form>
</section>`}
</div>`, {
    style: STYLES.home,
    // Nothing but the person answers the question before an erase.
    script: total > 0 && !(note && "confirm" in note) && SCRIPTS.board,
  });
}

export function metricsPage(v: Visitor, { total, board }: Listed): Page {
  const t = STRINGS[v.lang];
  return page(v, "/metrics", `${t.metrics} · htmlgate`, html`${heading(t.metrics, t.metricsLead)}
${total > 0 ? board : html`<section class="panel quiet"><h2>${t.empty}</h2><p>${t.metricsEmptyLead}</p></section>`}`, { style: STYLES.home, script: total > 0 && SCRIPTS.board });
}

export function tokensPage(v: Visitor, { total, board, query, maxDays }: Listed & { maxDays: number }, note?: { created: string; token: string } | { error: TokenError; typed?: URLSearchParams | undefined }): Page {
  const t = STRINGS[v.lang];
  const refusal = note && "error" in note && note;
  // A refused form comes back as it was filled: asked for again without its limits, the token would have more power.
  const typed = refusal ? refusal.typed : undefined;
  const limited = typed && [...typed].some(([name, value]) => name !== "name" && !["", "full", "auto"].includes(value));
  const filled = (name: string) => typed && html` value="${typed.get(name)}"`;
  const field = (name: string, label: string, control: Part) => html`<div class="scope-field"><label for="${name}">${label}</label>${control}</div>`;
  const select = (name: string, options: [value: string, text: string][]) => html`<select id="${name}" name="${name}">${options.map(([value, text]) => html`<option value="${value}"${typed?.get(name) === value && html` selected`}>${text}</option>`)}</select>`;
  return page(v, "/tokens", `${t.tokens} · htmlgate`, html`${heading(t.tokens, instead(t.tokensLead, refusal && t.tokenErrors[refusal.error]))}
${note && "token" in note && html`<div class="pass reveal" role="status">
<h2>${t.created} ${note.created}</h2>
<p>${t.copyNow}</p>
<code id="new-token">${note.token}</code>
<p class="hint">${t.createdHint}</p>
</div>`}
<section class="panel" aria-labelledby="create">
<h2 id="create">${t.createTitle}</h2>
<form method="post" action="/tokens/new${query && `?${query}`}" class="create">
<label for="name">${t.name}</label>
<div class="row-input"><input id="name" name="name" type="text"${filled("name")} required maxlength="64" placeholder="${t.namePlaceholder}" aria-describedby="name-hint"><button>${t.create}</button></div>
<span id="name-hint" class="hint">${t.nameHint}</span>
<details class="token-scope"${limited && html` open`}>
<summary>${t.scopeSummary}</summary>
<div class="scope-grid">
${field("role", t.roleLabel, select("role", [["full", t.roleFull], ["publisher", t.rolePublisher], ["slug_writer", t.roleSlugWriter]]))}
${field("share_slug", t.slugLabel, html`<input id="share_slug" name="share_slug" type="text"${filled("share_slug")} autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="12" pattern="[A-Za-z0-9]{12}" placeholder="${t.slugPlaceholder}">`)}
${field("expires_in", t.expiresLabel, html`<input id="expires_in" name="expires_in" type="text"${filled("expires_in")} autocapitalize="none" maxlength="16" placeholder="${t.expiresPlaceholder}">`)}
${field("max_expiry_days", t.maxExpiryLabel, html`<input id="max_expiry_days" name="max_expiry_days" type="number"${filled("max_expiry_days")} inputmode="numeric" min="1" max="${maxDays}" placeholder="${t.maxExpiryPlaceholder}">`)}
${field("allow_public_write", t.publicWriteLabel, select("allow_public_write", [["auto", t.publicWriteAuto], ["1", t.publicWriteYes], ["0", t.publicWriteNo]]))}
</div>
<label class="scope-check"><input type="checkbox" name="attenuatable" value="1"${typed?.has("attenuatable") && html` checked`}> <span>${t.attenuatable}</span></label>
</details>
</form>
</section>
<section class="list" aria-labelledby="yours">
<h2 id="yours">${t.yours}</h2>
${total > 0 ? board : html`<p class="empty">${t.noTokens}</p>`}
</section>`, {
    style: STYLES.tokens,
    // No script is ever near a token in plain text.
    script: total > 0 && !(note && "token" in note) && SCRIPTS.board,
  });
}

/** `typed` is a refused form as it was filled, and `why` what is wrong with it where that is known. */
export function shareSettingsPage(v: Visitor, slug: string, now: SettingsNow, note?: SettingsNote, typed?: URLSearchParams, why?: (t: SettingsDict) => string): Page {
  const t = STRINGS[v.lang], s = t.settings, f = SETTINGS_STRINGS[v.lang];
  const refusals = { invalid: why?.(f) ?? s.invalid, large: s.tooLarge, stale: f.staleError, conflict: f.conflictError };
  const { title, revision, suggestedTags = [], settings: { visibility, emails, tags } } = now;
  const modes = ["private", "restricted", "gated", "public"] as const;
  const chosen = modes.find((m) => m === typed?.get("visibility")) ?? visibility;
  const mode = (m: ShareVisibility) => html`<label class="hg-mode-card${m === "public" && " is-public"}"><span class="hg-mode-top"><input type="radio" class="hg-radio" name="visibility" value="${m}"${m === chosen && html` checked`}>${badge(v.lang, m)}</span><span class="hg-mode-desc">${f.modes[m]}</span></label>`;
  const input = (list: string, name: string, icon: Safe, more: Part) => html`<span class="hg-input-lead" aria-hidden="true">${icon}</span><input id="settings-${list}-input" name="${name}"${typed && html` value="${typed.get(name)}"`}${more} autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-describedby="settings-${list}-desc settings-${list}-err">`;
  /* One list of the form: its heading and count, what to type, the field with its Add, and the list. The script works
     on these parts as they are and draws only the list again. `plain` is what a browser running no script edits
     instead, and where the script reads the values it starts with. The error shares the hint's place, so neither
     showing nor clearing one moves the list. */
  const field = (o: { name: "emails" | "tags"; label: string; n: number; count: string; clear: string; hint: Part; input: Part; add: string; list: Safe; plain: Part }) => html`<div class="hg-section-block${o.name === "emails" && " hg-recipients"}"><div class="hg-field">
<div class="hg-field-head"><label class="hg-field-label" for="settings-${o.name}-input">${o.label}</label><div class="hg-field-meta hg-js"><span class="hg-counter" id="settings-${o.name}-count">${o.count}</span><button type="button" class="hg-text-btn" id="settings-${o.name}-clear"${o.n === 0 && html` disabled`}>${o.clear}</button></div></div>
<div class="hg-hints over hg-js"><p id="settings-${o.name}-desc" class="hg-field-desc over">${o.hint}</p><p id="settings-${o.name}-err" class="hg-field-error" role="alert"></p></div>
<div class="hg-input-row hg-js"><div class="hg-input-group">${o.input}</div><button type="button" class="hg-btn-secondary" id="settings-${o.name}-add">${ICO_PLUS}${o.add}</button></div>
<div class="hg-js" id="settings-${o.name}-list">${o.list}</div>
<div class="hg-nojs">${o.plain}</div>
</div></div>`;
  return page(v, "/", `${s.title} · htmlgate`, html`<div class="settings">
<div class="settings-head">
<h1>${s.title}</h1>
<p class="settings-sub"><strong>${title}</strong><span><a href="/s/${slug}">${s.open}</a> <code>${slug}</code></span><a href="/">${t.backToShares}</a></p>
</div>
<form id="settings" method="post" action="/shares/${slug}/settings#save" class="panel hg-settings-form"${typed && html` data-typed`}>
<input type="hidden" name="revision" value="${typed ? typed.get("revision") : revision}">
<fieldset class="hg-field"><legend class="hg-field-label">${f.accessLegend}</legend><div class="hg-mode-grid">${modes.map(mode)}</div></fieldset>
${field({
    name: "emails", label: s.emails, n: emails.length, count: f.emailCount(emails.length, MAX_RECIPIENTS), clear: f.clearEmails, add: f.addEmail,
    // Every hint is in the page, one over the other: the chosen mode shows its own, and the tallest holds the height.
    hint: html`<span data-m="restricted">${f.emailsHintActive}</span><span data-m="private">${f.emailsHintRetained}</span><span data-m="gated">${f.emailsHintIgnored}</span><span data-m="public">${f.emailsHintCleared}</span>`,
    input: input("emails", "email", ICO_MAIL, html` type="email" placeholder="${f.emailsPlaceholder}"`),
    list: emailChips(f, emails),
    plain: html`<textarea id="settings-emails" name="emails" rows="4" spellcheck="false" autocomplete="off" aria-label="${s.emails}" aria-describedby="settings-email-hint">
${typed?.get("emails") ?? emails.join("\n")}</textarea><p id="settings-email-hint" class="hint">${s.emailHint}</p>`,
  })}
${field({
    name: "tags", label: s.tags, n: Object.keys(tags).length, count: f.tagCount(Object.keys(tags).length, MAX_TAGS), clear: f.clearTags, add: f.addTag,
    hint: f.tagsHint,
    input: html`${input("tags", "tag", ICO_TAG, html` placeholder="${f.tagsPlaceholder}" list="settings-offer"`)}<datalist id="settings-offer">${tagOptions(suggestedTags, tags)}</datalist>`,
    list: tagChips(f, tags),
    plain: html`<textarea id="settings-tags" name="tags" rows="5" spellcheck="false" autocomplete="off" aria-label="${s.tags}" aria-describedby="settings-tag-hint">
${typed?.get("tags") ?? JSON.stringify(tags, null, 2)}</textarea><p id="settings-tag-hint" class="hint">${s.tagHint}</p>`,
  })}
<div id="save" class="hg-settings-actions"><button>${f.save}</button><div class="over"><strong id="settings-banner" role="alert">${note && note !== "saved" && refused(f, refusals[note], note === "conflict" && `/shares/${slug}/settings`)}</strong><span id="settings-status" role="status"${note === "saved" && html` class="hg-notice-ok"`}>${note === "saved" && f.saved}</span></div></div>
</form>
<section class="panel settings-danger" aria-labelledby="erase-settings">
<h2 id="erase-settings">${t.eraseTitle}</h2>
<form method="post" action="/erase#erase"><input type="hidden" name="share" value="${slug}"><button class="danger">${t.eraseStart}</button></form>
</section>
</div>`, { style: STYLES.settings, script: SCRIPTS.settings[v.lang] });
}

export interface View {
  /** In its address: `s` for a person who signed in, `p` for anyone. */
  prefix: "s" | "p";
  share: Pick<ShareRow, "slug" | "title" | "description" | "updated_at" | "expires_at" | "latest_version" | "public" | "read_scope">;
  /** The Version shown, and the ones there are, newest first. */
  n: number;
  versions: number[];
  origin: string;
  /** Where the frame loads it, and the other host that address is on, if it is. */
  frame: string;
  frames?: string;
  /** The Author reads it, and may erase it from here. */
  settings?: boolean;
  erase?: boolean;
}

/** What a chat or a social site shows of a link to a Public Share. */
function card(t: typeof en, { slug, title, description }: View["share"], origin: string): Safe {
  const text = description?.trim() || t.cardLead, image = `${origin}/p/${slug}/card.jpg`;
  return html`<meta property="og:type" content="website">
<meta property="og:site_name" content="htmlgate">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${text}">
<meta property="og:url" content="${origin}/p/${slug}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1600">
<meta property="og:image:height" content="900">
<meta property="og:image:alt" content="${t.cardImageAlt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${text}">
<meta name="twitter:image" content="${image}">
<meta name="twitter:image:alt" content="${t.cardImageAlt}">
`;
}

export function viewerPage(lang: Language, { prefix, share, n, versions, origin, frame, frames, settings, erase }: View): Page {
  const t = STRINGS[lang];
  const { slug, title, latest_version: latest } = share;
  const at = (path: string, version: number) => `/${prefix}/${slug}${path}?v=${version}`;
  const open = (href: string, text: string) => html`<a class="open" href="${href}">${text}</a>`;
  const tab = (href: string, text: string) => html`<a class="open" href="${href}" target="_blank" rel="noopener">${text}</a>`;
  const when = (label: string, ms: number) => {
    const iso = new Date(ms).toISOString();
    return html`<time datetime="${iso}">${label} ${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC</time>`;
  };
  return layout(lang, title, html`<header class="bar">
${skip("share", t.skipShare)}
<div class="title">${prefix === "s" ? html`<a class="brand" href="/" aria-label="${t.homeOf}">${MARK}</a>` : MARK}<h1>${title}</h1>${badge(lang, shareVisibility(share))}</div>
<div class="meta">
${when(t.updatedAt, share.updated_at)}
${share.expires_at !== null && when(t.expiresAt, share.expires_at)}
<details class="versions">
<summary aria-label="${t.versionsLabel(n, latest)}">${t.versionOf(n, latest)}</summary>
<nav aria-label="${t.versions}"><ul>${versions.map((v) => html`<li><a href="${v === latest ? `/${prefix}/${slug}` : at("", v)}"${v === n && html` aria-current="page"`}>v${v}${v === latest && ` ${t.latestTag}`}</a></li>`)}</ul></nav>
</details>
${tab(at("/raw", n), t.openTab)}
${tab(at("/pdf", n), t.exportPdf)}
${settings && open(`/shares/${slug}/settings`, t.settings.link)}
${erase && share.public === 1 && open(`/p/${slug}${n === latest ? "" : `?v=${n}`}`, t.publicLink)}
<span class="ver">v${RELEASE}</span>
${erase && html`<details class="confirm">
<summary>${t.erase}</summary>
<div class="ask">
<p>${t.eraseAsk(title)}</p>
<form method="post" action="/erase#erase"><input type="hidden" name="share" value="${slug}"><input type="hidden" name="confirm" value="1"><button class="danger">${t.eraseConfirm}</button></form>
</div>
</details>`}
</div>
</header>
${n !== latest && html`<p class="older" role="status">${t.older(n, latest)} <a href="/${prefix}/${slug}">${t.showLatest}</a></p>
`}<iframe class="share" sandbox="${SHARE_SANDBOX}" src="${frame}" referrerpolicy="no-referrer" id="share" title="${title}"></iframe>`, {
    style: erase ? STYLES.author : INLINE.viewer, end: "share", frames, meta: prefix === "p" && share.public === 1 && card(t, share, origin),
  });
}
