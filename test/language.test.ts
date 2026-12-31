// Each Instance speaks one language, chosen by its Operator: English unless instance.json says pt-BR.
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { asked, board, BOARDS } from "../src/board";
import { readConfig, type Env, type Language } from "../src/config";
import { MAX_RECIPIENTS } from "../src/email";
import { html } from "../src/html";
import { homePage, metricsPage, notFoundPage, readerPage, shareSettingsPage, tokensPage, viewerPage, type Page, type SettingsNote, type View, type Visitor } from "../src/pages";
import type { TokenListItem, UiShare } from "../src/store";
import { MAX_TAGS, MAX_TAG_VALUE } from "../src/tags";
import { parseEmailInputDraft, parseTagInputDraft } from "../src/ui/email-tag";
import { UI_ASSETS } from "../src/ui/generated-assets";
import { SETTINGS_STRINGS } from "../src/ui/settings-i18n";
import { accessJwt, api, asPerson, base, mintToken, page, signedIn } from "./helpers";
import { AUD, AUTHOR, TICKET_KEY, VIEWER, settings, startInstance, type Instance } from "./instance";
import { axe, newPage, sideways, still } from "./pw";

describe("the LANGUAGE setting", () => {
  const env = (over: Record<string, string> = {}) =>
    ({ ACCESS_TEAM_URL: "https://team.example.com", ACCESS_AUD: AUD, AUTHOR_EMAIL: AUTHOR, TICKET_KEY, ...over }) as unknown as Env;

  test("is English when unset, and pt-BR when set so", () => {
    expect(readConfig(env())?.language).toBe("en");
    expect(readConfig(env({ LANGUAGE: "en" }))?.language).toBe("en");
    expect(readConfig(env({ LANGUAGE: "pt-BR" }))?.language).toBe("pt-BR");
  });

  test.each(["pt", "pt-br", "fr", "EN", " "])("refuses %j, like any other malformed setting", (value) => {
    expect(readConfig(env({ LANGUAGE: value }))).toBeNull();
  });
});

describe("a pt-BR Instance", () => {
  let inst: Instance;
  let call: ReturnType<typeof api>;
  beforeAll(async () => {
    inst = await startInstance(settings(inject("teamUrl"), { LANGUAGE: "pt-BR" }));
    call = api(await mintToken("notebook", inst.base), inst.base);
  });
  afterAll(() => inst?.stop());

  test("every page declares pt-BR and speaks it", async () => {
    const d = (await call("POST", "/api/shares", { html: page("oi"), title: "Relatório" })).json;
    for (const [path, who, text] of [
      ["/", AUTHOR, "Seus Shares"], ["/", VIEWER, "Você entrou"], ["/tokens", AUTHOR, "Criar token"], ["/metrics", AUTHOR, "Métricas"],
      [`/s/${d.slug}`, VIEWER, "Abrir em nova aba"], [`/s/${d.slug}`, VIEWER, "Expira em "], [`/shares/${d.slug}/settings`, AUTHOR, "Quem pode abrir este link?"], ["/p/ZZZZZZZZZZZZ", "", "Não encontrado"],
    ] as const) {
      const body = await (await fetch(inst.base + path, who ? await asPerson(who) : {})).text();
      expect(body, path).toContain('<html lang="pt-BR">');
      expect(body, path).toContain(text);
      expect(body, path).not.toContain("Skip to");
    }
  });

  test("the pt-BR pages pass axe at phone width in light and dark, and never scroll sideways", async () => {
    const d = (await call("POST", "/api/shares", { html: page("x"), title: "Fechamento de outubro com um título bem comprido" })).json;
    await call("PUT", `/api/shares/${d.slug}`, { html: page("y") });
    const tab = await newPage({ extraHTTPHeaders: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) }, viewport: { width: 390, height: 844 } });
    for (const colorScheme of ["light", "dark"] as const) {
      await tab.emulateMedia({ colorScheme });
      for (const path of ["/", "/tokens", `/s/${d.slug}?v=1`]) {
        await tab.goto(inst.base + path);
        await still(tab);
        expect(await axe(tab), `${colorScheme} ${path}`).toEqual([]);
        expect(await sideways(tab), `${colorScheme} ${path}`).toBeNull();
      }
    }
  });
});

