import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
// @ts-expect-error plain JavaScript module
import { checkBrokenLocalDocLinks, checkCiAndHygiene, checkDesignTokenSync, checkLandingBytes, extractHorizontalScrollClasses, LANDING_BYTE_CEILINGS, lintCss, lintRepo, lintSource } from "../scripts/lint.mjs";
import { UI_STRINGS } from "../src/ui/i18n";
// @ts-expect-error plain JavaScript module
import { checkVersionSync, syncVersion } from "../scripts/sync-version.mjs";

describe("repository structural lint", () => {
  test("passes cleanly on the current repository", () => {
    expect(lintRepo(process.cwd())).toEqual([]);
  });

  test("no-raw-response catches commit d6794f6 (card image calling new Response outside src/http.ts) and unwrapped landing responses", () => {
    const hits = lintSource("src/index.ts", 'export function card(b: Uint8Array) { return new Response(b, { headers: { "content-type": "image/jpeg" } }); }');
    expect(hits.map((h: { rule: string }) => h.rule)).toContain("no-raw-response");
    expect(hits[0].message).toContain("./http");

    const siteHits = lintSource("site/src/worker.ts", 'export default { async fetch() { return new Response("Method not allowed\\n", { status: 405 }); } };');
    expect(siteHits.map((h: { rule: string }) => h.rule)).toContain("no-raw-response");
    expect(siteHits[0].message).toContain("withHeaders");

    const siteAssetHits = lintSource("site/src/worker.ts", "export default { async fetch(req: Request, env: Env) { return await env.ASSETS.fetch(req); } };");
    expect(siteAssetHits.map((h: { rule: string }) => h.rule)).toContain("no-raw-response");
    expect(siteAssetHits[0].message).toContain("withHeaders");

    const staticRespHits = lintSource("src/api.ts", 'export function f() { return Response.json({ ok: true }); } export function g() { return Response.redirect("https://a.example"); }');
    expect(staticRespHits.filter((h: { rule: string }) => h.rule === "no-raw-response")).toHaveLength(2);
  });

  test("no-unsafe-fetch catches missing redirect/signal at call sites and inside bench.send() and smoke.paced()", () => {
    const missingRedirect = lintSource("scripts/smoke.mjs", 'async function x() { return paced("https://a.example/zip", { headers: { authorization: "Bearer t" } }); }');
    expect(missingRedirect.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");
    expect(missingRedirect[0].message).toContain('redirect: "manual"');

    const missingSignal = lintSource("packages/cli/src/api.ts", 'async function x() { return fetch("https://a.example", { redirect: "manual" }); }');
    expect(missingSignal.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");
    expect(missingSignal[0].message).toContain("signal");

    const droppedBenchInit = lintSource("scripts/bench.ts", "async function send(url: string, init: RequestInit) { return fetch(url); }");
    expect(droppedBenchInit.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");

    const replacedBenchInit = lintSource("scripts/bench.ts", "async function send(url: string, init: RequestInit) { return fetch(url, {}); }");
    expect(replacedBenchInit.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");

    const droppedBenchDeadline = lintSource("scripts/bench.ts", "async function send(url: string, init: RequestInit) { return fetch(url, { ...init }); }");
    expect(droppedBenchDeadline.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");
    expect(droppedBenchDeadline[0].message).toContain("signal");

    const reversedBenchOrder = lintSource("scripts/bench.ts", "async function send(url: string, init: RequestInit) { return fetch(url, { signal: AbortSignal.timeout(1000), ...init }); }");
    expect(reversedBenchOrder.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");

    const unrelatedSpread = lintSource("scripts/smoke.mjs", "async function paced(url, init) { const other = {}; return fetch(url, { ...other, signal: AbortSignal.timeout(1000) }); }");
    expect(unrelatedSpread.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");

    const droppedSmokeDeadline = lintSource("scripts/smoke.mjs", "async function paced(url, init) { return fetch(url, { ...init }); }");
    expect(droppedSmokeDeadline.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");
    expect(droppedSmokeDeadline[0].message).toContain("signal");

    const undefinedSmokeDeadline = lintSource("scripts/smoke.mjs", "async function paced(url, init) { return fetch(url, { ...init, signal: undefined }); }");
    expect(undefinedSmokeDeadline.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");

    const spreadAfterRedirect = lintSource("scripts/smoke.mjs", 'const get = (p, init = {}) => paced(p, { redirect: "manual", ...init });');
    expect(spreadAfterRedirect.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-fetch");
  });

  test("no-unpaginated-cf-list catches direct cf applications/workers/buckets list outside scripts/setup.mjs helpers", () => {
    const hits = lintSource("scripts/site-deploy.mjs", 'export function checkTarget(cf) { return cf("zero-trust", "access", "applications", "list", "--per-page", "1000"); }');
    expect(hits.map((h: { rule: string }) => h.rule)).toContain("no-unpaginated-cf-list");
    expect(hits[0].message).toContain("listApplications");
  });

  test("no-cf-destructive-without-force catches cf delete and revoke-tokens omitting --force", () => {
    const hits = lintSource("scripts/token.mjs", 'function r(id) { return cf("zero-trust", "access", "applications", "revoke-tokens", id); }');
    expect(hits.map((h: { rule: string }) => h.rule)).toContain("no-cf-destructive-without-force");
    expect(hits[0].message).toContain("--force");
  });

  test("no-brew-info-installed catches commit a2a2ffc (brew info --installed buffer overflow)", () => {
    const hits = lintSource("scripts/cli-install.mjs", 'const r = command("brew", ["info", "--json=v2", "--installed", FORMULA]);');
    expect(hits.map((h: { rule: string }) => h.rule)).toContain("no-brew-info-installed");
    expect(hits[0].message).toContain("single formula");
  });

  test("no-unvalidated-env-number catches commit c66b143 (raw Number(process.env.X) becoming NaN)", () => {
    const hits = lintSource("scripts/smoke.mjs", "const GAP_MS = Number(process.env.HTMLGATE_LIVE_GAP_MS ?? 600);");
    expect(hits.map((h: { rule: string }) => h.rule)).toContain("no-unvalidated-env-number");
    expect(hits[0].message).toContain("Number.isFinite");
  });

  test("no-access-identity-bypass catches ctx.access, ctx['access'], and unverified Access headers (issue #18)", () => {
    const hits = lintSource("src/index.ts", 'export function who(req: Request, ctx: { access?: string }) { return ctx.access ?? ctx["access"] ?? req.headers.get("cf-access-authenticated-user-email"); }');
    expect(hits.filter((h: { rule: string }) => h.rule === "no-access-identity-bypass")).toHaveLength(3);
    expect(hits[0].message).toContain("src/access.ts");
  });

  test("no-any-or-ts-suppression catches explicit any, @ts-ignore, and @ts-nocheck in source", () => {
    const hits = lintSource("src/api.ts", "// @ts-nocheck\n// @ts-ignore\nexport function f(x: any) { return x; }");
    expect(hits.filter((h: { rule: string }) => h.rule === "no-any-or-ts-suppression")).toHaveLength(3);
  });

  test("no-proto-pollutable-dict catches {} in queryFields and parseMetadata", () => {
    const apiHits = lintSource("src/api.ts", "function queryFields() { const metadata: Record<string, string> = {}; return metadata; }");
    expect(apiHits.map((h: { rule: string }) => h.rule)).toContain("no-proto-pollutable-dict");
    expect(apiHits[0].message).toContain("Object.create(null)");

    const cliHits = lintSource("packages/cli/src/files.ts", "export function parseMetadata() { const out: Record<string, string> = {}; return out; }");
    expect(cliHits.map((h: { rule: string }) => h.rule)).toContain("no-proto-pollutable-dict");
  });

  test("version-in-sync catches drift across packages, pages and formula, and syncVersion fixes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-ver-sync-"));
    try {
      for (const rel of [
        "package.json",
        "packages/cli/package.json",
        "src/version.ts",
        "Formula/htmlgate.rb",
        "site/public/index.html",
        "site/public/en/index.html",
        "site/public/privacidade/index.html",
        "site/public/en/privacy/index.html",
        "site/public/404.html",
      ]) {
        cpSync(join(process.cwd(), rel), join(dir, rel), { recursive: true });
      }
      expect(checkVersionSync(dir).mismatches).toEqual([]);
      writeFileSync(join(dir, "site/public/404.html"), readFileSync(join(dir, "site/public/404.html"), "utf8").replace(/<span class="version">[^<]+<\/span>/, '<span class="version">0.0.0</span>'));
      const drifted = checkVersionSync(dir);
      expect(drifted.mismatches).toHaveLength(1);
      expect(drifted.mismatches[0]).toContain("site/public/404.html");
      syncVersion(dir);
      expect(checkVersionSync(dir).mismatches).toEqual([]);

      const beforePkg = readFileSync(join(dir, "package.json"), "utf8");
      writeFileSync(join(dir, "site/public/404.html"), "<!doctype html><html><body>no span</body></html>");
      expect(() => syncVersion(dir, "9.9.9")).toThrow(/site\/public\/404\.html/);
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(beforePkg);

      cpSync(join(process.cwd(), "site/public/404.html"), join(dir, "site/public/404.html"));
      writeFileSync(join(dir, "packages/cli/package.json"), '{ "version": "0.1.0", broken');
      expect(() => syncVersion(dir, "9.9.9")).toThrow();
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(beforePkg);

      cpSync(join(process.cwd(), "packages/cli/package.json"), join(dir, "packages/cli/package.json"));
      writeFileSync(join(dir, "Formula/htmlgate.rb"), "class Htmlgate < Formula\nend\n");
      expect(() => syncVersion(dir, "9.9.9")).toThrow(/Formula\/htmlgate\.rb/);
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(beforePkg);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no-unicode-email-fold catches Unicode trim()/toLowerCase() on sign-in, helpers, and replace-callback bypasses", () => {
    const accessTrim = lintSource("src/access.ts", "async function signedPerson(payload: { email: string }) { return payload.email.trim(); }");
    expect(accessTrim.map((h: { rule: string }) => h.rule)).toContain("no-unicode-email-fold");

    const accessLower = lintSource("src/access.ts", "async function signedPerson(payload: { email: string }) { return payload.email.toLowerCase(); }");
    expect(accessLower.map((h: { rule: string }) => h.rule)).toContain("no-unicode-email-fold");

    const accessHelperBypass = lintSource("src/access.ts", "function normalize(s: string) { return s.toLowerCase(); }");
    expect(accessHelperBypass.map((h: { rule: string }) => h.rule)).toContain("no-unicode-email-fold");

    const callbackBypass = lintSource("src/access.ts", "function f(email: string) { return email.replace(/[A-Z]/g, (c) => email.toLowerCase()); }");
    expect(callbackBypass.map((h: { rule: string }) => h.rule)).toContain("no-unicode-email-fold");

    const callbackReassignBypass = lintSource("src/access.ts", "function f(email: string) { return email.replace(/[A-Z]/g, (c) => { c = email; return c.toLowerCase(); }); }");
    expect(callbackReassignBypass.map((h: { rule: string }) => h.rule)).toContain("no-unicode-email-fold");

    const accessOk = lintSource("src/access.ts", 'async function signedPerson(payload: { email: string }) { return payload.email.replace(/^[ \\t]+|[ \\t]+$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase()); }');
    expect(accessOk.filter((h: { rule: string }) => h.rule === "no-unicode-email-fold")).toEqual([]);

    const configLower = lintSource("src/config.ts", "const fold = (email: string) => email.trim().toLowerCase();");
    expect(configLower.map((h: { rule: string }) => h.rule)).toContain("no-unicode-email-fold");

    const uiLower = lintSource("src/ui/components/EmailInput.tsx", "function otherHelper(x: string) { return x.toLowerCase(); }");
    expect(uiLower.map((h: { rule: string }) => h.rule)).toContain("no-unicode-email-fold");
  });

  test("no-unsafe-inline-csp and no-allow-modals-outside-pdf catch CSP regressions and PRINT_HEADERS misuse", () => {
    const inlineHits = lintSource("src/pages.ts", `const csp = "default-src 'none'; style-src 'unsafe-inline'";`);
    expect(inlineHits.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-inline-csp");

    const evalHits = lintSource("site/src/worker.ts", `const csp = "script-src 'unsafe-eval'";`);
    expect(evalHits.map((h: { rule: string }) => h.rule)).toContain("no-unsafe-inline-csp");

    const rawModals = lintSource("src/index.ts", `const RAW_HEADERS = { "content-security-policy": "sandbox allow-scripts allow-modals" };`);
    expect(rawModals.map((h: { rule: string }) => h.rule)).toContain("no-allow-modals-outside-pdf");

    const printReuse = lintSource("src/index.ts", `function serveRaw(body: string) { return text(200, body, "text/html", PRINT_HEADERS); }`);
    expect(printReuse.map((h: { rule: string }) => h.rule)).toContain("no-allow-modals-outside-pdf");

    const printModalsOk = lintSource("src/index.ts", `const PRINT_HEADERS = { "content-security-policy": "sandbox allow-scripts allow-modals; frame-ancestors 'none'" }; function serveShare(b: string) { return text(200, withPrintHelper(b), "text/html; charset=utf-8", PRINT_HEADERS); }`);
    expect(printModalsOk.filter((h: { rule: string }) => h.rule === "no-allow-modals-outside-pdf")).toEqual([]);

    const tsxAny = lintSource("src/ui/components/SharesBoardApp.tsx", "export function Bad(x: any) { return <div>{x}</div>; }");
    expect(tsxAny.map((h: { rule: string }) => h.rule)).toContain("no-any-or-ts-suppression");
  });

  test("no-css-url-or-font-face catches url(), CSS hex escapes, @font-face, and @import in linear time", () => {
    expect(lintCss("src/ui/app.css", "body { background: url(https://cdn.example/bg.png); }").map((h: { rule: string }) => h.rule)).toContain("no-css-url-or-font-face");
    expect(lintCss("src/ui/app.css", "body { background: \\75rl(https://cdn.example/bg.png); }").map((h: { rule: string }) => h.rule)).toContain("no-css-url-or-font-face");
    expect(lintCss("src/ui/app.css", '.a { content: "/*"; }\n.b { background: url(https://cdn.example/x.png); }').map((h: { rule: string }) => h.rule)).toContain("no-css-url-or-font-face");
    expect(lintCss("src/ui/app.css", "@im\\\nport 'evil.css';").map((h: { rule: string }) => h.rule)).toContain("no-css-url-or-font-face");
    expect(lintCss("site/public/style.css", "@font-face { font-family: X; }").map((h: { rule: string }) => h.rule)).toContain("no-css-url-or-font-face");
    expect(lintCss("site/public/style.css", "/* url(ignored in comment) */\nbody { color: var(--ink); }")).toEqual([]);
    expect(lintCss("site/public/style.css", "/*".repeat(5000) + "body { color: var(--ink); }")).toEqual([]);
    const pagesCss = lintSource("src/pages.ts", "const EXTRA_CSS = `.x { background: url(/a.png); }`;");
    expect(pagesCss.map((h: { rule: string }) => h.rule)).toContain("no-css-url-or-font-face");
  });

  test("design-tokens-in-sync catches token drift between Instance and landing", () => {
    expect(checkDesignTokenSync(process.cwd())).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-tokens-"));
    try {
      cpSync(join(process.cwd(), "src/pages.ts"), join(dir, "src/pages.ts"), { recursive: true });
      cpSync(join(process.cwd(), "site/public/style.css"), join(dir, "site/public/style.css"), { recursive: true });
      const css = readFileSync(join(dir, "site/public/style.css"), "utf8").replace("--signal:oklch(86% .175 92)", "--signal:oklch(80% .15 92)");
      writeFileSync(join(dir, "site/public/style.css"), css);
      const drift = checkDesignTokenSync(dir);
      expect(drift.map((h: { rule: string }) => h.rule)).toContain("design-tokens-in-sync");
      expect(drift[0].message).toContain("--signal");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("landing-byte-ceiling catches a landing file over the raw ceiling", () => {
    expect(checkLandingBytes(process.cwd())).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-bytes-"));
    try {
      for (const { file } of LANDING_BYTE_CEILINGS) cpSync(join(process.cwd(), file), join(dir, file), { recursive: true });
      const page = join(dir, "site/public/index.html");
      writeFileSync(page, readFileSync(page, "utf8") + "<!--".padEnd(4000, " ") + "-->");
      const over = checkLandingBytes(dir);
      expect(over.map((h: { rule: string }) => h.rule)).toContain("landing-byte-ceiling");
      expect(over[0].message).toContain("18000");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("landing-byte-ceiling catches a landing file under the raw ceiling but over the gzip one", () => {
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-bytes-gz-"));
    try {
      for (const { file } of LANDING_BYTE_CEILINGS) cpSync(join(process.cwd(), file), join(dir, file), { recursive: true });
      const page = join(dir, "site/public/privacidade/index.html");
      // Random base64 barely compresses, so the gzip figure crosses 6000 B while raw stays under 18000 B.
      writeFileSync(page, readFileSync(page, "utf8") + `<!--${Buffer.from(crypto.getRandomValues(new Uint8Array(3750))).toString("base64")}-->`);
      expect(readFileSync(page).length).toBeLessThan(18000);
      const over = checkLandingBytes(dir);
      expect(over).toHaveLength(1);
      expect(over[0].message).toContain("gzipped");
      expect(over[0].message).toContain("6000");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ci-and-hygiene-invariants catches .nvmrc/workflow/gitignore drift", () => {
    expect(checkCiAndHygiene(process.cwd())).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-ci-hygiene-"));
    try {
      for (const rel of [".nvmrc", "package.json", ".github/workflows/release-validation.yml", ".gitignore"]) {
        cpSync(join(process.cwd(), rel), join(dir, rel), { recursive: true });
      }
      writeFileSync(join(dir, ".nvmrc"), "24.0.0\n");
      const drift = checkCiAndHygiene(dir);
      expect(drift.map((h: { rule: string }) => h.rule)).toContain("ci-and-hygiene-invariants");
      expect(drift[0].message).toContain(".nvmrc");

      writeFileSync(join(dir, ".nvmrc"), readFileSync(join(process.cwd(), ".nvmrc"), "utf8"));
      writeFileSync(join(dir, ".gitignore"), ".scratch/\n.instance/\ndocs/handoffs/\ninstance.json\ncredentials.json\n.dev.vars*\n.env*\n!.env\n");
      const negDrift = checkCiAndHygiene(dir);
      expect(negDrift.some((h: { message: string }) => h.message.includes("negate"))).toBe(true);

      writeFileSync(join(dir, ".gitignore"), readFileSync(join(process.cwd(), ".gitignore"), "utf8"));
      const wf = readFileSync(join(dir, ".github/workflows/release-validation.yml"), "utf8");
      const lastPnpmIdx = wf.lastIndexOf("pnpm@");
      writeFileSync(join(dir, ".github/workflows/release-validation.yml"), wf.slice(0, lastPnpmIdx) + "pnpm # pnpm@12.9.1" + wf.slice(lastPnpmIdx + 11));
      const jobPinDrift = checkCiAndHygiene(dir);
      expect(jobPinDrift.some((h: { message: string }) => h.message.includes('Job "mutate"'))).toBe(true);

      writeFileSync(join(dir, ".github/workflows/release-validation.yml"), wf.slice(0, lastPnpmIdx) + "pnpm@12.9.1-beta.1" + wf.slice(lastPnpmIdx + 11));
      expect(checkCiAndHygiene(dir).some((h: { message: string }) => h.message.includes('Job "mutate"'))).toBe(true);

      writeFileSync(join(dir, ".github/workflows/release-validation.yml"), wf.replace("npm install --prefix .scratch/ci-tools --no-package-lock --ignore-scripts pnpm@12.9.1", 'printf "npm install pnpm@12.9.1"'));
      expect(checkCiAndHygiene(dir).some((h: { message: string }) => h.message.includes('Job "checks"'))).toBe(true);

      writeFileSync(join(dir, ".github/workflows/release-validation.yml"), wf.slice(0, lastPnpmIdx) + "pnpm@12.9.1#suffix" + wf.slice(lastPnpmIdx + 11));
      expect(checkCiAndHygiene(dir).some((h: { message: string }) => h.message.includes('Job "mutate"'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("UI i18n dictionaries have symmetric non-empty keys between en and pt-BR", () => {
    const walkKeys = (obj: unknown, prefix = ""): string[] => {
      if (typeof obj !== "object" || obj === null) return [prefix];
      return Object.entries(obj as Record<string, unknown>)
        .flatMap(([k, v]) => walkKeys(v, prefix ? `${prefix}.${k}` : k))
        .sort();
    };
    expect(walkKeys(UI_STRINGS["pt-BR"])).toEqual(walkKeys(UI_STRINGS.en));
  });

  test("no-unlocalized-tofixed catches .toFixed() in src/ui/ (recurring ablation failure mode)", () => {
    const hits = lintSource("src/ui/components/ShareSettingsApp.tsx", "export const fmt = (n: number) => `${(n / 1024).toFixed(1)} KB`;");
    expect(hits.map((h: { rule: string }) => h.rule)).toContain("no-unlocalized-tofixed");
    expect(hits[0].message).toContain("Intl.NumberFormat");
  });

  test("no-unfocusable-scroll-region catches overflow-x: auto containers missing tabIndex={0} including escaped Unicode classes", () => {
    const scrollClasses = extractHorizontalScrollClasses(".hg-table-scroll { overflow-x: auto; }\n.\\e9 cran { overflow-x: scroll; }\n.\\a0 écran { overflow-x: auto; }\n.hg-panel { display: grid; }");
    expect(scrollClasses.has("hg-table-scroll")).toBe(true);
    expect(scrollClasses.has("écran")).toBe(true);
    expect(scrollClasses.has("\u00a0écran")).toBe(true);
    expect(scrollClasses.has("hg-panel")).toBe(false);

    const missing = lintSource("src/ui/components/ShareSettingsApp.tsx", 'export function T() { return <div className="hg-table-scroll"><table /></div>; }', { scrollClasses });
    expect(missing.map((h: { rule: string }) => h.rule)).toContain("no-unfocusable-scroll-region");

    const missingUnicode = lintSource("src/ui/components/ShareSettingsApp.tsx", 'export function U() { return <div className="écran"><table /></div>; }', { scrollClasses });
    expect(missingUnicode.map((h: { rule: string }) => h.rule)).toContain("no-unfocusable-scroll-region");

    const missingNbsp = lintSource("src/ui/components/ShareSettingsApp.tsx", 'export function N() { return <div className="\u00a0écran"><table /></div>; }', { scrollClasses });
    expect(missingNbsp.map((h: { rule: string }) => h.rule)).toContain("no-unfocusable-scroll-region");

    const ok = lintSource("src/ui/components/ShareSettingsApp.tsx", 'export function T() { return <div className="hg-table-scroll" tabIndex={0}><table /></div>; }', { scrollClasses });
    expect(ok.filter((h: { rule: string }) => h.rule === "no-unfocusable-scroll-region")).toEqual([]);
  });

  test("no-broken-local-doc-links catches dangling local markdown links, broken anchors, reference links, and missing required docs", () => {
    expect(checkBrokenLocalDocLinks(process.cwd())).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-doc-links-"));
    try {
      for (const rel of ["AGENTS.md", "README.md", "CONTRIBUTING.md", "SECURITY.md", "docs/operator.md", "docs/privacy.md", "packages/cli/README.md"]) {
        cpSync(join(process.cwd(), rel), join(dir, rel), { recursive: true });
      }
      writeFileSync(join(dir, "README.md"), "See [missing](MISSING.md), [bad anchor](SECURITY.md#nonexistent), [ref][r], and [ok](https://example.com).\n\n[r]: MISSING_REF.md\n");
      const hits = checkBrokenLocalDocLinks(dir);
      expect(hits.some((h: { message: string }) => h.message.includes("MISSING.md"))).toBe(true);
      expect(hits.some((h: { message: string }) => h.message.includes("#nonexistent"))).toBe(true);
      expect(hits.some((h: { message: string }) => h.message.includes("MISSING_REF.md"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
