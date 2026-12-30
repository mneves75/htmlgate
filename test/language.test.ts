// Each Instance speaks one language, chosen by its Operator: English unless instance.json says pt-BR.
import { abSession } from "./pw";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { axeViolations } from "./a11y";
import { readConfig, type Env, type Language } from "../src/config";
import { homePage, metricsPage, notFoundPage, tokensPage, viewerPage, type HomeList, type PageResult, type Visitor } from "../src/pages";
import { AUD, AUTHOR, TICKET_KEY, VIEWER, settings, startInstance, type Instance } from "./instance";
import { accessJwt, api, asPerson, mintToken, page } from "./helpers";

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
  const get = async (path: string, email?: string, init: RequestInit = {}) => {
    const r = await fetch(`${inst.base}${path}`, email ? await asPerson(email, { redirect: "manual", ...init }) : { redirect: "manual", ...init });
    return { status: r.status, headers: r.headers, body: await r.text() };
  };
  const sql = (command: string) => inst.sql(command);
  const form = (body: string) => ({
    method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", origin: inst.base, "sec-fetch-site": "same-origin" },
  });

  beforeAll(async () => {
    inst = await startInstance(settings(inject("teamUrl"), { LANGUAGE: "pt-BR" }));
    call = api(await mintToken("notebook", inst.base), inst.base);
  });
  afterAll(() => inst?.stop());

  test("before any Share, the home teaches publishing in pt-BR", async () => {
    const r = await get("/", AUTHOR);
    expect(r.body).toContain("Nenhum Share ainda");
    expect(r.body).toContain("0 Shares · 0 públicos");
    expect(r.body).toContain("Conecte a CLI <code>htmlgate</code> a esta Instância");
    expect(r.body).toContain(`htmlgate login ${inst.base}`);
  });

  test("every page declares pt-BR and speaks it", async () => {
    const d = (await call("POST", "/api/shares", { html: page("oi"), title: "Relatório" })).json;
    const pages: [string, Awaited<ReturnType<typeof get>>, string][] = [
      ["home of the Author", await get("/", AUTHOR), "Seus Shares"],
      ["home of a Viewer", await get("/", VIEWER), "Você entrou"],
      ["tokens", await get("/tokens", AUTHOR), "Criar token"],
      ["metrics", await get("/metrics", AUTHOR), "Métricas"],
      ["viewer", await get(`/s/${d.slug}`, VIEWER), "Abrir em nova aba"],
      ["viewer's expiry date", await get(`/s/${d.slug}`, VIEWER), "Expira em "],
      ["not found", await get("/p/ZZZZZZZZZZZZ"), "Não encontrado"],
    ];
    for (const [label, r, text] of pages) {
      expect(r.body, label).toContain('<html lang="pt-BR">');
      expect(r.body, label).toContain(text);
      expect(r.body, label).not.toContain("Skip to");
    }
  });

  test("counts, the older-Version notice, token states and the sign-in retry are in pt-BR", async () => {
    const d = (await call("POST", "/api/shares", { html: page("1"), title: "Versões" })).json;
    await call("PUT", `/api/shares/${d.slug}`, { html: page("2") });
    const old = await get(`/s/${d.slug}?v=1`, VIEWER);
    expect(old.body).toContain("Você está vendo a v1. A mais recente é a v2.");
    expect(old.body).toContain(`<a href="/s/${d.slug}">Ver a mais recente</a>`);
    expect((await get(`/p/${d.slug}`)).body).toContain("Entrar e tentar de novo");
    const home = await get("/", AUTHOR);
    expect(home.body).toMatch(/\d+ Shares · \d+ públicos?/);
    expect(home.body).toContain('data-l="Versão"');
    await get("/tokens", AUTHOR, form("name=revogar-me"));
    const id = (await call("GET", "/api/tokens")).json.data.find((x: { name: string }) => x.name === "revogar-me").id;
    const before = await get("/tokens", AUTHOR);
    expect(before.body).toContain('aria-label="Revogar revogar-me"');
    expect(before.body).toContain("Quem usa <strong>revogar-me</strong> para de funcionar no próximo pedido.");
    expect(before.body).toContain('<span class="on">Ativo</span>');
    await get(`/tokens/${id}/revoke`, AUTHOR, { method: "POST", headers: { origin: inst.base } });
    expect((await get("/tokens", AUTHOR)).body).toMatch(/Revogado <time/);
  });

  test("the Gated and Public states read Fechado and Público", async () => {
    const d = (await call("POST", "/api/shares", { html: page("x"), title: "Estado" })).json;
    expect((await get(`/s/${d.slug}`, VIEWER)).body).toContain('<span class="state state-gated">Fechado</span>');
    await call("POST", `/api/shares/${d.slug}/visibility`, { public: true });
    expect((await get(`/p/${d.slug}`)).body).toContain('<span class="state state-public">Público</span>');
    expect((await get(`/s/${d.slug}`, AUTHOR)).body).toContain(`href="/p/${d.slug}">Link público</a>`);
  });

  test("the token form's answers are in pt-BR, with unchanged statuses", async () => {
    const ok = await get("/tokens", AUTHOR, form("name=celular"));
    expect(ok.status).toBe(200);
    expect(ok.body).toContain("Copie agora");
    expect(ok.body).toMatch(/<code id="new-token">hg_[A-Za-z0-9]{40}<\/code>/);
    const bad = await get("/tokens", AUTHOR, form(new URLSearchParams({ name: "a\nb" }).toString()));
    expect(bad.status).toBe(400);
    expect(bad.body).toContain("sem caracteres de controle");
    const big = await get("/tokens", AUTHOR, form("name=" + "a".repeat(8 * 1024)));
    expect(big.status).toBe(413);
    expect(big.body).toContain("grande demais");
    const refused = await get("/tokens", AUTHOR, { ...form("name=x"), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site" } });
    expect(refused.status).toBe(403);
    expect(refused.body).toContain("Recusado");
  });

  test("a token request from a sign-in older than revoke-all is refused in pt-BR, with no token shown", async () => {
    // A revocation recorded after every sign-in this test signs, as revoke-all records it on the Instance's own D1.
    await sql(`INSERT INTO revocations (id, at) VALUES (1, ${Date.now() + 3_600_000}) ON CONFLICT (id) DO UPDATE SET at = excluded.at`);
    try {
      const stale = await get("/tokens", AUTHOR, form("name=antigo"));
      expect(stale.status).toBe(403);
      expect(stale.body).toContain("todos os tokens foram revogados depois que você entrou");
      expect(stale.body).not.toContain('id="new-token"');
    } finally {
      await sql("DELETE FROM revocations");
    }
  });

  test("the pt-BR pages pass axe at phone width in light and dark, and never scroll sideways", async () => {
    const ab = abSession();
    const d = (await call("POST", "/api/shares", { html: page("x"), title: "Fechamento de outubro com um título bem comprido" })).json;
    await call("PUT", `/api/shares/${d.slug}`, { html: page("y") });
    for (const scheme of ["light", "dark"]) {
      await ab("open", "about:blank");
      await ab("set", "viewport", "390", "844");
      await ab("set", "media", scheme);
      await ab("set", "headers", JSON.stringify({ "cf-access-jwt-assertion": await accessJwt(AUTHOR) }));
      for (const path of ["/", "/tokens", `/s/${d.slug}?v=1`]) {
        await ab("open", `${inst.base}${path}`);
        await ab("wait", "--fn", "document.getAnimations().length === 0");
        expect(await axeViolations(ab), `${scheme} ${path}`).toEqual([]);
        expect(await ab("eval", "document.documentElement.scrollWidth <= window.innerWidth"), `${scheme} ${path}`).toBe("true");
      }
    }
  }, 180_000);

  test("not-found is the same page for a missing path and a refused Share", async () => {
    const d = (await call("POST", "/api/shares", { html: page("x"), title: "Fechado" })).json;
    const a = await get(`/s/${d.slug}`);
    const b = await get("/nada-aqui");
    expect(a.status).toBe(404);
    expect(a.body).toBe(b.body);
    expect(a.headers.get("content-security-policy")).toBe(b.headers.get("content-security-policy"));
  });
});