describe("every page, rendered from src/pages.ts in every state and both languages", () => {
  const HOSTILE = `ZQ<img src=x onerror=alert(1)>"&'`;
  const ESCAPED = "ZQ&lt;img src=x onerror=alert(1)&gt;&quot;&amp;&#39;";
  const visitor = (lang: Language, isAuthor = true): Visitor => ({ email: "ZQ-author@example.com", isAuthor, origin: "https://zq.example.com", lang });
  const share = (n: number, over: Partial<UiShare> = {}): UiShare =>
    ({ slug: `ZQshare${String(n).padStart(5, "0")}`, title: `ZQ title ${n}`, visibility: "gated", tags: {}, latest_version: n, updated_at: Date.UTC(2026, 9, 9, 12, n), changed_by_name: "ZQ laptop", views_recent: 0, views_total: 0, ...over });
  const token = (id: string, name: string, over: Partial<TokenListItem> = {}): TokenListItem =>
    ({ id, name, created_at: 1_700_000_000_000, last_used_at: null, revoked_at: null, expires_at: null, role: "full", share_slug: null, max_expiry_days: null, allow_public_write: 1, attenuatable: false, ...over });
  const SHARES = [share(3, { visibility: "public", views_recent: 4 }), share(1, { changed_by_name: null }), share(2, { title: HOSTILE, changed_by_name: HOSTILE, tags: { [`ZQ1`]: HOSTILE, ZQ2: "", ZQ3: "x", ZQ4: "y" } })];
  const TOKENS = [
    token("abcdef012345", HOSTILE), token("abcdef012346", "ZQ old", { last_used_at: 1_700_000_100_000, revoked_at: 1_700_000_200_000 }),
    token("abcdef012347", "ZQ past", { expires_at: 1_700_000_200_000, role: "slug_writer", share_slug: "ZQshare00001", attenuatable: true }), token("abcdef012348", "ZQ later", { expires_at: 4_000_000_000_000, role: "publisher" }),
  ];
  const shares = (lang: Language, which: "home" | "metrics", query: string, rows = SHARES) => {
    const b = BOARDS[lang][which];
    return { total: 80, publicTotal: 2, board: board(b, asked(b, new URLSearchParams(query)), rows, rows.length && 80, [{ key: "ZQ1", value: HOSTILE, count: 2 }], true) };
  };
  const tokens = (lang: Language, query: string) => ({ total: 4, maxDays: 3650, board: board(BOARDS[lang].tokens, asked(BOARDS[lang].tokens, new URLSearchParams(query)), TOKENS, 4, undefined, true) });
  const SCRIPTED = /^(?:home full|home grouped|home nothing found|metrics full|metrics by activity|tokens list|settings)$/;

  function pages(lang: Language): Record<string, Page> {
    const v = visitor(lang), none = { total: 0, publicTotal: 0, maxDays: 3650, board: tokens(lang, "").board }, full = shares(lang, "home", "");
    const view: View = { prefix: "s", share: { slug: "ZQviewer0001", title: HOSTILE, description: HOSTILE, public: 0, read_scope: null, updated_at: 1_700_000_000_000, expires_at: null, latest_version: 3 }, n: 3, versions: [3, 2, 1], origin: v.origin, frame: "/s/ZQviewer0001/raw?v=3" };
    const link = { title: HOSTILE, settings: { visibility: "restricted" as const, emails: ["ZQ@example.com"], tags: { ZQ1: HOSTILE } }, revision: "1", suggestedTags: [{ key: "ZQ2", value: HOSTILE, count: 1 }] };
    return {
      "home empty": homePage(v, none, undefined, true),
      "home full": homePage(v, full, undefined, true),
      "home grouped": homePage(v, shares(lang, "home", `group=tag&hide=updated_at&tag=${encodeURIComponent(`ZQ1=${HOSTILE}`)}&q=${encodeURIComponent(HOSTILE)}&page=2`), undefined, true),
      "home nothing found": homePage(v, shares(lang, "home", "q=x", []), undefined, true),
      "home erase confirm": homePage(v, full, { confirm: { slug: "ZQshare00001", title: HOSTILE } }),
      "home erased": homePage(v, full, { erased: "ZQshare00001" }),
      ...Object.fromEntries((["refused", "too-large", "bad-share", "no-share", "stale-sign-in"] as const).map((error) => [`home erase ${error}`, homePage(v, full, { error, typed: HOSTILE })])),
      "home reader": readerPage(visitor(lang, false)),
      "metrics empty": metricsPage(v, none),
      "metrics full": metricsPage(v, shares(lang, "metrics", "")),
      "metrics by activity": metricsPage(v, shares(lang, "metrics", "group=activity")),
      "tokens empty": tokensPage(v, none, undefined, true),
      "tokens list": tokensPage(v, tokens(lang, "group=status"), undefined, true),
      "tokens created": tokensPage(v, tokens(lang, ""), { created: HOSTILE, token: "hg_" + "a".repeat(40) }),
      ...Object.fromEntries((["refused", "too-large", "bad-name", "bad-scope", "stale-sign-in"] as const).map((error) => [`tokens ${error}`, tokensPage(v, none, { error })])),
      "settings": shareSettingsPage(v, "ZQviewer0001", link, "conflict"),
      "viewer latest": viewerPage(lang, view),
      "viewer older": viewerPage(lang, { ...view, n: 1, settings: true, erase: true }),
      "viewer public": viewerPage(lang, { ...view, prefix: "p", frame: "/p/ZQviewer0001/raw?v=2", n: 2, share: { ...view.share, public: 1 } }),
      "not found": notFoundPage(lang),
      "not found sign in": notFoundPage(lang, { signInPath: `/s/"><i>` }),
      "not found signed in": notFoundPage(lang, { home: "author" }),
    };
  }
  const bare = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "");
  /** Visible text nodes plus the texts carried by attributes. */
  const texts = (html: string) => [...bare(html).matchAll(/>([^<>]+)</g), ...html.matchAll(/\s(?:aria-label|title|placeholder|alt|data-l)="([^"]*)"/g)].map((m) => m[1]!.trim()).filter((t) => /\p{L}/u.test(t));
  const tags = (html: string) => [...bare(html).matchAll(/<\/?([a-z][a-z0-9]*)/g)].map((m) => m[1]);

  test("no text is left in English on a pt-BR page, and both languages render the same elements", () => {
    const [en, pt] = [pages("en"), pages("pt-BR")];
    const SHARED = new Set(["htmlgate", "Share", "Shares", "Tokens", "Token", "Tags", "UTC", "hg_", "v1", "v2", "v3", "Tokens · htmlgate"]);
    const untranslated: string[] = [];
    for (const name of Object.keys(en)) {
      const ptTexts = new Set(texts(pt[name]!.body));
      // Identifiers, hosts, commands, versions and timestamps are the same in every language, as is test data (ZQ).
      for (const t of texts(en[name]!.body)) {
        if (!(t.includes("ZQ") || SHARED.has(t) || /^[\w.$/@:-]+$|^v?\d+\.\d+\.\d+\b|^htmlgate | UTC$|^\d+ (?:share|token)s?$/.test(t)) && ptTexts.has(t)) untranslated.push(`${name}: ${t}`);
      }
      expect(tags(pt[name]!.body), name).toEqual(tags(en[name]!.body));
      expect(en[name]!.body, name).toContain('<html lang="en">');
      expect(pt[name]!.body, name).toContain('<html lang="pt-BR">');
    }
    expect(untranslated).toEqual([]);
    for (const [lang, total, publicTotal, text] of [["en", 0, 0, "0 Shares · 0 public"], ["en", 1, 1, "1 Share · 1 public"], ["en", 2, 1, "2 Shares · 1 public"],
      ["pt-BR", 0, 0, "0 Shares · 0 públicos"], ["pt-BR", 1, 1, "1 Share · 1 público"], ["pt-BR", 2, 1, "2 Shares · 1 público"]] as const) {
      expect(homePage(visitor(lang), { ...shares(lang, "home", ""), total, publicTotal }).body).toContain(`>${text}<`);
    }
  });

  test("no refusal is taller than the text whose place it takes, at any width and in wide letters too: the form below stays where it was", async () => {
    const all = (["en", "pt-BR"] as const).flatMap((lang) => Object.entries(pages(lang)).flatMap(([name, p]) =>
      [...p.body.matchAll(/<span class="over">(<strong role="alert">[^<]+<\/strong><span>[^<]+<\/span>)<\/span>/g)].map((m) => ({ name: `${lang} ${name}`, both: m[1]! }))));
    expect(all).toHaveLength(20);
    const tab = await newPage(await signedIn(AUTHOR));
    await tab.goto(`${base}/tokens`);
    // No system hands wider letters to `system-ui` than these two, which are as wide as each other.
    expect(await tab.evaluate(`(${JSON.stringify(all)}).flatMap(({ name, both }) => ["", "Verdana, 'DejaVu Sans'"].flatMap((fontFamily) => {
      const over = document.querySelector(".lead").appendChild(document.createElement("span"));
      over.className = "over";
      over.innerHTML = both;
      Object.assign(over.style, { alignItems: "start", fontFamily });
      const [refusal, text] = over.children, taller = [];
      for (let width = 200; width <= 700; width += 2) {
        over.style.width = width + "px";
        if (refusal.offsetHeight > text.offsetHeight) taller.push(width);
      }
      over.remove();
      return taller.length ? [name + ", " + (fontFamily || "the page's letters") + ": " + taller.join(" ")] : [];
    }))`)).toEqual([]);
  });

  test("what a save or a field of the settings answers fits in its place too: no field moves, neither does the card below, and a press on the words does not open their link", async () => {
    const wrong = ["no key", "MARIA.FERNANDA@EMPRESA,COM.BR", "long-name.".repeat(30), "W".repeat(65)];
    const found = await Promise.all((["en", "pt-BR"] as const).flatMap((lang) => [true, false].map(async (javaScriptEnabled) => {
      const f = SETTINGS_STRINGS[lang], now = { title: "ZQ", settings: { visibility: "gated" as const, emails: [], tags: {} }, revision: "1" };
      const tagError = (typed: string) => { const read = parseTagInputDraft(typed, {}); return read.ok ? null : read.error(f); };
      const errors = {
        emails: [...wrong.map((typed) => parseEmailInputDraft(typed, [], f).error), f.emailLimit(MAX_RECIPIENTS)],
        tags: [...wrong.map(tagError), f.tagInvalidValue(MAX_TAG_VALUE), f.tagLimit(MAX_TAGS)],
      };
      const answer = (note?: SettingsNote, why?: string | null) => shareSettingsPage(visitor(lang), "ZQviewer0001", now, note, undefined, why ? () => why : undefined).body
        .replace(/<link rel="stylesheet" href="([^"]+)">/, (_, path: string) => `<style>${UI_ASSETS[path]!.body}</style>`);
      // Where no script runs, only the answer to the whole form can say which value is wrong.
      const answers = [answer(), ...(["saved", "conflict", "stale", "large", "invalid"] as const).map((note) => answer(note)), ...(javaScriptEnabled ? [] : Object.values(errors).flat().map((why) => answer("invalid", why)))];
      const tab = await newPage({ javaScriptEnabled });
      await tab.setContent(html`<!doctype html>${answers.map((srcdoc) => html`<iframe srcdoc="${srcdoc}"></iframe>`)}`.s);
      return tab.evaluate<string[]>(`["", "Verdana, 'DejaVu Sans'"].flatMap((fontFamily) => {
        const frames = [...document.querySelectorAll("iframe")], [rest] = frames, moved = {};
        const at = (frame, part) => frame.contentDocument.querySelector(part).getBoundingClientRect();
        const note = (what, width) => (moved[what] ??= []).push(width);
        for (const frame of frames) frame.contentDocument.body.style.fontFamily = fontFamily;
        for (let width = 320; width <= 1280; width += 8) {
          for (const frame of frames) frame.style.width = width + "px";
          for (const frame of frames) {
            const reason = frame.contentDocument.querySelector("#settings-banner");
            if (at(frame, ".settings-danger").top !== at(rest, ".settings-danger").top || reason.offsetHeight > reason.parentElement.offsetHeight) note(reason.textContent, width);
            const link = reason.querySelector("a");
            if (!link) continue;
            const words = frame.contentDocument.createRange();
            words.selectNode(link.previousSibling);
            if ([...words.getClientRects()].some((r) => [...link.getClientRects()].some((to) => r.bottom > to.top && r.top < to.bottom && r.right > to.left && r.left < to.right))) note("a press on the words opens " + link.textContent, width);
          }
          for (const [list, all] of Object.entries(${JSON.stringify(javaScriptEnabled ? errors : {})})) {
            const error = rest.contentDocument.querySelector("#settings-" + list + "-err"), before = at(rest, "#settings-" + list + "-input").top;
            for (const why of all) {
              error.textContent = why;
              if (at(rest, "#settings-" + list + "-input").top !== before) note(why, width);
            }
            error.textContent = "";
          }
        }
        return Object.entries(moved).map(([what, widths]) => ["${lang}", "${javaScriptEnabled ? "script" : "no script"}", fontFamily || "the page's letters", what, widths.join(" ")].join(", "));
      })`);
    })));
    expect(found.flat()).toEqual([]);
  });

  test("only the Author's app pages run a script; every page escapes its data, loads nothing remote and is one well-formed document", async () => {
    for (const lang of ["en", "pt-BR"] as const) {
      for (const [name, p] of Object.entries(pages(lang))) {
        const at = `${lang} ${name}`;
        const body = bare(p.body);
        expect(p.body, at).not.toContain("<img src=x");
        expect(p.body, at).not.toContain('"><i>');
        expect(body, at).not.toMatch(/null|undefined|NaN|\[object/);
        const scripts = [...p.body.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)].map((m) => m[0]);
        const scripted = SCRIPTED.test(name);
        expect(scripts, at).toEqual(scripted ? [expect.stringMatching(/^<script type="module" src="\/assets\/app\.[0-9a-f]{12}\.js"><\/script>$/)] : []);
        expect([p.csp.includes("script-src 'self'; connect-src 'self'"), p.csp.includes("script-src")], at).toEqual([scripted, scripted]);
        for (const tag of body.matchAll(/<[a-z][^>]*>/gi)) expect(tag[0].replace(/"[^"]*"/g, '""'), at).not.toMatch(/\son[a-z]+\s*=|\sstyle\s*=/i);
        expect(p.body, at).not.toMatch(/<(img|object|embed|base)\b/i);
        for (const m of body.matchAll(/\s(?:href|src|action)="([^"]*)"/g)) expect(m[1], at).toMatch(/^(\/(?!\/)|#)/);
        // One style sheet: in the page under its own hash, or a file of this Instance.
        const css = [...p.body.matchAll(/<style>([\s\S]*?)<\/style>|<link rel="stylesheet" href="\/assets\/app\.[0-9a-f]{12}\.css">/g)];
        expect(css, at).toHaveLength(1);
        const inPage = css[0]![1];
        if (inPage !== undefined) expect(inPage, at).not.toMatch(/url\(|@import|https?:/i);
        const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inPage))).toString("base64");
        for (const part of [inPage === undefined ? "style-src 'self';" : `style-src 'sha256-${digest}';`, "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) expect(p.csp, at).toContain(part);
        expect(p.csp, at).not.toContain("unsafe-");
        for (const link of p.body.matchAll(/<link\b[^>]*>/gi)) expect(link[0], at).toMatch(/^<link rel="(?:expect" href="#(?:end|share)" blocking="render"|stylesheet" href="\/assets\/app\.[0-9a-f]{12}\.css")>$/);
        expect(p.csp.includes("frame-src 'self'"), at).toBe(name.startsWith("viewer"));
        expect(/; sandbox;/.test(p.csp), at).toBe(name.startsWith("not found"));
        if (name.startsWith("viewer")) expect(p.body, at).toMatch(/<iframe class="share" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="\/[sp]\/ZQviewer0001\/raw\?v=\d"/);
        const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
        expect(new Set(ids).size, at).toBe(ids.length);
        for (const m of body.matchAll(/\s(?:aria-labelledby|aria-describedby|for|form|popovertarget|list)="([^"]+)"|href="#([^"]+)"/g)) for (const ref of (m[1] ?? m[2])!.split(/\s+/)) expect(ids, `${at}: ${ref}`).toContain(ref);
        expect(body.match(/<h1[\s>]/g), at).toHaveLength(1);
        const first = body.search(/<(a|button|input|summary)\b/);
        // A page that is not there has no header to skip.
        if (!name.startsWith("not found")) expect(body.slice(first, first + 40), at).toContain('class="skip"');
      }
    }
    const en = pages("en");
    expect(en["home full"]!.body).toContain(ESCAPED);
    expect(en["home erase confirm"]!.body).toContain(`<p>Erase <strong>${ESCAPED}</strong> for good?`);
    expect(en["viewer older"]!.body).toContain(`<p>Erase <strong>${ESCAPED}</strong> for good?`);
    expect(en["viewer latest"]!.body).toContain(`<title>${ESCAPED}</title>`);
    expect(pages("pt-BR")["tokens list"]!.body).toContain(`aria-label="Revogar ${ESCAPED}"`);
    // The list keeps the order given; a reader's home has no row, count or Share link; a public viewer none into the gate.
    expect([...en["home full"]!.body.matchAll(/href="\/s\/(ZQshare\d+)"/g)].map((m) => m[1])).toEqual(["ZQshare00003", "ZQshare00001", "ZQshare00002"]);
    for (const text of ['class="hg-data-row"', "Shares ·", "/s/", 'href="/tokens"']) expect(bare(en["home reader"]!.body), text).not.toContain(text);
    for (const text of ['href="/"', 'href="/tokens"', "ZQ-author", "/s/"]) expect(bare(en["viewer public"]!.body), text).not.toContain(text);
  });
});