describe("every page, rendered from src/pages.ts in every state and both languages", () => {
  const HOSTILE = `ZQ<img src=x onerror=alert(1)>"&'`;
  const ESCAPED = "ZQ&lt;img src=x onerror=alert(1)&gt;&quot;&amp;&#39;";
  const visitor = (lang: Language, isAuthor = true): Visitor => ({ email: "ZQ-author@example.com", isAuthor, origin: "https://zq.example.com", lang });
  const share = (n: number, over: Partial<HomeList["shares"][number]> = {}) =>
    ({ slug: `ZQshare${String(n).padStart(5, "0")}`, title: `ZQ title ${n}`, public: 0, latest_version: n, updated_at: Date.UTC(2026, 9, 9, 12, n), changed_by_name: "ZQ laptop", ...over });
  const APP = ["home full", "metrics full", "tokens list"];

  async function pages(lang: Language): Promise<Record<string, PageResult>> {
    const tokens = [
      { id: "abcdef012345", name: HOSTILE, created_at: 1_700_000_000_000, last_used_at: null, revoked_at: null },
      { id: "abcdef012346", name: "ZQ old", created_at: 1_700_000_000_000, last_used_at: 1_700_000_100_000, revoked_at: 1_700_000_200_000 },
    ];
    const v = visitor(lang);
    const full: HomeList = { total: 80, publicTotal: 2, shares: [share(3, { public: 1 }), share(1, { changed_by_name: null }), share(2, { title: HOSTILE, changed_by_name: HOSTILE })] };
    const d = { slug: "ZQviewer0001", title: HOSTILE, public: 0, updated_at: 1_700_000_000_000, expires_at: null };
    return {
      "home empty": await homePage(v, { total: 0, publicTotal: 0, shares: [] }, undefined, undefined, true),
      "home full": await homePage(v, full, undefined, undefined, true),
      "home erase confirm": await homePage(v, full, { confirm: { slug: "ZQshare00001", title: HOSTILE } }),
      "home viewer": await homePage(visitor(lang, false), null),
      "metrics empty": await metricsPage(v, [], new Map(), { interactive: true }),
      "metrics full": await metricsPage(v, full.shares, new Map(), { total: full.total, publicTotal: full.publicTotal, interactive: true }),
      "tokens empty": await tokensPage(v, [], undefined, undefined, true),
      "tokens list": await tokensPage(v, tokens, undefined, undefined, true),
      "tokens created": await tokensPage(v, tokens, { name: HOSTILE, token: "hg_" + "a".repeat(40) }, undefined, true),
      "tokens refused": await tokensPage(v, [], undefined, "refused", true),
      "tokens too-large": await tokensPage(v, [], undefined, "too-large", true),
      "tokens bad-name": await tokensPage(v, [], undefined, "bad-name", true),
      "viewer latest": await viewerPage(lang, d, "s", 3, [1, 2, 3], 3),
      "viewer older": await viewerPage(lang, d, "s", 1, [1, 2, 3], 3),
      "viewer public": await viewerPage(lang, { ...d, public: 1 }, "p", 2, [1, 2, 3], 3),
      "not found": await notFoundPage(lang),
      "not found sign in": await notFoundPage(lang, { signInPath: `/s/"><b>` }),
      "not found signed in": await notFoundPage(lang, { home: "author" }),
    };
  }
  const bare = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<script id="htmlgate-boot" type="application\/json">[\s\S]*?<\/script>/, "");
  /** Visible text nodes plus the texts carried by attributes. */
  const texts = (html: string) => [...bare(html).matchAll(/>([^<>]+)</g), ...html.matchAll(/\s(?:aria-label|title|placeholder|alt)="([^"]*)"/g)].map((m) => m[1]!.trim()).filter((t) => /\p{L}/u.test(t));
  const tags = (html: string) => [...bare(html).matchAll(/<\/?([a-z][a-z0-9]*)/g)].map((m) => m[1]);

  test("no text is left in English on a pt-BR page, and both languages render the same elements", async () => {
    const [en, pt] = [await pages("en"), await pages("pt-BR")];
    const SHARED = new Set(["htmlgate", "Share", "Shares", "Tokens", "Token", "Status", "Login", "UTC", "hg_", "v1", "v2", "v3", "Tokens · htmlgate"]);
    const untranslated: string[] = [];
    for (const name of Object.keys(en)) {
      const ptTexts = new Set(texts(pt[name]!.body));
      // Identifiers, hosts, commands, versions and timestamps are the same in every language, as is test data (ZQ).
      for (const t of texts(en[name]!.body)) {
        if (!(t.includes("ZQ") || SHARED.has(t) || /^[\w.$/@:-]+$|^v?\d+\.\d+\.\d+\b|^htmlgate | UTC$/.test(t)) && ptTexts.has(t)) untranslated.push(`${name}: ${t}`);
      }
      expect(tags(pt[name]!.body), name).toEqual(tags(en[name]!.body));
      expect(en[name]!.body, name).toContain('<html lang="en">');
      expect(pt[name]!.body, name).toContain('<html lang="pt-BR">');
    }
    expect(untranslated).toEqual([]);
    const count = async (lang: Language, total: number, pub: number) => (await homePage(visitor(lang), { total, publicTotal: pub, shares: total ? [share(1)] : [] })).body;
    for (const [lang, total, pub, text] of [["en", 0, 0, "0 Shares · 0 public"], ["en", 1, 1, "1 Share · 1 public"], ["en", 2, 1, "2 Shares · 1 public"],
      ["pt-BR", 0, 0, "0 Shares · 0 públicos"], ["pt-BR", 1, 1, "1 Share · 1 público"], ["pt-BR", 2, 1, "2 Shares · 1 público"]] as const) {
      expect(await count(lang, total, pub)).toContain(`>${text}<`);
    }
  });

  test("only the Author's app pages run a script; every page escapes its data, loads nothing remote and is one well-formed document", async () => {
    for (const lang of ["en", "pt-BR"] as const) {
      for (const [name, p] of Object.entries(await pages(lang))) {
        const at = `${lang} ${name}`;
        const body = bare(p.body);
        expect(p.body, at).not.toContain("<img src=x");
        expect(p.body, at).not.toContain('"><b>');
        expect(body, at).not.toMatch(/null|undefined|NaN/);
        const scripts = [...p.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!.trim() + (m[2] && !m[1]!.includes("json") ? " inline code" : ""));
        if (APP.includes(name)) expect(scripts.join(" | "), at).toMatch(/^(type="module" src="\/assets\/app\.[0-9a-f]{12}\.js"|id="htmlgate-boot" type="application\/json") \| (type="module" src="\/assets\/app\.[0-9a-f]{12}\.js"|id="htmlgate-boot" type="application\/json")$/);
        else expect(scripts, at).toEqual([]);
        for (const tag of body.matchAll(/<[a-z][^>]*>/gi)) expect(tag[0].replace(/"[^"]*"/g, '""'), at).not.toMatch(/\son[a-z]+\s*=|\sstyle\s*=/i);
        expect(p.body, at).not.toMatch(/<(img|object|embed|base)\b/i);
        for (const link of p.body.matchAll(/<link\b[^>]*>/gi)) expect(APP.includes(name) && /href="\/assets\/app\.[0-9a-f]{12}\.css"/.test(link[0]), at).toBe(true);
        for (const m of body.matchAll(/\s(?:href|src|action)="([^"]*)"/g)) expect(m[1], at).toMatch(/^(\/(?!\/)|#)/);
        const css = [...p.body.matchAll(/<style>([\s\S]*?)<\/style>/g)];
        expect(css, at).toHaveLength(1);
        expect(css[0]![1], at).not.toMatch(/url\(|@import|https?:/i);
        const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(css[0]![1]))).toString("base64");
        for (const part of [`style-src 'sha256-${digest}'`, "default-src 'none'", "frame-ancestors 'none'"]) expect(p.csp, at).toContain(part);
        expect(p.csp, at).not.toContain("unsafe-");
        expect([p.csp.includes("script-src 'self'"), p.csp.includes("script-src")], at).toEqual([APP.includes(name), APP.includes(name)]);
        expect(p.csp.includes("frame-src 'self'"), at).toBe(name.startsWith("viewer"));
        if (name.startsWith("not found")) expect(p.csp, at).toContain("sandbox");
        if (name.startsWith("viewer")) expect(p.body, at).toMatch(/<iframe class="share" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="\/[sp]\/ZQviewer0001\/raw\?v=\d"/);
        const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
        expect(new Set(ids).size, at).toBe(ids.length);
        for (const m of body.matchAll(/\s(?:aria-labelledby|aria-describedby)="([^"]+)"|href="#([^"]+)"/g)) for (const ref of (m[1] ?? m[2])!.split(/\s+/)) expect(ids, `${at}: ${ref}`).toContain(ref);
        expect(body.match(/<h1[\s>]/g), at).toHaveLength(1);
        const first = body.search(/<(a|button|input|summary)\b/);
        expect(body.slice(first, first + 40), at).toContain('class="skip"');
      }
    }
    const en = await pages("en");
    for (const text of [ESCAPED]) expect(en["home full"]!.body).toContain(text);
    expect(en["viewer latest"]!.body).toContain(`<title>${ESCAPED}</title>`);
    expect((await pages("pt-BR"))["tokens list"]!.body).toContain(`aria-label="Revogar ${ESCAPED}"`);
    // The list keeps the order given; a Viewer's home has no row, count or Share link; a public viewer none into the gate.
    expect([...en["home full"]!.body.matchAll(/href="\/s\/(ZQshare\d+)"/g)].map((m) => m[1])).toEqual(["ZQshare00003", "ZQshare00001", "ZQshare00002"]);
    for (const text of ['class="hg-data-row"', "Shares ·", "/s/", 'href="/tokens"']) expect(bare(en["home viewer"]!.body), text).not.toContain(text);
    for (const text of ['href="/"', 'href="/tokens"', "ZQ-author", "/s/"]) expect(bare(en["viewer public"]!.body), text).not.toContain(text);
  });
});
